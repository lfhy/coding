/** 原生流程图的字节、结构和编辑校验；不负责笔记路径或写入时序。 */
import { createHash, randomUUID } from 'node:crypto'
import type { FlowchartDocument, FlowchartEdit, FlowchartEdge, FlowchartNode, FlowchartShape } from './types.ts'

/** 原生流程图只以此后缀保存为笔记文件。 */
export const NOTE_FLOWCHART_SUFFIX = '.codingflowchart'

/** 原生文件在解析前及序列化后的字节上限。 */
export const FLOWCHART_MAX_BYTES = 1024 * 1024
const MAX_NODES = 200
const MAX_EDGES = 400
const MAX_ID_BYTES = 64
const MAX_LABEL_CHARS = 200
const MAX_LABEL_BYTES = 1024
const MAX_EDITS = 64
/** 画布坐标上限；只限制数值范围，实际排版由客户端按连线计算。 */
const MAX_COORDINATE = 100_000
const SHAPES: readonly FlowchartShape[] = ['process', 'decision', 'terminator', 'io']

/**
 * 判断真实笔记文件名是否使用流程图后缀；调用方另行检查条目类型。
 * @param name - 不带目录的文件名。
 * @returns 后缀之前存在名称且匹配原生格式时为真。
 */
export function isFlowchartName(name: string): boolean {
  return name.toLowerCase().endsWith(NOTE_FLOWCHART_SUFFIX) && name.length > NOTE_FLOWCHART_SUFFIX.length
}

function object(value: unknown, subject: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${subject}结构无效`)
  const prototype: unknown = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) throw new TypeError(`${subject}结构无效`)
  return value as Record<string, unknown>
}

function keys(value: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): void {
  if (required.some(key => !Object.hasOwn(value, key))
    || Reflect.ownKeys(value).some(key => typeof key !== 'string'
      || !required.includes(key) && !optional.includes(key))) {
    throw new TypeError('流程图字段无效')
  }
}

function identifier(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_ID_BYTES || !value.trim()
    || !value.isWellFormed() || /[\u0000-\u001f\u007f]/u.test(value) || Buffer.byteLength(value) > MAX_ID_BYTES) {
    throw new TypeError('流程图标识无效')
  }
  return value
}

function label(value: unknown): string {
  if (typeof value !== 'string' || value.length > MAX_LABEL_CHARS * 2 || !value.isWellFormed()
    || Buffer.byteLength(value) > MAX_LABEL_BYTES || Array.from(value).length > MAX_LABEL_CHARS) {
    throw new TypeError(`流程图文字无效或超过 ${MAX_LABEL_CHARS} 个字符`)
  }
  return value
}

function shape(value: unknown): FlowchartShape {
  if (typeof value !== 'string' || !SHAPES.includes(value as FlowchartShape)) throw new TypeError('流程图节点形状无效')
  return value as FlowchartShape
}

function coordinate(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > MAX_COORDINATE) {
    throw new TypeError('流程图节点位置无效')
  }
  return value
}

function newId(used: ReadonlySet<string>): string {
  let value = randomUUID()
  while (used.has(value)) value = randomUUID()
  return value
}

function decodeJson(bytes: Uint8Array): unknown {
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown }
  catch { throw new TypeError('流程图不是有效的 UTF-8 JSON') }
}

function checkNode(value: unknown, seen: ReadonlySet<string>): FlowchartNode {
  const node = object(value, '流程图节点')
  keys(node, ['id', 'text', 'shape'], ['x', 'y'])
  const id = identifier(node.id)
  if (seen.has(id)) throw new TypeError('流程图节点标识重复')
  const checked: FlowchartNode = { id, text: label(node.text), shape: shape(node.shape) }
  const placed = Object.hasOwn(node, 'x') || Object.hasOwn(node, 'y')
  if (placed) {
    if (!Object.hasOwn(node, 'x') || !Object.hasOwn(node, 'y')) throw new TypeError('流程图节点位置无效')
    checked.x = coordinate(node.x)
    checked.y = coordinate(node.y)
  }
  return checked
}

function checkEdge(value: unknown, nodeIds: ReadonlySet<string>, seen: ReadonlySet<string>): FlowchartEdge {
  const edge = object(value, '流程图连线')
  keys(edge, ['id', 'from', 'to', 'text'])
  const id = identifier(edge.id)
  const from = identifier(edge.from)
  const to = identifier(edge.to)
  if (seen.has(id)) throw new TypeError('流程图连线标识重复')
  if (!nodeIds.has(from) || !nodeIds.has(to)) throw new TypeError('流程图连线引用了不存在的节点')
  if (from === to) throw new TypeError('流程图连线不能连接节点自身')
  return { id, from, to, text: label(edge.text) }
}

/**
 * 校验整份文档并返回独立副本；引用完整性、数量预算和未知字段都在这里统一判断。
 * @param input - 磁盘、HTTP 载荷或编辑批次产生的不可信文档。
 * @returns 可直接写入的已验证副本。
 */
export function checkFlowchart(input: unknown): FlowchartDocument {
  const document = object(input, '流程图')
  keys(document, ['version', 'nodes', 'edges'])
  if (document.version !== 1) throw new TypeError('流程图文件版本不受支持')
  if (!Array.isArray(document.nodes) || !Array.isArray(document.edges)) throw new TypeError('流程图结构无效')
  if (document.nodes.length > MAX_NODES) throw new TypeError(`流程图节点超过 ${MAX_NODES} 个`)
  if (document.edges.length > MAX_EDGES) throw new TypeError(`流程图连线超过 ${MAX_EDGES} 条`)
  const nodeIds = new Set<string>()
  const nodes = document.nodes.map((value) => {
    const node = checkNode(value, nodeIds)
    nodeIds.add(node.id)
    return node
  })
  const edgeIds = new Set<string>()
  const pairs = new Set<string>()
  const edges = document.edges.map((value) => {
    const edge = checkEdge(value, nodeIds, edgeIds)
    const pair = `${edge.from}\u0000${edge.to}`
    if (pairs.has(pair)) throw new TypeError('流程图存在重复方向的连线')
    edgeIds.add(edge.id)
    pairs.add(pair)
    return edge
  })
  return { version: 1, nodes, edges }
}

/**
 * 校验并解析原生笔记，保留节点与连线顺序，不接纳未知字段。
 * @param bytes - 从磁盘取得的原生 JSON 字节。
 * @returns 验证后的独立文档；无效或超限输入抛出 `TypeError`。
 */
export function decodeFlowchart(bytes: Uint8Array): FlowchartDocument {
  if (bytes.byteLength > FLOWCHART_MAX_BYTES) throw new TypeError('原生流程图超过 1 MiB')
  return checkFlowchart(decodeJson(bytes))
}

/**
 * 创建还没有节点的原生文档；起始与结束节点由用户或助手添加。
 * @returns 空文档。
 */
export function newFlowchart(): FlowchartDocument {
  return { version: 1, nodes: [], edges: [] }
}

/**
 * 序列化经领域校验的原生文档，超限时不产生可写入的结果。
 * @param document - 已通过校验的流程图。
 * @returns 持久化所用的 UTF-8 JSON 字节。
 */
export function encodeFlowchart(document: FlowchartDocument): Buffer {
  const bytes = Buffer.from(`${JSON.stringify(document)}\n`, 'utf8')
  if (bytes.byteLength > FLOWCHART_MAX_BYTES) throw new TypeError('原生流程图超过 1 MiB')
  return bytes
}

/**
 * 以实际读取的磁盘字节计算内容基准，而不是依靠文件修改时间。
 * @param bytes - 原生文件字节。
 * @returns 供编辑请求原样传回的不透明版本。
 */
export function flowchartRevision(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function optionalCoordinate(edit: Record<string, unknown>, field: 'x' | 'y'): number | undefined {
  return Object.hasOwn(edit, field) ? coordinate(edit[field]) : undefined
}

/**
 * 在执行任何操作前，检查整批操作的字段和参数值并生成独立副本。
 * @param input - 不可信的编辑批次。
 * @returns 非空且不超过 64 项的已验证操作。
 */
export function parseFlowchartEdits(input: unknown): FlowchartEdit[] {
  if (!Array.isArray(input) || input.length === 0 || input.length > MAX_EDITS) {
    throw new TypeError(`流程图每批需要 1 至 ${MAX_EDITS} 个操作`)
  }
  return Array.from({ length: input.length }, (_, index): FlowchartEdit => {
    if (!Object.hasOwn(input, index)) throw new TypeError('流程图编辑操作无效')
    const edit = object(input[index], '流程图编辑操作')
    switch (edit.op) {
      case 'add_node': {
        keys(edit, ['op', 'text'], ['id', 'shape', 'x', 'y'])
        const added: FlowchartEdit = { op: 'add_node', text: label(edit.text) }
        if (Object.hasOwn(edit, 'id')) added.id = identifier(edit.id)
        if (Object.hasOwn(edit, 'shape')) added.shape = shape(edit.shape)
        const x = optionalCoordinate(edit, 'x')
        const y = optionalCoordinate(edit, 'y')
        if ((x === undefined) !== (y === undefined)) throw new TypeError('流程图节点位置无效')
        if (x !== undefined && y !== undefined) Object.assign(added, { x, y })
        return added
      }
      case 'update_node': {
        keys(edit, ['op', 'id'], ['text', 'shape', 'x', 'y'])
        const updated: FlowchartEdit = { op: 'update_node', id: identifier(edit.id) }
        if (Object.hasOwn(edit, 'text')) updated.text = label(edit.text)
        if (Object.hasOwn(edit, 'shape')) updated.shape = shape(edit.shape)
        const x = optionalCoordinate(edit, 'x')
        const y = optionalCoordinate(edit, 'y')
        if ((x === undefined) !== (y === undefined)) throw new TypeError('流程图节点位置无效')
        if (x !== undefined && y !== undefined) Object.assign(updated, { x, y })
        if (updated.text === undefined && updated.shape === undefined && x === undefined) {
          throw new TypeError('流程图节点没有要修改的内容')
        }
        return updated
      }
      case 'delete_node':
        keys(edit, ['op', 'id'])
        return { op: 'delete_node', id: identifier(edit.id) }
      case 'add_edge': {
        keys(edit, ['op', 'from', 'to'], ['id', 'text'])
        const added: FlowchartEdit = { op: 'add_edge', from: identifier(edit.from), to: identifier(edit.to) }
        if (Object.hasOwn(edit, 'id')) added.id = identifier(edit.id)
        if (Object.hasOwn(edit, 'text')) added.text = label(edit.text)
        return added
      }
      case 'update_edge': {
        keys(edit, ['op', 'id'], ['from', 'to', 'text'])
        const updated: FlowchartEdit = { op: 'update_edge', id: identifier(edit.id) }
        if (Object.hasOwn(edit, 'from')) updated.from = identifier(edit.from)
        if (Object.hasOwn(edit, 'to')) updated.to = identifier(edit.to)
        if (Object.hasOwn(edit, 'text')) updated.text = label(edit.text)
        if (updated.from === undefined && updated.to === undefined && updated.text === undefined) {
          throw new TypeError('流程图连线没有要修改的内容')
        }
        return updated
      }
      case 'delete_edge':
        keys(edit, ['op', 'id'])
        return { op: 'delete_edge', id: identifier(edit.id) }
      case 'auto_layout':
        keys(edit, ['op'])
        return { op: 'auto_layout' }
      default: throw new TypeError('流程图编辑操作无效')
    }
  })
}

function nodeAt(nodes: ReadonlyMap<string, FlowchartNode>, key: string): FlowchartNode {
  const found = nodes.get(key)
  if (found === undefined) throw new TypeError('流程图节点不存在')
  return found
}

function edgeAt(edges: ReadonlyMap<string, FlowchartEdge>, key: string): FlowchartEdge {
  const found = edges.get(key)
  if (found === undefined) throw new TypeError('流程图连线不存在')
  return found
}

function assertPair(document: FlowchartDocument, edge: FlowchartEdge, self: string): void {
  if (edge.from === edge.to) throw new TypeError('流程图连线不能连接节点自身')
  if (document.edges.some(other => other.id !== self && other.from === edge.from && other.to === edge.to)) {
    throw new TypeError('流程图存在重复方向的连线')
  }
}

function assertNever(edit: never): never {
  throw new TypeError(`流程图编辑操作无效：${String(edit)}`)
}

/**
 * 编辑只发生在调用方独占的临时文档中；任一操作失败时，调用方不得保存该文档。
 * @param document - 未发布的、已验证的文档副本。
 * @param edits - 按发送顺序应用的已验证操作。
 * @returns 全批通过引用和预算检查后的同一份文档。
 */
export function applyFlowchartEdits(document: FlowchartDocument, edits: readonly FlowchartEdit[]): FlowchartDocument {
  let nodes = new Map(document.nodes.map(node => [node.id, node]))
  let edges = new Map(document.edges.map(edge => [edge.id, edge]))
  for (const edit of edits) {
    switch (edit.op) {
      case 'add_node': {
        if (document.nodes.length >= MAX_NODES) throw new TypeError(`流程图节点超过 ${MAX_NODES} 个`)
        const id = edit.id === undefined ? newId(new Set(nodes.keys())) : edit.id
        if (nodes.has(id)) throw new TypeError('流程图节点标识重复')
        const node: FlowchartNode = { id, text: edit.text, shape: edit.shape ?? 'process' }
        if (edit.x !== undefined && edit.y !== undefined) Object.assign(node, { x: edit.x, y: edit.y })
        document.nodes.push(node)
        nodes.set(id, node)
        break
      }
      case 'update_node': {
        const node = nodeAt(nodes, edit.id)
        if (edit.text !== undefined) node.text = edit.text
        if (edit.shape !== undefined) node.shape = edit.shape
        if (edit.x !== undefined && edit.y !== undefined) {
          node.x = edit.x
          node.y = edit.y
        }
        break
      }
      case 'delete_node': {
        nodeAt(nodes, edit.id)
        document.nodes = document.nodes.filter(node => node.id !== edit.id)
        document.edges = document.edges.filter(edge => edge.from !== edit.id && edge.to !== edit.id)
        nodes = new Map(document.nodes.map(node => [node.id, node]))
        edges = new Map(document.edges.map(edge => [edge.id, edge]))
        break
      }
      case 'add_edge': {
        if (document.edges.length >= MAX_EDGES) throw new TypeError(`流程图连线超过 ${MAX_EDGES} 条`)
        nodeAt(nodes, edit.from)
        nodeAt(nodes, edit.to)
        const id = edit.id === undefined ? newId(new Set(edges.keys())) : edit.id
        if (edges.has(id)) throw new TypeError('流程图连线标识重复')
        const edge: FlowchartEdge = { id, from: edit.from, to: edit.to, text: edit.text ?? '' }
        assertPair(document, edge, id)
        document.edges.push(edge)
        edges.set(id, edge)
        break
      }
      case 'update_edge': {
        const edge = edgeAt(edges, edit.id)
        if (edit.from !== undefined) nodeAt(nodes, edit.from)
        if (edit.to !== undefined) nodeAt(nodes, edit.to)
        const next: FlowchartEdge = {
          id: edge.id,
          from: edit.from ?? edge.from,
          to: edit.to ?? edge.to,
          text: edit.text ?? edge.text,
        }
        assertPair(document, next, edge.id)
        Object.assign(edge, next)
        break
      }
      case 'delete_edge':
        edgeAt(edges, edit.id)
        document.edges = document.edges.filter(edge => edge.id !== edit.id)
        edges = new Map(document.edges.map(edge => [edge.id, edge]))
        break
      case 'auto_layout':
        for (const node of document.nodes) {
          delete node.x
          delete node.y
        }
        break
      default: assertNever(edit)
    }
  }
  return document
}
