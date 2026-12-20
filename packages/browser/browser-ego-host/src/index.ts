/** ego-lite 浏览器 Host：按会话提供上游工具定义、视口模拟与动效采样。 @module coding-browser-ego-host */
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Service, type Context } from '@deepseek-ai/cordis'
import type { ToolDefinition, ToolRunContext } from 'coding-tools'
import type {} from 'coding-client-connection'
import type {} from 'coding-host-webserver'
import type {} from 'coding-session'
import type {} from 'coding-subprocess'
import type { SessionId } from 'coding-session/types'
import { markToolStart, revealsBrowserView } from './activity.ts'
import { parseScriptResult } from './scripts.ts'
import { sessionSpaceArgs, spaceNameForSession, targetIdsForSession, validId } from './session-space.ts'
import { installRoutes, trusted } from './routes.ts'
import { pointerScript, readPointerState, writePointerState } from './pointer.ts'
import { viewportRequest, viewportScript, type ViewportOutcome } from './viewport.ts'
import { recordingRequest, recordingScript, recordingSheet, RECORDING_OUTPUT_BYTES, type ViewportRecording } from './recording.ts'
import { apply as applyUpstream } from 'coding-browser-ego-host/upstream'

// 这些是 Host 内其它能力需要的稳定边界；不要让消费方依赖未随生产包分发的 `src/*`。
/** 设置页渠道登录使用的专用浏览器身份。 */
export { SETTINGS_BROWSER_SESSION } from './session-space.ts'
/** 校验 Host WebServer 请求的连接与回环来源。 */
export { trusted } from './routes.ts'
/** 供浏览器工具在审批前核对采样范围和触发动作。 */
export { recordingRequest } from './recording.ts'

/** 上游 apply 只按结构使用 Context，本地适配层集中在这里。 */
type UpstreamContext = {
  tools: { register(definition: unknown): void }
  subprocess: unknown
  get?(name: string): unknown
  effect?(fn: () => unknown, label?: string): unknown
  on?(event: string, fn: (...args: unknown[]) => unknown): () => void
  inject?(services: readonly string[], fn: (sctx: UpstreamContext) => void): void
  settings?: unknown
  /** 上游把「浏览器进程需要的环境」交回宿主，供宿主自己启动的进程复用。 */
  exportBrowserEnv?(resolve: () => NodeJS.ProcessEnv): void
}
type WebServerLike = {
  register(options: { path: string; handler?: (req: unknown, res: unknown) => unknown }): () => void
  [key: string]: unknown
}

const CLI = fileURLToPath(new URL('../runtime/ego-linux/bin/ego-browser.mjs', import.meta.url))
/** 这些端点由本项目实现会话过滤，上游同名路由不得重复注册。 */
const OWNED_PATHS = new Set([
  '/api/ego/spaces', '/api/ego/stream', '/api/ego/input', '/api/ego/status',
  '/api/ego/close', '/api/ego/history', '/api/ego/frame', '/api/ego/activity',
  '/api/ego/navigation', '/api/ego/pages', '/api/ego/hover', '/api/ego/pointer',
])

declare module '@deepseek-ai/cordis' {
  interface Context { egoBrowser: EgoBrowserHost }
}

/** 默认使用内置 Edge/Chrome 探测，用户仍可通过上游设置项覆盖。 */
function defaultChromePath(): string {
  if (process.env.EGO_LINUX_CHROME) return process.env.EGO_LINUX_CHROME
  if (process.platform !== 'darwin') return ''
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    join(homedir(), 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
  ]
  return candidates.find(existsSync) ?? ''
}

/** 服务只收集上游工具定义；模型工具由按 Agent 权限审批的消费方注册。 */
export default class EgoBrowserHost extends Service {
  static inject = ['sessions', 'subprocess']
  private readonly definitions: readonly ToolDefinition[]
  /** 上游按当前设置计算的环境（无窗口、光标标签、Chrome 路径等）。 */
  private browserEnv: (() => NodeJS.ProcessEnv) | undefined
  /** 人工新建页面按 Session 排队，空间锚页、页数与归属复核不得并发交错。 */
  private readonly pageCreates = new Map<SessionId, Promise<string | null>>()

  constructor(ctx: Context) {
    super(ctx, 'egoBrowser')
    const collected: ToolDefinition[] = []
    const proxy: UpstreamContext = {
      tools: { register: (definition: unknown) => { collected.push(this.observe(definition as ToolDefinition)) } },
      subprocess: ctx.subprocess,
      get: (name: string) => name === 'webServer'
        ? (ctx.get('webServer') === undefined ? undefined : guardedServer(ctx))
        : ctx.get(name) as unknown,
      effect: (fn, label) => ctx.effect(fn as never, label),
      on: (event, fn) => ctx.on(event as never, fn as never),
      inject: (services, fn) => { ctx.inject(services, fn as never) },
      settings: ctx.get('settings'),
      exportBrowserEnv: (resolve) => { this.browserEnv = resolve },
    }
    const config: Record<string, unknown> = {
      egoBin: CLI,
      chromePath: defaultChromePath(),
      sessionScopedSpaces: true,
      isolateSpaces: false,
      residentExecutor: true,
      keepBrowserRunning: true,
    }
    applyUpstream(proxy, config)
    this.definitions = Object.freeze(collected)
    installRoutes(ctx)
  }

  /**
   * 暴露上游完整工具集合给按 Agent 权限审批的消费方；本服务不碰 ctx.tools。
   * @returns 每次调用都复核调用会话的工具定义。
   */
  toolDefinitions(): readonly ToolDefinition[] { return this.definitions }

  /**
   * 是否给任务空间开独立的 cookie jar。
   *
   * 桌面壳把 Agent 页面放进自己的 `persist:` 分区（环境里带着 `EGO_LINUX_CDP_URL` 就
   * 是这种运行方式），用户要求登录一次之后跨会话、跨重启都保留，所以那里只做页面级
   * 隔离：各任务空间仍各自持有 target，但共用一个持久 Profile。Web 与 CLI 继续按
   * 任务空间开独立 context，避免不同会话之间的 Cookie 串扰。
   */
  private isolatedSpaces(): boolean {
    const endpoint = process.env.EGO_LINUX_CDP_URL
    return endpoint === undefined || endpoint.length === 0
  }

  /** 浏览器子进程的环境：桌面端不覆盖隔离开关，其它入口维持隔离。 */
  private spawnEnv(): NodeJS.ProcessEnv {
    return {
      ...(this.browserEnv?.() ?? process.env),
      ...this.isolatedSpaces() ? { EGO_ISOLATE_SPACES: '1' } : {},
    }
  }

  /**
   * 把 Agent 浏览器换成真实可见窗口（用户在面板里主动要求时使用）。
   *
   * 默认的无窗口模式无法完成登录扫码或人机验证，因此这一步由用户触发；
   * 运行时的 `--open` 会把无窗口实例换成同 profile 的有窗口实例，标签页随
   * profile 恢复。命令成功只表示请求被接受，具体页面仍以面板轮询为准。
   * @returns 浏览器进程正常退出（退出码 0）时为 true。
   */
  async raiseWindow(): Promise<boolean> {
    // 复用上游为工具进程算好的环境：少了它，这里的 `--open` 会退回运行时默认值，
    // 页面上重新出现厂商光标标签，启动意图也会被记成“有窗口”。
    const env: NodeJS.ProcessEnv = { ...(this.browserEnv?.() ?? process.env) }
    if (env.EGO_LINUX_CHROME === undefined) {
      const chrome = defaultChromePath()
      if (chrome !== '') env.EGO_LINUX_CHROME = chrome
    }
    try {
      const handle = this.ctx.subprocess.spawn({
        argv: [process.execPath, CLI, '--open'],
        cwd: process.cwd(),
        env,
        stdio: {
          stdin: { data: '' },
          stdout: { maxBytes: 4096 },
          stderr: { maxBytes: 4096 },
        },
        graceMs: 30_000,
      })
      const outcome = await handle.done
      return outcome.exitCode === 0
    } catch {
      return false
    }
  }

  /**
   * 仅为空会话创建自己的任务空间页面；CLI 在该空间创建或使用空白锚页，不选全局标签。
   * 空间自带的空白锚页就是本会话的首张页面：直接导航它，与 `pages` 入口和模型侧
   * `ego_navigate` 的复用规则一致，不在标签栏里留下一张多余的「新标签页」。
   * 状态文件里可能留着上一个浏览器进程的 target，调用方已确认会话此刻没有活页面时
   * 用 `pagesGone` 跳过这条限制，否则一次重启就会让该会话再也打不开页面。
   * @param sessionId - 已在 sessions 服务中确认存在的会话。
   * @param url - Host 已验证的绝对导航地址。
   * @param options.pagesGone - 调用方已确认该会话没有活页面，旧 id 不阻止重新开页。
   * @param options.reuse - 空间里已有页面时导航第一张而不是再开一张。
   * @returns 页面归属写入会话空间并确认仍存在时为 true。
   */
  async createSessionPage(sessionId: SessionId, url: string,
    options: { readonly pagesGone?: boolean; readonly reuse?: boolean } = {}): Promise<boolean> {
    const space = spaceNameForSession(sessionId)
    if (options.pagesGone !== true && (await targetIdsForSession(sessionId)).size !== 0) return false
    // 复用时把本空间已有的第一张页面导航到新地址：向导第二次打开同一身份时
    // 空间里已经有控制台页面，再开一张会让用户面对两个同样的登录页。
    const script = `await taskSpaces.useOrCreate(${JSON.stringify(space)})\n` +
      'const __tabs = await browser.listTabs()\n' +
      // 新建空间的锚页在首次导航前目标 URL 为空串，按空白页一并复用。
      'const __anchor = __tabs.find(t => t.url === "" || t.url === "about:blank")\n' +
      'let createdTab\n' +
      `if (__anchor) { await browser.switchTab(__anchor.targetId); await page.goto(${JSON.stringify(url)}); createdTab = __anchor }\n` +
      `else if (${options.reuse === true ? '__tabs[0]' : 'false'}) { await browser.switchTab(__tabs[0].targetId); await page.goto(${JSON.stringify(url)}); createdTab = __tabs[0] }\n` +
      `else createdTab = await ego.createTab(${JSON.stringify(url)})\n` +
      'console.log(\'@@DSH_RESULT@@\' + JSON.stringify({ ok: true, targetId: createdTab.targetId }))\n'
    const env = this.spawnEnv()
    try {
      const handle = this.ctx.subprocess.spawn({
        argv: [process.execPath, CLI, 'nodejs'], cwd: process.cwd(), env,
        stdio: { stdin: { data: script }, stdout: { maxBytes: 4096 }, stderr: { maxBytes: 4096 } },
        graceMs: 30_000,
      })
      const outcome = await handle.done
      if (outcome.exitCode !== 0) return false
      const output = handle.collected.stdout?.readFrom(0).text ?? ''
      const result: unknown = parseScriptResult(output)
      if (!result || typeof result !== 'object' || !('ok' in result) || result.ok !== true
        || !('targetId' in result) || typeof result.targetId !== 'string') return false
      return (await targetIdsForSession(sessionId)).has(result.targetId)
    } catch { return false }
  }

  /**
   * 在会话自己的 Agent 浏览器空间里打开一页本地 HTML 并截图。
   *
   * 页面进的是该会话的正常空间，因此右侧「Agent 浏览器」标签会像别的页面一样显示它；
   * 截图与页面共用同一个标签，不额外开一套渲染通道。同路径再次捕获时导航到
   * 唯一 URL，等待新文档完成加载后才截图；截图期间临时隐藏浏览器自身的光标标记，
   * 随后恢复页面。调用方负责先写好本地文件。
   * @param options - 会话、本地页面路径、视口尺寸与输出路径。
   * @returns 截图写入成功时为 true。
   */
  async captureSessionPage(options: {
    /** 会话身份；页面进入它的浏览器空间。 */
    readonly sessionId: SessionId
    /** 本地 HTML 的绝对路径。 */
    readonly htmlPath: string
    /** 视口宽度（CSS 像素），与 HTML 的画布宽度一致。 */
    readonly width: number
    /** 视口高度（CSS 像素）。 */
    readonly height: number
    /** 要写入的 PNG 绝对路径。 */
    readonly outPath: string
    /** 等待整页稳定的毫秒数；缺省 300。 */
    readonly settleMs?: number
  }): Promise<boolean> {
    if (!this.ctx.sessions.get(options.sessionId)) return false
    const sourceUrl = pathToFileURL(options.htmlPath).href
    const nonce = randomUUID()
    const captureUrl = new URL(sourceUrl)
    captureUrl.searchParams.set('__dsh_capture', nonce)
    const space = spaceNameForSession(options.sessionId)
    const script = `await taskSpaces.useOrCreate(${JSON.stringify(space)})\n`
      + 'const existingTabs = await browser.listTabs()\n'
      + `const sourceUrl = new URL(${JSON.stringify(sourceUrl)})\n`
      + `const captureUrl = ${JSON.stringify(captureUrl.href)}\n`
      + 'const match = existingTabs.find(t => {\n'
      + '  try { const candidate = new URL(t.url); return candidate.protocol === "file:"\n'
      + '    && candidate.host === sourceUrl.host && candidate.pathname === sourceUrl.pathname }\n'
      + '  catch { return false }\n'
      + '})\n'
      + "const tab = match ?? (await ego.createTab('about:blank'))\n"
      + 'await browser.switchTab(tab.targetId)\n'
      + "await page.goto(captureUrl, { waitUntil: 'commit' })\n"
      + "if (!(await page.waitForURL(target => target.href === captureUrl, { waitUntil: 'load', timeout: 20000 })))\n"
      + "  throw new Error('capture page did not load')\n"
      + `await cdp('Emulation.setDeviceMetricsOverride', { width: ${options.width}, height: ${options.height}, `
      + 'deviceScaleFactor: 1, mobile: false })\n'
      + `await page.waitForTimeout(${options.settleMs ?? 300})\n`
      + `const cursorStyleId = ${JSON.stringify(`dsh-capture-cursor-${nonce}`)}\n`
      + 'await page.evaluate(id => {\n'
      + "  const style = document.createElement('style')\n"
      + '  style.id = id\n'
      + "  style.textContent = '#ego-agent-cursor-overlay { visibility: hidden !important }'\n"
      + '  document.head.appendChild(style)\n'
      + '}, cursorStyleId)\n'
      + 'try {\n'
      + `  await page.screenshot({ path: ${JSON.stringify(options.outPath)} })\n`
      + '} finally {\n'
      + '  await page.evaluate(id => { document.getElementById(id)?.remove() }, cursorStyleId)\n'
      + '}\n'
      + "console.log('@@DSH_RESULT@@' + JSON.stringify({ ok: true, targetId: tab.targetId }))\n"
    const env = this.spawnEnv()
    try {
      const handle = this.ctx.subprocess.spawn({
        argv: [process.execPath, CLI, 'nodejs'], cwd: process.cwd(), env,
        stdio: { stdin: { data: script }, stdout: { maxBytes: 8192 }, stderr: { maxBytes: 8192 } },
        graceMs: 60_000,
      })
      const outcome = await handle.done
      if (outcome.exitCode !== 0) return false
      const result: unknown = parseScriptResult(handle.collected.stdout?.readFrom(0).text ?? '')
      return Boolean(result && typeof result === 'object' && 'ok' in result && result.ok === true)
    } catch {
      return false
    }
  }

  /**
   * 从本会话的同一标签页取样并拼成一张带相对时间的 JPEG。可在首帧后执行一次
   * 显式指定的输入，失败时动作可能已经生效，不自动重试。
   * @param options 调用会话、采样参数与负责终止采集进程的取消信号。
   * @returns 按行排列的视口拼图与每帧的采样时刻，由调用方提交附件。
   * @throws Error 参数非法、页面不属于本会话、采集不完整或调用已取消。
   */
  async recordViewport(options: {
    readonly sessionId: SessionId
    readonly input: Record<string, unknown>
    readonly signal: AbortSignal
  }): Promise<ViewportRecording> {
    const { sessionId, input, signal } = options
    signal.throwIfAborted()
    const request = recordingRequest(input)
    const session = this.ctx.sessions.get(sessionId)
    if (!session) throw new Error('the session is no longer open')
    const targets = await targetIdsForSession(sessionId)
    if (!targets.size || (request.tab !== undefined && !targets.has(request.tab))) {
      throw new Error('no matching page is open in this session; check browser_tabs')
    }
    signal.throwIfAborted()
    markToolStart(sessionId, 'ego_record', revealsBrowserView('ego_record', input))
    const script = recordingScript(spaceNameForSession(sessionId), request)
    const value = await this.runScript(script, RECORDING_OUTPUT_BYTES, signal)
    signal.throwIfAborted()
    const live = await targetIdsForSession(sessionId)
    if (this.ctx.sessions.get(sessionId) !== session) throw new Error('the session is no longer open')
    return recordingSheet(value, request, live, signal)
  }

  /**
   * 为当前活动页设置或清除设备模拟视口。
   *
   * 模型要在别的宽度或移动端语义下判断响应式布局时使用：覆盖由 CDP 挂在该页上，
   * 本组装的常驻执行器让它跨工具调用保持，直到再次调用并 `reset` 或页面关闭。
   * 结果里的宽高是页面自身读回的实测值，不是请求值的回显。
   * 同时记一次可见活动，让工作台为会话展开浏览器面板——布局变化是用户能看到的。
   * @param options - 调用会话与模型给出的原始视口参数。
   * @returns 实测视口，或可操作的失败原因（会话已结束、没有页面、脚本失败）。
   * @throws Error - 参数缺失、越界或互相矛盾时抛出面向模型的说明。
   */
  async emulateViewport(options: {
    readonly sessionId: SessionId
    readonly input: Record<string, unknown>
  }): Promise<ViewportOutcome> {
    const request = viewportRequest(options.input)
    if (!this.ctx.sessions.get(options.sessionId)) return { ok: false, reason: 'the session is no longer open' }
    markToolStart(options.sessionId, 'ego_viewport', revealsBrowserView('ego_viewport', {}))
    const script = viewportScript(spaceNameForSession(options.sessionId), request)
    const value = await this.runScript(script, 4096)
    return this.viewportResult(value)
  }

  /** 共享模型工具与人工面板的实测视口校验；脚本内部错误不回显到界面。 */
  private viewportResult(value: unknown): ViewportOutcome {
    if (value === null || typeof value !== 'object') {
      return { ok: false, reason: 'the browser did not return a viewport measurement' }
    }
    const result = value as {
      ok?: unknown
      reason?: unknown
      width?: unknown
      height?: unknown
      devicePixelRatio?: unknown
    }
    if (result.ok !== true) {
      return { ok: false, reason: typeof result.reason === 'string' ? result.reason : 'the viewport could not be applied' }
    }
    if (typeof result.width !== 'number' || !Number.isSafeInteger(result.width)
      || typeof result.height !== 'number' || !Number.isSafeInteger(result.height)
      || typeof result.devicePixelRatio !== 'number' || !Number.isFinite(result.devicePixelRatio)) {
      return { ok: false, reason: 'the browser returned an incomplete viewport measurement' }
    }
    return { ok: true, width: result.width, height: result.height, devicePixelRatio: result.devicePixelRatio }
  }

  /**
   * 人工尺寸预览：只作用于已核验归属的页面，支持随后复位到面板原尺寸。
   * @param options - 会话、目标页面、目标尺寸与可选移动端语义。
   * @returns 页面实际生效的视口，失败时为 null。
   */
  async previewViewport(options: {
    readonly sessionId: SessionId
    readonly targetId: string
    readonly width: number
    readonly height: number
    readonly mobile?: boolean
  }): Promise<ViewportOutcome | null> {
    if (!this.ctx.sessions.get(options.sessionId) || !validId(options.targetId)
      || !(await targetIdsForSession(options.sessionId)).has(options.targetId)) return null
    const request = viewportRequest({ width: options.width, height: options.height, mobile: options.mobile })
    const script = viewportScript(spaceNameForSession(options.sessionId), request, options.targetId, !this.isolatedSpaces())
    const value = await this.runScript(script, 4096)
    const result = this.viewportResult(value)
    if (!result.ok || result.width !== options.width || result.height !== options.height
      || !this.ctx.sessions.get(options.sessionId) || !(await targetIdsForSession(options.sessionId)).has(options.targetId)) return null
    return result
  }

  /**
   * 退出人工预览时清除移动端与尺寸覆盖。桌面直接跟随原生内容区，Web 恢复采集视口。
   * @param options - 会话、目标页面与最新可用的面板尺寸。
   * @returns 清除后页面实测的视口，失败时为 null。
   */
  async restoreViewport(options: {
    readonly sessionId: SessionId
    readonly targetId: string
    readonly width: number
    readonly height: number
  }): Promise<ViewportOutcome | null> {
    if (!this.ctx.sessions.get(options.sessionId) || !validId(options.targetId)
      || !(await targetIdsForSession(options.sessionId)).has(options.targetId)) return null
    const request = viewportRequest({ reset: true })
    const value = await this.runScript(viewportScript(spaceNameForSession(options.sessionId), request, options.targetId), 4096)
    const result = this.viewportResult(value)
    if (!result.ok) return null
    // 桌面面板可能已在预览期间调整大小，重新设置旧尺寸会把布局永久固定住。
    if (!this.isolatedSpaces()) {
      return this.ctx.sessions.get(options.sessionId) && (await targetIdsForSession(options.sessionId)).has(options.targetId)
        ? result : null
    }
    return this.previewViewport({ ...options, mobile: false })
  }

  /**
   * 隐藏或显示页面上的 Agent 指针。
   *
   * 用户在工作台里嫌指针挡画面时使用。指针会在每次动作与每次导航后重画，重画它的
   * 进程（默认是常驻 `--serve`）与本进程无关，因此开关写成运行时状态文件而不是
   * 进程内标志或环境变量——后者只在子进程启动时读一次，对已经在跑的常驻进程无效。
   * 写完立刻让当前页重画一次，把界面上已经画出来的指针也收掉；没有页面可重画时
   * 状态已经生效，下一个打开的页面同样不会显示指针。重画失败则把状态回滚，
   * 免得开关显示的和页面实际行为不一致。
   * @param sessionId - 请求来自哪个会话；会话已关闭时不做任何事。
   * @param visible - 期望的可见性；false 表示隐藏。
   * @returns 状态与当前页面都已按请求处理时为 true。
   */
  async setPointerVisible(sessionId: SessionId, visible: boolean): Promise<boolean> {
    if (!this.ctx.sessions.get(sessionId)) return false
    const previous = await readPointerState()
    try { await writePointerState(visible) } catch { return false }
    const value = await this.runScript(pointerScript(spaceNameForSession(sessionId), visible), 4096)
    if (!this.ctx.sessions.get(sessionId)) return false
    const result = value !== null && typeof value === 'object'
      ? value as { ok?: unknown; reason?: unknown } : undefined
    if (result?.ok === true || result?.reason === 'no page is open') return true
    try { await writePointerState(previous) } catch { /* 回滚失败时仍按失败回报。 */ }
    return false
  }

  /**
   * 在指定身份的活动页里求值一段 Host 提供的表达式，并取回 JSON 结果。
   *
   * 只接受本进程拼装的表达式，不接受模型或客户端传来的 JS：设置页的渠道登录用它
   * 在已登录的控制台页面里读取登录态、创建 key 与拉取目录，表达式内容由 Host 常量
   * 与已校验的字段拼成。
   * @param sessionId - 页面所属身份；可以是会话，也可以是设置页专用身份。
   * @param expression - 在页面上下文求值的表达式字符串。
   * @param maxBytes - stdout/stderr 各自的字节上限。
   * @returns 页面返回的可序列化值；没有页面、进程失败或结果不可解析时为 undefined。
   */
  async evaluateSessionPage(sessionId: SessionId, expression: string, maxBytes: number = 65_536): Promise<unknown> {
    const space = spaceNameForSession(sessionId)
    const script = `await taskSpaces.useOrCreate(${JSON.stringify(space)})\n`
      + 'const __tabs = await browser.listTabs()\n'
      + 'const __active = __tabs.find(t => t.active) || __tabs[0]\n'
      + 'if (!__active) {\n'
      + "  console.log('@@DSH_RESULT@@' + JSON.stringify({ ok: false, reason: 'no page is open' }))\n"
      + '} else {\n'
      + '  await browser.switchTab(__active.targetId)\n'
      + `  const __value = await page.evaluate(${JSON.stringify(expression)})\n`
      + "  console.log('@@DSH_RESULT@@' + JSON.stringify({ ok: true, value: __value ?? null }))\n"
      + '}\n'
    const value = await this.runScript(script, maxBytes)
    if (value === null || typeof value !== 'object') return undefined
    const result = value as { ok?: unknown; value?: unknown }
    return result.ok === true ? result.value : undefined
  }

  /**
   * 读取指定身份活动页所在浏览器上下文的 cookie。
   *
   * 登录渠道需要把控制台留在 HttpOnly cookie 里的续期凭据带到后台续期，页面内的
   * `document.cookie` 读不到它，只有 CDP 能取到。读取范围由调用方给出的地址限定，
   * 不会把整个 Profile 的 cookie 带出来。
   * @param sessionId - 页面所属身份；可以是会话，也可以是设置页专用身份。
   * @param urls - 只读取这些地址下的 cookie；必须是非空的无凭据 HTTP(S) 地址。
   * @returns 属于这些地址的 cookie 列表；没有页面、进程失败或结果不可解析时为 undefined。
   */
  async readSessionCookies(
    sessionId: SessionId,
    urls: readonly string[],
  ): Promise<readonly { name: string; value: string; domain: string; path: string }[] | undefined> {
    if (urls.length === 0) return undefined
    const space = spaceNameForSession(sessionId)
    // Network.getAllCookies 读的是该页面所在 context 的全部 cookie，由 Host 按地址过滤；
    // Storage.getCookies 在桌面壳承载页面的环境里恒返回空，读不到 HttpOnly 的续期凭据。
    const script = `await taskSpaces.useOrCreate(${JSON.stringify(space)})\n`
      + 'const __tabs = await browser.listTabs()\n'
      + 'const __active = __tabs.find(t => t.active) || __tabs[0]\n'
      + 'if (!__active) {\n'
      + "  console.log('@@DSH_RESULT@@' + JSON.stringify({ ok: false, reason: 'no page is open' }))\n"
      + '} else {\n'
      + '  await browser.switchTab(__active.targetId)\n'
      + "  const __cookies = await cdp('Network.getAllCookies', {})\n"
      + `  const __urls = ${JSON.stringify(urls)}.map((raw) => new URL(raw))\n`
      + '  const __mine = (__cookies.cookies ?? []).filter((cookie) => {\n'
      + "    const domain = cookie.domain.replace(/^\\./, '')\n"
      + "    const hostOk = __urls.some((url) => url.hostname === domain || url.hostname.endsWith('.' + domain))\n"
      + '    if (!hostOk) return false\n'
      + '    // 路径匹配是 cookie 作用域的语义：请求路径要么正好等于 cookie 路径，要么在它之下。\n'
      + "    const prefix = cookie.path.endsWith('/') ? cookie.path : cookie.path + '/'\n"
      + '    return __urls.some((url) => url.pathname === cookie.path || url.pathname.startsWith(prefix))\n'
      + '  })\n'
      + "  console.log('@@DSH_RESULT@@' + JSON.stringify({ ok: true, value: __mine }))\n"
      + '}\n'
    const value = await this.runScript(script, 65_536)
    if (value === null || typeof value !== 'object') return undefined
    const result = value as { ok?: unknown; value?: unknown }
    if (result.ok !== true || !Array.isArray(result.value)) return undefined
    return result.value.flatMap((entry: unknown) => {
      if (entry === null || typeof entry !== 'object') return []
      const cookie = entry as Record<string, unknown>
      if (typeof cookie.name !== 'string' || typeof cookie.value !== 'string'
        || typeof cookie.domain !== 'string' || typeof cookie.path !== 'string') return []
      return [{ name: cookie.name, value: cookie.value, domain: cookie.domain, path: cookie.path }]
    })
  }

  /**
   * 在会话空间执行一段由 Host 常量拼装的脚本，并解析它的结果标记。
   * @param script - 完整脚本，不接受模型提供的 JS。
   * @param maxBytes - stdout 的字节上限，stderr 至多保留 64 KiB。
   * @param signal - 可选的调用取消信号，取消时等待子进程退出。
   * @returns 脚本打印的 JSON；进程非零退出、被取消或没有结果时为 undefined。
   */
  private async runScript(script: string, maxBytes: number, signal?: AbortSignal): Promise<unknown> {
    const env = this.spawnEnv()
    try {
      const handle = this.ctx.subprocess.spawn({
        argv: [process.execPath, CLI, 'nodejs'], cwd: process.cwd(), env,
        stdio: { stdin: { data: script }, stdout: { maxBytes }, stderr: { maxBytes: Math.min(maxBytes, 65_536) } },
        graceMs: signal ? 1000 : 30_000, signal,
      })
      const outcome = await handle.done
      if (outcome.exitCode !== 0) return undefined
      return parseScriptResult(handle.collected.stdout?.readFrom(0).text ?? '')
    } catch { return undefined }
  }

  /**
   * 为人工工作台在指定会话空间新建一张空白页；同会话的请求串行执行，首张页面复用空间锚页。
   * @param sessionId - 页面所属的会话。
   * @returns 复核归属后的目标 id；会话不存在、页面已满或创建失败时为 null。
   */
  async createBlankPage(sessionId: SessionId): Promise<string | null> {
    const previous = this.pageCreates.get(sessionId) ?? Promise.resolve(null)
    const next = previous.then(() => this.createBlankPageNow(sessionId))
    this.pageCreates.set(sessionId, next)
    try { return await next }
    finally { if (this.pageCreates.get(sessionId) === next) this.pageCreates.delete(sessionId) }
  }

  private async createBlankPageNow(sessionId: SessionId): Promise<string | null> {
    if (!this.ctx.sessions.get(sessionId)) return null
    const space = spaceNameForSession(sessionId)
    const existing = await targetIdsForSession(sessionId)
    if (existing.size >= 30) return null
    const blankAnchor = existing.size === 0 ? 'existingTabs.find(t => t.url === "about:blank")?.targetId' : 'null'
    const script = `await taskSpaces.useOrCreate(${JSON.stringify(space)})\n` +
      'const existingTabs = await browser.listTabs()\n' +
      `const targetId = ${blankAnchor} ?? (await ego.createTab('about:blank')).targetId\n` +
      'console.log(\'@@DSH_RESULT@@\' + JSON.stringify({ ok: true, targetId }))\n'
    const env = this.spawnEnv()
    try {
      const handle = this.ctx.subprocess.spawn({
        argv: [process.execPath, CLI, 'nodejs'], cwd: process.cwd(), env,
        stdio: { stdin: { data: script }, stdout: { maxBytes: 4096 }, stderr: { maxBytes: 4096 } },
        graceMs: 30_000,
      })
      const outcome = await handle.done
      if (outcome.exitCode !== 0) return null
      const result: unknown = parseScriptResult(handle.collected.stdout?.readFrom(0).text ?? '')
      if (!result || typeof result !== 'object' || !('targetId' in result) || typeof result.targetId !== 'string'
        || !this.ctx.sessions.get(sessionId) || !(await targetIdsForSession(sessionId)).has(result.targetId)) return null
      return result.targetId
    } catch { return null }
  }

  /**
   * 浏览器重启后仅为该会话重开它原先打开的页面。
   *
   * 页面在会话自己的任务空间与隔离 context 中重建，网址来自运行时记录的受限列表；
   * 其它会话的页面不会被这一调用打开。同一个会话重复调用是幂等的。
   * @param sessionId - 已在 sessions 服务中确认存在的会话。
   * @returns 运行时确认恢复成功时为 true。
   */
  async restoreSessionPages(sessionId: SessionId): Promise<boolean> {
    if (!this.ctx.sessions.get(sessionId)) return false
    const space = spaceNameForSession(sessionId)
    const script = `const restored = await ego.restoreTaskSpace(${JSON.stringify(space)})\n` +
      'console.log(\'@@DSH_RESULT@@\' + JSON.stringify({ ok: restored }))\n'
    const env = this.spawnEnv()
    try {
      const handle = this.ctx.subprocess.spawn({
        argv: [process.execPath, CLI, 'nodejs'], cwd: process.cwd(), env,
        stdio: { stdin: { data: script }, stdout: { maxBytes: 4096 }, stderr: { maxBytes: 4096 } },
        graceMs: 30_000,
      })
      const outcome = await handle.done
      if (outcome.exitCode !== 0) return false
      const result: unknown = parseScriptResult(handle.collected.stdout?.readFrom(0).text ?? '')
      return Boolean(result && typeof result === 'object' && 'ok' in result && result.ok === true)
    } catch { return false }
  }

  /**
   * 在执行入口记录活动历史，失败仍交给上游工具自己报告。
   *
   * 所有调用都写入动作历史，但只有会改变用户所见画面的调用才广播展开事件：
   * 列标签、读页面、查状态与同步登录态不该从用户手里抢走侧栏。
   */
  private observe(definition: ToolDefinition): ToolDefinition {
    const execute = definition.execute.bind(definition)
    return {
      ...definition,
      execute: (args: unknown, exec: ToolRunContext) => {
        const session: { id?: unknown } | undefined = exec.agent?.session
        const id = session?.id
        if (typeof id !== 'string' || !this.ctx.sessions.get(id as SessionId)) {
          throw new Error('browser tool requires a live session')
        }
        const scoped = sessionSpaceArgs(args, id as SessionId, definition.name)
        markToolStart(id as SessionId, definition.name, revealsBrowserView(definition.name, scoped))
        return execute(scoped, exec)
      },
    }
  }
}

/** 上游 HTTP 路由也必须经过本项目的连接信任栅栏，且不得覆盖会话化端点。 */
function guardedServer(ctx: Context): WebServerLike {
  const server = ctx.webServer
  return new Proxy(server, {
    get(target, property) {
      if (property === 'register') {
        return (options: { path: string; handler?: (req: never, res: never) => unknown }) => {
          if (OWNED_PATHS.has(options.path)) return () => {}
          const allowed = (req: Parameters<Context['connection']['requestRejection']>[0]): boolean =>
            trusted(ctx, req as never, { writeHead: () => {}, end: () => {} } as never)
          return (target.register as (options: unknown) => () => void)({
            ...options,
            handler: (req: never, res: never) => {
              if (!allowed(req)) {
                const response = res as { statusCode: number; end: () => void }
                response.statusCode = 403
                response.end()
                return
              }
              return options.handler?.(req, res)
            },
          })
        }
      }
      const value: unknown = (target as unknown as Record<PropertyKey, unknown>)[property as PropertyKey]
      return typeof value === 'function'
        ? (value as (...args: unknown[]) => unknown).bind(target)
        : value
    },
  }) as unknown as WebServerLike
}
