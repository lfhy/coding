/** 浏览器预览的边框只改变网页的显示矩形。原有图片、视频和原生页面始终使用同一块内容区。 */
import { useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react'
import type { PropsLocale } from 'coding-client-ui-slots'
import type { NS } from './locales.ts'
import { ViewportToolbar } from './ViewportToolbar.tsx'
import {
  resizeViewport, viewportLayout, VIEWPORT_GRIP, VIEWPORT_LIMITS, type BrowserViewportChoice, type ViewportEdge,
} from './viewport-layout.ts'
import css from './ResponsiveViewport.module.css'

interface Props extends PropsLocale<typeof NS> {
  children: ReactNode
  size: BrowserViewportChoice | null
  shown: boolean
  busy: boolean
  onSize: (size: BrowserViewportChoice) => Promise<void>
  onExit: () => void
}

interface Drag {
  edge: ViewportEdge
  id: number
  x: number
  y: number
  size: BrowserViewportChoice
  scale: number
}

const edges = ['left', 'right', 'bottom', 'bottom-left', 'bottom-right'] as const

/**
 * 在页面尺寸预览期间提供尺寸编辑和拖动。预览关闭后保留原媒体元素及输入焦点。
 * @param props 当前目标的实测尺寸、页面和提交操作。
 * @returns 带可选尺寸栏、可滚动预览和缩放手柄的画面容器。
 */
export function ResponsiveViewport({ children, size, shown, busy, onSize, onExit, t }: Props) {
  const canvas = useRef<HTMLDivElement>(null)
  const port = useRef<HTMLDivElement>(null)
  const [area, setArea] = useState<BrowserViewportChoice | null>(null)
  const [zoom, setZoom] = useState<number | null>(null)
  const [gutter, setGutter] = useState(0)
  const [pending, setPending] = useState<BrowserViewportChoice | null>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  const active = size !== null
  const desired = size && (pending ?? size)
  const layout = desired && area && viewportLayout(area, desired, drag?.scale ?? zoom, gutter)
  const scale = layout?.scale ?? 1
  const overflowing = layout && (layout.width > layout.visibleWidth || layout.height > layout.visibleHeight)
  const queue = useRef<BrowserViewportChoice | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>()
  const running = useRef(false)
  const revision = useRef(0)
  useLayoutEffect(() => {
    if (!active) setZoom(null)
    setPending(null)
    setDrag(null)
    const node = canvas.current
    if (!shown || !active || !node) return
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = node
      if (width && height) setArea(previous =>
        previous?.width === width && previous.height === height ? previous : { width, height })
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(node)
    return () => {
      observer?.disconnect()
      revision.current++
      clearTimeout(timer.current)
      timer.current = undefined
      running.current = false
      queue.current = null
    }
  }, [active, shown])
  useLayoutEffect(() => {
    const node = port.current
    if (node && overflowing) setGutter(Math.max(node.offsetWidth - node.clientWidth, node.offsetHeight - node.clientHeight))
  }, [overflowing])
  useLayoutEffect(() => {
    const node = port.current
    if (node && !drag) { node.scrollLeft = 0; node.scrollTop = 0 }
  }, [active, zoom, drag])

  // 单次拖动可能跨越多次 Host 往返。只保留最后一个待提交尺寸，松手时立即提交。
  const flush = async (): Promise<void> => {
    clearTimeout(timer.current)
    timer.current = undefined
    if (running.current || !queue.current) return
    const current = revision.current
    running.current = true
    try {
      while (current === revision.current && queue.current) {
        const next = queue.current
        queue.current = null
        await onSize(next)
      }
    } finally {
      if (current === revision.current) {
        running.current = false
        setPending(null)
      }
    }
  }
  const change = (next: BrowserViewportChoice, defer = false): void => {
    if (!desired || (next.width === desired.width && next.height === desired.height)) return
    setPending(next)
    queue.current = next
    if (!defer) void flush()
    else if (!running.current && timer.current === undefined) {
      timer.current = setTimeout(() => { void flush() }, 90)
    }
  }
  const grip = (edge: ViewportEdge) => {
    if (!desired) return null
    const corner = edge.startsWith('bottom-')
    const horizontal = edge !== 'bottom'
    const axis = horizontal ? 'width' : 'height'
    const [min, max] = VIEWPORT_LIMITS[axis]
    const label = t(edge === 'left' ? 'viewportResizeLeft' : edge === 'right' ? 'viewportResizeRight'
      : edge === 'bottom' ? 'viewportResizeBottom' : 'viewportResizeCorner')
    const move = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.id || edge !== drag.edge) return
      change(resizeViewport(drag.size, edge, event.clientX - drag.x, event.clientY - drag.y, drag.scale), true)
    }
    const end = (event: PointerEvent) => {
      if (!drag || drag.id !== event.pointerId || drag.edge !== edge) return
      setDrag(null)
      void flush()
    }
    return <div key={edge} data-viewport-grip={edge} className={css.grip} title={label}
      {...corner ? { 'aria-hidden': true } : {
        role: 'separator', tabIndex: 0, 'aria-label': label, 'aria-orientation': horizontal ? 'vertical' as const : 'horizontal' as const,
        'aria-valuenow': desired[axis], 'aria-valuemin': min, 'aria-valuemax': max,
      }}
      onPointerDown={(event) => {
        if (event.button !== 0 || drag) return
        event.preventDefault()
        if (!corner) event.currentTarget.focus({ preventScroll: true })
        event.currentTarget.setPointerCapture(event.pointerId)
        setDrag({ id: event.pointerId, edge, x: event.clientX, y: event.clientY, size: desired, scale })
      }}
      onPointerMove={move} onPointerUp={(event) => { move(event); end(event) }}
      onPointerCancel={end} onLostPointerCapture={end}
      onKeyDown={(event) => {
        if (corner || event.altKey || event.metaKey || event.ctrlKey) return
        const step = event.shiftKey ? 10 : 1
        const start = horizontal ? 'ArrowLeft' : 'ArrowUp'
        const stop = horizontal ? 'ArrowRight' : 'ArrowDown'
        const delta = event.key === start ? -step : event.key === stop ? step : 0
        if (!delta) return
        event.preventDefault()
        const value = desired[axis] + (edge === 'left' ? -delta : delta)
        change({ ...desired, [axis]: Math.max(min, Math.min(value, max)) })
      }} />
  }

  return <div className={css.root} data-responsive-preview={active || undefined}
    style={{ '--viewport-grip': `${String(VIEWPORT_GRIP)}px` } as CSSProperties}>
    {desired && <ViewportToolbar size={desired} scale={scale} t={t} busy={busy || pending !== null}
      onSize={(next) => { change(next) }} zoom={zoom} onZoom={setZoom} onExit={onExit} />}
    <div className={css.canvas} ref={canvas} data-dragging={drag?.edge}
      onWheel={(event) => {
        const node = port.current
        if (!overflowing || !node || node.contains(event.target as Node)) return
        // 指针位于边框或留白上时，只平移预览窗口，不向网页发送滚动。
        const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? node.clientHeight : 1
        const horizontal = event.shiftKey || layout.height <= layout.visibleHeight
        node.scrollLeft += (event.deltaX || (horizontal ? event.deltaY : 0)) * unit
        if (!horizontal) node.scrollTop += event.deltaY * unit
      }}>
      <div className={css.rim} style={layout ? {
        width: layout.visibleWidth, height: layout.visibleHeight,
        marginLeft: Math.max(0, Math.floor((area.width - layout.visibleWidth) / 2) - VIEWPORT_GRIP),
      } : undefined}>
        <div className={css.port} ref={port} data-viewport-window="" tabIndex={overflowing ? 0 : undefined}>
          <div className={css.page} data-viewport-page=""
            style={layout ? { width: layout.width, height: layout.height } : undefined}>
            {children}
          </div>
        </div>
        {desired && edges.map(grip)}
      </div>
    </div>
  </div>
}
