/** 编辑器对文档的本地变更：所有操作返回新文档，不修改入参。 */
import { describe, expect, it } from 'vitest'
import {
  addEdge, addNode, autoLayout, deleteEdge, deleteNode, findEdge, findNode, hasEdge, updateEdge, updateNode,
} from '../src/client/flowchart-edits.ts'
import type { FlowchartDocument, FlowchartEdgeId, FlowchartNodeId } from '../src/client/wire.ts'

const id = (value: string) => value as FlowchartNodeId
const edgeId = (value: string) => value as FlowchartEdgeId
const document: FlowchartDocument = {
  version: 1,
  nodes: [
    { id: id('a'), text: '开始', shape: 'terminator' },
    { id: id('b'), text: '', shape: 'process', x: 40, y: 200 },
  ],
  edges: [{ id: edgeId('e1'), from: id('a'), to: id('b'), text: '提交' }],
}

describe('流程图本地变更', () => {
  it('追加节点与连线时保留原文档不变', () => {
    const added = addNode(document, id('c'), 'decision')
    expect(added.nodes).toHaveLength(3)
    expect(added.nodes[2]).toEqual({ id: id('c'), text: '', shape: 'decision' })
    expect(document.nodes).toHaveLength(2)
    const withEdge = addEdge(added, edgeId('e2'), id('b'), id('c'))
    expect(withEdge.edges[1]).toEqual({ id: edgeId('e2'), from: id('b'), to: id('c'), text: '' })
    expect(hasEdge(withEdge, id('b'), id('c'))).toBe(true)
    expect(hasEdge(withEdge, id('c'), id('b'))).toBe(false)
  })

  it('更新文字、形状与位置，未知标识原样返回', () => {
    const renamed = updateNode(document, id('b'), { text: '提交', shape: 'io', x: 10, y: 20 })
    expect(renamed.nodes[1]).toEqual({ id: id('b'), text: '提交', shape: 'io', x: 10, y: 20 })
    expect(updateNode(document, id('ghost'), { text: '无' })).toEqual(document)
    expect(updateEdge(document, edgeId('e1'), '退回').edges[0]?.text).toBe('退回')
    // 标识不存在时保留原有连线的全部内容。
    expect(updateEdge(document, edgeId('ghost'), '无效').edges).toEqual(document.edges)
  })

  it('删除节点时一并移除它的连线，删除连线只影响本身', () => {
    const removed = deleteNode(document, id('a'))
    expect(removed.nodes.map(node => node.id)).toEqual([id('b')])
    expect(removed.edges).toEqual([])
    expect(deleteEdge(document, edgeId('e1')).edges).toEqual([])
    expect(deleteNode(document, id('ghost'))).toEqual(document)
  })

  it('重新布局清除所有手动位置，其余字段保持', () => {
    const arranged = autoLayout(document)
    expect(arranged.nodes[1]).toEqual({ id: id('b'), text: '', shape: 'process' })
    expect(arranged.edges).toEqual(document.edges)
    expect(document.nodes[1]?.x).toBe(40)
  })

  it('可按标识查找节点与连线', () => {
    expect(findNode(document, id('a'))?.text).toBe('开始')
    expect(findNode(document, id('ghost'))).toBeUndefined()
    expect(findEdge(document, edgeId('e1'))?.text).toBe('提交')
    expect(findEdge(document, edgeId('ghost'))).toBeUndefined()
  })
})
