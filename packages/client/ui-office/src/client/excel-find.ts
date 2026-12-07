/** Excel 笔记的查找与替换计算：只处理单元格里的文字，公式与数字不参与替换。 */
import { DEFAULT_FIND_OPTIONS, findPattern, type FindOptions } from 'coding-client-ui-primitives'
import type { ExcelCell, ExcelDocument, ExcelSheet } from './office-document.ts'

/** 单元格里的一处文字命中。 */
export interface ExcelTextHit {
  readonly sheetId: string
  /** 零基行号。 */
  readonly row: number
  /** 零基列号。 */
  readonly column: number
  /** 命中在该单元格文字中的起点。 */
  readonly offset: number
  /** 命中长度。 */
  readonly length: number
  /** 命中时该单元格的完整文字，替换前用于确认内容没被改过。 */
  readonly text: string
}

/** 一处需要写回的整格文字：替换后该单元格中所有命中的结果。 */
export interface ExcelTextUpdate {
  readonly sheetId: string
  readonly row: number
  readonly column: number
  /** 替换后的完整单元格文字。 */
  readonly text: string
  /** 这次替换掉的命中处数。 */
  readonly count: number
}

/**
 * 取单元格可被查找的文字：字符串按原文，数字与布尔值按显示值。
 * 公式单元格的显示值由引擎计算，改写它会毁掉公式，因此不参与查找。
 * @param cell - 快照里的单元格。
 * @returns 可查找的文字；空单元格与公式单元格返回 null。
 */
export function cellText(cell: ExcelCell): string | null {
  if (cell.formula !== undefined || cell.value === null) return null
  return typeof cell.value === 'string' ? cell.value : String(cell.value)
}

/**
 * 在单元格文字里按查找选项找出所有命中位置；非法正则不产生命中。
 * @param text - 单元格文字。
 * @param query - 查找词；空串没有命中。
 * @param options - 大小写、全词与正则开关。
 * @returns 命中起点与长度，按出现顺序排列。
 */
function occurrences(text: string, query: string, options: FindOptions): { offset: number; length: number }[] {
  if (query === '') return []
  let pattern: RegExp | null
  try { pattern = findPattern(query, options) } catch { return [] }
  if (pattern === null) return []
  const found: { offset: number; length: number }[] = []
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    if (match[0].length === 0) { pattern.lastIndex += 1; continue }
    found.push({ offset: match.index, length: match[0].length })
  }
  return found
}

/**
 * 枚举工作簿里所有文字命中，顺序为工作表顺序、行升序、列升序、单元格内从左到右。
 * @param document - 当前工作簿快照。
 * @param query - 查找词。
 * @returns 按上述顺序排列的命中。
 */
export function findCellText(document: ExcelDocument, query: string, options: FindOptions = DEFAULT_FIND_OPTIONS): ExcelTextHit[] {
  const hits: ExcelTextHit[] = []
  for (const { sheet, cells } of orderedCells(document)) {
    for (const { cell, text } of cells) {
      for (const found of occurrences(text, query, options)) {
        hits.push({ sheetId: sheet.id, row: cell.row, column: cell.column, ...found, text })
      }
    }
  }
  return hits
}

/**
 * 计算「全部替换」要写回的单元格：每个命中的单元格只写一次，命中按从左到右替换。
 * 替换词里的 `$` 按字面写入。
 * @param document - 当前工作簿快照。
 * @param query - 查找词。
 * @param value - 替换文本。
 * @returns 需要写回的整格文字；没有命中时为空数组。
 */
export function replaceCellText(document: ExcelDocument, query: string, value: string,
  options: FindOptions = DEFAULT_FIND_OPTIONS): ExcelTextUpdate[] {
  const updates: ExcelTextUpdate[] = []
  for (const { sheet, cells } of orderedCells(document)) {
    for (const { cell, text } of cells) {
      const found = occurrences(text, query, options)
      if (found.length === 0) continue
      let next = ''
      let cursor = 0
      for (const hit of found) {
        next += text.slice(cursor, hit.offset) + value
        cursor = hit.offset + hit.length
      }
      updates.push({ sheetId: sheet.id, row: cell.row, column: cell.column, text: next + text.slice(cursor), count: found.length })
    }
  }
  return updates
}

/**
 * 按工作表顺序与行列顺序列出可查找的单元格，保证每次枚举的顺序一致。
 * @param document - 当前工作簿快照。
 * @returns 每张表及其按行、列排好序的可查找单元格。
 */
function orderedCells(document: ExcelDocument): { sheet: ExcelSheet; cells: { cell: ExcelCell; text: string }[] }[] {
  return document.sheets.map((sheet) => {
    const cells = [...sheet.cells]
      .sort((left, right) => (left.row - right.row) || (left.column - right.column))
      .flatMap((cell) => {
        const text = cellText(cell)
        return text === null ? [] : [{ cell, text }]
      })
    return { sheet, cells }
  })
}
