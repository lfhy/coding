/** 编辑器对文档的本地变更；每个函数都返回新文档，不修改入参。 */
import type {
  FlowchartDocument, FlowchartEdge, FlowchartEdgeId, FlowchartNode, FlowchartNodeId, FlowchartShape,
} from './wire.ts'

/** 为本机新建的节点分配标识；与 Host 的标识同为不透明字符串。 */
export function newNodeId(): FlowchartNodeId {
  return crypto.randomUUID() as FlowchartNodeId
}

/** 为本机新建的连线分配标识。 */
export function newEdgeId(): FlowchartEdgeId {
  return crypto.randomUUID() as FlowchartEdgeId
}

/**
 * 追加一个自动排版的节点；落点由连线决定，用户拖动后再改写为手动位置。
 * @param document - 当前文档。
 * @param id - 新节点标识。
 * @param shape - 节点形状。
 * @param text - 初始文字，默认空。
 * @returns 追加节点后的新文档。
 */
export function addNode(
  document: FlowchartDocument, id: FlowchartNodeId, shape: FlowchartShape, text = '',
): FlowchartDocument {
  return { ...document, nodes: [...document.nodes, { id, text, shape }] }
}

/**
 * 改写一个节点的文字、形状或手动位置。
 * @param document - 当前文档。
 * @param id - 目标节点标识；不存在时原样返回。
 * @param patch - 要覆盖的字段。
 * @returns 更新后的新文档。
 */
export function updateNode(
  document: FlowchartDocument, id: FlowchartNodeId,
  patch: { text?: string; shape?: FlowchartShape; x?: number; y?: number },
): FlowchartDocument {
  return {
    ...document,
    nodes: document.nodes.map(node => node.id === id ? { ...node, ...patch } : node),
  }
}

/** 删除节点及其所有连线。 */
export function deleteNode(document: FlowchartDocument, id: FlowchartNodeId): FlowchartDocument {
  return {
    ...document,
    nodes: document.nodes.filter(node => node.id !== id),
    edges: document.edges.filter(edge => edge.from !== id && edge.to !== id),
  }
}

/** 追加一条有向连线；同一对节点之间只保留一条。 */
export function addEdge(
  document: FlowchartDocument, id: FlowchartEdgeId, from: FlowchartNodeId, to: FlowchartNodeId, text = '',
): FlowchartDocument {
  return { ...document, edges: [...document.edges, { id, from, to, text }] }
}

/** 改写一条连线的文字；端点调整只由助手工具做，界面不提供。 */
export function updateEdge(document: FlowchartDocument, id: FlowchartEdgeId, text: string): FlowchartDocument {
  return {
    ...document,
    edges: document.edges.map(edge => edge.id === id ? { ...edge, text } : edge),
  }
}

/** 删除一条连线。 */
export function deleteEdge(document: FlowchartDocument, id: FlowchartEdgeId): FlowchartDocument {
  return { ...document, edges: document.edges.filter(edge => edge.id !== id) }
}

/**
 * 清除所有手动位置，让整张图回到按连线自动排版。
 * @param document - 当前文档。
 * @returns 节点只保留标识、文字与形状的新文档。
 */
export function autoLayout(document: FlowchartDocument): FlowchartDocument {
  return {
    ...document,
    nodes: document.nodes.map(({ id, text, shape }): FlowchartNode => ({ id, text, shape })),
  }
}

/** 判断两个节点之间是否已经有同向连线。 */
export function hasEdge(document: FlowchartDocument, from: FlowchartNodeId, to: FlowchartNodeId): boolean {
  return document.edges.some(edge => edge.from === from && edge.to === to)
}

/** 按标识取节点；被删除或已过期的选择返回 undefined。 */
export function findNode(document: FlowchartDocument, id: FlowchartNodeId): FlowchartNode | undefined {
  return document.nodes.find(node => node.id === id)
}

/** 按标识取连线。 */
export function findEdge(document: FlowchartDocument, id: FlowchartEdgeId): FlowchartEdge | undefined {
  return document.edges.find(edge => edge.id === id)
}
