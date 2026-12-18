/** draw.io 笔记的兼容入口；外部契约保留流程图命名，磁盘内容是 draw.io XML。 */
import {
  DRAWIO_MAX_BYTES, applyDrawioEdits, checkDrawio, decodeDrawio, drawioRevision, encodeDrawio,
  inspectDrawio, newDrawio, parseDrawioEdits,
} from './drawio.ts'
import type { FlowchartDocument, FlowchartEdit, FlowchartGraph } from './types.ts'

/** draw.io XML 笔记只以此后缀保存。 */
export const NOTE_FLOWCHART_SUFFIX = '.codingflowchart'
export const FLOWCHART_MAX_BYTES = DRAWIO_MAX_BYTES

export type { FlowchartDocument, FlowchartEdit, FlowchartGraph }

export function isFlowchartName(name: string): boolean {
  return name.toLowerCase().endsWith(NOTE_FLOWCHART_SUFFIX) && name.length > NOTE_FLOWCHART_SUFFIX.length
}

/** 校验并规范化 draw.io XML。 */
export function checkFlowchart(input: unknown): FlowchartDocument {
  return checkDrawio(input)
}

/** 读取并校验 draw.io XML。 */
export function decodeFlowchart(bytes: Uint8Array): FlowchartDocument {
  return decodeDrawio(bytes)
}

/** 创建可直接载入 draw.io 的空白 XML。 */
export function newFlowchart(): FlowchartDocument {
  return newDrawio()
}

/** 编码 draw.io XML，并执行字节预算校验。 */
export function encodeFlowchart(document: FlowchartDocument): Buffer {
  return encodeDrawio(document)
}

/** 以磁盘字节计算 draw.io 文档版本。 */
export function flowchartRevision(bytes: Uint8Array): string {
  return drawioRevision(bytes)
}

/** 校验助手的结构化编辑批次。 */
export function parseFlowchartEdits(input: unknown): FlowchartEdit[] {
  return parseDrawioEdits(input)
}

/** 在 draw.io XML 上执行助手编辑，并返回新的 XML。 */
export function applyFlowchartEdits(document: FlowchartDocument, edits: readonly FlowchartEdit[]): FlowchartDocument {
  return applyDrawioEdits(document, edits)
}

/** 将 draw.io XML 投影成助手可分页读取的节点和连线。 */
export function inspectFlowchart(document: FlowchartDocument): FlowchartGraph {
  return inspectDrawio(document)
}
