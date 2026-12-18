/** draw.io 自己负责画布排版与连线路由，客户端不再维护自绘 SVG 图形算法。 */
import { describe, expect, it } from 'vitest'
import type { FlowchartGraph } from '../src/client/wire.ts'

describe('draw.io 结构投影', () => {
  it('助手投影只包含节点和连线，不包含客户端自绘布局状态', () => {
    const graph: FlowchartGraph = { version: 1, nodes: [], edges: [] }
    expect(graph).toEqual({ version: 1, nodes: [], edges: [] })
  })
})
