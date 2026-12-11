/** 流程图的纯排版、连线路由与文字折行。 */
import { describe, expect, it } from 'vitest'
import {
  CANVAS_PADDING, NODE_SIZES, arrowHead, arrowTip, layoutFlowchart, nodeRect, routeEdge, textOffset, wrapLabel,
} from '../src/client/flowchart-graph.ts'
import type { FlowchartDocument, FlowchartNode, FlowchartNodeId } from '../src/client/wire.ts'

const id = (value: string) => value as FlowchartNodeId
const node = (value: string, shape: FlowchartNode['shape'] = 'process', at?: { x: number; y: number }): FlowchartNode =>
  ({ id: id(value), text: value, shape, ...at })
const doc = (nodes: readonly FlowchartNode[], edges: readonly [string, string][] = []): FlowchartDocument => ({
  version: 1,
  nodes,
  edges: edges.map(([from, to], index) => ({ id: `e${index}` as never, from: id(from), to: id(to), text: '' })),
})

describe('流程图排版', () => {
  it('按连线分层：没有上游的节点在第一层，子节点在下一层并居中', () => {
    const layout = layoutFlowchart(doc([node('start', 'terminator'), node('left'), node('right')], [
      ['start', 'left'], ['start', 'right'],
    ]))
    const start = layout.positions.get(id('start'))
    const left = layout.positions.get(id('left'))
    const right = layout.positions.get(id('right'))
    expect(start?.y).toBe(CANVAS_PADDING)
    expect(left?.y).toBeGreaterThan(start?.y ?? 0)
    expect(right?.y).toBe(left?.y)
    expect((left?.x ?? 0) < (right?.x ?? 0)).toBe(true)
    // 第一层只有一个节点时，它居中在更宽的子节点行上方。
    expect((start?.x ?? 0) + NODE_SIZES.terminator.width / 2)
      .toBe((left?.x ?? 0) + ((right?.x ?? 0) + NODE_SIZES.process.width - (left?.x ?? 0)) / 2)
    expect(layout.width).toBeGreaterThanOrEqual(360)
    expect(layout.height).toBeGreaterThanOrEqual(240)
  })

  it('保留用户摆放的位置，只给没有坐标的节点排版；空文档给出最小画布', () => {
    const layout = layoutFlowchart(doc([node('placed', 'process', { x: 400, y: 300 }), node('auto')]))
    expect(layout.positions.get(id('placed'))).toEqual({ x: 400, y: 300 })
    // 只有自动节点参与居中；最宽一行仍按最小画布宽度计算。
    expect(layout.positions.get(id('auto'))?.x).toBe(96)
    expect(layout.width).toBeGreaterThan(400)
    expect(layout.height).toBeGreaterThan(300)
    expect(layoutFlowchart(doc([]))).toEqual({ positions: new Map(), width: 360, height: 240 })
  })

  it('带环的图也能排版，回边按第一层处理', () => {
    const layout = layoutFlowchart(doc([node('a'), node('b')], [['a', 'b'], ['b', 'a']]))
    expect(layout.positions.get(id('a'))).toBeDefined()
    expect(layout.positions.get(id('b'))).toBeDefined()
  })

  it('同一层的节点按父节点顺序重排以减少交叉', () => {
    // 文档顺序把 p2 的子节点放在前面；重心排序应让它跟到 p2 下方。
    const layout = layoutFlowchart(doc([node('p1'), node('p2'), node('p2-child'), node('p1-child')], [
      ['p2', 'p2-child'], ['p1', 'p1-child'],
    ]))
    expect((layout.positions.get(id('p1-child'))?.x ?? 0) < (layout.positions.get(id('p2-child'))?.x ?? 0)).toBe(true)
  })

  it('节点矩形按形状取固定尺寸', () => {
    expect(nodeRect(node('n', 'decision'), { x: 10, y: 20 })).toEqual({
      x: 10, y: 20, width: NODE_SIZES.decision.width, height: NODE_SIZES.decision.height,
    })
  })
})

describe('连线路由', () => {
  const from = { x: 100, y: 100, width: 168, height: 56 }
  const below = { x: 300, y: 300, width: 148, height: 84 }
  const above = { x: 300, y: 0, width: 148, height: 48 }
  const sameRow = { x: 400, y: 100, width: 168, height: 56 }

  it('向下连接时从底边出发、经水平段进入目标顶边，标签落在水平段中点', () => {
    const route = routeEdge(from, below)
    expect(route.head).toBe('down')
    expect(route.path.startsWith('M 184 156')).toBe(true)
    expect(route.path).toContain('Q')
    expect(route.path.endsWith('374 300')).toBe(true)
    expect(route.label).toEqual({ x: 279, y: 228 })
  })

  it('向上连接时从顶边出发、进入目标底边', () => {
    const route = routeEdge(from, above)
    expect(route.head).toBe('up')
    expect(route.path.startsWith('M 184 100')).toBe(true)
    expect(route.path.endsWith('374 48')).toBe(true)
  })

  it('正下方没有横向偏移时走直线', () => {
    const straight = routeEdge(from, { x: 100, y: 300, width: 168, height: 56 })
    expect(straight.path).toBe('M 184 156 L 184 300')
    expect(straight.head).toBe('down')
  })

  it('同一水平线时从左右侧边连接', () => {
    const right = routeEdge(from, sameRow)
    expect(right.head).toBe('right')
    expect(right.path).toBe('M 268 128 L 400 128')
    const left = routeEdge(sameRow, from)
    expect(left.head).toBe('left')
    expect(left.path).toBe('M 400 128 L 268 128')
    // 上下相接且有横向偏移时，中间两段退化为零长度，仍然不产生 NaN 坐标。
    const touching = routeEdge({ x: 100, y: 100, width: 168, height: 56 }, { x: 300, y: 156, width: 148, height: 84 })
    expect(touching.path).toBe('M 184 156 L 184 156 Q 184 156 194 156 L 364 156 Q 374 156 374 156 L 374 156')
  })

  it('箭头贴住目标节点边界，朝向决定三角形方向', () => {
    expect(arrowTip(below, 'down')).toEqual({ x: 374, y: 300 })
    expect(arrowTip(below, 'up')).toEqual({ x: 374, y: 384 })
    expect(arrowTip(below, 'right')).toEqual({ x: 300, y: 342 })
    expect(arrowTip(below, 'left')).toEqual({ x: 448, y: 342 })
    expect(arrowHead({ x: 0, y: 0 }, 'down')).toBe('0,0 -4.5,-9 4.5,-9')
    expect(arrowHead({ x: 0, y: 0 }, 'up')).toBe('0,0 -4.5,9 4.5,9')
    expect(arrowHead({ x: 0, y: 0 }, 'right')).toBe('0,0 -9,-4.5 -9,4.5')
    expect(arrowHead({ x: 0, y: 0 }, 'left')).toBe('0,0 9,-4.5 9,4.5')
  })
})

describe('文字折行', () => {
  it('按节点宽度分行，空文字不占行', () => {
    expect(wrapLabel('', 168)).toEqual([])
    expect(wrapLabel('   ', 168)).toEqual([])
    expect(wrapLabel('提交订单', 168)).toEqual(['提交订单'])
    expect(wrapLabel('一二三四五六七八九十一二三四五六七八九十一二三四五', 168)).toEqual([
      '一二三四五六七八九十一二', '三四五六七八九十一二三四', '五',
    ])
  })

  it('超过三行时截断并加省略号，长文本里的连续空白折叠成一个空格', () => {
    const lines = wrapLabel('a   b c d e f g h i j k l m n o p q r s t u v w x y z 结束', 120)
    expect(lines).toHaveLength(3)
    expect(lines[2]?.endsWith('…')).toBe(true)
    expect(lines.join(' ')).not.toContain('  ')
    const long = wrapLabel('一'.repeat(50), 168)
    expect(long).toHaveLength(3)
    expect(long[2]).toBe(`${'一'.repeat(11)}…`)
  })

  it('父节点在更靠前的层时只按上一层计重心，不影响分层', () => {
    const layout = layoutFlowchart(doc([node('a'), node('b'), node('c')], [['a', 'b'], ['a', 'c'], ['b', 'c']]))
    expect(layout.positions.get(id('c'))?.y).toBeGreaterThan(layout.positions.get(id('b'))?.y ?? 0)
  })

  it('空格正好落在换行位置时被丢弃，整段文字刚好排满时不多出一行', () => {
    expect(wrapLabel('abcd efgh', 60)).toEqual(['abcd', 'efgh'])
    expect(wrapLabel('abcdefgh', 60)).toEqual(['abcd', 'efgh'])
  })

  it('多行文字在节点内垂直居中', () => {
    expect(textOffset([])).toBe(0)
    expect(textOffset(['a'])).toBe(0)
    expect(textOffset(['a', 'b'])).toBe(-8.5)
  })
})
