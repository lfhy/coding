/** 流程图的纯排版、连线路由与文字折行；不读写文档，也不依赖 React。 */
import type { FlowchartDocument, FlowchartNode, FlowchartNodeId, FlowchartShape } from './wire.ts'

/** 画布边缘留白；节点与连线都落在留白以内。 */
export const CANVAS_PADDING = 32
/** 空画布的最小可点击尺寸。 */
const MIN_WIDTH = 360
const MIN_HEIGHT = 240
const COLUMN_GAP = 36
const ROW_GAP = 56
const CORNER_RADIUS = 10
/** 节点文字的行高与最多显示行数；完整文字在检查器的输入框里。 */
const LINE_HEIGHT = 17
const MAX_LINES = 3

/** 每种形状的固定边界框；形状不同，排版与折行的预算也随之不同。 */
export const NODE_SIZES: Record<FlowchartShape, { readonly width: number; readonly height: number }> = {
  process: { width: 168, height: 56 },
  decision: { width: 148, height: 84 },
  terminator: { width: 148, height: 48 },
  io: { width: 168, height: 56 },
}

/** 画布坐标；左上角为原点。 */
export interface Placement {
  readonly x: number
  readonly y: number
}

/** 节点或连线的边界框。 */
export interface Rect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** 一次排版结果：每个节点的位置和画布需要的尺寸。 */
export interface FlowchartLayout {
  readonly positions: ReadonlyMap<FlowchartNodeId, Placement>
  readonly width: number
  readonly height: number
}

/** 连线进入目标节点的方向，同时决定箭头朝向。 */
export type ArrowHead = 'up' | 'down' | 'left' | 'right'

/** 一条连线的路径与标签锚点。 */
export interface EdgeRoute {
  readonly path: string
  readonly head: ArrowHead
  readonly label: Placement
}

function sizeOf(node: FlowchartNode): { readonly width: number; readonly height: number } {
  return NODE_SIZES[node.shape]
}

/**
 * 取节点的边界框；没有位置的节点按原点处理，调用方应先用 {@link layoutFlowchart} 取值。
 * @param node - 文档中的节点。
 * @param position - 该节点在画布上的左上角坐标。
 * @returns 供绘制与连线计算使用的矩形。
 */
export function nodeRect(node: FlowchartNode, position: Placement): Rect {
  const { width, height } = sizeOf(node)
  return { x: position.x, y: position.y, width, height }
}

function centerOf(rect: Rect): Placement {
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
}

/**
 * 手动位置的判定：两个坐标都在才算摆放过。
 * 文件库只写出成对坐标，单个坐标只可能来自被手工改坏的文件，这里按未摆放处理。
 */
/* v8 ignore start -- 坐标成对与否由 Host 保证，防御分支不会从界面产生。 */
function placementOf(node: FlowchartNode): Placement | undefined {
  if (node.x === undefined || node.y === undefined) return undefined
  return { x: node.x, y: node.y }
}
/* v8 ignore stop */

/** 按层号从小到大遍历已经分好的行。 */
function ranksAscending(rows: ReadonlyMap<number, FlowchartNode[]>): [number, FlowchartNode[]][] {
  return [...rows.entries()].sort((left, right) => left[0] - right[0])
}

/** 自动排版时同一行里这些节点占的宽度。 */
function autoWidth(row: readonly FlowchartNode[]): number {
  const auto = row.filter(node => placementOf(node) === undefined)
  return auto.reduce((sum, node) => sum + sizeOf(node).width, 0) + COLUMN_GAP * Math.max(0, auto.length - 1)
}

/**
 * 计算整张图的节点位置。用户摆放过（带 `x`/`y`）的节点保持原位，其余节点按连线分层：
 * 没有上游节点的排在最上，每层按父节点顺序居中，层与层之间留出连线路由的距离。
 * @param document - 当前文档。
 * @returns 所有节点的位置和画布尺寸。
 */
export function layoutFlowchart(document: FlowchartDocument): FlowchartLayout {
  const nodes = document.nodes
  const parents = new Map<FlowchartNodeId, FlowchartNodeId[]>(nodes.map(node => [node.id, []]))
  for (const edge of document.edges) parents.get(edge.to)?.push(edge.from)

  // 分层用记忆化深度优先；环上的回边按 0 处理，因此带环的图也能排版。
  const ranks = new Map<FlowchartNodeId, number>()
  const visiting = new Set<FlowchartNodeId>()
  const rankOf = (id: FlowchartNodeId): number => {
    const cached = ranks.get(id)
    if (cached !== undefined) return cached
    if (visiting.has(id)) return 0
    visiting.add(id)
    let value = 0
    parents.get(id)?.forEach((parent) => { value = Math.max(value, rankOf(parent) + 1) })
    visiting.delete(id)
    ranks.set(id, value)
    return value
  }
  const rows = new Map<number, FlowchartNode[]>()
  for (const node of nodes) {
    const rank = rankOf(node.id)
    const row = rows.get(rank)
    if (row === undefined) rows.set(rank, [node])
    else row.push(node)
  }
  // 单次重心排序：同一层里尽量让子节点靠近父节点，减少交叉；排序稳定，保持文档顺序。
  let previous: readonly FlowchartNode[] = []
  for (const [rank, row] of ranksAscending(rows)) {
    const settled = new Map(previous.map((node, position) => [node.id, position]))
    const keyOf = (node: FlowchartNode) => {
      let sum = 0
      let count = 0
      parents.get(node.id)?.forEach((parent) => {
        const position = settled.get(parent)
        if (position === undefined) return
        sum += position
        count += 1
      })
      // 上一层没有可比较的父节点时按最左处理；排序稳定，仍保持文档顺序。
      return sum / Math.max(1, count)
    }
    // 第一层没有上一层可比，保持文档顺序。
    const sorted = settled.size === 0 ? row : row
      .map(node => ({ node, key: keyOf(node) })).sort((left, right) => left.key - right.key)
      .map(entry => entry.node)
    rows.set(rank, sorted)
    previous = sorted
  }

  const shelves = ranksAscending(rows).map(([, row]) => ({
    row, width: autoWidth(row), height: row.reduce((height, node) => Math.max(height, sizeOf(node).height), 0),
  }))
  const widest = Math.max(MIN_WIDTH - CANVAS_PADDING * 2, ...shelves.map(shelf => shelf.width))
  const positions = new Map<FlowchartNodeId, Placement>()
  // 画布边缘随实际节点外扩：手动摆放的位置可能超出自动排版区域。
  let right = CANVAS_PADDING
  let bottom = CANVAS_PADDING
  let cursor = CANVAS_PADDING
  for (const shelf of shelves) {
    let column = CANVAS_PADDING + (widest - shelf.width) / 2
    for (const node of shelf.row) {
      const { width, height } = sizeOf(node)
      const fixed = placementOf(node)
      const position = fixed ?? { x: column, y: cursor + (shelf.height - height) / 2 }
      positions.set(node.id, position)
      right = Math.max(right, position.x + width + CANVAS_PADDING)
      bottom = Math.max(bottom, position.y + height + CANVAS_PADDING)
      if (fixed === undefined) column += width + COLUMN_GAP
    }
    cursor += shelf.height + ROW_GAP
  }
  return {
    positions,
    width: Math.ceil(Math.max(MIN_WIDTH, right)),
    height: Math.ceil(Math.max(MIN_HEIGHT, bottom, cursor - ROW_GAP + CANVAS_PADDING)),
  }
}

interface Point {
  readonly x: number
  readonly y: number
}

/** 在拐点两侧各退一段，形成圆角；短边不会让两段重叠。 */
function shrink(point: Point, toward: Point, radius: number): Point {
  const dx = toward.x - point.x
  const dy = toward.y - point.y
  const length = Math.hypot(dx, dy)
  if (length === 0) return point
  const step = Math.min(radius, length / 2)
  return { x: point.x + (dx / length) * step, y: point.y + (dy / length) * step }
}

function round(value: number): number {
  return Math.round(value * 10) / 10
}

function roundedPath(points: readonly [Point, Point, ...Point[]]): string {
  const [first, second, ...rest] = points
  const corners = [second, ...rest]
  let path = `M ${round(first.x)} ${round(first.y)}`
  let previous = first
  for (const [index, current] of corners.entries()) {
    const next = corners[index + 1]
    if (next === undefined) {
      path += ` L ${round(current.x)} ${round(current.y)}`
      continue
    }
    const before = shrink(current, previous, CORNER_RADIUS)
    const after = shrink(current, next, CORNER_RADIUS)
    path += ` L ${round(before.x)} ${round(before.y)} Q ${round(current.x)} ${round(current.y)} ${round(after.x)} ${round(after.y)}`
    previous = current
  }
  return path
}

/**
 * 用正交折线连接两个节点：下层走上下两边、同层走左右两边，拐角统一圆角。
 * @param from - 起点节点矩形。
 * @param to - 终点节点矩形。
 * @returns SVG 路径、箭头朝向和标签锚点。
 */
export function routeEdge(from: Rect, to: Rect): EdgeRoute {
  const start = centerOf(from)
  const end = centerOf(to)
  let points: [Point, Point, ...Point[]]
  let head: ArrowHead
  let label: Placement
  if (Math.abs(start.y - end.y) < 1) {
    // 同一水平线上：从侧边出发，避免连线穿过两端节点。
    const rightward = end.x >= start.x
    const exitX = rightward ? from.x + from.width : from.x
    const enterX = rightward ? to.x : to.x + to.width
    points = [{ x: exitX, y: start.y }, { x: enterX, y: end.y }]
    head = rightward ? 'right' : 'left'
    label = { x: (exitX + enterX) / 2, y: start.y }
  } else {
    const downward = end.y > start.y
    const exitY = downward ? from.y + from.height : from.y
    const enterY = downward ? to.y : to.y + to.height
    const middle = (exitY + enterY) / 2
    points = Math.abs(start.x - end.x) < 1
      ? [{ x: start.x, y: exitY }, { x: end.x, y: enterY }]
      : [{ x: start.x, y: exitY }, { x: start.x, y: middle }, { x: end.x, y: middle }, { x: end.x, y: enterY }]
    head = downward ? 'down' : 'up'
    label = { x: (start.x + end.x) / 2, y: middle }
  }
  return { path: roundedPath(points), head, label }
}

/**
 * 生成箭头三角形的三个顶点；箭头贴住目标节点边界。
 * @param tip - 箭头尖端坐标，通常是目标节点的入边中点。
 * @param head - 箭头朝向。
 * @returns 可直接写入 SVG `polygon` 的点串。
 */
export function arrowHead(tip: Placement, head: ArrowHead): string {
  const size = 9
  const half = 4.5
  const points: Record<ArrowHead, readonly Point[]> = {
    down: [{ x: tip.x, y: tip.y }, { x: tip.x - half, y: tip.y - size }, { x: tip.x + half, y: tip.y - size }],
    up: [{ x: tip.x, y: tip.y }, { x: tip.x - half, y: tip.y + size }, { x: tip.x + half, y: tip.y + size }],
    right: [{ x: tip.x, y: tip.y }, { x: tip.x - size, y: tip.y - half }, { x: tip.x - size, y: tip.y + half }],
    left: [{ x: tip.x, y: tip.y }, { x: tip.x + size, y: tip.y - half }, { x: tip.x + size, y: tip.y + half }],
  }
  return points[head].map(point => `${round(point.x)},${round(point.y)}`).join(' ')
}

/**
 * 箭头尖端：连线进入目标节点的那条边的中点。
 * @param rect - 目标节点矩形。
 * @param head - 箭头朝向。
 * @returns 尖端坐标。
 */
export function arrowTip(rect: Rect, head: ArrowHead): Placement {
  switch (head) {
    case 'down': return { x: rect.x + rect.width / 2, y: rect.y }
    case 'up': return { x: rect.x + rect.width / 2, y: rect.y + rect.height }
    case 'right': return { x: rect.x, y: rect.y + rect.height / 2 }
    case 'left': return { x: rect.x + rect.width, y: rect.y + rect.height / 2 }
  }
}

/**
 * 按节点宽度折行；超过三行时截断并加省略号，完整文字仍在检查器里。
 * @param text - 节点或连线的文字。
 * @param width - 节点宽度（像素）。
 * @returns 逐行文字。
 */
export function wrapLabel(text: string, width: number): string[] {
  const normalized = text.trim().replace(/\s+/gu, ' ')
  if (normalized === '') return []
  const perLine = Math.max(4, Math.floor((width - 20) / 12))
  const lines: string[] = []
  let current = ''
  for (const char of normalized) {
    if (current.length >= perLine) {
      lines.push(current.trimEnd())
      current = ''
      if (char === ' ') continue
    }
    current += char
  }
  lines.push(current.trimEnd())
  if (lines.length <= MAX_LINES) return lines
  // 截断到三行：最后一行留出省略号的位置，完整文字仍在检查器输入框里。
  const kept: string[] = []
  for (const [index, line] of lines.entries()) {
    if (index < MAX_LINES - 1) {
      kept.push(line)
      continue
    }
    kept.push(`${line.slice(0, -1)}…`)
    break
  }
  return kept
}

/** 文字行数对应的纵向起点；让多行文字在节点里垂直居中。 */
export function textOffset(lines: readonly string[]): number {
  return lines.length <= 1 ? 0 : -((lines.length - 1) * LINE_HEIGHT) / 2
}

/** 行高；SVG 文本按它逐行排布。 */
export const LABEL_LINE_HEIGHT = LINE_HEIGHT
