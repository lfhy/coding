/**
 * 「登录渠道」弹窗里的内嵌浏览器视图：显示设置页专用身份的活动页画面，
 * 并把点击、滚轮、按键与粘贴转发给 Host。
 *
 * 只做画面与输入两件事：登录状态的判定与凭据读取都在 Host 侧，这里不读页面内容，
 * 也不把任何凭据带回客户端。
 */

import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type CompositionEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent, type ReactNode, type WheelEvent } from 'react'
import { IconLoadingOutline16, IconRefreshOutline16 } from 'coding-client-ui-icons'
import styles from './ModelsSection.module.css'

/** 一次取帧的间隔（毫秒）；登录页多为静态画面，不需要更快。 */
const FRAME_INTERVAL_MS = 400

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
      if (current !== null) {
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
  }, [loadPages, sessionId])

  // 画面容器尺寸变化时同步给 Host，让采集视口与弹窗里的显示区域一致。
  useEffect(() => {
    const node = stageRef.current
    if (node === null || page === null) return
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
  }, [page, sessionId])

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
      {frame === null
        ? <p className={styles['loginBrowserLoading']}><IconLoadingOutline16 size={16} />{t('loginBrowserOpening')}</p>
        : (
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
