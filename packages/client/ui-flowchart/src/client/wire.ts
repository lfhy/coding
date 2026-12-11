/** 流程图的同源 HTTP 适配；Host 持有保存、限额和路径校验。 */
import type { Branded } from 'coding-brand'

/** 在单张流程图内标识节点，不使用文字或画布位置作为身份。 */
export type FlowchartNodeId = Branded<'FlowchartNodeId'>

/** 在单张流程图内标识连线。 */
export type FlowchartEdgeId = Branded<'FlowchartEdgeId'>

/**
 * 节点形状：步骤、判断、开始结束、输入输出。
 * 与文件库的 `FlowchartShape` 一致；新增形状要同时更新两端枚举与编辑器渲染。
 */
export type FlowchartShape = 'process' | 'decision' | 'terminator' | 'io'

/** 来自一次成功读取或保存的节点；没有坐标时由编辑器按连线自动排版。 */
export interface FlowchartNode {
  readonly id: FlowchartNodeId
  readonly text: string
  readonly shape: FlowchartShape
  readonly x?: number
  readonly y?: number
}

/** 一条有向连线；`text` 是分支标签，空串表示无标签。 */
export interface FlowchartEdge {
  readonly id: FlowchartEdgeId
  readonly from: FlowchartNodeId
  readonly to: FlowchartNodeId
  readonly text: string
}

/** 整份流程图文档；写入时整份替换，保存条件由 `revision` 提供。 */
export interface FlowchartDocument {
  readonly version: 1
  readonly nodes: readonly FlowchartNode[]
  readonly edges: readonly FlowchartEdge[]
}

/** Host 返回的文档和与它配套的写入条件。 */
export interface FlowchartSnapshot {
  readonly path: string
  readonly revision: string
  readonly document: FlowchartDocument
}

/** 只传递界面能够处理的结果，不向组件返回响应正文里的诊断。 */
export type FlowchartResult =
  | { kind: 'ready'; snapshot: FlowchartSnapshot }
  | { kind: 'missing' | 'conflict' | 'failed' }

const SHAPES: readonly FlowchartShape[] = ['process', 'decision', 'terminator', 'io']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNode(value: unknown): value is FlowchartNode {
  return isRecord(value) && typeof value.id === 'string' && value.id !== ''
    && typeof value.text === 'string'
    && typeof value.shape === 'string' && SHAPES.includes(value.shape as FlowchartShape)
    && (value.x === undefined || typeof value.x === 'number')
    && (value.y === undefined || typeof value.y === 'number')
}

function isEdge(value: unknown, ids: ReadonlySet<string>): value is FlowchartEdge {
  return isRecord(value) && typeof value.id === 'string' && value.id !== ''
    && typeof value.from === 'string' && typeof value.to === 'string'
    && ids.has(value.from) && ids.has(value.to) && typeof value.text === 'string'
}

function isDocument(value: unknown): value is FlowchartDocument {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.nodes) || !Array.isArray(value.edges)) return false
  if (!value.nodes.every(isNode)) return false
  const ids = new Set(value.nodes.map(node => node.id))
  return ids.size === value.nodes.length && value.edges.every(edge => isEdge(edge, ids))
}

function isSnapshot(value: unknown, path: string): value is FlowchartSnapshot {
  return isRecord(value) && value.path === path && typeof value.revision === 'string' && value.revision !== ''
    && isDocument(value.document)
}

async function request(path: string, url: string, init: RequestInit): Promise<FlowchartResult> {
  try {
    const response = await fetch(url, { ...init, cache: 'no-store' })
    if (response.status === 404) return { kind: 'missing' }
    if (response.status === 409) return { kind: 'conflict' }
    if (!response.ok) return { kind: 'failed' }
    const body: unknown = await response.json()
    return isSnapshot(body, path) ? { kind: 'ready', snapshot: body } : { kind: 'failed' }
  } catch {
    return { kind: 'failed' }
  }
}

/**
 * 读取当前笔记的流程图；未通过结构校验的内容不进入画布。
 * @param path - 笔记页提供的相对路径。
 * @param signal - 当前读取的取消信号。
 * @returns 已校验的快照或可呈现的失败分类。
 */
export function readFlowchart(path: string, signal: AbortSignal): Promise<FlowchartResult> {
  return request(path, `/api/notes/flowchart/read?${new URLSearchParams({ path })}`, { signal })
}

/**
 * 按读取到的版本整份保存流程图；版本过期时不覆盖对方的改动。
 * @param snapshot - 提供目标路径与写入条件的快照。
 * @param document - 界面当前的完整文档。
 * @param signal - 当前保存的取消信号；取消响应不保证 Host 撤回已完成的写入。
 * @returns 已保存的快照、版本冲突或其他可呈现的失败分类。
 */
export function saveFlowchart(
  snapshot: FlowchartSnapshot, document: FlowchartDocument, signal: AbortSignal,
): Promise<FlowchartResult> {
  return request(snapshot.path, '/api/notes/flowchart/save', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: snapshot.path, revision: snapshot.revision, document }),
    signal,
  })
}
