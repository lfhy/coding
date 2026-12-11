/** 流程图画布：SVG 绘制节点与正交连线，拖动节点改用手动位置。 */
import { useId, useMemo, useRef } from 'react'
import type { KeyboardEvent, PointerEvent } from 'react'
import clsx from 'clsx'
import type { PropsLocale } from 'coding-client-ui-slots'
import type { NS } from './locales.ts'
import {
  arrowHead, arrowTip, LABEL_LINE_HEIGHT, nodeRect, routeEdge, textOffset, wrapLabel,
  type FlowchartLayout, type Placement, type Rect,
} from './flowchart-graph.ts'
import type { FlowchartDocument, FlowchartEdgeId, FlowchartNode, FlowchartNodeId } from './wire.ts'
import css from './FlowchartEditor.module.css'

/** 画布上唯一可以被选中的对象；空白处点击后为 `null`。 */
export type FlowchartSelection =
  | { readonly type: 'node'; readonly id: FlowchartNodeId }
  | { readonly type: 'edge'; readonly id: FlowchartEdgeId }
  | null

interface CanvasProps extends PropsLocale<typeof NS> {
  document: FlowchartDocument
  layout: FlowchartLayout
  selected: FlowchartSelection
  /** 连线模式：点击节点只选中或连线，不开始拖动。 */
  connectMode: boolean
  /** 连线模式下已选中的起点节点。 */
  connecting: FlowchartNodeId | null
  onSelect: (selection: FlowchartSelection) => void
  onMoveNode: (id: FlowchartNodeId, position: Placement) => void
  /** 点击或回车激活节点：连线模式下完成连接，否则仅选中。 */
  onActivate: (id: FlowchartNodeId) => void
}

/** 拖动阈值（像素）；小于它仍算点击，避免轻微抖动改掉手动位置。 */
const DRAG_THRESHOLD = 3

interface DragState {
  id: FlowchartNodeId
  startX: number
  startY: number
  originX: number
  originY: number
  moved: boolean
}

function NodeShape({ shape, rect, className }: {
  shape: FlowchartNode['shape']
  rect: Rect
  className: string | undefined
}) {
  const { x, y, width, height } = rect
  switch (shape) {
    case 'process':
      return <rect className={className} x={x} y={y} width={width} height={height} rx={10} />
    case 'terminator':
      return <rect className={className} x={x} y={y} width={width} height={height} rx={height / 2} />
    case 'decision':
      return <polygon className={className} points={[
        `${x + width / 2},${y}`, `${x + width},${y + height / 2}`,
        `${x + width / 2},${y + height}`, `${x},${y + height / 2}`,
      ].join(' ')} />
    case 'io':
      return <polygon className={className} points={[
        `${x + 22},${y}`, `${x + width},${y}`, `${x + width - 22},${y + height}`, `${x},${y + height}`,
      ].join(' ')} />
  }
}

/**
 * 绘制整张流程图。节点是可按 Tab 到达的按钮，连线可单独选中改文字或删除。
 * @param props - 当前文档、排版结果、选中状态与编辑回调。
 * @returns 可滚动画布与无障碍说明。
 */
export function FlowchartCanvas({
  document, layout, selected, connectMode, connecting, onSelect, onMoveNode, onActivate, t,
}: CanvasProps) {
  const helpId = useId()
  const drag = useRef<DragState | null>(null)
  // 连线按标识取端点；拖动时每次渲染都要重算，不能让查找变成顶点数的二次方。
  const byId = useMemo(() => new Map(document.nodes.map(node => [node.id, node])), [document.nodes])
  /** 排版覆盖文档里的每个节点；取不到时按原点绘制，只防御被外部改过的 layout。 */
  const positionOf = (node: FlowchartNode): Placement => {
    /* v8 ignore next -- layoutFlowchart 为每个节点写入位置，取不到只说明 layout 不是本图算出的。 */
    return layout.positions.get(node.id) ?? { x: 0, y: 0 }
  }

  const pointerDown = (event: PointerEvent<SVGGElement>, node: FlowchartNode) => {
    if (event.button !== 0 || connectMode) return
    const position = positionOf(node)
    drag.current = {
      id: node.id, startX: event.clientX, startY: event.clientY,
      originX: position.x, originY: position.y, moved: false,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    onSelect({ type: 'node', id: node.id })
  }
  const pointerMove = (event: PointerEvent<SVGGElement>) => {
    const current = drag.current
    if (current === null) return
    const dx = event.clientX - current.startX
    const dy = event.clientY - current.startY
    if (!current.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return
    current.moved = true
    onMoveNode(current.id, { x: Math.max(0, Math.round(current.originX + dx)), y: Math.max(0, Math.round(current.originY + dy)) })
  }
  const pointerUp = () => { drag.current = null }

  const keyDown = (event: KeyboardEvent<SVGGElement>, id: FlowchartNodeId) => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    onActivate(id)
  }

  const rectOf = (node: FlowchartNode): Rect => nodeRect(node, positionOf(node))

  return <div className={css.viewport} role="region" aria-label={t('canvas')} aria-describedby={helpId}>
    <span id={helpId} className={css.srOnly}>{t('navigation')}</span>
    <svg className={css.surface} width={layout.width} height={layout.height} role="group" aria-label={t('canvas')}
      onPointerDown={(event) => { if (event.target === event.currentTarget) onSelect(null) }}>
      <g className={css.edges}>
        {document.edges.map((edge) => {
          const from = byId.get(edge.from)
          const to = byId.get(edge.to)
          /* v8 ignore next -- 文件库和 wire 校验都保证连线端点存在，这里只防御手工拼出的文档。 */
          if (from === undefined || to === undefined) return null
          const target = rectOf(to)
          const route = routeEdge(rectOf(from), target)
          const isSelected = selected?.type === 'edge' && selected.id === edge.id
          // 标签最多显示 12 个字符，完整文字在检查器输入框里。
          const characters = Array.from(edge.text)
          const shown = characters.length > 12 ? `${characters.slice(0, 12).join('')}…` : edge.text
          const labelWidth = Math.min(168, Math.max(28, characters.length * 13 + 12))
          return <g key={edge.id} className={clsx(css.edge, isSelected && css.edgeSelected)}
            role="button" tabIndex={isSelected ? 0 : -1} aria-pressed={isSelected}
            aria-label={edge.text.trim() === '' ? t('edgeText') : edge.text}
            onPointerDown={(event) => { event.stopPropagation(); onSelect({ type: 'edge', id: edge.id }) }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              onSelect({ type: 'edge', id: edge.id })
            }}>
            <path className={css.edgeLine} d={route.path} />
            <polygon className={css.arrow} points={arrowHead(arrowTip(target, route.head), route.head)} />
            {edge.text.trim() !== '' && <g className={css.edgeLabel}>
              <rect x={route.label.x - labelWidth / 2} y={route.label.y - 11}
                width={labelWidth} height={22} rx={6} />
              <text x={route.label.x} y={route.label.y + 4}>{shown}</text>
            </g>}
          </g>
        })}
      </g>
      <g>
        {document.nodes.map((node) => {
          const rect = rectOf(node)
          const lines = wrapLabel(node.text, rect.width)
          const isSelected = selected?.type === 'node' && selected.id === node.id
          const label = node.text.trim() === '' ? t('unnamed') : node.text
          return <g key={node.id} className={clsx(css.node, isSelected && css.nodeSelected,
            connecting !== null && connecting !== node.id && css.nodeTarget)}
          role="button" tabIndex={isSelected ? 0 : -1} aria-pressed={isSelected} aria-label={label}
          data-shape={node.shape}
          onPointerDown={(event) => { pointerDown(event, node) }}
          onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={pointerUp}
          onClick={() => { onActivate(node.id) }}
          onKeyDown={(event) => { keyDown(event, node.id) }}>
            <NodeShape shape={node.shape} rect={rect} className={css.nodeBody} />
            {lines.length === 0
              ? <text className={css.nodePlaceholder} x={rect.x + rect.width / 2} y={rect.y + rect.height / 2 + 4}>{label}</text>
              : <text className={css.nodeText} x={rect.x + rect.width / 2}
                y={rect.y + rect.height / 2 + 4 + textOffset(lines)}>
                {lines.map((line, index) => (
                  <tspan key={`${node.id}-${index}`}
                    x={rect.x + rect.width / 2} dy={index === 0 ? 0 : LABEL_LINE_HEIGHT}>{line}</tspan>
                ))}
              </text>}
          </g>
        })}
      </g>
    </svg>
  </div>
}
