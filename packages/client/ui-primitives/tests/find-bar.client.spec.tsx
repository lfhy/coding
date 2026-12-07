// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { FindBar } from '../src/FindBar.tsx'
import type { FindBarLabels } from '../src/FindBar.tsx'

const labels: FindBarLabels = {
  find: '查找', findReplace: '查找与替换', replace: '替换', replaceWith: '替换为', replaceAll: '全部替换',
  nextMatch: '下一个匹配', previousMatch: '上一个匹配', closeFind: '关闭查找', noMatch: '无匹配',
  matchCount: '{current}/{total}',
}

/** 渲染一条查找栏，返回命名好的回调与本条查找栏的查询入口。 */
function setup(override: { query?: string; total?: number; active?: number; focusToken?: number } = {}) {
  const actions = {
    onQueryChange: vi.fn(), onReplacementChange: vi.fn(), onStep: vi.fn(),
    onReplace: vi.fn(), onReplaceAll: vi.fn(), onClose: vi.fn(),
  }
  render(<FindBar labels={labels} query={override.query ?? '目标'} replacement=""
    total={override.total ?? 2} active={override.active ?? 0} focusToken={override.focusToken ?? 1} {...actions} />)
  const bar = screen.getByRole('group', { name: labels.findReplace })
  const query = within(bar).getByRole('textbox', { name: labels.find }) as HTMLInputElement
  const replacement = within(bar).getByRole('textbox', { name: labels.replaceWith }) as HTMLInputElement
  return { actions, bar, query, replacement }
}

afterEach(cleanup)

describe('共享查找条', () => {
  it('显示第几处与共几处，并把焦点放在查找词上', () => {
    const { bar, query } = setup({ active: 1, total: 3 })
    expect(within(bar).getByRole('status').textContent).toBe('2/3')
    expect(document.activeElement).toBe(query)
  })

  it('查找词为空不显示计数，找不到时说没有匹配', () => {
    const empty = setup({ query: '' })
    expect(within(empty.bar).queryByRole('status')?.textContent).toBe('')
    cleanup()
    const missing = setup({ total: 0 })
    expect(within(missing.bar).getByRole('status').textContent).toBe(labels.noMatch)
    expect(within(missing.bar).getByRole('button', { name: labels.replace }).hasAttribute('disabled')).toBe(true)
    expect(within(missing.bar).getByRole('button', { name: labels.nextMatch }).hasAttribute('disabled')).toBe(true)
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
