/** draw.io 原生 XML 的安全边界、结构投影和有限助手编辑；不负责笔记路径与写入时序。 */
import { createHash, randomUUID } from 'node:crypto'
import { inflateRawSync } from 'node:zlib'
import { escapeXml, readOfficeXml, type XmlAttribute, type XmlElement } from './office/xml.ts'

/** draw.io XML 笔记沿用原流程图的 1 MiB 字节预算。 */
export const DRAWIO_MAX_BYTES = 1 * 1024 * 1024
const MAX_NODES = 200
const MAX_EDGES = 400
const MAX_LABEL_CHARS = 200
const MAX_COORDINATE = 100_000
const MAX_INFLATED_BYTES = DRAWIO_MAX_BYTES * 4

/** draw.io 画布中供助手识别和创建的常用节点形状。 */
export type DrawioShape = 'process' | 'decision' | 'terminator' | 'io'

/** 一个 draw.io 顶点的可读投影；XML 仍是唯一持久化格式。 */
export interface DrawioNode {
  id: string
  text: string
  shape: DrawioShape
  x?: number
  y?: number
}

/** 一个 draw.io 连线的可读投影。 */
export interface DrawioEdge {
  id: string
  from: string
  to: string
  text: string
}

/** 供笔记助手分页读取的 draw.io 结构投影。 */
export interface DrawioGraph {
  version: 1
  nodes: DrawioNode[]
  edges: DrawioEdge[]
}

/** 助手在 draw.io XML 上执行的有限编辑操作。 */
export type DrawioEdit =
  | { op: 'add_node'; id?: string; text: string; shape?: DrawioShape; x?: number; y?: number }
  | { op: 'update_node'; id: string; text?: string; shape?: DrawioShape; x?: number; y?: number }
  | { op: 'delete_node'; id: string }
  | { op: 'add_edge'; id?: string; from: string; to: string; text?: string }
  | { op: 'update_edge'; id: string; from?: string; to?: string; text?: string }
  | { op: 'delete_edge'; id: string }
  | { op: 'auto_layout' }

type XmlNode = MutableXmlElement | string
type MutableXmlElement = Omit<XmlElement, 'attributes' | 'children'> & {
  attributes: XmlAttribute[]
  children: XmlNode[]
}

type CellRef = {
  element: MutableXmlElement
  cell: MutableXmlElement
  wrapped: boolean
}

const SHAPES: readonly DrawioShape[] = ['process', 'decision', 'terminator', 'io']
const SHAPE_STYLE: Record<DrawioShape, string> = {
  process: 'shape=rectangle',
  decision: 'shape=rhombus',
  terminator: 'shape=ellipse',
  io: 'shape=parallelogram',
}

function invalid(message = 'draw.io 文件格式无效'): never { throw new TypeError(message) }

function cloneXml(element: XmlElement): MutableXmlElement {
  return {
    local: element.local,
    uri: element.uri,
    attributes: element.attributes.map(attribute => ({ ...attribute })),
    children: element.children.map(child => typeof child === 'string' ? child : cloneXml(child)),
  }
}

function assertPlainXml(element: XmlElement): void {
  if (element.uri !== '' || element.attributes.some(attribute => attribute.uri !== '')) {
    invalid('draw.io 不支持带命名空间的 XML')
  }
  for (const item of element.children) if (typeof item !== 'string') assertPlainXml(item)
}

function attr(element: Pick<XmlElement, 'attributes'> | undefined, name: string): string | undefined {
  return element?.attributes.find(attribute => attribute.local === name && attribute.uri === '')?.value
}

function setAttr(element: MutableXmlElement, name: string, value: string): void {
  const current = element.attributes.find(attribute => attribute.local === name && attribute.uri === '')
  if (current !== undefined) current.value = value
  else element.attributes.push({ local: name, uri: '', value })
}

function removeAttr(element: MutableXmlElement, name: string): void {
  element.attributes = element.attributes.filter(attribute => !(attribute.local === name && attribute.uri === ''))
}

function child(element: XmlElement | undefined, name: string): XmlElement | undefined {
  return element?.children.find((item): item is XmlElement => typeof item !== 'string' && item.local === name)
}

function children(element: XmlElement | undefined, name?: string): XmlElement[] {
  return element?.children.filter((item): item is XmlElement => typeof item !== 'string'
    && (name === undefined || item.local === name)) ?? []
}

function serialize(element: XmlElement): string {
  assertPlainXml(element)
  const attributes = element.attributes.map(attribute => ` ${attribute.local}="${escapeXml(attribute.value)}"`).join('')
  if (element.children.length === 0) return `<${element.local}${attributes}/>`
  return `<${element.local}${attributes}>${element.children.map(item =>
    typeof item === 'string' ? escapeXml(item) : serialize(item)).join('')}</${element.local}>`
}

function parse(source: string): MutableXmlElement {
  try {
    const document = cloneXml(readOfficeXml(Buffer.from(source, 'utf8')))
    assertPlainXml(document)
    return document
  } catch (error) {
    if (error instanceof TypeError && error.message !== 'Office XML 格式无效') throw error
    return invalid()
  }
}

function decodeCompressedDiagram(diagram: MutableXmlElement): void {
  if (child(diagram, 'mxGraphModel') !== undefined) return
  const encoded = diagram.children.filter((item): item is string => typeof item === 'string').join('').trim()
  if (encoded === '') return invalid('draw.io 页面为空')
  try {
    const inflated = inflateRawSync(Buffer.from(encoded, 'base64'), { maxOutputLength: MAX_INFLATED_BYTES }).toString('utf8')
    if (Buffer.byteLength(inflated, 'utf8') > MAX_INFLATED_BYTES) invalid('draw.io 压缩页面超过解压预算')
    const graphSource = decodeURIComponent(inflated)
    const graph = parse(graphSource)
    if (graph.local !== 'mxGraphModel') return invalid('draw.io 页面结构无效')
    diagram.children = [graph]
    removeAttr(diagram, 'compressed')
  } catch (error) {
    if (error instanceof TypeError) throw error
    invalid('draw.io 页面压缩数据无效')
  }
}

function rootOf(document: MutableXmlElement): MutableXmlElement {
  if (document.local !== 'mxfile') return invalid('draw.io 根元素无效')
  const diagrams = children(document, 'diagram')
  if (diagrams.length !== 1) invalid('draw.io 流程图必须只有一个页面')
  const diagram = diagrams[0]
  if (diagram === undefined) return invalid('draw.io 没有页面')
  decodeCompressedDiagram(diagram as MutableXmlElement)
  const model = child(diagram, 'mxGraphModel') as MutableXmlElement | undefined
  const graphRoot = child(model, 'root') as MutableXmlElement | undefined
  if (model === undefined || graphRoot === undefined) return invalid('draw.io 页面结构无效')
  return graphRoot
}

function graphDocument(xml: string): { document: MutableXmlElement; root: MutableXmlElement } {
  const document = parse(xml)
  const root = rootOf(document)
  validateGraph(root)
  return { document, root }
}

function idOf(ref: CellRef): string {
  const id = attr(ref.wrapped ? ref.element : ref.cell, 'id') ?? attr(ref.cell, 'id')
  if (id === undefined || id === '' || id.length > 128 || !id.trim() || /[\u0000-\u001f\u007f]/u.test(id)) {
    invalid('draw.io 元素标识无效')
  }
  return id
}

function rawLabel(ref: CellRef): string { return attr(ref.wrapped ? ref.element : ref.cell, 'label') ?? attr(ref.cell, 'value') ?? '' }

function labelOf(ref: CellRef): string {
  return rawLabel(ref).replace(/<[^>]*>/gu, '').replace(/\s+/gu, ' ').trim().slice(0, MAX_LABEL_CHARS)
}

function numberAttr(element: XmlElement | undefined, name: string): number | undefined {
  const value = attr(element, name)
  if (value === undefined || value === '') return undefined
  const number = Number(value)
  return Number.isFinite(number) && Math.abs(number) <= MAX_COORDINATE ? number : undefined
}

function validateGeometry(ref: CellRef): void {
  const geometry = child(ref.cell, 'mxGeometry')
  for (const name of ['x', 'y', 'width', 'height'] as const) {
    const value = attr(geometry, name)
    if (value === undefined || value === '') continue
    const number = Number(value)
    if (!Number.isFinite(number) || Math.abs(number) > MAX_COORDINATE || name.startsWith('width') && number < 0 || name === 'height' && number < 0) {
      invalid('流程图节点位置无效')
    }
  }
}

function styleShape(style: string): DrawioShape {
  const shape = /(?:^|;)shape=([^;]+)/u.exec(style)?.[1]
  if (shape === 'rhombus') return 'decision'
  if (shape === 'ellipse' || shape === 'doubleEllipse' || shape === 'terminator') return 'terminator'
  if (shape === 'parallelogram' || shape === 'hexagon') return 'io'
  return 'process'
}

function geometryOf(ref: CellRef): XmlElement | undefined { return child(ref.cell, 'mxGeometry') }

function cellRef(element: MutableXmlElement): CellRef | undefined {
  if (element.local === 'mxCell') return attr(element, 'id') === undefined ? undefined : { element, cell: element, wrapped: false }
  if (element.local !== 'object' && element.local !== 'UserObject') return undefined
  const cell = child(element, 'mxCell') as MutableXmlElement | undefined
  if (cell === undefined || (attr(element, 'id') === undefined && attr(cell, 'id') === undefined)) return undefined
  return { element, cell, wrapped: true }
}

function graphCells(root: XmlElement): CellRef[] {
  return root.children.flatMap((item) => {
    if (typeof item === 'string') return []
    const ref = cellRef(item as MutableXmlElement)
    if (ref === undefined) invalid('draw.io 图层包含不支持的元素')
    return [ref]
  })
}

function isVertex(ref: CellRef): boolean { return attr(ref.cell, 'vertex') === '1' && idOf(ref) !== '0' && idOf(ref) !== '1' }
function isEdge(ref: CellRef): boolean { return attr(ref.cell, 'edge') === '1' }

function validateGraph(root: MutableXmlElement): void {
  const cells = graphCells(root)
  const ids = new Set<string>()
  const nodes = new Set<string>()
  const edges: { from: string; to: string }[] = []
  for (const ref of cells) {
    const id = idOf(ref)
    if (ids.has(id)) invalid('draw.io 元素标识重复')
    ids.add(id)
    const label = rawLabel(ref)
    if (label.length > 16_384 || label.replace(/<[^>]*>/gu, '').length > MAX_LABEL_CHARS) invalid('流程图文字超过 200 个字符')
    if (isVertex(ref)) {
      nodes.add(id)
      validateGeometry(ref)
      if (attr(ref.cell, 'parent') === undefined) invalid('draw.io 节点缺少图层')
    }
  }
  if (nodes.size > MAX_NODES) invalid('流程图节点超过 200 个')
  for (const ref of cells) {
    if (!isEdge(ref)) continue
    const from = attr(ref.cell, 'source')
    const to = attr(ref.cell, 'target')
    if (from === undefined || to === undefined || !nodes.has(from) || !nodes.has(to)) invalid('draw.io 连线端点不存在')
    if (from === to) invalid('流程图连线不能连接节点自身')
    if (edges.some(edge => edge.from === from && edge.to === to)) invalid('流程图存在重复方向的连线')
    edges.push({ from, to })
    if (attr(ref.cell, 'parent') === undefined) invalid('draw.io 连线缺少图层')
  }
  if (edges.length > MAX_EDGES) invalid('流程图连线超过 400 条')
}

/** 解析当前 draw.io 页面中的可读节点和连线；支持 `object`/`UserObject` 包装节点。 */
export function inspectDrawio(xml: string): DrawioGraph {
  const { root } = graphDocument(xml)
  const cells = graphCells(root)
  const nodes = cells.filter(isVertex).map((ref): DrawioNode => {
    const geometry = geometryOf(ref)
    const x = numberAttr(geometry, 'x')
    const y = numberAttr(geometry, 'y')
    return {
      id: idOf(ref), text: labelOf(ref), shape: styleShape(attr(ref.cell, 'style') ?? ''),
      ...(x === undefined ? {} : { x }), ...(y === undefined ? {} : { y }),
    }
  })
  const nodeIds = new Set(nodes.map(node => node.id))
  const edges = cells.filter(isEdge).map((ref): DrawioEdge => {
    const from = attr(ref.cell, 'source')
    const to = attr(ref.cell, 'target')
    if (from === undefined || to === undefined || !nodeIds.has(from) || !nodeIds.has(to)) invalid('draw.io 连线端点不存在')
    return { id: idOf(ref), from, to, text: labelOf(ref) }
  })
  return { version: 1, nodes, edges }
}

function validLabel(value: unknown): string {
  if (typeof value !== 'string' || value.length > MAX_LABEL_CHARS || value.toWellFormed() !== value
    || /[\u0000-\u001f\u007f]/u.test(value)) invalid('流程图文字无效，最多 200 个字符')
  return value
}

function validId(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128 || !value.trim()
    || /[\u0000-\u001f\u007f]/u.test(value)) invalid('draw.io 元素标识无效')
  return value
}

function coordinate(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > MAX_COORDINATE) invalid('流程图节点位置无效')
  return value
}

function shape(value: unknown): DrawioShape {
  if (typeof value !== 'string' || !SHAPES.includes(value as DrawioShape)) invalid('流程图节点形状无效')
  return value as DrawioShape
}

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid('流程图编辑操作无效')
  return value as Record<string, unknown>
}

function knownKeys(value: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): void {
  if (required.some(key => !Object.hasOwn(value, key))
    || Object.keys(value).some(key => !required.includes(key) && !optional.includes(key))) invalid('流程图编辑操作字段无效')
}

/** 校验助手编辑批次；操作数量由工具层和 Host 共同限制。 */
export function parseDrawioEdits(input: unknown): DrawioEdit[] {
  if (!Array.isArray(input) || input.length === 0 || input.length > 32) invalid('流程图每批需要 1 至 32 个操作')
  return input.map((raw): DrawioEdit => {
    const edit = object(raw)
    switch (edit.op) {
      case 'add_node': {
        knownKeys(edit, ['op', 'text'], ['id', 'shape', 'x', 'y'])
        const result: DrawioEdit = { op: 'add_node', text: validLabel(edit.text) }
        if (edit.id !== undefined) result.id = validId(edit.id)
        if (edit.shape !== undefined) result.shape = shape(edit.shape)
        if (edit.x !== undefined || edit.y !== undefined) {
          if (edit.x === undefined || edit.y === undefined) invalid('流程图节点位置必须同时提供 x 和 y')
          result.x = coordinate(edit.x); result.y = coordinate(edit.y)
        }
        return result
      }
      case 'update_node': {
        knownKeys(edit, ['op', 'id'], ['text', 'shape', 'x', 'y'])
        if (edit.text === undefined && edit.shape === undefined && edit.x === undefined && edit.y === undefined) invalid('流程图节点没有要修改的内容')
        const result: DrawioEdit = { op: 'update_node', id: validId(edit.id) }
        if (edit.text !== undefined) result.text = validLabel(edit.text)
        if (edit.shape !== undefined) result.shape = shape(edit.shape)
        if (edit.x !== undefined || edit.y !== undefined) {
          if (edit.x === undefined || edit.y === undefined) invalid('流程图节点位置必须同时提供 x 和 y')
          result.x = coordinate(edit.x); result.y = coordinate(edit.y)
        }
        return result
      }
      case 'delete_node': knownKeys(edit, ['op', 'id']); return { op: 'delete_node', id: validId(edit.id) }
      case 'add_edge': {
        knownKeys(edit, ['op', 'from', 'to'], ['id', 'text'])
        const result: DrawioEdit = { op: 'add_edge', from: validId(edit.from), to: validId(edit.to) }
        if (edit.id !== undefined) result.id = validId(edit.id)
        if (edit.text !== undefined) result.text = validLabel(edit.text)
        return result
      }
      case 'update_edge': {
        knownKeys(edit, ['op', 'id'], ['from', 'to', 'text'])
        if (edit.from === undefined && edit.to === undefined && edit.text === undefined) invalid('流程图连线没有要修改的内容')
        const result: DrawioEdit = { op: 'update_edge', id: validId(edit.id) }
        if (edit.from !== undefined) result.from = validId(edit.from)
        if (edit.to !== undefined) result.to = validId(edit.to)
        if (edit.text !== undefined) result.text = validLabel(edit.text)
        return result
      }
      case 'delete_edge': knownKeys(edit, ['op', 'id']); return { op: 'delete_edge', id: validId(edit.id) }
      case 'auto_layout': knownKeys(edit, ['op']); return { op: 'auto_layout' }
      default: invalid('流程图编辑操作无效')
    }
  })
}

function cellAt(cells: readonly CellRef[], id: string): CellRef {
  const found = cells.find(ref => idOf(ref) === id)
  if (found === undefined) invalid('draw.io 元素不存在')
  return found
}

function ensureUniqueId(cells: readonly CellRef[], requested: string | undefined): string {
  const used = new Set(cells.map(idOf))
  const id = requested ?? randomUUID()
  if (used.has(id)) invalid('draw.io 元素标识重复')
  return id
}

function styleWithShape(style: string, next: DrawioShape): string {
  const entries = style.split(';').filter(Boolean).filter(entry => !entry.startsWith('shape=') && !entry.startsWith('html='))
  entries.push('html=0', SHAPE_STYLE[next])
  return entries.join(';')
}

function geometry(ref: CellRef): MutableXmlElement {
  const found = child(ref.cell, 'mxGeometry') as MutableXmlElement | undefined
  if (found !== undefined) return found
  const created: MutableXmlElement = { local: 'mxGeometry', uri: '', attributes: [{ local: 'as', uri: '', value: 'geometry' }], children: [] }
  ref.cell.children.push(created)
  return created
}

function setPosition(ref: CellRef, x: number, y: number): void {
  setAttr(geometry(ref), 'x', String(x)); setAttr(geometry(ref), 'y', String(y))
}

function setPlainLabel(ref: CellRef, value: string): void {
  if (ref.wrapped) setAttr(ref.element, 'label', value)
  else setAttr(ref.cell, 'value', value)
  setAttr(ref.cell, 'style', `${(attr(ref.cell, 'style') ?? '').split(';').filter(Boolean).filter(entry => !entry.startsWith('html=')).join(';')};html=0`)
}

function newCell(id: string, edit: Extract<DrawioEdit, { op: 'add_node' }>, index: number): MutableXmlElement {
  const x = edit.x ?? 80 + (index % 4) * 180
  const y = edit.y ?? 80 + Math.floor(index / 4) * 120
  return {
    local: 'mxCell', uri: '',
    attributes: [
      { local: 'id', uri: '', value: id }, { local: 'value', uri: '', value: edit.text },
      { local: 'style', uri: '', value: `rounded=0;whiteSpace=wrap;html=0;${SHAPE_STYLE[edit.shape ?? 'process']}` },
      { local: 'vertex', uri: '', value: '1' }, { local: 'parent', uri: '', value: '1' },
    ],
    children: [{ local: 'mxGeometry', uri: '', attributes: [
      { local: 'x', uri: '', value: String(x) }, { local: 'y', uri: '', value: String(y) },
      { local: 'width', uri: '', value: '120' }, { local: 'height', uri: '', value: '60' }, { local: 'as', uri: '', value: 'geometry' },
    ], children: [] }],
  }
}

function newEdge(id: string, edit: Extract<DrawioEdit, { op: 'add_edge' }>): MutableXmlElement {
  return {
    local: 'mxCell', uri: '', attributes: [
      { local: 'id', uri: '', value: id }, { local: 'value', uri: '', value: edit.text ?? '' },
      { local: 'style', uri: '', value: 'edgeStyle=orthogonalEdgeStyle;rounded=0;orthogonalLoop=1;jettySize=auto;html=0;' },
      { local: 'edge', uri: '', value: '1' }, { local: 'parent', uri: '', value: '1' },
      { local: 'source', uri: '', value: edit.from }, { local: 'target', uri: '', value: edit.to },
    ], children: [{ local: 'mxGeometry', uri: '', attributes: [
      { local: 'relative', uri: '', value: '1' }, { local: 'as', uri: '', value: 'geometry' },
    ], children: [] }],
  }
}

function removeCells(root: MutableXmlElement, ids: ReadonlySet<string>): void {
  root.children = root.children.filter(item => typeof item === 'string' || !ids.has(idOf(cellRef(item) ?? invalid())))
}

function layout(root: MutableXmlElement): void {
  const cells = graphCells(root)
  const nodes = cells.filter(isVertex)
  const edges = cells.filter(isEdge)
  const incoming = new Map(nodes.map(node => [idOf(node), 0]))
  const outgoing = new Map<string, string[]>(nodes.map(node => [idOf(node), []]))
  for (const edge of edges) {
    const source = attr(edge.cell, 'source'); const target = attr(edge.cell, 'target')
    if (source !== undefined && target !== undefined && incoming.has(target) && outgoing.has(source)) {
      incoming.set(target, (incoming.get(target) ?? 0) + 1)
      outgoing.get(source)?.push(target)
    }
  }
  const ranks = new Map<string, number>()
  const queue = [...incoming].filter(([, count]) => count === 0).map(([id]) => id)
  for (const id of queue) ranks.set(id, 0)
  for (let index = 0; index < queue.length; index += 1) {
    const source = queue[index]
    if (source === undefined) continue
    for (const target of outgoing.get(source) ?? []) {
      ranks.set(target, Math.max(ranks.get(target) ?? 0, (ranks.get(source) ?? 0) + 1))
      const count = (incoming.get(target) ?? 1) - 1
      incoming.set(target, count)
      if (count === 0) queue.push(target)
    }
  }
  for (const node of nodes) if (!ranks.has(idOf(node))) ranks.set(idOf(node), 0)
  const rows = new Map<number, CellRef[]>()
  for (const node of nodes) {
    const rank = ranks.get(idOf(node)) ?? 0
    const row = rows.get(rank) ?? []
    row.push(node); rows.set(rank, row)
  }
  for (const [rank, row] of rows) {
    row.forEach((node, index) => { setPosition(node, 80 + index * 180, 80 + rank * 120) })
  }
}

function finalize(document: MutableXmlElement): string {
  const root = rootOf(document)
  validateGraph(root)
  const output = serialize(document)
  if (Buffer.byteLength(output, 'utf8') > DRAWIO_MAX_BYTES) invalid('draw.io 流程图超过 1 MiB')
  return output
}

/** 在 XML 上执行一批助手编辑；未知操作和结构错误均在写盘前失败。 */
export function applyDrawioEdits(xml: string, edits: readonly DrawioEdit[]): string {
  const { document, root } = graphDocument(xml)
  const batch = parseDrawioEdits(edits)
  let cells = graphCells(root)
  for (const edit of batch) {
    if (edit.op === 'add_node') {
      if (cells.filter(isVertex).length >= MAX_NODES) invalid('流程图节点超过 200 个')
      root.children.push(newCell(ensureUniqueId(cells, edit.id), edit, cells.filter(isVertex).length))
    } else if (edit.op === 'update_node') {
      const ref = cellAt(cells.filter(isVertex), edit.id)
      if (edit.text !== undefined) setPlainLabel(ref, edit.text)
      if (edit.shape !== undefined) setAttr(ref.cell, 'style', styleWithShape(attr(ref.cell, 'style') ?? '', edit.shape))
      if (edit.x !== undefined && edit.y !== undefined) setPosition(ref, edit.x, edit.y)
    } else if (edit.op === 'delete_node') {
      cellAt(cells.filter(isVertex), edit.id)
      removeCells(root, new Set([edit.id, ...cells.filter(isEdge)
        .filter(edge => attr(edge.cell, 'source') === edit.id || attr(edge.cell, 'target') === edit.id).map(idOf)]))
    } else if (edit.op === 'add_edge') {
      if (edit.from === edit.to) invalid('流程图连线不能连接节点自身')
      cellAt(cells.filter(isVertex), edit.from); cellAt(cells.filter(isVertex), edit.to)
      if (cells.filter(isEdge).some(edge => attr(edge.cell, 'source') === edit.from && attr(edge.cell, 'target') === edit.to)) invalid('流程图存在重复方向的连线')
      if (cells.filter(isEdge).length >= MAX_EDGES) invalid('流程图连线超过 400 条')
      root.children.push(newEdge(ensureUniqueId(cells, edit.id), edit))
    } else if (edit.op === 'update_edge') {
      const ref = cellAt(cells.filter(isEdge), edit.id)
      const from = edit.from ?? attr(ref.cell, 'source'); const to = edit.to ?? attr(ref.cell, 'target')
      if (from === undefined || to === undefined || from === to) invalid('流程图连线端点无效')
      cellAt(cells.filter(isVertex), from); cellAt(cells.filter(isVertex), to)
      if (cells.filter(isEdge).some(edge => idOf(edge) !== edit.id && attr(edge.cell, 'source') === from && attr(edge.cell, 'target') === to)) invalid('流程图存在重复方向的连线')
      setAttr(ref.cell, 'source', from); setAttr(ref.cell, 'target', to)
      if (edit.text !== undefined) setPlainLabel(ref, edit.text)
    } else if (edit.op === 'delete_edge') {
      cellAt(cells.filter(isEdge), edit.id); removeCells(root, new Set([edit.id]))
    } else {
      layout(root)
    }
    cells = graphCells(root)
  }
  return finalize(document)
}

/** 创建一个可直接交给 draw.io `load` action 的单页空白 XML。 */
export function newDrawio(): string {
  return serialize({ local: 'mxfile', uri: '', attributes: [{ local: 'host', uri: '', value: 'coding' }], children: [{
    local: 'diagram', uri: '', attributes: [{ local: 'id', uri: '', value: randomUUID() }, { local: 'name', uri: '', value: 'Page-1' }], children: [{
      local: 'mxGraphModel', uri: '', attributes: [{ local: 'grid', uri: '', value: '1' }, { local: 'gridSize', uri: '', value: '10' }], children: [{
        local: 'root', uri: '', attributes: [], children: [
          { local: 'mxCell', uri: '', attributes: [{ local: 'id', uri: '', value: '0' }], children: [] },
          { local: 'mxCell', uri: '', attributes: [{ local: 'id', uri: '', value: '1' }, { local: 'parent', uri: '', value: '0' }], children: [] },
        ],
      }],
    }],
  }] })
}

/** 校验并规范化 draw.io XML；拒绝 DTD、外部实体、命名空间、非法图结构和多页文件。 */
export function checkDrawio(input: unknown): string {
  if (typeof input !== 'string' || input.length === 0 || Buffer.byteLength(input, 'utf8') > DRAWIO_MAX_BYTES) invalid('draw.io 流程图超过 1 MiB')
  const document = parse(input)
  return finalize(document)
}

/** 从磁盘读取 UTF-8 draw.io XML；压缩页面会在有界解压后展开。 */
export function decodeDrawio(bytes: Uint8Array): string {
  if (bytes.byteLength > DRAWIO_MAX_BYTES) invalid('draw.io 流程图超过 1 MiB')
  try { return checkDrawio(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) }
  catch (error) { if (error instanceof TypeError) throw error; invalid() }
}

/** 规范化并序列化 draw.io XML，限制写入后的完整字节数。 */
export function encodeDrawio(xml: string): Buffer {
  const bytes = Buffer.from(`${checkDrawio(xml)}\n`, 'utf8')
  if (bytes.byteLength > DRAWIO_MAX_BYTES) invalid('draw.io 流程图超过 1 MiB')
  return bytes
}

/** 以磁盘字节计算 draw.io 文档版本。 */
export function drawioRevision(bytes: Uint8Array): string { return createHash('sha256').update(bytes).digest('hex') }
