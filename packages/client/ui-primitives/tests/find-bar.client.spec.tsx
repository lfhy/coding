// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { DEFAULT_FIND_OPTIONS, FindBar, findPattern } from '../src/FindBar.tsx'
import type { FindBarLabels, FindOptions } from '../src/FindBar.tsx'

const labels: FindBarLabels = {
  find: '查找', findReplace: '查找与替换', replace: '替换', replaceWith: '替换为', replaceAll: '全部替换',
  nextMatch: '下一个匹配', previousMatch: '上一个匹配', closeFind: '关闭查找', noMatch: '无匹配',
  matchCount: '{current}/{total}', toggleReplace: '展开替换', matchCase: '区分大小写',
  wholeWord: '全词匹配', regex: '正则表达式',
}

function setup(override: {
  query?: string
  total?: number
  active?: number
  focusToken?: number
  options?: FindOptions
  error?: string
} = {}) {
  const actions = {
    onQueryChange: vi.fn(), onReplacementChange: vi.fn(), onOptionsChange: vi.fn(), onStep: vi.fn(),
    onReplace: vi.fn(), onReplaceAll: vi.fn(), onClose: vi.fn(),
  }
  render(<FindBar labels={labels} query={override.query ?? '目标'} replacement=""
    options={override.options ?? DEFAULT_FIND_OPTIONS} total={override.total ?? 2}
    active={override.active ?? 0} focusToken={override.focusToken ?? 1}
    error={override.error} {...actions} />)
  const bar = screen.getByRole('group', { name: labels.findReplace })
  const query = within(bar).getByRole('textbox', { name: labels.find }) as HTMLInputElement
  const replacement = within(bar).getByRole('textbox', { name: labels.replaceWith }) as HTMLInputElement
  return { actions, bar, query, replacement }
}

afterEach(cleanup)

describe('查找词编译', () => {
  it('默认按字面、忽略大小写匹配，元字符不当通配符', () => {
    expect(findPattern('a.b', DEFAULT_FIND_OPTIONS)?.test('A.B')).toBe(true)
    expect(findPattern('a.b', DEFAULT_FIND_OPTIONS)?.test('axb')).toBe(false)
  })

  it('区分大小写、全词与正则按开关生效', () => {
    const matchCase = { ...DEFAULT_FIND_OPTIONS, matchCase: true }
    const wholeWord = { ...DEFAULT_FIND_OPTIONS, wholeWord: true }
    const regex = { ...DEFAULT_FIND_OPTIONS, regex: true }
    expect(findPattern('a', matchCase)?.test('A')).toBe(false)
    expect(findPattern('a', wholeWord)?.test('cat')).toBe(false)
    expect(findPattern('a', wholeWord)?.test('a cat')).toBe(true)
    expect(findPattern('目标', wholeWord)?.test('小目标')).toBe(false)
    expect(findPattern('目标', wholeWord)?.test('目标 文字')).toBe(true)
    expect(findPattern('a.c', regex)?.test('abc')).toBe(true)
  })

  it('空查找词返回 null，非法正则交给调用方捕获', () => {
    expect(findPattern('', DEFAULT_FIND_OPTIONS)).toBeNull()
    expect(() => findPattern('(', { ...DEFAULT_FIND_OPTIONS, regex: true })).toThrow()
  })
})

describe('查找浮层', () => {
  it('显示第几处与共几处，并把焦点放在查找词上', () => {
    const { bar, query } = setup({ active: 1, total: 3 })
    expect(within(bar).getByRole('status').textContent).toBe('2/3')
    expect(document.activeElement).toBe(query)
  })

  it('查找词为空不显示计数，找不到时说没有匹配', () => {
    const empty = setup({ query: '' })
    expect(within(empty.bar).getByRole('status').textContent).toBe('')
    cleanup()
    const missing = setup({ total: 0 })
    expect(within(missing.bar).getByRole('status').textContent).toBe(labels.noMatch)
    expect(within(missing.bar).getByRole('button', { name: labels.replace }).hasAttribute('disabled')).toBe(true)
    expect(within(missing.bar).getByRole('button', { name: labels.nextMatch }).hasAttribute('disabled')).toBe(true)
  })

  it('非法表达式用错误文案替换计数', () => {
    const { bar } = setup({ error: '表达式无效' })
    expect(within(bar).getByRole('status').textContent).toBe('表达式无效')
  })

  it('查找词输入框里 Enter 向后、Shift+Enter 向前，Escape 关闭', () => {
    const { actions, query } = setup()
    fireEvent.keyDown(query, { key: 'Enter' })
    expect(actions.onStep).toHaveBeenLastCalledWith(1)
    fireEvent.keyDown(query, { key: 'Enter', shiftKey: true })
    expect(actions.onStep).toHaveBeenLastCalledWith(-1)
    fireEvent.keyDown(query, { key: 'Escape' })
    expect(actions.onClose).toHaveBeenCalledOnce()
  })

  it('替换词输入框里 Enter 替换当前一处，Escape 关闭', () => {
    const { actions, replacement } = setup()
    fireEvent.change(replacement, { target: { value: '新词' } })
    expect(actions.onReplacementChange).toHaveBeenCalledWith('新词')
    fireEvent.keyDown(replacement, { key: 'Enter' })
    expect(actions.onReplace).toHaveBeenCalledOnce()
    fireEvent.keyDown(replacement, { key: 'Escape' })
    expect(actions.onClose).toHaveBeenCalledOnce()
  })

  it('箭头展开或收起替换行，开关切换查找选项', () => {
    const { actions, bar } = setup()
    fireEvent.click(within(bar).getByRole('button', { name: labels.toggleReplace }))
    expect(within(bar).queryByRole('textbox', { name: labels.replaceWith })).toBeNull()
    fireEvent.click(within(bar).getByRole('button', { name: labels.toggleReplace }))
    expect(within(bar).getByRole('textbox', { name: labels.replaceWith })).toBeTruthy()
    for (const name of [labels.matchCase, labels.wholeWord, labels.regex]) {
      fireEvent.click(within(bar).getByRole('button', { name }))
    }
    expect(actions.onOptionsChange).toHaveBeenCalledTimes(3)
    expect(actions.onOptionsChange).toHaveBeenLastCalledWith({ matchCase: false, wholeWord: false, regex: true })
  })

  it('按钮触发前后跳转、两种替换与关闭', () => {
    const { actions, bar } = setup()
    fireEvent.click(within(bar).getByRole('button', { name: labels.previousMatch }))
    fireEvent.click(within(bar).getByRole('button', { name: labels.nextMatch }))
    fireEvent.click(within(bar).getByRole('button', { name: labels.replace }))
    fireEvent.click(within(bar).getByRole('button', { name: labels.replaceAll }))
    fireEvent.click(within(bar).getByRole('button', { name: labels.closeFind }))
    expect(actions.onStep.mock.calls).toEqual([[-1], [1]])
    expect(actions.onReplace).toHaveBeenCalledOnce()
    expect(actions.onReplaceAll).toHaveBeenCalledOnce()
    expect(actions.onClose).toHaveBeenCalledOnce()
  })

  it('再次打开时把焦点拉回查找词并选中已有内容', () => {
    const { query } = setup()
    fireEvent.change(query, { target: { value: '目标' } })
    query.setSelectionRange(1, 2)
    cleanup()
    setup({ focusToken: 2 })
    const next = screen.getByRole('textbox', { name: labels.find }) as HTMLInputElement
    expect(document.activeElement).toBe(next)
    expect([next.selectionStart, next.selectionEnd]).toEqual([0, next.value.length])
  })
})
