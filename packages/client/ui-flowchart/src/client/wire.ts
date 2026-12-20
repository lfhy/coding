/** draw.io 编辑器的同源 HTTP 适配；Host 持有 XML 校验、保存串行化和路径安全。 */

/** draw.io XML 文本；浏览器不解析或重写它，只负责交给嵌入式编辑器。 */
export type FlowchartDocument = string

/** draw.io 画布中的可读节点投影。 */
export interface FlowchartNode {
  id: string
  text: string
  shape: 'process' | 'decision' | 'terminator' | 'io'
  x?: number
  y?: number
}

/** draw.io 画布中的可读连线投影。 */
export interface FlowchartEdge {
  id: string
  from: string
  to: string
  text: string
}

/** 助手读取 draw.io 画布时使用的结构投影。 */
export interface FlowchartGraph {
  version: 1
  nodes: FlowchartNode[]
  edges: FlowchartEdge[]
}

/** 一次 draw.io XML 读写的版本快照。 */
export interface FlowchartSnapshot {
  path: string
  revision: string
  document: FlowchartDocument
  graph: FlowchartGraph
}

/** 只传递界面能够处理的结果，不把响应正文中的诊断回显给用户。 */
export type FlowchartResult =
  | { kind: 'ready'; snapshot: FlowchartSnapshot }
  | { kind: 'missing' | 'conflict' | 'failed' }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isGraph(value: unknown): value is FlowchartGraph {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.nodes) || !Array.isArray(value.edges)) return false
  const nodeIds = new Set<string>()
  for (const node of value.nodes) {
    if (!isRecord(node) || typeof node.id !== 'string' || node.id === '' || nodeIds.has(node.id)
      || typeof node.text !== 'string' || !['process', 'decision', 'terminator', 'io'].includes(String(node.shape))) return false
    nodeIds.add(node.id)
  }
  return value.edges.every(edge => isRecord(edge) && typeof edge.id === 'string' && edge.id !== ''
    && typeof edge.from === 'string' && nodeIds.has(edge.from) && typeof edge.to === 'string' && nodeIds.has(edge.to)
    && typeof edge.text === 'string')
}

function isSnapshot(value: unknown, path: string): value is FlowchartSnapshot {
  return isRecord(value) && value.path === path && typeof value.revision === 'string' && value.revision !== ''
    && typeof value.document === 'string' && value.document.startsWith('<mxfile')
    && value.document.includes('<diagram') && value.document.includes('<mxGraphModel') && value.document.includes('<root')
    && isGraph(value.graph)
}

async function request(path: string, url: string, init: RequestInit): Promise<FlowchartResult> {
  try {
    const deadline = AbortSignal.timeout(15_000)
    const signal = init.signal ? AbortSignal.any([init.signal, deadline]) : deadline
    const response = await fetch(url, { ...init, signal, cache: 'no-store' })
    if (response.status === 404) return { kind: 'missing' }
    if (response.status === 409) return { kind: 'conflict' }
    if (!response.ok) return { kind: 'failed' }
    const body: unknown = await response.json()
    return isSnapshot(body, path) ? { kind: 'ready', snapshot: body } : { kind: 'failed' }
  } catch {
    return { kind: 'failed' }
  }
}

/** 读取当前笔记的 draw.io XML；未通过结构校验的响应不进入编辑器。 */
export function readFlowchart(path: string, signal: AbortSignal): Promise<FlowchartResult> {
  return request(path, `/api/notes/flowchart/read?${new URLSearchParams({ path })}`, { signal })
}

/** 按读取到的版本整份保存 draw.io XML；版本过期时不覆盖对方改动。 */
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
