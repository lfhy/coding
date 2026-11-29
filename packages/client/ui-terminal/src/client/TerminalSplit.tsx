/** 终端分屏树：递归渲染分组，并在每个分屏节点上提供可拖拽、可键盘调整的分隔条。 */
import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import type { TerminalLayoutNode } from './terminal-layout.ts'
import css from './TerminalSplit.module.css'

/** 键盘每按一次方向键调整的比例。 */
const KEYBOARD_STEP = 0.02

/** 分屏树属性：分屏节点把拖动结果回传给页面状态。 */
export interface TerminalSplitProps {
  node: TerminalLayoutNode
  /** 从根到当前节点的子树下标序列。 */
  path: readonly number[]
  renderPane: (paneId: string) => ReactNode
  onRatio: (path: readonly number[], ratio: number) => void
  /** 分隔条的可访问名称。 */
  label: string
}

/**
 * 递归渲染分屏树。
 * @param props - 当前节点、路径、分组渲染器与比例回调。
 * @returns 叶子分组或带分隔条的分屏容器。
 */
export function TerminalSplit({ node, path, renderPane, onRatio, label }: TerminalSplitProps): ReactNode {
  if (node.kind === 'pane') return renderPane(node.paneId)
  return <SplitBranch node={node} path={path} renderPane={renderPane} onRatio={onRatio} label={label} />
}

/** 一个分屏节点：两侧子树按比例伸缩，中间的分隔条负责拖动与键盘调整。 */
function SplitBranch({ node, path, renderPane, onRatio, label }: TerminalSplitProps & {
  node: Extract<TerminalLayoutNode, { kind: 'split' }>
}) {
  const container = useRef<HTMLDivElement>(null)
  const [dragging, setDragging] = useState(false)

  /** 指针拖动：按容器实测尺寸换算比例，拖动期间冻结在同一个容器矩形上。 */
  const startDrag = (event: PointerEvent<HTMLDivElement>): void => {
    const element = container.current
    /* v8 ignore next -- 分隔条与容器同时渲染，拖动时 ref 必然已设置。 */
    if (element === null) return
    const rect = element.getBoundingClientRect()
    const horizontal = node.orientation === 'row'
    const span = horizontal ? rect.width : rect.height
    if (span === 0) return
    event.preventDefault()
    setDragging(true)
    const move = (moveEvent: globalThis.PointerEvent): void => {
      const offset = horizontal ? moveEvent.clientX - rect.left : moveEvent.clientY - rect.top
      onRatio(path, offset / span)
    }
    const finish = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      setDragging(false)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
  }

  /** 键盘调整：方向键沿分屏方向移动分隔条，聚焦分隔条时不需要指针。 */
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const horizontal = node.orientation === 'row'
    const decrease = horizontal ? 'ArrowLeft' : 'ArrowUp'
    const increase = horizontal ? 'ArrowRight' : 'ArrowDown'
    if (event.key !== decrease && event.key !== increase) return
    event.preventDefault()
    onRatio(path, node.ratio + (event.key === decrease ? -KEYBOARD_STEP : KEYBOARD_STEP))
  }

  return <div className={css.split} data-orientation={node.orientation}
    data-dragging={dragging ? '' : undefined} ref={container}>
    <div className={css.branch} style={{ flexGrow: node.ratio }}>
      <TerminalSplit node={node.children[0]} path={[...path, 0]} renderPane={renderPane}
        onRatio={onRatio} label={label} />
    </div>
    <div className={css.divider} role="separator" tabIndex={0}
      aria-label={label} aria-orientation={node.orientation === 'row' ? 'vertical' : 'horizontal'}
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(node.ratio * 100)}
      onPointerDown={startDrag} onKeyDown={onKeyDown}>
      <span className={css.handle} aria-hidden="true" />
    </div>
    <div className={css.branch} style={{ flexGrow: 1 - node.ratio }}>
      <TerminalSplit node={node.children[1]} path={[...path, 1]} renderPane={renderPane}
        onRatio={onRatio} label={label} />
    </div>
  </div>
}
