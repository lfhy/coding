/** 会话级画面控制器；严格按面板显隐持有 SSE、请求与输入状态。 */
import { createSnapshotStore } from 'coding-client-runtime/client'
import { appendAction, type EgoAction } from './actions.ts'
import {
  parseActions, parseActivity, parseFrame, parseSpaces, parseStatus, parseVideoStatus,
  type EgoFrame, type EgoPage, type EgoStatus, type EgoVideo, validId,
} from './wire.ts'

/** 面板订阅的投影视图，不保存页面 DOM 或模型可见内容。 */
export interface BrowserEgoView {
  readonly phase: 'loading' | 'ready' | 'error'
  readonly pages: readonly EgoPage[]
  readonly selectedId: string | null
  readonly frame: EgoFrame | null
  readonly relayOff: boolean
  readonly pending: boolean
  readonly closing: string | null
  readonly status: EgoStatus | null
  readonly video: EgoVideo
  readonly actions: readonly EgoAction[]
}

/** 一次人工导航的结果；面板据此选择提示文案。 */
export type NavigateOutcome = 'ok' | 'gone' | 'unavailable' | 'failed'

/** 手动预览的实测页面尺寸；只包含可以展示给用户的数值。 */
export interface ViewportMeasurement {
  readonly width: number
  readonly height: number
  readonly devicePixelRatio: number
}

type Fetcher = (input: string, init?: RequestInit) => Promise<Response>

/**
 * 向 Host 请求一个属于当前会话的空白页。链接、新标签页与空白面板预览共用同一份响应校验。
 * @param sessionId 目标会话。
 * @param fetcher 同源请求载体。
 * @returns 已经登记在会话目录中的页面标识，创建失败或响应无效时抛出错误。
 */
export async function createBrowserPage(sessionId: string, fetcher: Fetcher = fetch): Promise<string> {
  const response = await fetcher('/api/ego/pages', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId }) })
  if (!response.ok) throw new Error('page creation failed')
  const value: unknown = await response.json()
  if (!value || typeof value !== 'object' || !('ok' in value) || value.ok !== true
    || !('targetId' in value) || !validId(value.targetId)) throw new Error('invalid page')
  return value.targetId
}

type StreamFactory = (url: string) => EventSource

interface StreamLease {
  readonly source: EventSource
  readonly signal: AbortSignal
  close(): void
}

/** 同一会话下每个地址只建立一条长连接，为普通导航和输入请求留出连接。 */
class SessionStreams {
  private readonly open = new Map<string, { source: EventSource; users: number }>()

  /** 每个订阅用自己的信号移除监听器，最后一个订阅释放时才真正断开。 */
  acquire(url: string, connect: StreamFactory): StreamLease {
    const held = this.open.get(url) ?? { source: connect(url), users: 0 }
    this.open.set(url, held)
    held.users++
    const controller = new AbortController()
    return {
      source: held.source, signal: controller.signal,
      close: () => {
        if (controller.signal.aborted) return
        controller.abort()
        if (--held.users === 0) {
          this.open.delete(url)
          held.source.close()
        }
      },
    }
  }
}

const INITIAL: BrowserEgoView = {
  phase: 'loading', pages: [], selectedId: null, frame: null, relayOff: false, pending: false,
  closing: null, status: null, video: { available: false, mime: null }, actions: [],
}

function streamUrl(sessionId: string, path: string): string {
  return `${path}?${new URLSearchParams({ sessionId }).toString()}`
}

/**
 * 面板所在显示器的设备像素比，取值收敛到 1–3 并保留两位小数。
 *
 * HiDPI 屏幕按 1 采集的画面会在面板里被放大而在文字上发虚；Host 用它作为采集页面的
 * `deviceScaleFactor`，因此这里必须读真实比例，读不到时退回 1（等同旧行为）。
 * @returns 上报给 Host 的像素比。
 */
function displayPixelRatio(): number {
  const value = Number((globalThis as { devicePixelRatio?: unknown }).devicePixelRatio)
  if (!Number.isFinite(value) || value < 1) return 1
  return Math.min(3, Math.round(value * 100) / 100)
}

/**
 * 一次显隐周期只持有一条会话过滤的画面流和一条活动流；卸载、切换或隐藏会丢弃全部旧帧。
 * @param sessionId - Host 已授权且 Client 正展示的会话身份。
 * @param fetcher - 同源请求载体。
 * @param connect - 会话画面事件载体。
 * @param connectActivity - 只报告工具动作的全局事件载体；失败时动作历史仍可经 HTTP 读取。
 */
export class BrowserEgoController {
  readonly view = createSnapshotStore<BrowserEgoView>(INITIAL)
  private shown = false
  private viewers = new Set<string>()
  private selectedViewId: string | null = null
  private epoch = 0
  private listVersion = 0
  private request: AbortController | null = null
  private frameRequest: AbortController | null = null
  private frameTimer: ReturnType<typeof setTimeout> | null = null
  private input: AbortController | null = null
  /** 同一页面的按键与鼠标事件必须依发出顺序到达 Host，不能用请求中状态丢弃后续按键。 */
  private inputQueue: Promise<void> = Promise.resolve()
  private inputVersion = 0
  /** 已上报的面板尺寸与像素比；导航或新采集尺寸变化时失效，不能把旧成功当成当前页面状态。 */
  private resizeSent: { targetId: string; width: number; height: number; pixelRatio: number } | null = null
  /** 每个目标页面的预览状态只由 Host 成功结果推进；失败不会留下假的高亮。 */
  private previews = new Map<string, ViewportMeasurement>()
  private originalViewports = new Map<string, { width: number; height: number; pixelRatio: number }>()
  private viewportQueue = new Map<string, Promise<void>>()
  private streams = new SessionStreams()
  private stream: StreamLease | null = null
  private activity: StreamLease | null = null
  private refreshTimer: ReturnType<typeof setTimeout> | null = null
  /** 桌面壳直接显示页面时不订阅帧流，也不打取帧请求；面板自己画画面时临时改回帧流。 */
  private native: boolean

  constructor(private readonly sessionId: string,
    private readonly fetcher: Fetcher = (input, init) => fetch(input, init),
    private readonly connect: StreamFactory = url => new EventSource(url),
    private readonly connectActivity: StreamFactory = url => new EventSource(url),
    /** 桌面壳直接显示页面时为 true：不再订阅帧流，也不打取帧请求。 */
    native = false) {
    if (!validId(sessionId)) throw new Error('invalid session id')
    this.native = native
  }

  /**
   * 第二栏或浮窗需要独立的可见目标、输入队列与取帧周期。手动预览仍跟随页面，换栏不丢失。
   * @returns 尚未订阅页面的同会话控制器。
   */
  fork(): BrowserEgoController {
    const peer = new BrowserEgoController(this.sessionId, this.fetcher, this.connect, this.connectActivity, this.native)
    peer.streams = this.streams
    peer.viewportQueue = this.viewportQueue
    peer.previews = this.previews
    peer.originalViewports = this.originalViewports
    return peer
  }

  /** 多个工作台页面共享一条会话流；切换时跟随当前可见页面，最后隐藏时释放。 */
  show(visible: boolean, viewId = 'default'): void {
    if (visible) {
      this.viewers.add(viewId)
      if (this.selectedViewId !== viewId) {
        this.selectedViewId = viewId
        if (validId(viewId)) this.select(viewId)
      }
    } else {
      this.viewers.delete(viewId)
      if (this.selectedViewId === viewId) {
        this.selectedViewId = this.viewers.values().next().value ?? null
        if (this.selectedViewId !== null && validId(this.selectedViewId)) this.select(this.selectedViewId)
      }
    }
    const showing = this.viewers.size > 0
    if (this.shown === showing) return
    this.shown = showing
    this.release()
    this.view.set(INITIAL)
    if (showing) this.subscribe()
  }

  /**
   * 桌面端原生视图压不住 DOM 浮层，浮层打开期间改由面板按帧流画画面。
   *
   * 切换在展示期间发生，因此只重开订阅并丢掉旧帧：页面目录、选中页与输入队列的
   * 身份都保持不变，用户不会因为浮窗弹出而换页或重发输入。
   * @param enabled - 是否需要由面板自己绘制画面。
   * @returns 无返回值。
   */
  drawFrames(enabled: boolean): void {
    const native = !enabled
    if (this.native === native) return
    this.native = native
    if (!this.shown) return
    this.release()
    const view = this.view.getSnapshot()
    // 原生视图不产出帧：切回时清掉旧画面，免得停在切换前的尺寸上。
    // 已切换显隐周期，旧导航的 finally 不能重置新状态。
    if (view.frame !== null || view.pending || view.closing !== null) {
      this.view.set({ ...view, frame: null, pending: false, closing: null })
    }
    this.subscribe()
  }

  /**
   * 释放控制器的所有订阅与输入。分栏退出时保留所属会话的页面尺寸。
   * @param preserveSizes 只回收分栏时由会话控制器保留共享尺寸。
   */
  dispose(preserveSizes = false): void {
    this.viewers.clear()
    this.selectedViewId = null
    this.show(false)
    if (preserveSizes) return
    this.previews.clear()
    this.originalViewports.clear()
  }

  /** 中断在途请求与订阅，并把 epoch 推到新的显隐周期；调用方决定随后是否重新订阅。 */
  private release(): void {
    this.epoch++
    this.listVersion++
    this.request?.abort()
    this.request = null
    this.cancelFrameRefresh()
    this.input?.abort()
    this.input = null
    this.inputVersion++
    this.inputQueue = Promise.resolve()
    this.closeStream()
    this.closeActivity()
    this.clearTimer()
    this.resizeSent = null
  }

  /** 订阅页面目录与活动流；只在视图处于展示状态时调用。 */
  private subscribe(): void {
    void this.refresh()
    this.openStream(this.epoch)
    this.openActivity(this.epoch)
  }

  /** 同时刷新页面目录、浏览器状态与最近动作；迟到响应不能覆盖更新的 SSE 列表。 */
  async refresh(): Promise<void> {
    if (!this.shown) return
    this.request?.abort()
    const request = new AbortController()
    this.request = request
    const epoch = this.epoch
    const listVersion = this.listVersion
    try {
      await Promise.all([this.loadPages(request, epoch, listVersion), this.loadOverview(request, epoch)])
    } finally {
      if (this.request === request) this.request = null
    }
  }

  private async loadPages(request: AbortController, epoch: number, listVersion: number): Promise<void> {
    try {
      const response = await this.fetcher(streamUrl(this.sessionId, '/api/ego/spaces'), {
        signal: request.signal, cache: 'no-store',
      })
      if (!response.ok) throw new Error('page list unavailable')
      const payload: unknown = await response.json()
      if (!this.current(epoch, request)) return
      if (typeof payload !== 'object' || payload === null || !('ok' in payload) || payload.ok !== true
        || !('spaces' in payload)) throw new Error('invalid page list')
      const pages = parseSpaces(payload.spaces)
      const relayOff = 'frameRelay' in payload && payload.frameRelay === false
      if (listVersion === this.listVersion) {
        this.acceptPages(pages, relayOff)
        if (!relayOff) this.refreshSelectedFrame()
      } else if (this.view.getSnapshot().selectedId !== null) this.refreshSelectedFrame()
      if (relayOff) this.closeStream()
    } catch {
      if (this.current(epoch, request) && listVersion === this.listVersion) {
        this.view.set({ ...this.view.getSnapshot(), phase: 'error' })
      }
    }
  }

  private async loadOverview(request: AbortController, epoch: number): Promise<void> {
    const [status, actions, video] = await Promise.all([
      this.statusOf(request).catch(() => null),
      this.historyOf(request).catch(() => null),
      this.videoOf(request).catch(() => null),
    ])
    if (!this.current(epoch, request)) return
    const view = this.view.getSnapshot()
    this.view.set({ ...view, status, actions: actions ?? view.actions,
      video: video ?? { available: false, mime: null } })
  }

  private async statusOf(request: AbortController): Promise<EgoStatus | null> {
    const response = await this.fetcher(streamUrl(this.sessionId, '/api/ego/status'), {
      signal: request.signal, cache: 'no-store',
    })
    return response.ok ? parseStatus(await response.json() as unknown) : null
  }

  /** 视频后端状态只决定画面形态；不可用时面板继续使用单帧画面。 */
  private async videoOf(request: AbortController): Promise<EgoVideo> {
    const response = await this.fetcher('/api/ego/video/status', {
      signal: request.signal, cache: 'no-store',
    })
    return response.ok ? parseVideoStatus(await response.json() as unknown) : { available: false, mime: null }
  }

  private async historyOf(request: AbortController): Promise<readonly EgoAction[] | null> {
    const response = await this.fetcher(streamUrl(this.sessionId, '/api/ego/history'), {
      signal: request.signal, cache: 'no-store',
    })
    return response.ok ? parseActions(await response.json() as unknown) : null
  }

  /**
   * 仅请求已列入本会话页面目录的目标；切换时旧的画面与输入立即失效。
   * @param targetId - 被选中的页面身份。
   */
  select(targetId: string): void {
    const view = this.view.getSnapshot()
    if (!this.shown || !validId(targetId) || view.selectedId === targetId
      || !view.pages.some(page => page.targetId === targetId)) return
    this.cancelFrameRefresh()
    this.input?.abort()
    this.inputVersion++
    this.inputQueue = Promise.resolve()
    this.view.set({ ...view, selectedId: targetId, frame: null })
    this.refreshSelectedFrame()
  }

  /** 仅导航本会话页面；空白目录时允许 Host 为本会话建立第一张页面。 */
  async navigate(targetId: string | undefined, action: 'navigate' | 'reload' | 'back' | 'forward',
    url?: string): Promise<NavigateOutcome> {
    const view = this.view.getSnapshot()
    const create = targetId === undefined && action === 'navigate' && view.pages.length === 0
    if (!this.shown || view.pending || !create && (!validId(targetId)
      || !view.pages.some(page => page.targetId === targetId))) return 'failed'
    this.input?.abort()
    this.inputVersion++
    this.inputQueue = Promise.resolve()
    const epoch = this.epoch
    this.cancelFrameRefresh()
    this.view.set({ ...view, frame: view.selectedId === targetId ? null : view.frame, pending: true })
    try {
      const response = await this.fetcher('/api/ego/navigation', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: this.sessionId, ...(targetId === undefined ? {} : { targetId }),
          action, ...(url === undefined ? {} : { url }) }),
      })
      if (epoch !== this.epoch) return 'failed'
      // 分开报三种失败：页面已经没了、浏览器暂时不可用、其它失败。它们对用户的下一步
      // 完全不同——刷新页面、稍后重试、还是检查地址——所以不能都压成一句“打不开”。
      if (response.ok) {
        await this.refresh()
        return 'ok'
      }
      if (response.status === 409) return 'gone'
      if (response.status === 503) return 'unavailable'
      return 'failed'
    } catch { return 'failed' }
    finally {
      if (epoch === this.epoch) this.view.set({ ...this.view.getSnapshot(), pending: false })
    }
  }

  /**
   * 用户主动要求时把浏览器换成可见窗口（登录扫码、人机验证需要）。
   *
   * 只有这个动作会让浏览器获得前台窗口；自动打开面板与工具调用都不会。
   * @returns Host 是否接受了请求；浏览器进程的最终状态仍由画面流反映。
   */
  async raiseWindow(): Promise<boolean> {
    if (!this.shown) return false
    try {
      const response = await this.fetcher('/api/ego/window', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: this.sessionId }),
      })
      return response.ok
    } catch { return false }
  }

  /**
   * 关闭本会话的一个页面；成功后刷新目录，失败只回传布尔值由面板显示固定文案。
   * @param targetId - 已列入当前会话目录的页面身份。
   * @returns Host 是否接受关闭；隐藏后的迟到结果按成功处理，避免已不可见的面板弹出提示。
   */
  async close(targetId: string): Promise<boolean> {
    const view = this.view.getSnapshot()
    if (!this.shown || !validId(targetId) || view.closing !== null
      || !view.pages.some(page => page.targetId === targetId)) return false
    const epoch = this.epoch
    this.view.set({ ...view, closing: targetId })
    try {
      const response = await this.fetcher('/api/ego/close', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: this.sessionId, targetId }),
      })
      if (epoch !== this.epoch) return true
      if (!response.ok) return false
      await this.refresh()
      return true
    } catch { return epoch !== this.epoch }
    finally {
      if (epoch === this.epoch) {
        const current = this.view.getSnapshot()
        if (current.closing === targetId) this.view.set({ ...current, closing: null })
      }
    }
  }

  /** 刷新被选页面的一帧；相同目标只保留一条请求，避免目录刷新饿死慢取帧。 */
  private refreshSelectedFrame(): void {
    if (this.native) return
    const view = this.view.getSnapshot()
    if (!this.shown || view.relayOff || view.selectedId === null || this.frameRequest !== null) return
    if (this.frameTimer !== null) clearTimeout(this.frameTimer)
    this.frameTimer = null
    const request = new AbortController()
    this.frameRequest = request
    const epoch = this.epoch
    const targetId = view.selectedId
    const url = `/api/ego/frame?${new URLSearchParams({ sessionId: this.sessionId, targetId }).toString()}`
    void (async () => {
      try {
        const response = await this.fetcher(url, { signal: request.signal, cache: 'no-store' })
        if (!response.ok) return
        const frame = parseFrame(await response.json() as unknown)
        const current = this.view.getSnapshot()
        if (!frame || !this.shown || this.epoch !== epoch || this.frameRequest !== request || request.signal.aborted
          || current.selectedId !== targetId || frame.targetId !== targetId
          || !current.pages.some(page => page.targetId === targetId)
          || current.frame?.targetId === targetId && frame.ts <= current.frame.ts) return
        const page = current.pages.find(item => item.targetId === targetId)
        if (page?.viewportW != null && page.viewportW !== frame.width
          || page?.viewportH != null && page.viewportH !== frame.height) return
        this.view.set({ ...current, frame })
      } catch { /* 暂时失败由补帧周期恢复，页面归属与尺寸仍须重新校验。 */ }
      finally {
        if (this.frameRequest === request) { this.frameRequest = null; this.scheduleFrameRefresh() }
      }
    })()
  }

  /** 活动页无有效帧时重试；后台可见页不在实时流中，按秒取帧，隐藏和切页立即取消。 */
  private scheduleFrameRefresh(): void {
    if (this.native) return
    const view = this.view.getSnapshot()
    const page = view.pages.find(item => item.targetId === view.selectedId)
    if (!this.shown || view.relayOff || !page || page.active && view.frame !== null
      || this.frameRequest !== null || this.frameTimer !== null) return
    this.frameTimer = setTimeout(() => { this.frameTimer = null; this.refreshSelectedFrame() }, 1000)
  }

  private cancelFrameRefresh(): void {
    if (this.frameTimer !== null) clearTimeout(this.frameTimer)
    this.frameTimer = null
    this.frameRequest?.abort()
    this.frameRequest = null
  }

  /** 仅当前页面的有效画面可查询悬停状态；晚到响应不能覆盖切页后的状态。 */
  async hover(targetId: string, x: number, y: number): Promise<{
    cursor: string
    title: string | null
    href: string | null
  } | null> {
    const view = this.view.getSnapshot()
    const selected = view.pages.find(page => page.targetId === targetId)
    const frame = view.frame?.targetId === targetId ? view.frame : null
    const width = frame?.width ?? (view.video.available ? selected?.viewportW ?? null : null)
    const height = frame?.height ?? (view.video.available ? selected?.viewportH ?? null : null)
    if (!this.shown || view.phase !== 'ready' || view.pending || view.selectedId !== targetId
      || !selected || !Number.isSafeInteger(x) || !Number.isSafeInteger(y)
      || width === null || height === null || x < 0 || y < 0 || x >= width || y >= height) return null
    const epoch = this.epoch
    try {
      const response = await this.fetcher('/api/ego/hover', { method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: this.sessionId, targetId, x, y }) })
      if (!response.ok) return null
      const result: unknown = await response.json()
      if (!result || typeof result !== 'object' || !('ok' in result) || result.ok !== true
        || !('targetId' in result) || result.targetId !== targetId
        || !('cursor' in result) || typeof result.cursor !== 'string'
        || !['default', 'pointer', 'text', 'wait', 'progress', 'help', 'move', 'grab', 'grabbing',
          'not-allowed', 'crosshair', 'cell', 'vertical-text', 'zoom-in', 'zoom-out', 'ew-resize', 'ns-resize'].includes(result.cursor)
        || !('title' in result) || result.title !== null && typeof result.title !== 'string'
        || !('href' in result) || result.href !== null && typeof result.href !== 'string') return null
      const latest = this.view.getSnapshot()
      return epoch === this.epoch && latest.selectedId === targetId
        && latest.pages.find(page => page.targetId === targetId)?.url === selected.url
        ? { cursor: result.cursor, title: result.title, href: result.href } : null
    } catch { return null }
  }

  /**
   * 隐藏或显示页面上的 Agent 指针。
   *
   * 指针由 Host 画在页面里，面板看不到也改不了，因此每次切换都发一条请求；
   * Host 拒绝时返回 false，由面板把开关拨回原状态。
   * @param visible - 期望的可见性；false 表示隐藏。
   * @returns Host 接受并已完成切换时为 true。
   */
  async setPointer(visible: boolean): Promise<boolean> {
    if (!this.shown || typeof visible !== 'boolean') return false
    try {
      const response = await this.fetcher('/api/ego/pointer', { method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: this.sessionId, visible }) })
      if (!response.ok) return false
      const result: unknown = await response.json()
      return Boolean(result && typeof result === 'object' && 'ok' in result
        && result.ok === true && 'visible' in result && result.visible === visible)
    } catch { return false }
  }

  /**
   * 同一页面的自动调整、预览和复位串行生效。Host 回执之前可能已推送新的页面宽高，
   * 由此触发的自动调整不能覆盖尚未确认的预览。不同页面之间互不等待。
   */
  private async setViewport<T>(targetId: string, apply: () => Promise<T>): Promise<T> {
    const previous = this.viewportQueue.get(targetId)
    const next = Promise.withResolvers<void>()
    this.viewportQueue.set(targetId, next.promise)
    try {
      if (previous !== undefined) await previous
      return await apply()
    } finally {
      if (this.viewportQueue.get(targetId) === next.promise) this.viewportQueue.delete(targetId)
      next.resolve()
    }
  }

  /**
   * 把面板内容区尺寸与显示器像素比同步给 Host，由采集会话调整页面视口。
   *
   * 只在面板可见、当前页面已就绪且没有进行中的操作时发送；尺寸由调用方去抖，
   * 网页未变时同一尺寸与像素比只发一次；导航或实测尺寸变化后重新同步。失败只返回 false，画面与输入不受影响。
   * @param targetId - 当前显示页面的身份。
   * @param width - 面板内容区宽度（CSS 像素）。
   * @param height - 面板内容区高度（CSS 像素）。
   * @returns Host 是否接受并完成了这次视口调整。
   */
  async resize(targetId: string, width: number, height: number): Promise<boolean> {
    if (!this.shown || !validId(targetId) || !Number.isSafeInteger(width) || !Number.isSafeInteger(height)
      || width < 320 || width > 3840 || height < 200 || height > 2160) return false
    const view = this.view.getSnapshot()
    if (view.phase !== 'ready' || view.selectedId !== targetId || view.pending
      || !view.pages.some(page => page.targetId === targetId)) return false
    const pixelRatio = displayPixelRatio()
    // 预览改变页面的布局尺寸，面板自身的可用空间仍随窗口和底栏变化。
    this.originalViewports.set(targetId, { width, height, pixelRatio })
    if (this.native || this.previews.has(targetId)) return true
    const epoch = this.epoch
    return this.setViewport(targetId, async () => {
      if (epoch !== this.epoch || this.view.getSnapshot().selectedId !== targetId) return false
      const latest = this.originalViewports.get(targetId)
      if (this.previews.has(targetId) || latest?.width !== width || latest.height !== height || latest.pixelRatio !== pixelRatio) {
        return true
      }
      const sent = this.resizeSent
      if (sent !== null && sent.targetId === targetId && sent.width === width && sent.height === height
        && sent.pixelRatio === pixelRatio) return true
      this.resizeSent = { targetId, width, height, pixelRatio }
      try {
        const response = await this.fetcher('/api/ego/viewport', { method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId: this.sessionId, targetId, width, height, pixelRatio }) })
        if (epoch !== this.epoch) return false
        if (!response.ok) { this.forgetResize(targetId); return false }
        const result: unknown = await response.json()
        if (!result || typeof result !== 'object' || !('ok' in result) || result.ok !== true
          || !('viewport' in result) || !result.viewport || typeof result.viewport !== 'object'
          || !('width' in result.viewport) || result.viewport.width !== width
          || !('height' in result.viewport) || result.viewport.height !== height) {
          this.forgetResize(targetId)
          return false
        }
        return true
      } catch { this.forgetResize(targetId); return false }
    })
  }

  /** 上报失败后允许下次重试同一尺寸。 */
  private forgetResize(targetId: string): void {
    if (this.resizeSent?.targetId === targetId) this.resizeSent = null
  }

  /** 当前页是否处于手动预览；不读取浏览器诊断或把内部状态暴露给组件。 */
  previewing(targetId: string): boolean { return this.previews.has(targetId) }

  /** 当前预览尺寸；原生呈现没有帧视口，但仍要回显用户刚选的大小。 */
  previewSize(targetId: string): ViewportMeasurement | null { return this.previews.get(targetId) ?? null }

  /**
   * 手动选择预览尺寸；实测成功后才标记预览，随后按实测尺寸刷新画面。
   * @param targetId 已列入当前会话目录的页面，空面板显式选择尺寸时传 null 以创建空白页。
   * @param width - CSS 视口宽度（200–3840）。
   * @param height - CSS 视口高度（200–2160）。
   * @returns 页面实测尺寸；被拒绝或实测不符时为 null。
   */
  async previewViewport(targetId: string | null, width: number, height: number): Promise<ViewportMeasurement | null> {
    if (!this.shown || !Number.isSafeInteger(width) || !Number.isSafeInteger(height)
      || width < 200 || width > 3840 || height < 200 || height > 2160) return null
    const view = this.view.getSnapshot()
    if (view.phase !== 'ready' || view.selectedId !== targetId || view.pending) return null
    if (targetId === null) {
      if (view.pages.length !== 0) return null
      const epoch = this.epoch
      this.view.set({ ...view, pending: true })
      let created: string
      try {
        created = await createBrowserPage(this.sessionId, this.fetcher)
        if (epoch !== this.epoch) return null
        await this.refresh()
      } catch { return null }
      finally {
        if (epoch === this.epoch) this.view.set({ ...this.view.getSnapshot(), pending: false })
      }
      // 只对请求返回的这个页面操作。创建期间切换页面或会话后，不改动新目标。
      return this.previewViewport(created, width, height)
    }
    if (!validId(targetId) || !view.pages.some(page => page.targetId === targetId)) return null
    const epoch = this.epoch
    return this.setViewport(targetId, async () => {
      if (epoch !== this.epoch || this.view.getSnapshot().selectedId !== targetId) return null
      const body = { sessionId: this.sessionId, targetId, width, height, mobile: false }
      try {
        const response = await this.fetcher('/api/ego/viewport', { method: 'POST',
          headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
        if (epoch !== this.epoch || !response.ok) return null
        const result: unknown = await response.json()
        const measured = this.viewportMeasurement(result, { width, height })
        if (measured === null) return null
        const original = view.pages.find(page => page.targetId === targetId)
        if (!this.originalViewports.has(targetId) && original?.viewportW != null && original.viewportH != null
          && original.viewportW >= 320 && original.viewportH >= 200) {
          this.originalViewports.set(targetId, { width: original.viewportW, height: original.viewportH,
            pixelRatio: displayPixelRatio() })
        }
        this.previews.set(targetId, measured)
        this.resizeSent = null
        // 尺寸已经生效，后续目录刷新失败不能把这次预览判成失败。
        await this.refresh().catch(() => undefined)
        return measured
      } catch { return null }
    })
  }

  /**
   * 退出目标页面的手动尺寸预览，恢复面板当前尺寸。
   * @param targetId - 当前页面；拒绝操作其他会话或已不在目录中的页面。
   * @returns Host 已清除手动预览并恢复面板当前尺寸时为 true。
   */
  async resetViewport(targetId: string): Promise<boolean> {
    const view = this.view.getSnapshot()
    const page = view.pages.find(item => item.targetId === targetId)
    const saved = this.originalViewports.get(targetId)
    const width = saved?.width ?? page?.viewportW ?? view.frame?.width
    const height = saved?.height ?? page?.viewportH ?? view.frame?.height
    if (!this.shown || !validId(targetId) || view.phase !== 'ready' || view.selectedId !== targetId
      || !page || width == null || height == null || !Number.isSafeInteger(width) || !Number.isSafeInteger(height)
      || width < 320 || width > 3840 || height < 200 || height > 2160) return false
    const epoch = this.epoch
    return this.setViewport(targetId, async () => {
      if (epoch !== this.epoch || this.view.getSnapshot().selectedId !== targetId) return false
      try {
        const response = await this.fetcher('/api/ego/viewport', { method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId: this.sessionId, targetId, width, height,
            pixelRatio: saved?.pixelRatio ?? displayPixelRatio(), reset: true }) })
        if (epoch !== this.epoch || !response.ok) return false
        const result: unknown = await response.json()
        // 原生复位清除模拟后由窗口决定视口。请求在途时面板可能变化，不能要求仍等于旧尺寸。
        if (this.viewportMeasurement(result, this.native ? undefined : { width, height }) === null) return false
        this.previews.delete(targetId)
        this.originalViewports.delete(targetId)
        this.resizeSent = { targetId, width, height,
          pixelRatio: saved?.pixelRatio ?? displayPixelRatio() }
        // 复位已经落到页面，刷新失败不影响这次操作的成功判定。
        await this.refresh().catch(() => undefined)
        return true
      } catch { return false }
    })
  }

  /** 固定尺寸须精确匹配。原生复位只校验读回的实际视口。 */
  private viewportMeasurement(value: unknown, expected?: { width: number; height: number }): ViewportMeasurement | null {
    if (value === null || typeof value !== 'object' || !('ok' in value) || value.ok !== true
      || !('viewport' in value) || value.viewport === null || typeof value.viewport !== 'object') return null
    const result = value.viewport as Record<string, unknown>
    const { width, height } = result
    if (typeof width !== 'number' || !Number.isSafeInteger(width) || width < 1
      || typeof height !== 'number' || !Number.isSafeInteger(height) || height < 1
      || (expected !== undefined && (expected.width !== width || expected.height !== height))
      || typeof result.devicePixelRatio !== 'number' || !Number.isFinite(result.devicePixelRatio)
      || result.devicePixelRatio < 0.5 || result.devicePixelRatio > 3) return null
    return { width, height, devicePixelRatio: result.devicePixelRatio }
  }

  /**
   * 操作前再校验当前页面和画面身份；同页请求按序发送，换页、隐藏或导航取消队列。
   * @param targetId - 当前显示的页面身份。
   * @param input - 已过画面坐标校验的动作；事件类型必须在本包封闭集合中。
   * @returns 接受输入是否成功；失败时调用者只展示面向用户的固定错误。
   */
  async send(targetId: string, input:
    | { type: 'mousePressed' | 'mouseReleased'; x: number; y: number; button: 'left'; buttons: 0 | 1; clickCount: 1 }
    | { type: 'mouseWheel'; x: number; y: number; deltaX: number; deltaY: number }
    | { type: 'insertText'; text: string }
    | { type: 'keyDown' | 'keyUp'; key: string; code: string; windowsVirtualKeyCode: number }): Promise<boolean> {
    const current = this.view.getSnapshot()
    if (!this.shown || !validId(targetId) || current.phase !== 'ready'
      || current.selectedId !== targetId || current.pending) return false
    const selected = current.pages.find(page => page.targetId === targetId)
    // 视频后端没有 JPEG 帧；操作边界来自该页面自己的视口尺寸。
    const frame = current.frame?.targetId === targetId ? current.frame : null
    const width = frame?.width ?? (current.video.available ? selected?.viewportW ?? null : null)
    const height = frame?.height ?? (current.video.available ? selected?.viewportH ?? null : null)
    if (width === null || height === null || width <= 0 || height <= 0) return false
    if (frame && selected && ((selected.viewportW !== null && frame.width !== selected.viewportW)
      || (selected.viewportH !== null && frame.height !== selected.viewportH))) return false
    if ('x' in input && (!Number.isSafeInteger(input.x) || !Number.isSafeInteger(input.y)
      || input.x < 0 || input.y < 0 || input.x >= width || input.y >= height)) return false
    if (input.type === 'insertText' && (input.text.length < 1 || input.text.length > 2000)) return false
    if ((input.type === 'keyDown' || input.type === 'keyUp')
      && (!['Enter', 'Backspace', 'Delete', 'Home', 'End', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(input.key)
        || input.code !== input.key || !Number.isSafeInteger(input.windowsVirtualKeyCode)
        || input.windowsVirtualKeyCode < 0 || input.windowsVirtualKeyCode > 255)) return false
    if (input.type === 'mouseWheel' && (![input.deltaX, input.deltaY].every(Number.isFinite)
      || !Number.isSafeInteger(input.deltaX) || !Number.isSafeInteger(input.deltaY)
      || Math.abs(input.deltaX) > 2000 || Math.abs(input.deltaY) > 2000)) return false
    const epoch = this.epoch
    const version = this.inputVersion
    const previous = this.inputQueue
    let release!: () => void
    this.inputQueue = new Promise<void>((resolve) => { release = resolve })
    await previous
    const latest = this.view.getSnapshot()
    const latestPage = latest.pages.find(page => page.targetId === targetId)
    if (epoch !== this.epoch || version !== this.inputVersion || latest.pending
      || latest.selectedId !== targetId || !latestPage
      || latestPage.url !== selected?.url || latestPage.viewportW !== selected.viewportW
      || latestPage.viewportH !== selected.viewportH
      || latest.frame?.targetId !== frame?.targetId) { release(); return false }
    const action = new AbortController()
    this.input = action
    try {
      const response = await this.fetcher('/api/ego/input', {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: action.signal,
        body: JSON.stringify({ sessionId: this.sessionId, targetId, ...input }),
      })
      return epoch === this.epoch && version === this.inputVersion && !action.signal.aborted && response.ok
    } catch { return false }
    finally {
      if (this.input === action) this.input = null
      release()
    }
  }

  private current(epoch: number, request: AbortController): boolean {
    return this.shown && epoch === this.epoch && this.request === request && !request.signal.aborted
  }

  private acceptPages(pages: readonly EgoPage[], relayOff = false): void {
    this.listVersion++
    // 切换标签和临时隐藏都不清除页面上的模拟。只在目标离开会话目录后丢弃记录。
    for (const id of this.previews.keys()) if (!pages.some(page => page.targetId === id)) this.previews.delete(id)
    for (const id of this.originalViewports.keys()) if (!pages.some(page => page.targetId === id)) this.originalViewports.delete(id)
    const previous = this.view.getSnapshot()
    const selectedId = pages.find(page => page.targetId === this.selectedViewId)?.targetId
      ?? (this.selectedViewId === 'default' ? pages.find(page => page.targetId === previous.selectedId)?.targetId
        ?? pages.find(page => page.active)?.targetId ?? pages[0]?.targetId : null) ?? null
    const selected = pages.find(page => page.targetId === selectedId)
    const oldSelected = previous.pages.find(page => page.targetId === selectedId)
    const changed = selected?.url !== oldSelected?.url
      || selected?.viewportW !== oldSelected?.viewportW || selected?.viewportH !== oldSelected?.viewportH
    if (selectedId !== previous.selectedId || selected?.url !== oldSelected?.url
      || this.resizeSent?.targetId === selectedId && selected !== undefined && selected.viewportW !== null
        && (selected.viewportW !== this.resizeSent.width || selected.viewportH !== this.resizeSent.height)) {
      this.resizeSent = null
    }
    if (selectedId !== previous.selectedId || changed) {
      this.input?.abort()
      this.inputVersion++
      this.inputQueue = Promise.resolve()
    }
    if (selectedId !== previous.selectedId || relayOff || changed) this.cancelFrameRefresh()
    this.view.set({ ...previous, phase: 'ready', pages, selectedId,
      frame: !this.native && !relayOff && !changed && previous.frame?.targetId === selectedId
        ? previous.frame : null,
      relayOff })
    if (this.native) return
    if (selectedId !== null && !relayOff && (changed || selectedId !== previous.selectedId
      || this.view.getSnapshot().frame === null)) this.refreshSelectedFrame()
    else this.scheduleFrameRefresh()
  }

  private openStream(epoch: number): void {
    let stream: StreamLease
    const url = streamUrl(this.sessionId, '/api/ego/stream')
    try { stream = this.streams.acquire(this.native ? `${url}&frames=off` : url, this.connect) }
    catch { return }
    this.stream = stream
    stream.source.addEventListener('spaces', (event: MessageEvent) => {
      if (!this.shown || epoch !== this.epoch || typeof event.data !== 'string') return
      try { this.acceptPages(parseSpaces(JSON.parse(event.data) as unknown)) }
      catch { /* 畸形事件不替换上一份合法状态。 */ }
    }, { signal: stream.signal })
    stream.source.addEventListener('frame', (event: MessageEvent) => {
      if (!this.shown || epoch !== this.epoch || typeof event.data !== 'string') return
      // 桌面壳直接显示页面时帧事件没有意义，也不该覆盖页面目录。
      if (this.native) return
      let frame: EgoFrame | null
      try { frame = parseFrame(JSON.parse(event.data) as unknown) }
      catch { return }
      const view = this.view.getSnapshot()
      if (!frame || view.relayOff || view.phase !== 'ready' || view.selectedId !== frame.targetId
        || !view.pages.some(page => page.targetId === frame.targetId)
        || (view.frame?.targetId === frame.targetId && frame.ts <= view.frame.ts)) return
      const page = view.pages.find(item => item.targetId === frame.targetId)
      if (page?.viewportW != null && page.viewportW !== frame.width
        || page?.viewportH != null && page.viewportH !== frame.height) return
      this.view.set({ ...view, frame })
      if (page?.active) this.cancelFrameRefresh()
    }, { signal: stream.signal })
    stream.source.addEventListener('error', () => {
      if (!this.shown || epoch !== this.epoch || this.stream !== stream) return
      this.closeStream()
      this.clearTimer()
      this.refreshTimer = setTimeout(() => {
        this.refreshTimer = null
        if (!this.shown || epoch !== this.epoch) return
        void this.refresh()
        this.openStream(epoch)
      }, 1500)
    }, { signal: stream.signal })
  }

  /** 活动流只追加本会话的动作；不影响页面目录与画面。 */
  private openActivity(epoch: number): void {
    let stream: StreamLease
    try { stream = this.streams.acquire('/api/ego/activity', this.connectActivity) }
    catch { return }
    this.activity = stream
    stream.source.addEventListener('tool-call', (event: MessageEvent) => {
      if (!this.shown || epoch !== this.epoch || this.activity !== stream || typeof event.data !== 'string') return
      let activity
      try { activity = parseActivity(JSON.parse(event.data) as unknown) }
      catch { return }
      if (!activity || activity.sessionId !== this.sessionId) return
      const view = this.view.getSnapshot()
      this.view.set({ ...view, actions: appendAction(view.actions,
        { kind: activity.kind, at: activity.at ?? Date.now() }) })
    }, { signal: stream.signal })
    stream.source.addEventListener('error', () => {
      // 活动流只是增强信息；断线后不再重试，历史接口在下次刷新时补齐。
      if (this.activity !== stream) return
      this.closeActivity()
    }, { signal: stream.signal })
  }

  private clearTimer(): void {
    if (this.refreshTimer !== null) clearTimeout(this.refreshTimer)
    this.refreshTimer = null
  }

  private closeStream(): void {
    this.stream?.close()
    this.stream = null
  }

  private closeActivity(): void {
    this.activity?.close()
    this.activity = null
  }
}
