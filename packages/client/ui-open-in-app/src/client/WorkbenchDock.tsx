/** 右侧栏只绘制独立面板和拖动手势，布局与业务资源的生存期分别归 DockKit 和会话 store。 */
import { useCallback, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { FLOAT_MIN_SIZE } from '@deepseek-ai/dsh-client-ui-dockkit/src/client/engine/constraints.ts'
import { legalFloatRect, movedRect, resizedRect } from '@deepseek-ai/dsh-client-ui-dockkit/src/client/engine/geometry.ts'
import type { PropsLocale } from 'coding-client-ui-slots'
import type { DockCommand, FloatRect, PaneNode } from './dock.ts'
import type { NS } from './locales.ts'
import css from './WorkbenchDock.module.css'

type Arrange = (command: DockCommand) => void

/**
 * 在两个分栏或浮窗之间移动原有容器。React 的 portal 目标和组件 key 不变，终端无需重连。
 * @param props 停放或展示正文的位置及其组件。
 * @returns 容器第一次接入 DOM 后才启动的正文。
 */
export function RetainedContent({ destination, children }: { destination: string; children: ReactNode }): ReactNode {
  const [root] = useState(() => document.createElement('div'))
  const [ready, setReady] = useState(false)
  useLayoutEffect(() => {
    const target = document.getElementById(destination)
    if (!target) return
    root.className = css.content ?? ''
    if (root.parentElement === target) return
    if (root.isConnected && typeof target.moveBefore === 'function') target.moveBefore(root, null)
    else target.append(root)
    setReady(true)
  }, [destination, root])
  useLayoutEffect(() => () => { root.remove() }, [root])
  return ready ? createPortal(children, root) : null
}

/** 直接以父栏的当前矩形换算比例，键盘方向键与拖动共用同一条最小宽度规则。
 * @param props 左栏占比、布局动作和读屏名称。
 * @returns 可拖动的水平分栏边界。
 */
export function DockDivider({ fraction, arrange, label }: { fraction: number; arrange: Arrange; label: string }) {
  const drag = useRef<number>()
  const resize = (node: HTMLElement, ratio: number): void => {
    const width = node.parentElement?.clientWidth
    if (!width) return
    const min = Math.min(.5, 320 / width)
    arrange({ type: 'resize', fraction: Math.max(min, Math.min(1 - min, ratio)) })
  }
  const pointer = (event: PointerEvent<HTMLDivElement>): void => {
    if (drag.current !== event.pointerId) return
    const bounds = event.currentTarget.parentElement?.getBoundingClientRect()
    if (bounds?.width) resize(event.currentTarget, (event.clientX - bounds.left) / bounds.width)
  }
  return <div role="separator" tabIndex={0} aria-orientation="vertical" aria-label={label}
    aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(fraction * 100)}
    className={css.divider} data-dockkit-divider=""
    onKeyDown={(event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home') return
      event.preventDefault()
      resize(event.currentTarget, event.key === 'Home' ? .5 : fraction + (event.key === 'ArrowLeft' ? -.04 : .04))
    }}
    onDoubleClick={() => { arrange({ type: 'resize', fraction: .5 }) }}
    onPointerDown={(event) => {
      if (event.button !== 0) return
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = event.pointerId
    }}
    onPointerMove={pointer}
    onPointerUp={(event) => { pointer(event); drag.current = undefined }}
    onLostPointerCapture={() => { drag.current = undefined }} />
}

interface PaneProps extends PropsLocale<typeof NS> {
  pane: PaneNode
  index: number
  active: boolean
  children: ReactNode
  arrange: Arrange
  hostId: string
}

/**
 * 停靠面板使用网格轨道，浮动面板使用窗口坐标并避开底栏。
 * @param props 当前面板、其可见顺序及标题和正文。
 * @returns 一个可聚焦的内容宿主。
 */
export function WorkbenchPane({ pane, active, index, children, arrange, hostId, t }: PaneProps): ReactNode {
  const drag = useRef<{ id: number; x: number; y: number; start: FloatRect; resize: boolean }>()
  const [bounds, setBounds] = useState({ top: 0, width: window.innerWidth, height: window.innerHeight })
  const floating = pane.host === 'float'
  const focus = useCallback(() => {
    if (!active) arrange({ type: 'focusPane', paneId: pane.id })
  }, [active, arrange, pane.id])
  useLayoutEffect(() => {
    if (!floating) return
    const frame = document.querySelector<HTMLElement>('[data-window-frame]')
    const measure = () => {
      const bottom = frame?.hasAttribute('data-bottom-open')
        ? Number.parseFloat(frame.style.getPropertyValue('--layout-bottom-height')) : 0
      setBounds({ top: 0, width: window.innerWidth, height: Math.max(80, window.innerHeight - (bottom || 0) - 8) })
    }
    measure()
    window.addEventListener('resize', measure)
    const observer = new MutationObserver(measure)
    if (frame) observer.observe(frame, { attributes: true, attributeFilter: ['style', 'data-bottom-open'] })
    return () => { window.removeEventListener('resize', measure); observer.disconnect() }
  }, [floating])
  const content = <>
    {children}
    <div className={css.layer} id={hostId} />
  </>
  if (!floating || !pane.rect) return <div className={css.pane} style={{ gridColumn: index * 2 + 1 }}
    data-dockkit-pane={pane.id} data-dockkit-pane-active={active || undefined} data-dockkit-column={index}
    onPointerDownCapture={focus} onClickCapture={focus} onFocusCapture={focus}>{content}</div>
  const rect = legalFloatRect(pane.rect, bounds)
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const request = drag.current
    if (request?.id !== event.pointerId) return
    const dx = event.clientX - request.x
    const dy = event.clientY - request.y
    const next = request.resize ? resizedRect(request.start, dx, dy, FLOAT_MIN_SIZE) : movedRect(request.start, dx, dy)
    arrange({ type: 'resizeFloat', paneId: pane.id, rect: legalFloatRect(next, bounds) })
  }
  return createPortal(<div className={css.floating} data-dockkit-float={pane.id} data-dockkit-float-active={active || undefined}
    style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height, zIndex: 24 + index }}
    onPointerDownCapture={focus} onClickCapture={focus} onFocusCapture={focus}
    onPointerDown={(event) => {
      if (event.button !== 0 || !(event.target instanceof Element)) return
      const resize = event.target.hasAttribute('data-dockkit-float-resize')
      if (!resize && (!event.target.closest('header') || event.target.closest('button:not([role="tab"]), input'))) return
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { id: event.pointerId, start: rect, resize, x: event.clientX, y: event.clientY }
    }}
    onPointerMove={move}
    onPointerUp={(event) => { move(event); drag.current = undefined }}
    onLostPointerCapture={() => { drag.current = undefined }}>
    {content}
    <div data-dockkit-float-resize="" role="separator" tabIndex={0} aria-label={t('dock.resizeFloat')}
      aria-valuenow={Math.round(rect.width)} aria-orientation="vertical" className={css.handle}
      onKeyDown={(event) => {
        const dx = event.key === 'ArrowRight' ? 16 : event.key === 'ArrowLeft' ? -16 : 0
        const dy = event.key === 'ArrowDown' ? 16 : event.key === 'ArrowUp' ? -16 : 0
        if (!dx && !dy) return
        event.preventDefault()
        arrange({ type: 'resizeFloat', paneId: pane.id,
          rect: legalFloatRect(resizedRect(rect, dx, dy, FLOAT_MIN_SIZE), bounds) })
      }} />
  </div>, document.body)
}
