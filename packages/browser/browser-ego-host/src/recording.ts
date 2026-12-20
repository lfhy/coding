/** 在同一页按时间取样，合成带时间标记的单张视口拼图。 @module coding-browser-ego-host/recording */

import sharp, { type OverlayOptions } from 'sharp'
import { validId } from './session-space.ts'

type Trigger =
  | { action: 'hover' | 'click'; selector: string }
  | { action: 'scroll'; deltaY: number }

type RecordingRequest = {
  durationMs: number
  frames: number
  tab?: string
  trigger?: Trigger
}

/** 只在 Host 和消费方之间传递成图，原始帧不进入工具结果。 */
export interface ViewportRecording {
  readonly data: Buffer
  readonly columns: number
  readonly rows: number
  readonly timestampsMs: number[]
}

// 传输上限按整段 JPEG 的 base64 字符数计算，另为时间、目标与 CLI 输出留出空间。
const MAX_DATA_CHARS = 24 * 1024 * 1024
/** 单次录制进程的标准输出预算，包含控制信息。 */
export const RECORDING_OUTPUT_BYTES = MAX_DATA_CHARS + 8192
const MAX_FRAME_PIXELS = 80_000_000

function parseTrigger(value: unknown): Trigger {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('trigger must specify a hover, click or scroll action')
  }
  const { action, selector, deltaY } = value as Record<string, unknown>
  if (action === 'hover' || action === 'click') {
    if (Object.keys(value).length !== 2 || typeof selector !== 'string' || !selector.trim() || selector.length > 2048) {
      throw new Error('hover and click require only action and a non-empty selector of at most 2048 characters')
    }
    return { action, selector }
  }
  if (action === 'scroll') {
    if (Object.keys(value).length !== 2 || typeof deltaY !== 'number' || !Number.isInteger(deltaY)
      || deltaY === 0 || Math.abs(deltaY) > 10000) {
      throw new Error('scroll requires only action and a non-zero integer deltaY between -10000 and 10000')
    }
    return { action, deltaY }
  }
  throw new Error('trigger.action must be hover, click or scroll')
}

/**
 * 审批说明与宿主执行共用同一组采样限制和缺省值。
 * @param input 模型给出的原始参数。
 * @returns 可在同一标签页执行一次的录制请求。
 * @throws Error 不支持的参数、越界值或不完整的触发动作。
 */
export function recordingRequest(input: unknown): RecordingRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('expected a recording options object')
  if (Object.keys(input).some(key => !['durationMs', 'frames', 'tab', 'trigger'].includes(key))) {
    throw new Error('only durationMs, frames, tab and trigger are supported')
  }
  const { durationMs = 2000, frames = 6, tab, trigger } = input as Record<string, unknown>
  if (typeof durationMs !== 'number' || !Number.isInteger(durationMs) || durationMs < 200 || durationMs > 10000) {
    throw new Error('durationMs must be an integer between 200 and 10000')
  }
  if (typeof frames !== 'number' || !Number.isInteger(frames) || frames < 2 || frames > 12) {
    throw new Error('frames must be an integer between 2 and 12')
  }
  if (tab !== undefined && !validId(tab)) throw new Error('tab must be a targetId from browser_tabs')
  return { durationMs, frames, ...tab === undefined ? {} : { tab },
    ...trigger === undefined ? {} : { trigger: parseTrigger(trigger) } }
}

/**
 * 按初始活动页选择目标。切换任务空间会改变前台页，必须先取本会话的标签列表。
 * 只观察时显式绑定 CDP 会话，避免激活其他标签。带动作时复用运行时的定位与输入，
 * 采样前后都确认原目标还在。每帧以首帧为基准调度，避免累计截图和编码耗时。
 * @param space 已核验的会话空间名。
 * @param request 已收敛的采样参数。
 * @returns 交给 ego-lite 单次执行的固定脚本。
 */
export function recordingScript(space: string, request: RecordingRequest): string {
  return `
const space = ${JSON.stringify(space)}
const { durationMs, frames, tab, trigger } = ${JSON.stringify(request)}
async function record() {
  const { tabs } = await ego.listTabsForSpace(space)
  const target = tab ? tabs.find(t => t.targetId === tab) : tabs.find(t => t.active) ?? tabs[0]
  if (!target) return { ok: false, error: 'tab' }
  const targetId = target.targetId
  let sessionId
  if (trigger) {
    await taskSpaces.switch(space)
    await browser.switchTab(targetId)
    await cdp('Page.enable')
  } else {
    const attached = await cdp('Target.attachToTarget', { targetId, flatten: true })
    sessionId = attached.sessionId
    if (!sessionId) return { ok: false, error: 'tab' }
  }
  const samples = []
  let total = 0
  const start = performance.now()
  for (let i = 0; i < frames; i++) {
    const wait = start + durationMs * i / (frames - 1) - performance.now()
    if (wait > 0) await page.waitForTimeout(Math.ceil(wait))
    const at = i === 0 ? 0 : Math.round(performance.now() - start)
    const { data } = await cdp('Page.captureScreenshot', {
      format: 'jpeg', quality: 90, captureBeyondViewport: false
    }, sessionId)
    total += data.length
    if (total > ${MAX_DATA_CHARS}) return { ok: false, error: 'size' }
    samples.push({ at, data })
    if (i === 0 && trigger) {
      if ((await browser.currentTab()).targetId !== targetId) return { ok: false, error: 'tab' }
      try {
        if (trigger.action === 'scroll') await page.mouse.wheel(0, trigger.deltaY)
        else if (trigger.action === 'hover') await page.locator(trigger.selector).hover()
        else await page.locator(trigger.selector).click()
      } catch { return { ok: false, error: 'trigger' } }
    }
  }
  if (!(await ego.listTabsForSpace(space)).tabs.some(t => t.targetId === targetId)) return { ok: false, error: 'tab' }
  return { ok: true, targetId, samples }
}
console.log('@@DSH_RESULT@@' + JSON.stringify(await record()))
`
}

interface Sample { at: number; data: Buffer }

/** 只解析当前会话本次请求的完整帧序列，不透传 CLI 文本、路径或半成品。 */
function readSamples(value: unknown, request: RecordingRequest, targets: ReadonlySet<string>): Sample[] {
  if (!value || typeof value !== 'object') throw new Error('recording failed; check that the page is still open')
  const { ok, targetId, samples, error } = value as Record<string, unknown>
  if (ok !== true) {
    if (error === 'size') throw new Error('recording is too large; use fewer frames or a smaller viewport')
    if (error === 'trigger') throw new Error('the action could not be confirmed; check the page before repeating it')
    throw new Error('no matching page is open in this session; check browser_tabs')
  }
  if (!validId(targetId) || !targets.has(targetId) || (request.tab !== undefined && targetId !== request.tab)) {
    throw new Error('the recorded page is no longer available in this session')
  }
  if (!Array.isArray(samples) || samples.length !== request.frames) throw new Error('incomplete recording')
  const frames: Sample[] = []
  let total = 0
  let previous = -1
  for (const sample of samples as unknown[]) {
    if (!sample || typeof sample !== 'object') throw new Error('invalid recording frame')
    const { at, data } = sample as Record<string, unknown>
    if (typeof at !== 'number' || !Number.isSafeInteger(at) || at <= previous || (previous === -1 && at !== 0)
      || typeof data !== 'string' || !data.startsWith('/9j/')) {
      throw new Error('invalid recording frame or timestamp')
    }
    total += data.length
    if (total > MAX_DATA_CHARS) throw new Error('recording exceeds the frame data limit')
    const bytes = Buffer.from(data, 'base64')
    if (bytes.toString('base64') !== data) throw new Error('invalid recording frame encoding')
    frames.push({ at, data: bytes })
    previous = at
  }
  return frames
}

const SIDE = 1920
const GAP = 8
const CAPTION = 40
const MIN_CELL_WIDTH = 188
const BACKGROUND = '#17191e'

/** 尝试每种列数，选择在方形画布内保留最多画面细节的排法。 */
function layout(width: number, height: number, count: number) {
  let best = { columns: 1, rows: count, scale: 0 }
  for (let columns = 1; columns <= count; columns++) {
    if (columns * (MIN_CELL_WIDTH + GAP) + GAP > SIDE) break
    const rows = Math.ceil(count / columns)
    const scale = Math.min(
      (SIDE - (columns + 1) * GAP) / (columns * width),
      (SIDE - (rows + 1) * GAP - rows * CAPTION) / (rows * height),
    )
    if (scale > best.scale) best = { columns, rows, scale }
  }
  return { columns: best.columns, rows: best.rows,
    width: Math.max(MIN_CELL_WIDTH, Math.floor(width * Math.min(1, best.scale))),
    height: Math.max(1, Math.floor(height * Math.min(1, best.scale))) }
}

/**
 * 标签独占画面上方一行，避免遮挡控件。逐张缩放限制同时解码的原始位图数量。
 * @param value 运行时的跨进程结果。
 * @param request 本次录制请求。
 * @param targets 录制完成时仍属于本会话的目标集合。
 * @param signal 调用取消信号。
 * @returns 可作为单个 JPEG 附件准入的拼图与实测时间。
 */
export async function recordingSheet(value: unknown, request: RecordingRequest, targets: ReadonlySet<string>,
  signal: AbortSignal): Promise<ViewportRecording> {
  const samples = readSamples(value, request, targets)
  const decode = (data: Buffer) => sharp(data, { limitInputPixels: MAX_FRAME_PIXELS, failOn: 'error' })
  const firstSample = samples[0]
  if (firstSample === undefined) throw new Error('incomplete recording')
  const first = await decode(firstSample.data).metadata()
  const cell = layout(first.width, first.height, samples.length)
  const width = (cell.width + GAP) * cell.columns + GAP
  const height = (cell.height + CAPTION + GAP) * cell.rows + GAP
  const overlays: OverlayOptions[] = []
  for (const [index, sample] of samples.entries()) {
    signal.throwIfAborted()
    const left = GAP + (index % cell.columns) * (cell.width + GAP)
    const top = GAP + Math.floor(index / cell.columns) * (cell.height + CAPTION + GAP)
    const caption = `<svg xmlns="http://www.w3.org/2000/svg" width="${cell.width}" height="${CAPTION}">
      <text x="8" y="28" font-family="sans-serif" font-size="22" font-weight="bold" fill="white">${index + 1}</text>
      <text x="54" y="28" font-family="sans-serif" font-size="22" fill="#d3dae6">+${sample.at} ms</text>
    </svg>`
    overlays.push({ input: Buffer.from(caption), left, top })
    const { data, info } = await decode(sample.data)
      .resize(cell.width, cell.height, { fit: 'contain', background: BACKGROUND })
      .raw().toBuffer({ resolveWithObject: true })
    overlays.push({ input: data, raw: info, left, top: top + CAPTION })
  }
  signal.throwIfAborted()
  const data = await sharp({ create: { width, height, channels: 3, background: BACKGROUND } })
    .composite(overlays).jpeg({ quality: 92, chromaSubsampling: '4:4:4' }).toBuffer()
  signal.throwIfAborted()
  return { data, columns: cell.columns, rows: cell.rows, timestampsMs: samples.map(sample => sample.at) }
}
