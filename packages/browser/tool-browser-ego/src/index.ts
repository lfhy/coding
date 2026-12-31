/** 将宿主提供的会话浏览器工具登记给模型，逐次执行会话审批与本机文件边界。 @module coding-tool-browser-ego */

import { readFile, stat } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import { AttachmentId } from 'coding-attachment'
import { recordingRequest } from 'coding-browser-ego-host'
import type { ContentBlock } from 'coding-llm'
import type { Session } from 'coding-session'
import { remoteWorkspacePath } from 'coding-subprocess'
import { defineTool } from 'coding-tools'
import type { ToolDefinition, ToolRunContext } from 'coding-tools'
import type { ApprovalService } from 'coding-user-approval'
import type {} from 'coding-sandbox-policy'
import type {} from 'coding-user-approval'
import { newScreenshotPath, newWorkspacePath, screenshotPath, uploadPath } from './paths.ts'

/** 插件名称。 */
export const name = 'tool-browser-ego'
/** 宿主只提供受支持的上游定义；审批与附件单独由消费方负责。 */
export const inject = ['tools', 'egoBrowser', 'attachments']

const MAX_RESULT_BYTES = 64 * 1024
const MAX_SCREENSHOT_BYTES = 100 * 1024 * 1024
const MAX_REASON_ORIGIN = 256
function modelName(upstream: string): string {
  if (!/^ego_[a-z][a-z0-9_]*$/.test(upstream)) throw new Error('browser tool definition has an invalid name')
  return `browser_${upstream.slice(4)}`
}

/** 上游描述中的旧工具名不进入模型提示。 */
function renameDescription<T>(schema: T): T {
  if (Array.isArray(schema)) return schema.map(renameDescription) as T
  if (schema === null || typeof schema !== 'object') return schema
  return Object.fromEntries(Object.entries(schema).map(([key, value]) => [
    key,
    key === 'description' && typeof value === 'string' ? value.replaceAll('ego_', 'browser_') : renameDescription(value),
  ])) as T
}

/** 截图落点由本包决定，因此说明直接写清楚：路径相对工作区，结果回传绝对路径。 */
const SCREENSHOT_DESCRIPTION = 'Capture a screenshot of the current page (or of a single element if selector is given). '
  + '`path` is resolved inside the session workspace and must not exist yet; omit it to save a uniquely named PNG there. '
  + 'The result carries that PNG’s absolute path, and the image itself is part of this result.'
/** 脚本进程的工作目录不是会话工作区，模型必须自己把绝对路径写进脚本并打印返回值。 */
const SCRIPT_PATH_NOTE = ' Relative file paths inside the script belong to the Host process, not the session workspace:'
  + ' pass an absolute path for every file the script writes, and print what `page.screenshot(...)` returns —'
  + ' that value is the PNG’s absolute path.'
/**
 * 远程工作区的产物落点只能是 Host 本机文件，而 Host 浏览器写不到远端工作区：
 * 这些落点会被丢弃，操作本身照常完成。说明写在参数上，模型才不会以为文件已存进项目。
 */
const REMOTE_DESTINATION_NOTE = 'the destination is ignored and only a temporary file on the Host is kept.'
const FILE_PARAMETER_DESCRIPTIONS: Readonly<Record<string, string>> = {
  'browser_screenshot.path': 'Optional output path for the PNG, resolved inside the session workspace.'
    + ' Omit it to save a uniquely named file there; the result returns the absolute path.'
    + ` In a remote workspace the capture cannot be written into the workspace, so ${REMOTE_DESTINATION_NOTE}`,
  'browser_download.savePath': 'Optional destination for the downloaded file, resolved inside the session workspace.'
    + ' Omit it to keep only the captured temporary file.'
    + ` In a remote workspace ${REMOTE_DESTINATION_NOTE}`,
  'browser_upload.path': 'Path of the file to upload. A relative path resolves inside the session workspace;'
    + ' an absolute path must stay there.',
}
/**
 * 视口工具是本包自己定义的（宿主没有同名上游工具），所以说明要讲清覆盖范围与使用顺序：
 * 模型先把页面调成目标尺寸，再用 `browser_screenshot` 判断布局；恢复窗口尺寸走 `reset`。
 */
const VIEWPORT_DESCRIPTION = 'Emulate a device viewport on the current page: pass width and height in CSS pixels, '
  + 'optionally with mobile and deviceScaleFactor, to inspect a responsive or mobile layout; pass reset: true to go '
  + 'back to the browser window size. The override stays on the page until you reset it or the page closes, so call '
  + 'browser_screenshot afterwards. The result reports the viewport the page actually applied.'

/** 把上游的全局空间说明收敛为当前会话，不改实际参数与输出格式。 */
function browserDescription(name: string, description: string): string {
  const text = description.replaceAll('ego_', 'browser_')
  if (name === 'browser_space_open') {
    return 'Open or reuse this session’s browser pages. Other sessions’ pages are not available.'
  }
  if (name === 'browser_space_close') {
    return 'Close this session’s browser pages. Keep them open when you finish a task so you can continue later.'
  }
  if (name === 'browser_screenshot') return SCREENSHOT_DESCRIPTION
  if (name === 'browser_script' || name === 'browser_cli') return `${text}${SCRIPT_PATH_NOTE}`
  return text
}

/** schema 中的空间参数只接受当前会话；文件路径说明改成工作区口径。 */
function browserParameters(name: string, schema: Record<string, unknown>): Record<string, unknown> {
  const parameters = renameDescription(schema)
  if (!('properties' in parameters) || !parameters.properties || typeof parameters.properties !== 'object') return parameters
  const properties: Record<string, unknown> = { ...(parameters.properties as Record<string, unknown>) }
  for (const [path, text] of Object.entries(FILE_PARAMETER_DESCRIPTIONS)) {
    const [owner, property] = path.split('.') as [string, string]
    const field = properties[property]
    if (owner !== name || !field || typeof field !== 'object') continue
    properties[property] = { ...field, description: text }
  }
  const key = name === 'browser_space_open' || name === 'browser_space_close' ? 'name' : 'space'
  const field = properties[key]
  if (field && typeof field === 'object') {
    properties[key] = { ...field,
      description: key === 'space'
        ? 'Optional. Uses this session’s pages; other sessions’ pages are unavailable. Leave blank unless resuming an older call.'
        : 'Use "default" to select this session’s browser pages; other sessions’ pages are unavailable.',
    }
  }
  return { ...parameters, properties }
}

function origin(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2048) return 'unknown'
  try {
    const url = new URL(value)
    if (url.protocol === 'file:') return 'local file (path hidden)'
    if (['http:', 'https:'].includes(url.protocol) && url.origin.length <= MAX_REASON_ORIGIN && !url.username && !url.password) {
      return url.origin
    }
  } catch { /* 非 URL 的参数不应出现在审批理由或审计中。 */ }
  return 'unknown'
}

function reason(name: string, args: Record<string, unknown>): string {
  // 视口调整不带 URL，审批理由直接写尺寸：用户要看懂页面将被渲染成什么形状。
  if (name === 'browser_viewport') {
    const size = args.reset === true
      ? 'reset to the browser window size'
      : `${typeof args.width === 'number' ? args.width : '?'}×${typeof args.height === 'number' ? args.height : '?'}`
    return `Browser viewport (${size}; this call only)`
  }
  const target = origin(args.url)
  return `Browser ${name.slice('browser_'.length)} (origin: ${target}; this call only)`
}

function policyOf(approval: ApprovalService, session: Session): 'ask' | 'never' {
  return approval.overrideOf(session) ?? approval.config.policy ?? 'ask'
}

function bounded(value: unknown, name: string): void {
  let serialized: unknown
  try { serialized = JSON.stringify(value) } catch { throw new Error(`${name}: browser result is not valid JSON`) }
  if (typeof serialized !== 'string') throw new Error(`${name}: browser result is not valid JSON`)
  if (Buffer.byteLength(serialized) > MAX_RESULT_BYTES) {
    throw new Error(`${name}: browser result is too large; request a narrower observation`)
  }
}

/**
 * 上游失败的简短原因，供模型自我修正用。
 *
 * 统一报“操作失败”会把可操作的信息（目标不在当前空间、选择器无效、能力缺失）
 * 一起吞掉，模型只能盲目重试。这里只保留单行、限长的文本：足够指明原因，
 * 又不会把页面内容、堆栈或本机路径带进上下文。
 * @param error - 上游工具抛出的任意值。
 * @returns 单行原因；没有可用文本时为空串。
 */
function failureDetail(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  const line = message.replace(/\s+/gu, ' ').trim()
  if (line === '') return ''
  return line.length > 240 ? `${line.slice(0, 240)}…` : line
}

/**
 * 远程工作区仍可使用浏览器：浏览器属于执行工具的那台 Host，与工作区内容无关。
 * 但上传源文件与本地 `file://` 文档必须先读 Host 自己的文件，这些入口按工作区拒绝。
 *
 * 截图与下载只把产物写到 Host 上，因此它们的落点先由 {@link localizeFileArgs}
 * 在远程工作区丢弃，而不是让整次调用失败。这里仍按原样复查一次，好处是审批期间
 * 工作区被切到远程时，已经解析成 Host 绝对路径的落点也会被拒绝。
 */
async function checkLocalFiles(cwd: string | undefined, name: string, args: Record<string, unknown>,
  signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  const screenshotFile = name === 'browser_screenshot' && typeof args.path === 'string' && args.path !== ''
  const downloadFile = name === 'browser_download' && typeof args.savePath === 'string' && args.savePath !== ''
  const localFile = name === 'browser_upload' || screenshotFile || downloadFile
    || (name === 'browser_navigate' && typeof args.url === 'string' && /^file:/iu.test(args.url))
  if (!localFile || cwd === undefined) return
  if (await remoteWorkspacePath('.', cwd, signal) !== undefined) {
    throw new Error(`${name}: remote workspaces cannot read or write local files through the browser`)
  }
  signal.throwIfAborted()
}

/** URL 里只指向执行浏览器那台机器的回环主机；远程工作区里它们永远到不了远端服务。 */
const LOOPBACK_HOSTS: readonly string[] = ['127.0.0.1', 'localhost', '[::1]', '0.0.0.0']

/**
 * 远程工作区的导航边界：浏览器属于执行工具的那台 Host，URL 里的回环地址只指向本机，
 * 打不开远端服务器上监听的服务。这类目标在审批前直接拒绝，引导模型让远端服务监听
 * 0.0.0.0、改用服务器 IP。只检查带 `url` 参数的打开／抓取类工具；
 * `browser_script`／`browser_cli` 里的地址不经过这里。
 * @param cwd - 会话工作区；没有工作区锚点时不检查。
 * @param name - 可见工具名。
 * @param args - 本地化后的原始参数；只看 `url` 字段。
 * @param signal - 调用取消信号。
 */
async function checkRemoteLoopbackUrl(cwd: string | undefined, name: string, args: Record<string, unknown>,
  signal: AbortSignal): Promise<void> {
  if (cwd === undefined) return
  const raw = args.url
  if (typeof raw !== 'string' || raw === '') return
  let hostname: string
  try { hostname = new URL(raw).hostname.toLowerCase() } catch { return }
  if (!LOOPBACK_HOSTS.includes(hostname)) return
  signal.throwIfAborted()
  if (await remoteWorkspacePath('.', cwd, signal) === undefined) return
  throw new Error(`${name}: the current environment is an SSH remote workspace and the browser runs on the local Host machine; `
    + '127.0.0.1, localhost, ::1 and 0.0.0.0 resolve to the local machine, so they cannot open a service listening on the remote host. '
    + 'If the service must be reachable, make it listen on 0.0.0.0 and use the remote server\'s IP address in place of 127.0.0.1.')
}

/**
 * 模型看不到 Host 进程的当前目录，因此文件参数一律以会话工作区为基准：
 * 上传读工作区里已有的文件，截图与下载写工作区内尚不存在的新文件。
 *
 * 改写后的绝对路径会随结果回到模型，模型下一次直接读它即可，不必猜截图落在哪；
 * 只读会话不能把浏览器产物写进工作区，此时带显式路径的调用直接拒绝。
 * 远程工作区没有可写的落点：截图与下载的落点被丢弃，见下方调用处。
 * 没有工作区路径的会话不做改写：没有可锚定的目录，保持上游原有语义。
 * @param options 调用会话、工具名、原始参数、有效沙箱模式与取消信号。
 * @returns 交给宿主执行的参数，以及本包授权的截图落点（没有落定时省略）。
 */
async function localizeFileArgs(options: {
  readonly cwd: string | undefined
  readonly name: string
  readonly args: Record<string, unknown>
  readonly mode: string | undefined
  readonly signal: AbortSignal
}): Promise<{ args: Record<string, unknown>; expected?: string }> {
  const { cwd, name, args, mode, signal } = options
  signal.throwIfAborted()
  if (cwd === undefined) return { args }
  const key = name === 'browser_screenshot' ? 'path' : name === 'browser_download' ? 'savePath' : undefined
  if (key === undefined && name !== 'browser_upload') return { args }
  // 远程工作区的落点只能落在 Host 本机，浏览器又写不到远端工作区：丢掉落点等于退回
  // 提供方的临时文件，截图仍作为模型图片块返回，比让整次截图失败更有用。
  // 上传源文件没有这种退化形式，保持原样交给 {@link checkLocalFiles} 拒绝。
  if (await remoteWorkspacePath('.', cwd, signal) !== undefined) {
    if (key === undefined) return { args }
    return { args: Object.fromEntries(Object.entries(args).filter(([field]) => field !== key)) }
  }
  signal.throwIfAborted()
  if (name === 'browser_upload') {
    if (typeof args.path !== 'string' || args.path === '') return { args }
    return { args: { ...args, path: await uploadPath(cwd, args.path, signal) } }
  }
  if (key === undefined) return { args }
  const requested = typeof args[key] === 'string' && args[key] !== '' ? args[key] : undefined
  if (mode === 'read-only') {
    if (requested === undefined) return { args }
    throw new Error(`${name}: a read-only session cannot write files into the session workspace`)
  }
  const target = requested !== undefined
    ? await newWorkspacePath(cwd, requested, name, signal)
    // 下载没有显式落点时保持上游的临时文件；截图的默认落点在工作区里。
    : name === 'browser_screenshot' ? await newScreenshotPath(cwd, signal) : undefined
  if (target === undefined) return { args }
  return { args: { ...args, [key]: target }, ...name === 'browser_screenshot' ? { expected: target } : {} }
}

/**
 * 只把本次截图读取为模型图片。
 *
 * 指定了落点时先核对提供方写的正是这个文件（否则可能读到别的本机文件），
 * 没指定时接受提供方自己报告的临时路径；大小与格式由附件服务复核。
 * 上游报告失败时没有图片可读，保留它自己的诊断。
 * @param ctx 提供持久附件服务的上下文。
 * @param value 上游截图结果。
 * @param expected 本次授权的绝对落点；省略路径且没有默认落点时为 undefined。
 * @param signal 调用取消信号。
 * @returns 模型图片块与它对应的绝对路径；截图不可读时为 null。
 */
async function persistScreenshot(ctx: Context, value: unknown, expected: string | undefined,
  signal: AbortSignal): Promise<{ path: string; image: ContentBlock } | null> {
  if (value === null || typeof value !== 'object' || (value as { ok?: unknown }).ok === false) return null
  const reported = (value as { path?: unknown }).path
  let path: string
  if (expected !== undefined) path = await screenshotPath(expected, reported, signal)
  else if (typeof reported === 'string') path = reported
  else return null
  signal.throwIfAborted()
  let info
  try { info = await stat(path) } catch { return null }
  if (!info.isFile() || info.size > MAX_SCREENSHOT_BYTES) return null
  let data: Buffer
  try { data = await readFile(path) } catch { return null }
  signal.throwIfAborted()
  const attachment = await ctx.attachments.saveImage({ data, mediaType: 'image/png', name: 'browser-screenshot.png' })
  return { path, image: { type: 'image', attachment } }
}

async function run(ctx: Context, source: ToolDefinition, name: string, input: unknown, exec: ToolRunContext,
  imageForPath: Map<string, ContentBlock>): Promise<unknown> {
  const agent = exec.agent
  if (agent === undefined) throw new Error(`${name}: calling agent is required`)
  const cwd = agent.session.header.cwd
  const approval = ctx.get('approval')
  if (approval === undefined) throw new Error(`${name}: approval service is unavailable`)
  const recording = name === 'browser_record' ? recordingRequest(input) : undefined
  const args = recording ?? ((input !== null && typeof input === 'object' && !Array.isArray(input))
    ? input as Record<string, unknown> : {})
  const policy = policyOf(approval, agent.session)
  const mode = ctx.get('sandboxPolicy')?.resolve({ session: agent.session }).mode
  // 文件参数在审批前落到工作区：路径不合规不该先弹一次审批；远程工作区也在这里丢掉
  // 无处安放的落点，因此随后的本机文件边界复查对它们不再触发。
  const localized = await localizeFileArgs({ cwd, name, args, mode, signal: exec.signal })
  await checkLocalFiles(cwd, name, localized.args, exec.signal)
  await checkRemoteLoopbackUrl(cwd, name, localized.args, exec.signal)
  if (!(mode === 'danger-full-access' && policy === 'never')) {
    const prompt = recording === undefined ? reason(name, args)
      : `Record browser viewport (${recording.frames} frames over ${recording.durationMs} ms`
        + (recording.trigger ? `, ${recording.trigger.action} once after the first frame` : '')
        + ', this call only)'
    const outcome = await approval.request({ agent, toolName: name, callId: exec.callId,
      reason: prompt, signal: exec.signal })
    exec.signal.throwIfAborted()
    if (outcome !== 'allowed-once') throw new Error(`${name}: approval ${outcome}`)
  }
  // 审批期间工作区可能被切到远程，届时已解析成 Host 绝对路径的落点不再可信，再查一次。
  await checkLocalFiles(cwd, name, localized.args, exec.signal)
  await checkRemoteLoopbackUrl(cwd, name, localized.args, exec.signal)
  const liveMode = ctx.get('sandboxPolicy')?.resolve({ session: agent.session }).mode
  if (liveMode !== mode || policyOf(approval, agent.session) !== policy) {
    throw new Error(`${name}: session permissions changed while awaiting approval`)
  }
  let value: unknown
  try { value = await source.execute(localized.args, exec) } catch (error) {
    exec.signal.throwIfAborted()
    const detail = failureDetail(error)
    // 宿主的视口与录制诊断已包含下一步建议，触发过输入的录制不可盲目重试。
    if ((name === 'browser_viewport' || name === 'browser_record') && detail !== '') {
      throw new Error(`${name}: ${detail}`)
    }
    const isSpaceError = detail.includes('another task space is not available')
    const advice = isSpaceError
      ? 'omit the space argument to use this session’s pages; do not retry another session’s space'
      : 'inspect the current page before retrying'
    throw new Error(`${name}: browser operation failed${detail === '' ? '' : `: ${detail}`}; ${advice}`)
  }
  bounded(value, name)
  if (name === 'browser_screenshot') {
    const shot = await persistScreenshot(ctx, value, localized.expected, exec.signal)
    if (shot !== null) imageForPath.set(shot.path, shot.image)
  }
  return value
}

/**
 * 视口工具：把「按目标尺寸看布局」做成模型能直接发现的一次调用。
 *
 * 上游没有同名工具，所以参数与说明由本包定义；实际执行交给宿主
 * （`ctx.egoBrowser.emulateViewport`），由宿主校验值域并在页面自己的会话里
 * 设置或清除 CDP 设备度量，再读回实测视口。
 * @param ctx 拥有会话浏览器宿主的上下文。
 * @returns 注册用的工具定义。
 */
function viewportTool(ctx: Context): ToolDefinition {
  return defineTool({
    name: 'browser_viewport',
    description: VIEWPORT_DESCRIPTION,
    parameters: {
      width: { type: 'integer', description: 'CSS viewport width in pixels; 200–3840. Required unless reset is true.' },
      height: { type: 'integer', description: 'CSS viewport height in pixels; 200–2160. Required unless reset is true.' },
      mobile: {
        type: 'boolean',
        description: 'Emulate mobile device metrics (touch and mobile viewport behaviour). Defaults to false.',
      },
      deviceScaleFactor: {
        type: 'number',
        description: 'Device pixel ratio from 0.5 to 3; defaults to 1 and only changes rendering density.',
      },
      reset: {
        type: 'boolean',
        description: 'Clear an earlier override and return to the browser window size. Cannot be combined with width or height.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          width: { type: 'integer' },
          height: { type: 'integer' },
          devicePixelRatio: { type: 'number' },
          reason: { type: 'string' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    execute: async (args, exec) => {
      const agent = exec.agent
      if (agent === undefined) throw new Error('browser_viewport: calling agent is required')
      return ctx.egoBrowser.emulateViewport({ sessionId: agent.session.id, input: { ...args } })
    },
  })
}

/**
 * 录制只提交最终拼图。规范值持有附件引用，原生调用和 Code Mode 均可从它重建同一图片块。
 * @param ctx 提供会话浏览器与持久附件的上下文。
 * @returns 交由浏览器公共审批流程执行的工具定义。
 */
function recordingTool(ctx: Context): ToolDefinition {
  return defineTool({
    name: 'browser_record',
    description: 'Observe motion in one browser viewport over time. Use for animations, transitions and scrolling. '
      + 'Returns one image with numbered, timestamped frames in reading order and the actual sample times in ms. '
      + 'By default only observes. An optional trigger performs one real action just after frame 1. '
      + 'Use browser_screenshot for still detail. No video, audio or workspace files are created.',
    parameters: {
      durationMs: { type: 'integer', default: 2000, description: 'Target span from first to last frame, 200–10000 ms.' },
      frames: { type: 'integer', default: 6, description: 'Number of frames including both endpoints, 2–12.' },
      tab: { type: 'string', description: 'Optional targetId from browser_tabs in this session. Defaults to the active tab.' },
      trigger: {
        description: 'Optional action after the first frame. Use only for an intended interaction. Check the page before repeating a failed action.',
        oneOf: [
          { type: 'object', additionalProperties: false, properties: {
            action: { type: 'string', enum: ['hover', 'click'], required: true },
            selector: { type: 'string', required: true, description: 'Visible target from the current page, CSS selector or snapshot ref.' },
          } },
          { type: 'object', additionalProperties: false, properties: {
            action: { type: 'string', const: 'scroll', required: true },
            deltaY: { type: 'integer', required: true, description: 'Vertical wheel delta in pixels, positive down, nonzero, ±10000.' },
          } },
        ],
      },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false, properties: {
          ok: { type: 'boolean', const: true, required: true },
          columns: { type: 'integer', required: true },
          rows: { type: 'integer', required: true },
          timestampsMs: { type: 'array', items: { type: 'integer' }, required: true },
          image: { type: 'object', required: true, additionalProperties: false, properties: {
            attachmentId: { type: 'string', required: true },
            mediaType: { type: 'string', enum: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'], required: true },
            bytes: { type: 'integer', required: true },
            width: { type: 'integer', required: true },
            height: { type: 'integer', required: true },
            name: { type: 'string' },
          } },
        },
      },
      render: (_args, { image, ...timing }) => [
        { type: 'text', text: JSON.stringify({ ...timing, order: 'left to right, then top to bottom' }) },
        { type: 'image', attachment: { ...image, attachmentId: AttachmentId(image.attachmentId) } },
      ],
    },
    timeoutMs: 120_000,
    async execute(args, exec) {
      if (!exec.agent) throw new Error('calling agent is required')
      const { data, ...timing } = await ctx.egoBrowser.recordViewport({
        sessionId: exec.agent.session.id, input: args, signal: exec.signal,
      })
      exec.signal.throwIfAborted()
      const image = await ctx.attachments.saveImage({ data, mediaType: 'image/jpeg', name: 'browser-recording.jpg' })
      return { ok: true, ...timing, image }
    },
  })
}

/**
 * 注册宿主实际允许的工具；服务只提供定义，不在宿主注册模型工具。
 * @param ctx 拥有工具、宿主、审批与持久附件服务的 Cordis 上下文。
 * @returns 无返回值；注册项随插件卸载撤销。
 */
export function apply(ctx: Context): void {
  const imageForPath = new Map<string, ContentBlock>()
  for (const source of ctx.egoBrowser.toolDefinitions()) {
    const visibleName = modelName(source.name)
    const parameterSchema = browserParameters(visibleName, source.parameters)
    ctx.tools.register({
      ...source,
      name: visibleName,
      searchGroup: 'browser',
      description: browserDescription(visibleName, source.description),
      parameters: parameterSchema,
      output: {
        ...source.output,
        render(args, value): ContentBlock[] {
          const file = visibleName === 'browser_screenshot' && value !== null && typeof value === 'object'
            ? (value as { path?: unknown }).path : undefined
          const image = typeof file === 'string' ? imageForPath.get(file) : undefined
          if (typeof file === 'string') imageForPath.delete(file)
          const blocks = source.output.render(args, value)
          if (image && typeof file === 'string') {
            return [...blocks, image]
          }
          return blocks
        },
      },
      execute: (args, exec) => run(ctx, source, visibleName, args, exec, imageForPath),
    })
  }
  // 自定义工具与上游工具共用审批、工作区边界、结果上限与失败说明。
  for (const tool of [viewportTool(ctx), recordingTool(ctx)]) {
    ctx.tools.register({
      ...tool,
      searchGroup: 'browser',
      execute: (args, exec) => run(ctx, tool, tool.name, args, exec, imageForPath),
    })
  }
}
