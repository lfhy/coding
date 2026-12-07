import { describe, expect, it } from 'vitest'
import { cellText, findCellText, replaceCellText } from '../src/client/excel-find.ts'
import type { ExcelDocument } from '../src/client/office-document.ts'

const BOOK: ExcelDocument = {
  version: 1,
  kind: 'excel',
  sheets: [
    {
      id: 'data', name: '数据', cells: [
        { row: 1, column: 1, value: 'Alpha' },
        { row: 0, column: 0, value: 'alpha beta ALPHA' },
        { row: 2, column: 0, value: 12 },
        { row: 3, column: 0, value: true },
        { row: 4, column: 0, value: '文本', formula: '=A1' },
        { row: 5, column: 0, value: null },
      ],
    },
    { id: 'notes', name: '备注', cells: [{ row: 0, column: 2, value: 'alpha' }] },
  ],
}

describe('单元格可查找文字', () => {
  it('字符串按原文，数字与布尔值按显示值', () => {
    expect(cellText({ row: 0, column: 0, value: '文字' })).toBe('文字')
    expect(cellText({ row: 0, column: 0, value: 1.5 })).toBe('1.5')
    expect(cellText({ row: 0, column: 0, value: false })).toBe('false')
  })

  it('空单元格与公式单元格不参与查找，避免改写公式', () => {
    expect(cellText({ row: 0, column: 0, value: null })).toBeNull()
    expect(cellText({ row: 0, column: 0, value: '文本', formula: '=A1' })).toBeNull()
  })
})

describe('Excel 查找', () => {
  it('按工作表、行列、格内顺序枚举，忽略大小写', () => {
    expect(findCellText(BOOK, 'alpha').map(hit => [hit.sheetId, hit.row, hit.column, hit.offset])).toEqual([
      ['data', 0, 0, 0], ['data', 0, 0, 11], ['data', 1, 1, 0], ['notes', 0, 2, 0],
    ])
  })

  it('数字按显示值命中，公式单元格找不到', () => {
    expect(findCellText(BOOK, '12')).toHaveLength(1)
    expect(findCellText(BOOK, '文本')).toEqual([])
  })

  it('空查找词没有命中', () => {
    expect(findCellText(BOOK, '')).toEqual([])
  })
})

describe('Excel 替换', () => {
  it('每格只写一次，格内所有命中一起替换，索引与计数对得上', () => {
    const updates = replaceCellText(BOOK, 'alpha', 'x')
    expect(updates).toEqual([
      { sheetId: 'data', row: 0, column: 0, text: 'x beta x', count: 2 },
      { sheetId: 'data', row: 1, column: 1, text: 'x', count: 1 },
      { sheetId: 'notes', row: 0, column: 2, text: 'x', count: 1 },
    ])
  })

  it('替换词里的美元符按字面写入', () => {
    expect(replaceCellText(BOOK, 'beta', '$&')[0]?.text).toBe('alpha $& ALPHA')
  })

  it('没有命中时没有写回', () => {
    expect(replaceCellText(BOOK, '找不到', 'x')).toEqual([])
    expect(replaceCellText(BOOK, '', 'x')).toEqual([])
  })
})
