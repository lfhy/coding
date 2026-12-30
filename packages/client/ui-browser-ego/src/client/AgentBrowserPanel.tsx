/** 工作台会话面板只呈现经验证的页面与画面；人工输入由 Host 再次授权。 */
import {
  useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ClipboardEvent, type CompositionEvent,
  type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent, type WheelEvent,
} from 'react'
import {
  Icon, IconFolderOpenOutline16, IconWarningOutline16,
} from 'coding-client-ui-icons'
import { Button, Input, Toast, Tooltip, type DesktopOverlayBridge } from 'coding-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime, HostObservable } from 'coding-client-ui-slots'
import type {} from 'coding-client-ui-open-in-app/client'
import { BrowserViewportControls, type BrowserToolbarAction } from './BrowserViewportControls.tsx'
import { ResponsiveViewport } from './ResponsiveViewport.tsx'
import type { BrowserViewportChoice } from './viewport-layout.ts'
import type { BrowserEgoController, BrowserEgoView, NavigateOutcome } from './controller.ts'
import { pointOnFrame } from './geometry.ts'
import { mergeDownload, type EgoDownloadItem, type EgoDownloadsBridge } from './downloads.ts'
import { concealEgoSurface, terminalCeiling, type EgoNativeSurface, type EgoSurfaceBounds } from './native.ts'
import { NS } from './locales.ts'
import type { EgoBrowserCapture } from './settings.ts'
import { createMsePlayer } from './video.ts'
import css from './AgentBrowserPanel.module.css'

/** 从会话级注入面取得状态 Hook 和命令，不在组件内寻找 Cordis 上下文。 */
export interface AgentBrowserInjected extends AgentBrowserActions {
  hooks: {
    browserEgo: HostObservable<BrowserEgoView>
    /** 采集设置的投影；视频后端只在此处读取，不直接访问设置服务。 */
    browserEgoSettings: HostObservable<EgoBrowserCapture>
    /** 根布局投影的工作台显隐状态；本面板只读 `floating` 这一项。 */
    workbenchLayout: HostObservable<{ floating: boolean }>
  }
  /** 额外的可见栏不能覆盖主栏的选页、输入队列或画面。 */
  createSibling: () => AgentBrowserActions & {
    subscribe: (notify: () => void) => () => void
    getSnapshot: () => BrowserEgoView
    attach: () => () => void
  }
  /** 桌面端把页面放进应用窗口的能力；Web 与 CLI 为 null，仍按帧流渲染。 */
  surface: EgoNativeSurface | null | undefined
  /** 桌面端的下载列表；没有时面板不显示下载入口。 */
  downloads: EgoDownloadsBridge | null | undefined
  /** 桌面端透明浮层；页面尺寸菜单等 DOM 浮层经它渲染在原生页面之上。 */
  overlay: DesktopOverlayBridge | null | undefined
}

export interface AgentBrowserActions {
  show: (visible: boolean, viewId: string) => void
  refresh: () => Promise<void>
  navigate: BrowserEgoController['navigate']
  /** 由用户触发：把浏览器换成可见窗口，用于登录与人机验证。 */
  raiseWindow: () => Promise<boolean>
  send: BrowserEgoController['send']
  hover: BrowserEgoController['hover']
  /** 把面板内容区尺寸同步给 Host，由采集会话按页面实际视口绘制。 */
  resize: BrowserEgoController['resize']
  /** 手动尺寸预览与复位共用控制器，页面状态不会因切换标签串线。 */
  previewViewport: BrowserEgoController['previewViewport']
  resetViewport: BrowserEgoController['resetViewport']
  previewing: BrowserEgoController['previewing']
  previewSize: BrowserEgoController['previewSize']
  /** 原生视图让位给 DOM 浮层期间，改由面板自己按帧流画画面。 */
  drawFrames: (enabled: boolean) => void
  /** 隐藏或显示页面上的 Agent 指针；返回 Host 是否接受这次切换。 */
  setPointer: (visible: boolean) => Promise<boolean>
}

const ignore = () => () => {}
const absent = () => undefined

export type AgentBrowserProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<typeof NS>
  & InjectFace<AgentBrowserInjected>

type Notice = {
  id: number
  key: 'inputFailed' | 'navigateFailed' | 'navigateGone' | 'navigateUnavailable'
    | 'raiseFailed' | 'downloadFailed' | 'pointerFailed' | 'viewportFailed'
}

/** 页面给出的指针反馈；三项都来自 Host 的受限投影。 */
type HoverState = { cursor: string; title: string | null; href: string | null }

/** 悬停高亮只依赖这三项；相同内容的重绘没有意义。 */
function sameHover(left: HoverState | null, right: HoverState | null): boolean {
  return left === right || (left !== null && right !== null
    && left.cursor === right.cursor && left.title === right.title && left.href === right.href)
}

/** 人工画面只投递这些导航键；按键码不依赖浏览器已废弃的事件属性。 */
const NAVIGATION_KEYS: Readonly<Record<string, number>> = {
  Enter: 13, Backspace: 8, Delete: 46, Home: 36, End: 35,
  ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40,
}

/** 撤下原生视图时上报的空矩形。 */
const EMPTY_BOUNDS = { x: 0, y: 0, width: 0, height: 0 } as const

/** 需要盖住整个窗口的浮层：原图预览、确认框与设置面板都用这组语义。 */
const OVERLAY_SELECTOR = '[role="dialog"][aria-modal="true"]'

/**
 * 判断当前是否有整屏浮层压在页面上。
 * 原生视图永远在网页 DOM 之上，浮层一出现就必须先退让，否则用户看不到也点不到它。
 * @returns 存在可见的 `aria-modal` 对话框时为 true。
 */
function overlayOpen(): boolean {
  return [...document.querySelectorAll(OVERLAY_SELECTOR)]
    .some(dialog => dialog.closest('[hidden], [aria-hidden="true"]') === null)
}

/** 地址栏里没写协议的主机形式；协议由 Host 探测（先 https，失败退回 http）。 */
const SCHEME_LESS_ADDRESS = /^(?:\[[0-9a-fA-F:.]{2,45}\]|[^/?#:@\s]+)(?::\d{1,5})?(?:[/?#]\S*)?$/u

/**
 * 人工地址栏只接受无凭据的 HTTP(S) 地址，不传递可执行或本地文件协议。
 * 没写协议的输入原样交给 Host：它先按 https 探测，握手失败再退回 http，
 * 因此局域网里的 http 开发服务器不需要用户自己补协议。
 */
function addressFromDraft(draft: string): string | null {
  const value = draft.trim()
  if (!value || value.length > 2048 || /[\s\u007f]/u.test(value)) return null
  if (!/^[a-z][\w+.-]*:\/\//iu.test(value)) return SCHEME_LESS_ADDRESS.test(value) ? value : null
  try {
    const url = new URL(value)
    if (url.username || url.password) return null
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname !== '' ? url.href : null
  } catch { return null }
}

/**
 * Host 只发送所属 Session 的页面；手动查看后台页面时单独请求已授权画面。
 * @param props - 框架注入的会话 ID、标签显隐、采集设置与业务操作。
 * @returns 地址栏、网页导航与当前工作台标签对应的画面。
 */
export function AgentBrowserPanel(props: AgentBrowserProps) {
  const { sessionId, useTabInfo, useBrowserEgo, useBrowserEgoSettings, useWorkbenchLayout,
    surface = null, downloads = null, overlay = null, createSibling, t } = props
  const { shown, tab, covered, secondary, panel } = useTabInfo()
  const sibling = secondary || panel.isFloating
  const peer = useMemo(() => sibling ? createSibling() : undefined, [sibling, createSibling])
  useLayoutEffect(() => peer?.attach(), [peer])
  const additional = useSyncExternalStore(peer?.subscribe ?? ignore, peer?.getSnapshot ?? absent)
  const { show, refresh, navigate, raiseWindow, send, hover, resize, previewViewport, resetViewport,
    previewing, previewSize, drawFrames, setPointer } = peer ?? props
  /**
   * 对话浮窗压在工作台内容之上时，原生视图必须先让位：它画在网页内容之上，
   * 不参与 DOM 的层级比较。让位期间由面板自己按帧流画画面，浮窗才看得见。
   */
  const floating = useWorkbenchLayout(snapshot => snapshot.floating) || covered === true
  /** 内容区此刻由桌面壳的原生视图占据；否则画面由面板自己绘制。 */
  const presenting = surface !== null && !floating
  const targetId = tab.params !== null && typeof tab.params === 'object' && !Array.isArray(tab.params)
    && 'targetId' in tab.params && typeof tab.params.targetId === 'string' ? tab.params.targetId : null
  const viewId = targetId ?? 'default'
  const primary = useBrowserEgo(snapshot => snapshot)
  const view = additional ?? primary
  const settings = useBrowserEgoSettings(snapshot => snapshot)
  // 指针开关是运行时状态，Host 在状态里回报；面板不自己存一份，免得和页面实际状态走样。
  const pointerHidden = view.status?.pointerVisible === false
  const [viewportRevision, setViewportRevision] = useState(0)
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null)
  const [address, setAddress] = useState('')
  const [addressEditing, setAddressEditing] = useState(false)
  const [addressError, setAddressError] = useState(false)
  const lastPage = useRef<{ targetId: string | null; url: string } | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [viewportBusy, setViewportBusy] = useState(false)
  /** 原生浮层与本地菜单都会回调这里；同一帧的重复点击不能发两次预览请求。 */
  const viewportBusyRef = useRef(false)
  const [videoFailed, setVideoFailed] = useState(false)
  const [hovered, setHovered] = useState<HoverState | null>(null)
  const hoverVersion = useRef(0)
  /** 悬停查询的在途标记与最新待查位置：同一时刻最多一条请求，避免按事件率排队。 */
  const hoverBusy = useRef(false)
  const hoverQueue = useRef<{ targetId: string; x: number; y: number } | null>(null)
  const image = useRef<HTMLImageElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const toolbar = useRef<HTMLDivElement>(null)
  const [compact, setCompact] = useState(false)
  useLayoutEffect(() => {
    const element = toolbar.current
    if (element === null || typeof ResizeObserver === 'undefined') return
    // 分栏宽度独立于窗口。隐藏的保活标签保留上次的工具栏，重新显示时再测量。
    const measure = () => {
      const width = element.clientWidth
      if (width > 0) setCompact(width < 480)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => { observer.disconnect() }
  }, [])
  const [downloadItems, setDownloadItems] = useState<readonly EgoDownloadItem[]>([])
  const [downloadsOpen, setDownloadsOpen] = useState(false)
  const [downloadBusy, setDownloadBusy] = useState<string | null>(null)
  useEffect(() => {
    if (downloads === null) return
    let active = true
    void downloads.list()
      .then((list) => { if (active) setDownloadItems(list) })
      .catch(() => undefined)
    const stop = downloads.subscribe((item) => {
      if (active) setDownloadItems(previous => mergeDownload(previous, item))
    })
    return () => { active = false; stop() }
  }, [downloads])
  // 列表是自己占满内容区的视图，不是窗口浮层，Escape 在这里单独处理。
  useEffect(() => {
    if (!downloadsOpen) return
    const onKeyDown = (event: globalThis.KeyboardEvent): void => { if (event.key === 'Escape') setDownloadsOpen(false) }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [downloadsOpen])

  // 空白入口获得真实目标时先交接订阅，再释放占位标识。中间若变为无人查看，会取消在途的首次预览。
  const subscribedId = useRef(viewId)
  useEffect(() => {
    const previous = subscribedId.current
    subscribedId.current = viewId
    show(shown, viewId)
    if (previous !== viewId) show(false, previous)
  }, [shown, viewId, show])
  useEffect(() => () => { show(false, subscribedId.current) }, [show])
  // 面板自己画画面时才取帧：没有原生入口、或浮窗压在工作台上让原生视图让位时。
  useEffect(() => { drawFrames(!presenting) }, [drawFrames, presenting])
  /**
   * 标签参数里的 targetId 只是提示：浏览器重启或页面被关掉后，它会指向一个已经不在的页面。
   * 这时跟随本会话仍活着的页面，否则地址栏、画面和输入都没有落点，用户只能看到一句
   * “无法打开这个网页”。会话一张页面都不剩时 `selected` 才是 undefined。
   */
  const selected = view.pages.find(page => page.targetId === targetId)
    ?? view.pages.find(page => page.active) ?? view.pages[0]
  const selectedTarget = selected?.targetId ?? null
  useEffect(() => tab.actions.bindCommands({
    refresh: () => { if (selectedTarget && shown) void navigate(selectedTarget, 'reload') },
  }), [tab.actions, selectedTarget, navigate, shown])
  /**
   * 下载列表占着面板内容区，换了标签、隐藏面板或没有下载入口时都必须收起，
   * 否则它会把一张已经看不到的页面留在那儿，用户也回不到网页。
   */
  useEffect(() => {
    if (!shown || selectedTarget === null || downloads === null) setDownloadsOpen(false)
  }, [shown, selectedTarget, downloads])
  const frame = view.frame?.targetId === selected?.targetId ? view.frame : null
  const pageUrl = selected?.url === 'about:blank' ? '' : selected?.url ?? ''
  useEffect(() => {
    const previous = lastPage.current
    if (previous?.targetId === selectedTarget && previous.url === pageUrl) return
    lastPage.current = { targetId: selectedTarget, url: pageUrl }
    // 失焦不覆盖草稿；切换目标时即使网址相同也要清除上一页的输入。
    if (previous?.targetId !== selectedTarget || !addressEditing) setAddress(pageUrl)
  }, [addressEditing, pageUrl, selectedTarget])
  const imageReady = shown && !view.pending && view.phase === 'ready' && !view.relayOff
    && frame !== null && selected !== undefined && loadedSrc === frame.src && image.current?.complete === true
    && image.current.naturalWidth > 0 && image.current.naturalHeight > 0
    && (selected.viewportW === null || selected.viewportW === frame.width)
    && (selected.viewportH === null || selected.viewportH === frame.height)
  const videoMime = view.video.available ? view.video.mime : null
  useEffect(() => {
    hoverVersion.current++
    hoverQueue.current = null
    setHovered(null)
  }, [shown, selectedTarget, pageUrl, view.pending])

  // 预览期间仍记录当前可用空间，控制器只在退出预览后用它调整页面布局。
  // 收起工作台会暂时清空目录，但标签仍持有原目标。保持预览挂载，返回时沿用该页的显示比例。
  const previewTarget = selectedTarget ?? targetId
  const previewActive = previewTarget !== null && previewing(previewTarget)
  const preview = previewActive ? previewSize(previewTarget) : null
  useEffect(() => {
    const node = stage.current
    const page = selected?.targetId
    if (!shown || node === null || page === undefined) return
    let timer: ReturnType<typeof setTimeout> | null = null
    let retry: ReturnType<typeof setTimeout> | null = null
    let attempts = 0
    let disposed = false
    const report = (): void => {
      const width = Math.round(node.clientWidth)
      const height = Math.round(node.clientHeight)
      if (width < 320 || height < 200) return
      void resize(page, width, height).then((accepted) => {
        // worker 尚未就绪时有界重试；隐藏或卸载后的迟到结果不可继续调尺寸。
        if (disposed || accepted || retry !== null || attempts >= 2) return
        attempts++
        retry = setTimeout(() => { retry = null; report() }, 1200)
      })
    }
    report()
    const dispose = (): void => {
      disposed = true
      if (timer !== null) clearTimeout(timer)
      if (retry !== null) clearTimeout(retry)
    }
    // 老浏览器与测试环境没有 ResizeObserver：只同步首帧尺寸，不跟随后续拖动。
    if (typeof ResizeObserver === 'undefined') return dispose
    const observer = new ResizeObserver(() => {
      if (timer !== null) clearTimeout(timer)
      if (retry !== null) clearTimeout(retry)
      retry = null
      timer = setTimeout(() => { timer = null; attempts = 0; report() }, 250)
    })
    observer.observe(node)
    // 换到像素比不同的显示器时布局尺寸不变，ResizeObserver 不会触发；单独重新上报一次。
    const media = (globalThis as { matchMedia?: (query: string) => MediaQueryList }).matchMedia
    const ratio = (globalThis as { devicePixelRatio?: number }).devicePixelRatio ?? 1
    const resolution = typeof media === 'function' ? media.call(globalThis, `(resolution: ${ratio}dppx)`) : null
    const onResolution = (): void => {
      if (timer !== null) clearTimeout(timer)
      timer = null
      attempts = 0
      report()
    }
    resolution?.addEventListener('change', onResolution)
    return () => {
      dispose()
      observer.disconnect()
      resolution?.removeEventListener('change', onResolution)
    }
  }, [previewActive, viewportRevision, shown, selected?.targetId, pageUrl, selected?.viewportW, selected?.viewportH, resize])
  // 桌面壳同时持有设备度量和原生视图，由它按内容区等比适配画面。
  useLayoutEffect(() => {
    const node = stage.current
    const targetId = selected?.targetId ?? null
    if (surface === null) return
    if (!shown || node === null || targetId === null) {
      concealEgoSurface(surface, targetId, secondary)
      return
    }
    let timer: ReturnType<typeof setTimeout> | null = null
    let last = ''
    let revision = 0
    const send = (visible: boolean, bounds: EgoSurfaceBounds, crop?: EgoSurfaceBounds): void => {
      const key = JSON.stringify([targetId, visible, bounds, crop])
      if (key === last) return
      last = key
      const sent = ++revision
      void surface.present({ targetId, visible, bounds, ...secondary ? { secondary: true } : {}, ...crop && { crop } }).catch(() => {
        // 窗口正在缩小时主进程可能已拒绝旧尺寸。不要让旧网页挡住新内容。
        if (sent !== revision) return
        last = ''
        if (visible) concealEgoSurface(surface, targetId, secondary)
      })
    }
    /**
     * 原生视图固定压在网页内容之上，不服从任何 `z-index`：整屏浮层（原图预览、确认框、
     * 设置）、面板自己的下载浮层、被主内容页顶掉的工作台列、压在工作台上的对话浮窗
     * 出现时都必须先撤回视图，否则用户看不到也点不到它们。页面尺寸菜单改由透明浮层
     * WebContentsView 呈现，不再让原生页面闪烁。
     * @returns 页面此刻需要让出窗口时为 true。
     */
    const retreated = (): boolean => overlayOpen() || downloadsOpen || floating
      || node.closest('[inert]') !== null
    const panel = node.closest('[role="tabpanel"]')
    const workbench = node.closest('#dsh-layout-workbench')
    const frame = workbench?.closest<HTMLElement>('[data-window-frame]') ?? null
    const bottom = frame?.querySelector('#dsh-layout-workbench-bottom') ?? null
    const port = node.querySelector<HTMLElement>('[data-viewport-window]')
    const page = node.querySelector<HTMLElement>('[data-viewport-page]')
    const report = (): void => {
      if (retreated()) {
        send(false, EMPTY_BOUNDS)
        return
      }
      // 预览时只允许网页覆盖手柄以内的窗口，滚动条和分隔条仍归外层操作。
      const preview = port?.closest('[data-responsive-preview]') && port.clientWidth > 0 ? port : null
      const rect = (preview ?? node).getBoundingClientRect()
      const clip = panel?.getBoundingClientRect() ?? rect
      const column = workbench?.getBoundingClientRect() ?? clip
      // 各边向内取整，不能分别四舍五入起点和高度，否则下沿会越过底栏。
      const pane = node.closest<HTMLElement>('[data-dockkit-pane]')
      const divided = !preview && !!pane?.closest('[data-dockkit-split]')
      const x = Math.ceil(Math.max(0, rect.left, clip.left, column.left) + (divided && secondary ? 4 : 0))
      const y = Math.ceil(Math.max(0, rect.top, clip.top, column.top))
      const bounds = {
        x, y,
        width: Math.floor(Math.min(rect.left + (preview?.clientWidth ?? rect.width), clip.left + clip.width,
          column.left + column.width, document.documentElement.clientWidth || Infinity)) - x - (divided && !secondary ? 4 : 0),
        height: Math.floor(Math.min(rect.top + (preview?.clientHeight ?? rect.height), clip.top + clip.height,
          column.top + column.height,
          terminalCeiling(frame, bottom), document.documentElement.clientHeight || Infinity)) - y,
      }
      // 两栏共用中间的拖动热区，窄栏也必须能继续看网页。
      if (bounds.width < (preview ? 1 : divided ? 160 : 320) || bounds.height < (preview ? 1 : 200)) {
        send(false, EMPTY_BOUNDS)
        return
      }
      if (preview && page) {
        const full = page.getBoundingClientRect()
        const width = page.clientWidth
        const height = page.clientHeight
        if (width < bounds.width || height < bounds.height) { send(false, EMPTY_BOUNDS); return }
        send(true, bounds, {
          x: Math.min(width - bounds.width, Math.max(0, Math.round(x - full.left))),
          y: Math.min(height - bounds.height, Math.max(0, Math.round(y - full.top))),
          width, height,
        })
      } else send(true, bounds)
    }
    const schedule = (): void => {
      if (timer !== null) clearTimeout(timer)
      timer = setTimeout(() => { timer = null; report() }, 120)
    }
    report()
    // 抽屉入场只改变位移，ResizeObserver 看不到最终坐标，原生视图需在动画结束时重新对齐。
    const settleDrawer = (event: Event) => { if (event.target === workbench) report() }
    workbench?.addEventListener('animationend', settleDrawer)
    workbench?.addEventListener('animationcancel', settleDrawer)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(report)
    observer?.observe(node)
    if (port) observer?.observe(port)
    if (page) observer?.observe(page)
    if (panel) observer?.observe(panel)
    if (workbench) observer?.observe(workbench)
    if (bottom) observer?.observe(bottom)
    // 同一帧先缩短原生页，再让终端展开。等待 ResizeObserver 只能看到插值后的网格尺寸。
    const layout = new MutationObserver(report)
    if (frame) layout.observe(frame, { attributes: true, attributeFilter: ['data-bottom-open', 'style'] })
    /**
     * 只在让位状态翻转时重新上报：聊天流式输出会持续改 DOM，不能每次变更都读布局。
     * 让位必须立刻生效（浮层已经在画了），恢复则走去抖，等浮层收起动画结束后再放回视图。
     */
    let retreating = retreated()
    const overlays = new MutationObserver(() => {
      const next = retreated()
      if (next === retreating) return
      retreating = next
      if (next) report()
      else schedule()
    })
    // 浮层由 body portal 或 `shell.overlay` 挂载；观察整棵 body 才能看到它们。
    overlays.observe(document.body, { childList: true, subtree: true,
      attributes: true, attributeFilter: ['role', 'aria-modal', 'aria-hidden', 'hidden', 'inert'] })
    globalThis.addEventListener('resize', report)
    panel?.addEventListener('scroll', report)
    port?.addEventListener('scroll', report)
    return () => {
      if (timer !== null) clearTimeout(timer)
      ++revision
      observer?.disconnect()
      layout.disconnect()
      overlays.disconnect()
      workbench?.removeEventListener('animationend', settleDrawer)
      workbench?.removeEventListener('animationcancel', settleDrawer)
      globalThis.removeEventListener('resize', report)
      panel?.removeEventListener('scroll', report)
      port?.removeEventListener('scroll', report)
      concealEgoSurface(surface, targetId, secondary)
    }
  }, [surface, shown, selected?.targetId, downloadsOpen, floating, secondary])
  const videoTarget = selected?.targetId ?? null
  // 只有面板自己画画面、用户选择视频后端、Host 报告 fMP4 就绪且上一次播放没有失败时才用 MSE。
  const videoMode = !presenting && shown && settings.backend === 'ffmpeg' && videoMime !== null && !videoFailed
    && view.phase === 'ready' && !view.relayOff && videoTarget !== null && selected?.active === true
  const notify = (key: Notice['key']) => {
    setNotice(previous => ({ id: (previous?.id ?? 0) + 1, key }))
  }
  const activeDownloads = downloadItems.filter(item => item.state === 'progressing').length
  /** 下载列表上的四个动作都由桌面壳执行；失败只用固定文案提示。 */
  async function downloadAction(action: 'cancel' | 'reveal' | 'save', id: string): Promise<void> {
    if (downloads === null || downloadBusy !== null) return
    setDownloadBusy(id)
    try {
      if (action === 'cancel') { await downloads.cancel(id); return }
      if (action === 'reveal') { await downloads.reveal(id); return }
      const result = await downloads.save(id)
      if (!result.ok && !result.canceled) notify('downloadFailed')
    } catch { notify('downloadFailed') } finally { setDownloadBusy(null) }
  }
  // 只有这个按钮会让浏览器出现在前台；其余动作都留在面板里。
  async function openWindow(): Promise<void> {
    if (!await raiseWindow()) notify('raiseFailed')
  }
  /**
   * 隐藏或显示页面上的 Agent 指针。
   *
   * 指针画在页面里而不是面板里，开关状态也由 Host 持有（对所有会话一致），因此这里
   * 只发一次请求再回读状态；失败时按钮保持原样，不用本地乐观状态骗用户。
   */
  async function togglePointer(): Promise<void> {
    // 点一下就是把当前状态反过来：可见时请求隐藏，隐藏时请求显示。
    if (!await setPointer(pointerHidden)) { notify('pointerFailed'); return }
    await refresh()
  }

  const videoOffered = settings.backend === 'ffmpeg' && videoMime !== null
  // 类型、页面或后端变化时允许重新尝试一次；失败状态不因每秒时间刷新而复原。
  useEffect(() => { setVideoFailed(false) }, [videoMime, videoTarget, shown, settings.backend])
  useEffect(() => {
    const node = video.current
    if (!videoMode || node === null) return
    const stop = createMsePlayer({
      video: node, mime: videoMime,
      onFailure: () => { setVideoFailed(true) },
    })
    // 隐藏、切换页面或离开视频后端时同时中止请求、丢弃队列并解除媒体源。
    return () => { stop() }
  }, [videoMode, videoMime, videoTarget])

  const warn = () => { notify('inputFailed') }
  const point = (event: MouseEvent<HTMLButtonElement> | WheelEvent<HTMLButtonElement>) => {
    const node = videoMode ? video.current : image.current
    const viewportW = frame?.width ?? selected?.viewportW ?? null
    const viewportH = frame?.height ?? selected?.viewportH ?? null
    if (node === null || viewportW === null || viewportH === null) return null
    const natural = videoMode
      ? { width: (node as HTMLVideoElement).videoWidth, height: (node as HTMLVideoElement).videoHeight }
      : { width: (node as HTMLImageElement).naturalWidth, height: (node as HTMLImageElement).naturalHeight }
    if (natural.width <= 0 || natural.height <= 0) return null
    if (!videoMode && !imageReady) return null
    return pointOnFrame(event.clientX, event.clientY, node.getBoundingClientRect(),
      natural, { width: viewportW, height: viewportH })
  }
  function movePointer(event: MouseEvent<HTMLButtonElement>): void {
    const current = point(event)
    const currentTarget = selected?.targetId
    hoverVersion.current++
    // 指针移动只保留最新位置：事件率远高于一次查询的往返时间，逐条发送会把请求排成一队。
    if (current === null || currentTarget === undefined) { hoverQueue.current = null; setHovered(null); return }
    hoverQueue.current = { targetId: currentTarget, x: current.x, y: current.y }
    void flushHover()
  }
  /** 同一时刻只保留一条在途悬停查询；它返回后立即用最新位置再查一次。 */
  async function flushHover(): Promise<void> {
    if (hoverBusy.current) return
    hoverBusy.current = true
    try {
      while (hoverQueue.current !== null) {
        const next = hoverQueue.current
        hoverQueue.current = null
        const request = hoverVersion.current
        const value = await hover(next.targetId, next.x, next.y)
        // 指针在页面内匀速移动时结果通常不变；内容相同就不重绘面板。
        if (hoverVersion.current === request) setHovered(previous => sameHover(previous, value) ? previous : value)
      }
    } finally { hoverBusy.current = false }
  }
  async function click(event: MouseEvent<HTMLButtonElement>): Promise<void> {
    const current = point(event)
    const targetId = selected?.targetId
    if (!current || targetId === undefined) return
    const down = await send(targetId, { type: 'mousePressed', ...current, button: 'left', buttons: 1, clickCount: 1 })
    if (!down) { warn(); return }
    if (!await send(targetId, { type: 'mouseReleased', ...current, button: 'left', buttons: 0, clickCount: 1 })) warn()
  }
  async function wheel(event: WheelEvent<HTMLButtonElement>): Promise<void> {
    if (event.deltaY === 0) return
    const current = point(event)
    if (!current || selected === undefined) return
    event.preventDefault()
    const deltaY = Math.max(-2000, Math.min(2000, Math.round(event.deltaY)))
    if (!await send(selected.targetId, { type: 'mouseWheel', ...current, deltaX: 0, deltaY })) warn()
  }
  async function key(event: ReactKeyboardEvent<HTMLButtonElement>): Promise<void> {
    if ((!imageReady && !videoMode) || event.metaKey || event.ctrlKey
      || event.altKey || event.nativeEvent.isComposing) return
    if (event.key === 'Tab' || event.key === 'Escape') return
    if (event.key.length === 1) {
      event.preventDefault()
      if (!await send(selected.targetId, { type: 'insertText', text: event.key })) warn()
    } else {
      const windowsVirtualKeyCode = NAVIGATION_KEYS[event.key]
      if (windowsVirtualKeyCode === undefined) return
      event.preventDefault()
      const fields = { key: event.key, code: event.key, windowsVirtualKeyCode }
      const down = await send(selected.targetId, { type: 'keyDown', ...fields })
      const up = down && await send(selected.targetId, { type: 'keyUp', ...fields })
      if (!down || !up) warn()
    }
  }
  /** 画面获得焦点后，粘贴和中文输入与普通按键走相同的会话授权路径。 */
  async function insert(text: string): Promise<void> {
    if ((!imageReady && !videoMode) || text.length === 0 || text.length > 2000) return
    if (!await send(selected.targetId, { type: 'insertText', text })) warn()
  }
  function paste(event: ClipboardEvent<HTMLButtonElement>): void {
    event.preventDefault()
    void insert(event.clipboardData.getData('text/plain'))
  }
  function composed(event: CompositionEvent<HTMLButtonElement>): void {
    void insert(event.data)
  }
  /**
   * 导航失败按原因给不同的下一步：页面已经没了要刷新，浏览器暂时不可用要稍后重试，
   * 其余才算“这个地址打不开”。三种情况压成一句会把用户引到错误的方向。
   */
  function announceNavigate(outcome: NavigateOutcome): void {
    if (outcome === 'gone') notify('navigateGone')
    else if (outcome === 'unavailable') notify('navigateUnavailable')
    else if (outcome !== 'ok') notify('navigateFailed')
  }
  async function submitAddress(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    const input = event.currentTarget.elements.namedItem(`ego-address-${sessionId}-${tab.id}`)
    const url = addressFromDraft(input instanceof HTMLInputElement ? input.value : address)
    if (url === null) { setAddressError(true); return }
    setAddressError(false)
    const outcome = await navigate(selectedTarget ?? undefined, 'navigate', url)
    announceNavigate(outcome)
    if (outcome === 'ok') setAddress(url)
  }
  async function move(action: 'back' | 'forward' | 'reload'): Promise<void> {
    if (selectedTarget === null) return
    announceNavigate(await navigate(selectedTarget, action))
  }
  async function chooseViewport(choice: BrowserViewportChoice): Promise<void> {
    if (viewportBusyRef.current) return
    viewportBusyRef.current = true
    setViewportBusy(true)
    try {
      const measured = await previewViewport(selectedTarget, choice.width, choice.height)
      // 控制器返回失败但实际预览状态已落到目标尺寸时不再误报；只有最终状态仍不符才提示。
      const applied = selectedTarget === null ? null : previewSize(selectedTarget)
      if (measured === null
        && !(applied?.width === choice.width && applied.height === choice.height)) notify('viewportFailed')
    } finally {
      viewportBusyRef.current = false
      setViewportBusy(false)
    }
  }
  async function exitViewport(): Promise<void> {
    if (selectedTarget === null || viewportBusyRef.current) return
    viewportBusyRef.current = true
    setViewportBusy(true)
    try {
      const reset = await resetViewport(selectedTarget)
      const stillPreviewing = previewSize(selectedTarget) !== null
      if (!reset && stillPreviewing) notify('viewportFailed')
      if (reset || !stillPreviewing) setViewportRevision(previous => previous + 1)
    } finally {
      viewportBusyRef.current = false
      setViewportBusy(false)
    }
  }
  const tools: BrowserToolbarAction[] = []
  if (surface === null) {
    tools.push({ command: 'external', label: t('openWindow'), icon: 'browser-external', run: () => { void openWindow() } })
  }
  tools.push({
    command: 'pointer', label: pointerHidden ? t('showPointer') : t('hidePointer'),
    icon: pointerHidden ? 'browser-pointer-hidden' : 'browser-pointer',
    run: () => { void togglePointer() },
  })
  if (downloads !== null) {
    tools.push({
      command: 'downloads', label: t('downloads'), icon: 'browser-download',
      run: () => { setDownloadsOpen(current => !current) },
    })
  }

  return <section className={css.root} hidden={!shown} aria-label={t('title')}>
    <div className={css.toolbar} ref={toolbar}>
      <Tooltip label={t('back')} side="top"><button type="button" className={css.iconButton}
        aria-label={t('back')} disabled={selected === undefined || view.pending}
        onClick={() => { void move('back') }}><Icon name="browser-back" size={14} /></button></Tooltip>
      <Tooltip label={t('forward')} side="top"><button type="button" className={css.iconButton}
        aria-label={t('forward')} disabled={selected === undefined || view.pending}
        onClick={() => { void move('forward') }}><Icon name="browser-forward" size={14} /></button></Tooltip>
      <Tooltip label={t('reload')} side="top"><button type="button" className={css.iconButton}
        aria-label={t('reload')} disabled={selected === undefined || view.pending}
        onClick={() => { void move('reload') }}><Icon name="browser-reload" size={16} /></button></Tooltip>
      <form className={css.address} onSubmit={(event) => { void submitAddress(event) }}>
        <label htmlFor={`ego-address-${sessionId}-${tab.id}`} className={css.srOnly}>{t('address')}</label>
        <Input id={`ego-address-${sessionId}-${tab.id}`} type="text" inputMode="url" spellCheck={false}
          autoComplete="url" value={address} disabled={view.phase !== 'ready' || view.pending}
          placeholder={t('addressPlaceholder')} aria-invalid={addressError}
          onFocus={() => { setAddressEditing(true) }} onBlur={() => { setAddressEditing(false) }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault()
              event.currentTarget.form?.requestSubmit()
            }
          }}
          onChange={(event) => { setAddress(event.target.value); setAddressError(false) }} />
        <Tooltip label={t('openAddress')} side="top"><button type="submit" className={css.iconButton}
          aria-label={t('openAddress')} disabled={view.phase !== 'ready' || view.pending}>
          <Icon name="browser-go" size={16} /></button></Tooltip>
      </form>
      {!compact && tools.map(tool =>
        <Tooltip key={tool.command} label={tool.label} side="top">
          <button type="button" className={css.iconButton} aria-label={tool.label}
            data-pointer={tool.command === 'pointer' ? (pointerHidden ? 'hidden' : 'shown') : undefined}
            aria-expanded={tool.command === 'downloads' ? downloadsOpen : undefined}
            onClick={tool.run}>
            <Icon name={tool.icon} size={tool.command === 'external' ? 14 : 15} />
            {tool.command === 'downloads' && activeDownloads > 0 && <span className={css.downloadBadge}>{activeDownloads}</span>}
          </button>
        </Tooltip>)}
      <BrowserViewportControls sessionId={sessionId} targetId={selectedTarget} t={t}
        previewing={previewActive} visible={shown} tools={compact ? tools : []} activeDownloads={activeDownloads}
        currentWidth={preview?.width ?? selected?.viewportW ?? null}
        currentHeight={preview?.height ?? selected?.viewportH ?? null}
        disabled={view.pending || view.phase !== 'ready' || viewportBusy}
        overlay={overlay} onPreview={chooseViewport} onExit={exitViewport} />
    </div>
    {addressError && <p className={css.addressError} role="alert">{t('invalidAddress')}</p>}
    <div className={css.stage} ref={stage}>
      <ResponsiveViewport key={previewTarget} t={t} size={downloadsOpen ? null : preview} shown={shown}
        busy={viewportBusy || view.pending} onSize={chooseViewport} onExit={() => { void exitViewport() }}>
        {downloadsOpen
          ? <section className={css.downloadsView} role="group" aria-label={t('downloads')}>
            {/* 原生页面是窗口里的独立视图，盖不住也点不到；这里改由面板自己占满内容区，
              页面让位后空出来的地方就是这份不透明列表，而不是一片白底。 */}
            <header className={css.downloadsHeader}>
              <h2 className={css.downloadsTitle}>{t('downloads')}</h2>
              <Tooltip label={t('closeDownloads')} side="bottom"><button type="button"
                className={css.iconButton} aria-label={t('closeDownloads')}
                onClick={() => { setDownloadsOpen(false) }}>
                <Icon name="workbench-close" size={14} /></button></Tooltip>
            </header>
            {downloadItems.length === 0
              ? <p className={css.downloadsEmpty}>{t('downloadsEmpty')}</p>
              : <ul className={css.downloadList}>{downloadItems.map((item) => {
                const ratio = item.totalBytes > 0
                  ? Math.min(100, Math.round(item.receivedBytes / item.totalBytes * 100)) : 0
                return <li key={item.id} className={css.downloadRow}
                  data-progressing={item.state === 'progressing'}>
                  <span className={css.downloadName} title={item.filename}>{item.filename}</span>
                  <span className={css.downloadState}>
                    {item.state === 'completed' ? t('downloadCompleted')
                      : item.state === 'canceled' ? t('downloadCanceled') : t('downloadProgress')}
                  </span>
                  {item.state === 'progressing' && <span className={css.downloadBar} role="progressbar"
                    aria-valuenow={ratio} aria-valuemin={0} aria-valuemax={100}>
                    <span style={{ width: `${ratio}%` }} /></span>}
                  <span className={css.downloadActions}>
                    {item.state === 'progressing'
                      ? <Tooltip label={t('downloadCancel')} side="bottom"><button type="button"
                        aria-label={t('downloadCancel')} disabled={downloadBusy === item.id}
                        onClick={() => { void downloadAction('cancel', item.id) }}>
                        <Icon name="workbench-close" size={14} /></button></Tooltip>
                      : <Tooltip label={t('downloadReveal')} side="bottom"><button type="button"
                        aria-label={t('downloadReveal')} disabled={downloadBusy === item.id}
                        onClick={() => { void downloadAction('reveal', item.id) }}>
                        <IconFolderOpenOutline16 size={14} /></button></Tooltip>}
                    {item.state !== 'progressing' && <Tooltip label={t('downloadSave')} side="bottom">
                      <button type="button" aria-label={t('downloadSave')} disabled={downloadBusy === item.id}
                        onClick={() => { void downloadAction('save', item.id) }}>
                        <Icon name="browser-download" size={14} /></button></Tooltip>}
                  </span>
                </li>
              })}</ul>}
          </section>
          : <>
            {!presenting && shown && hovered?.href
            && <p className={css.hoverAddress} role="status">{hovered.href}</p>}
            {!presenting && shown && hovered?.title
            && <p className={css.hoverTitle} role="status">{hovered.title}</p>}
            {view.phase === 'loading' && <p role="status" className={css.center}>{t('loading')}</p>}
            {view.phase === 'error' && <div className={css.center} role="alert">
              <span>{t('unavailable')}</span>
              <Button size="sm" variant="outline" onClick={() => { void refresh() }}>{t('refresh')}</Button>
            </div>}
            {view.phase === 'ready' && view.pages.length === 0 && <p className={css.center} role="status">
              {t(viewportBusy ? 'viewportBusy' : 'empty')}
            </p>}
            {view.phase === 'ready' && selected?.humanCheck === true && <p className={css.notice} role="status">
              <IconWarningOutline16 size={14} /><span>{t('humanCheck')}</span>
            </p>}
            {view.phase === 'ready' && view.pages.length > 0 && selected === undefined
            && <p className={css.center}>{t('pageUnavailable')}</p>}
            {!presenting && view.phase === 'ready' && selected !== undefined && (view.relayOff
              ? <p className={css.center}>{t('relayOff')}</p>
              : videoMode
                ? <button type="button" className={css.frameAction} disabled={view.pending}
                  aria-label={t('videoPreview')} style={{ cursor: hovered?.cursor ?? 'default' }}
                  onMouseMove={movePointer} onMouseLeave={() => { hoverVersion.current++; hoverQueue.current = null; setHovered(null) }}
                  onClick={(event) => { void click(event) }} onWheel={(event) => { void wheel(event) }}
                  onKeyDown={(event) => { void key(event) }} onPaste={paste} onCompositionEnd={composed}>
                  <video ref={video} className={css.video} muted autoPlay playsInline
                    aria-label={t('videoPreview')} />
                </button>
                : frame === null ? <p className={css.center}>{t('noFrame')}</p>
                  : <button type="button" className={css.frameAction} disabled={view.pending}
                    aria-label={t('preview')} style={{ cursor: hovered?.cursor ?? 'default' }}
                    onMouseMove={movePointer} onMouseLeave={() => { hoverVersion.current++; hoverQueue.current = null; setHovered(null) }}
                    onClick={(event) => { void click(event) }} onWheel={(event) => { void wheel(event) }}
                    onKeyDown={(event) => { void key(event) }} onPaste={paste} onCompositionEnd={composed}>
                    <img ref={image} className={css.frame} src={frame.src} alt={t('preview')} draggable={false}
                      onLoad={() => { setLoadedSrc(frame.src) }} onError={() => { setLoadedSrc(null) }} />
                  </button>)}
            {videoFailed && videoOffered && <p className={css.videoNotice} role="status">
              {t('videoFallback')}
            </p>}
          </>}
      </ResponsiveViewport>
    </div>
    {notice !== null && <Toast key={notice.id} text={t(notice.key)} overlay={overlay}
      onDone={() => { setNotice(null) }} />}
  </section>
}
