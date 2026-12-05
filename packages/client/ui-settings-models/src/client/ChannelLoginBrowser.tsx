/**
 * 「登录渠道」弹窗里的内嵌浏览器视图。
 *
 * 桌面端把页面放进窗口自己的原生视图（preload 提供的 `codingDesktop.egoBrowser`），
 * 用户在页面里直接操作、输入由原生视图自己处理——这就是这里的「webview 模式」；
 * Web 与 CLI 没有这个入口，退回按帧流绘制并转发人工输入。两条路径的登录判定与凭据
 * 读取都在 Host 侧，组件不读页面内容，也不把任何凭据带回客户端。
 *
 * 原生入口与 `ui-browser-ego` 的 `native.ts` 是同一个 preload 桥；这里直接读
 * `globalThis` 而不是跨插件值导入，客户端包之间不建立值依赖。
 */

import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type CompositionEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent, type ReactNode, type WheelEvent } from 'react'
import { IconLoadingOutline16, IconRefreshOutline16 } from 'coding-client-ui-icons'
import styles from './ModelsSection.module.css'

/** 一次取帧的间隔（毫秒）；登录页多为静态画面，不需要更快。 */
const FRAME_INTERVAL_MS = 400

/** 桌面壳的原生呈现入口：只接受页面标识与矩形，不传递页面内容。 */
/** 原生呈现请求：页面标识、显隐与相对窗口内容区的矩形。 */
interface NativePresentRequest {
  targetId: string
  visible: boolean
  bounds: { x: number; y: number; width: number; height: number }
}

interface NativeSurface {
  present(request: NativePresentRequest): Promise<unknown>
}

/**
 * 读取桌面端原生呈现入口。
 * @returns 桌面壳提供了该能力时为入口对象，否则为 null（走帧流）。
 */
function nativeSurface(): NativeSurface | null {
  const desktop = (globalThis as { codingDesktop?: { egoBrowser?: unknown } }).codingDesktop
  const candidate = desktop?.egoBrowser
  if (typeof candidate !== 'object' || candidate === null) return null
  const present = (candidate as { present?: unknown }).present
  if (typeof present !== 'function') return null
  return { present: input => (present as NativeSurface['present']).call(candidate, input) }
}

/** 撤回原生视图时上报的空矩形。 */
const EMPTY_BOUNDS = { x: 0, y: 0, width: 0, height: 0 } as const

/** 允许转发的导航键；其余按键不进入页面，避免把弹窗快捷键送进网页。 */
const NAVIGATION_KEYS: Readonly<Record<string, number>> = {
  Enter: 13, Backspace: 8, Delete: 46, Home: 36, End: 35,
  ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40,
}

/** 画面不可用时的三种可区分状态，各对应不同的下一步。 */
export type BrowserStage = 'opening' | 'ready' | 'unavailable'

/** 内嵌浏览器视图的属性。 */
export interface ChannelLoginBrowserProps {
  /** Host 返回的浏览器身份；页面与登录态都留在它自己的空间里。 */
  sessionId: string
  /** 控制台根地址；同源页面优先，避免显示这个身份里遗留的其它页面。 */
  baseUrl: string
  /** 分区文案。 */
  t: (key: 'loginBrowserOpening' | 'loginBrowserUnavailable' | 'loginBrowserReload' | 'loginBrowserPreview') => string
}

/** 页面目录里的一项；Host 已按身份过滤。 */
interface BrowserPage {
  targetId: string
  url: string
  viewportW: number | null
  viewportH: number | null
}

/** 当前帧；`src` 是可直接赋给 img 的受控 data URL。 */
interface BrowserFrame {
  targetId: string
  src: string
  width: number
  height: number
  ts: number
}

/** 校验页面目录里的一项；形状不对时返回 null，由调用方丢弃整份目录。 */
function pageOf(value: unknown): BrowserPage | null {
  if (value === null || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  if (typeof raw.targetId !== 'string' || typeof raw.url !== 'string') return null
  return {
    targetId: raw.targetId,
    url: raw.url,
    viewportW: typeof raw.viewportW === 'number' ? raw.viewportW : null,
    viewportH: typeof raw.viewportH === 'number' ? raw.viewportH : null,
  }
}

/** 两个地址是否同源；解析失败时视为不同源。 */
function sameOrigin(left: string, right: string): boolean {
  try { return new URL(left).origin === new URL(right).origin } catch { return false }
}

/** 校验一帧画面；只接受受限 base64 与正整数视口。 */
function frameOf(value: unknown): BrowserFrame | null {
  if (value === null || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  if (typeof raw.targetId !== 'string' || typeof raw.data !== 'string' || raw.data.length === 0
    || typeof raw.vw !== 'number' || typeof raw.vh !== 'number'
    || typeof raw.ts !== 'number' || !Number.isSafeInteger(raw.ts)) return null
  const mime = raw.mime === 'image/webp' ? 'image/webp' : raw.mime === 'image/png' ? 'image/png' : 'image/jpeg'
  return { targetId: raw.targetId, src: `data:${mime};base64,${raw.data}`, width: raw.vw, height: raw.vh, ts: raw.ts }
}

/**
 * 绘制内嵌浏览器视图并转发人工输入。
 * @param props - 浏览器身份与文案。
 * @returns 画面、刷新入口或不可用提示。
 */
export function ChannelLoginBrowser({ sessionId, baseUrl, t }: ChannelLoginBrowserProps): ReactNode {
  const [stage, setStage] = useState<BrowserStage>('opening')
  const [page, setPage] = useState<BrowserPage | null>(null)
  const [frame, setFrame] = useState<BrowserFrame | null>(null)
  const image = useRef<HTMLImageElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const epoch = useRef(0)
  const inputQueue = useRef(Promise.resolve())
  const reportedSize = useRef<string>('')
  // 桌面端有原生呈现入口时就不再画帧：那是同一次会话里更省、也能直接输入的显示方式。
  const surface = useRef<NativeSurface | null>(nativeSurface())
  const native = surface.current !== null

  const loadPages = useCallback(async (): Promise<BrowserPage | null> => {
    const generation = epoch.current
    try {
      const response = await fetch(`/api/ego/spaces?${new URLSearchParams({ sessionId }).toString()}`, { cache: 'no-store' })
      if (!response.ok) throw new Error('page list unavailable')
      const payload: unknown = await response.json()
      if (generation !== epoch.current) return null
      if (payload === null || typeof payload !== 'object' || !Array.isArray((payload as { spaces?: unknown }).spaces)) {
        throw new Error('invalid page list')
      }
      const pages = (payload as { spaces: unknown[] }).spaces.map(pageOf)
        .filter((entry): entry is BrowserPage => entry !== null)
      // 这个身份的空间里可能留着上一次向导的页面；控制台同源的页面才是要显示的那张。
      const own = pages.find(entry => sameOrigin(entry.url, baseUrl))
      const first = own ?? pages.find(entry => entry.url !== 'about:blank') ?? pages[0] ?? null
      setPage(first)
      setStage(first === null ? 'unavailable' : 'ready')
      return first
    } catch {
      if (generation === epoch.current) setStage('unavailable')
      return null
    }
  }, [sessionId, baseUrl])

  // 目录与画面都由本组件自己轮询：登录页只需要一张活动页，不必为它开一条 SSE。
  useEffect(() => {
    epoch.current++
    const generation = epoch.current
    let timer: ReturnType<typeof setTimeout> | null = null
    const lifecycle = { stopped: false }
    // 读生命周期要走函数：跨 await 之后 TS 的控制流收窄会认为它仍停在旧值。
    const alive = (): boolean => !lifecycle.stopped && generation === epoch.current
    const tick = async (): Promise<void> => {
      const current = await loadPages()
      if (!alive()) return
      // 原生视图自己显示页面，不需要再取帧。
      if (current !== null && !native) {
        try {
          const url = `/api/ego/frame?${new URLSearchParams({ sessionId, targetId: current.targetId }).toString()}`
          const response = await fetch(url, { cache: 'no-store' })
          if (response.ok) {
            const next = frameOf(await response.json() as unknown)
            if (alive() && next !== null && next.targetId === current.targetId) {
              setFrame(previous => previous !== null && next.ts <= previous.ts ? previous : next)
            }
          }
        } catch { /* 下一轮重试；页面归属仍由 Host 复核。 */ }
      }
      if (alive()) timer = setTimeout(() => { void tick() }, FRAME_INTERVAL_MS)
    }
    void tick()
    return () => {
      lifecycle.stopped = true
      epoch.current++
      if (timer !== null) clearTimeout(timer)
    }
  }, [loadPages, sessionId, native])

  /**
   * 原生模式下把页面按占位区的位置呈现出来。
   *
   * 矩形相对窗口内容区，弹窗滚动或窗口尺寸变化都要重新上报；组件卸载时撤回，
   * 否则页面会留在已经关掉的弹窗下面。
   */
  useEffect(() => {
    const entry = surface.current
    const node = stageRef.current
    const targetId = page?.targetId
    if (entry === null || node === null || targetId === undefined) return
    let timer: ReturnType<typeof setTimeout> | null = null
    let last = ''
    const send = (visible: boolean, bounds: NativePresentRequest['bounds']): void => {
      const key = `${targetId}|${String(visible)}|${String(bounds.x)},${String(bounds.y)},${String(bounds.width)},${String(bounds.height)}`
      if (key === last) return
      last = key
      void entry.present({ targetId, visible, bounds }).catch(() => undefined)
    }
    const report = (): void => {
      const rect = node.getBoundingClientRect()
      const bounds = {
        x: Math.round(rect.left), y: Math.round(rect.top),
        width: Math.round(rect.width), height: Math.round(rect.height),
      }
      // 放不下时撤回：留着旧矩形会把页面压在别的控件上。
      if (bounds.width < 1 || bounds.height < 1) send(false, EMPTY_BOUNDS)
      else send(true, bounds)
    }
    const schedule = (): void => {
      if (timer !== null) clearTimeout(timer)
      timer = setTimeout(() => { timer = null; report() }, 60)
    }
    report()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule)
    observer?.observe(node)
    // 弹窗内容可滚动：滚动容器变化时占位区相对窗口的位置也变了。
    document.addEventListener('scroll', schedule, true)
    globalThis.addEventListener('resize', schedule)
    return () => {
      if (timer !== null) clearTimeout(timer)
      observer?.disconnect()
      document.removeEventListener('scroll', schedule, true)
      globalThis.removeEventListener('resize', schedule)
      void entry.present({ targetId, visible: false, bounds: EMPTY_BOUNDS }).catch(() => undefined)
    }
  }, [page?.targetId])

  // 画面容器尺寸变化时同步给 Host，让采集视口与弹窗里的显示区域一致。
  useEffect(() => {
    const node = stageRef.current
    if (node === null || page === null || native) return
    const report = (): void => {
      const width = Math.round(node.clientWidth)
      const height = Math.round(node.clientHeight)
      if (width < 320 || height < 200) return
      const key = `${page.targetId}|${String(width)}|${String(height)}`
      if (key === reportedSize.current) return
      reportedSize.current = key
      void fetch('/api/ego/viewport', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId, targetId: page.targetId, width, height, pixelRatio: 1 }),
      }).catch(() => undefined)
    }
    report()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(report)
    observer.observe(node)
    return () => { observer.disconnect() }
  }, [page, sessionId, native])

  const send = useCallback((input: Record<string, unknown>): Promise<boolean> => {
    if (page === null) return Promise.resolve(false)
    const body = JSON.stringify({ sessionId, targetId: page.targetId, ...input })
    const next = inputQueue.current.then(async () => {
      try {
        const response = await fetch('/api/ego/input', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body,
        })
        return response.ok
      } catch { return false }
    })
    inputQueue.current = next.then(() => undefined, () => undefined)
    return next
  }, [page, sessionId])

  /** 把指针位置换算成页面视口坐标；落在留白里时返回 null。 */
  const pointOf = (event: MouseEvent<HTMLButtonElement> | WheelEvent<HTMLButtonElement>): { x: number; y: number } | null => {
    const node = image.current
    if (node === null || frame === null) return null
    const rect = node.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0 || node.naturalWidth <= 0 || node.naturalHeight <= 0) return null
    const scale = Math.min(rect.width / node.naturalWidth, rect.height / node.naturalHeight)
    const width = node.naturalWidth * scale
    const height = node.naturalHeight * scale
    const x = event.clientX - rect.left - (rect.width - width) / 2
    const y = event.clientY - rect.top - (rect.height - height) / 2
    if (x < 0 || y < 0 || x >= width || y >= height) return null
    return {
      x: Math.min(frame.width - 1, Math.floor(x * frame.width / width)),
      y: Math.min(frame.height - 1, Math.floor(y * frame.height / height)),
    }
  }

  const click = async (event: MouseEvent<HTMLButtonElement>): Promise<void> => {
    const current = pointOf(event)
    if (current === null) return
    if (!await send({ type: 'mousePressed', ...current, button: 'left', buttons: 1, clickCount: 1 })) return
    await send({ type: 'mouseReleased', ...current, button: 'left', buttons: 0, clickCount: 1 })
  }

  const wheel = async (event: WheelEvent<HTMLButtonElement>): Promise<void> => {
    if (event.deltaY === 0) return
    const current = pointOf(event)
    if (current === null) return
    event.preventDefault()
    const deltaY = Math.max(-2000, Math.min(2000, Math.round(event.deltaY)))
    await send({ type: 'mouseWheel', ...current, deltaX: 0, deltaY })
  }

  const key = async (event: ReactKeyboardEvent<HTMLButtonElement>): Promise<void> => {
    if (frame === null || event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing) return
    if (event.key === 'Tab' || event.key === 'Escape') return
    if (event.key.length === 1) {
      event.preventDefault()
      await send({ type: 'insertText', text: event.key })
      return
    }
    const code = NAVIGATION_KEYS[event.key]
    if (code === undefined) return
    event.preventDefault()
    const fields = { key: event.key, code: event.key, windowsVirtualKeyCode: code }
    if (await send({ type: 'keyDown', ...fields })) await send({ type: 'keyUp', ...fields })
  }

  const insert = (text: string): void => {
    if (frame === null || text.length === 0 || text.length > 2000) return
    void send({ type: 'insertText', text })
  }

  if (stage === 'unavailable') {
    return (
      <div className={styles['loginBrowserNotice']} role="alert">
        <p>{t('loginBrowserUnavailable')}</p>
        <button type="button" className={styles['secondaryButton']} onClick={() => { void loadPages() }}>
          <IconRefreshOutline16 size={14} />{t('loginBrowserReload')}
        </button>
      </div>
    )
  }

  return (
    <div ref={stageRef} className={styles['loginBrowserStage']}>
      {/* 原生模式下页面由桌面壳画在这块占位区上；这里只在等到页面之前显示一句进度。 */}
      {frame === null && (!native || stage === 'opening') ? (
        <p className={styles['loginBrowserLoading']}><IconLoadingOutline16 size={16} />{t('loginBrowserOpening')}</p>
      ) : frame === null ? null : (
        <button type="button" className={styles['loginBrowserFrame']} aria-label={t('loginBrowserPreview')}
          onClick={(event) => { void click(event) }}
          onWheel={(event) => { void wheel(event) }}
          onKeyDown={(event) => { void key(event) }}
          onPaste={(event: ClipboardEvent<HTMLButtonElement>) => {
            event.preventDefault()
            insert(event.clipboardData.getData('text/plain'))
          }}
          onCompositionEnd={(event: CompositionEvent<HTMLButtonElement>) => { insert(event.data) }}>
          <img ref={image} className={styles['loginBrowserImage']} src={frame.src} alt="" draggable={false} />
        </button>
      )}
    </div>
  )
}
