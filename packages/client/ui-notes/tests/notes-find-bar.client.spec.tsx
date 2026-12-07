// @vitest-environment jsdom
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { NotesEditor } from '../src/client/NotesEditor.tsx'
import { zh } from '../src/client/locales.ts'
import type { NotesLocaleKey } from '../src/client/locales.ts'

const t = (key: NotesLocaleKey): string => zh[key]

/** 受控编辑区：替换动作写回正文，和笔记页的草稿状态一致。 */
function Harness({ initial, saved }: { initial: string; saved: (content: string) => void }) {
  const [content, setContent] = useState(initial)
  return <NotesEditor content={content} onChange={(next) => { setContent(next); saved(next) }}
    onBlur={() => {}} t={t} />
}

const sourceField = (): HTMLTextAreaElement => screen.getByLabelText(zh.source) as HTMLTextAreaElement
/** 查找框的查找词与替换词输入框；工具条的查找按钮同名，用 textbox 角色区分。 */
const queryField = (): HTMLInputElement => screen.getByRole('textbox', { name: zh.find })
const replaceField = (): HTMLInputElement => screen.getByRole('textbox', { name: zh.replaceWith })
const pressFind = (): void => {
  act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, cancelable: true })) })
}

afterEach(cleanup)

describe('笔记查找与替换', () => {
  it('Ctrl+F 打开查找框，再按一次关闭', () => {
    render(<Harness initial="alpha beta alpha" saved={() => {}} />)
    const keydown = new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, cancelable: true })
    act(() => { window.dispatchEvent(keydown) })
    expect(keydown.defaultPrevented).toBe(true)
    expect(screen.getByRole('group', { name: zh.findReplace })).toBeDefined()
    expect(queryField()).toBe(document.activeElement)
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, cancelable: true })) })
    expect(screen.queryByRole('group', { name: zh.findReplace })).toBeNull()
  })

  it('输入查找词后定位到第一处，计数跟着命中数变化', () => {
    render(<Harness initial="alpha beta alpha" saved={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: zh.find }))
    fireEvent.change(queryField(), { target: { value: 'alpha' } })
    expect(screen.getByRole('group', { name: zh.findReplace }).querySelector('[role="status"]')?.textContent).toBe('1/2')
    expect([sourceField().selectionStart, sourceField().selectionEnd]).toEqual([0, 5])
  })

  it('按 Enter 跳到下一处，越过末尾再回到第一处', () => {
    render(<Harness initial="alpha beta alpha" saved={() => {}} />)
    pressFind()
    const query = queryField()
    fireEvent.change(query, { target: { value: 'alpha' } })
    fireEvent.keyDown(query, { key: 'Enter' })
    expect([sourceField().selectionStart, sourceField().selectionEnd]).toEqual([11, 16])
    expect(screen.getByRole('group', { name: zh.findReplace }).querySelector('[role="status"]')?.textContent).toBe('2/2')
    fireEvent.keyDown(query, { key: 'Enter' })
    expect(sourceField().selectionStart).toBe(0)
    fireEvent.keyDown(query, { key: 'Enter', shiftKey: true })
    expect(sourceField().selectionStart).toBe(11)
  })

  it('找不到时说明没有匹配，替换按钮不可用', () => {
    render(<Harness initial="alpha" saved={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: zh.find }))
    fireEvent.change(queryField(), { target: { value: 'omega' } })
    expect(screen.getByRole('group', { name: zh.findReplace }).querySelector('[role="status"]')?.textContent).toBe(zh.noMatch)
    expect(screen.getByRole('button', { name: zh.replaceAll }).hasAttribute('disabled')).toBe(true)
  })

  it('替换当前一处后停在下一处，正文按新内容保存', () => {
    const saved = vi.fn()
    render(<Harness initial="alpha beta alpha" saved={saved} />)
    fireEvent.click(screen.getByRole('button', { name: zh.find }))
    fireEvent.change(queryField(), { target: { value: 'alpha' } })
    fireEvent.change(replaceField(), { target: { value: 'omega' } })
    fireEvent.click(screen.getByRole('button', { name: zh.replace }))
    expect(saved).toHaveBeenLastCalledWith('omega beta alpha')
    expect(sourceField().selectionStart).toBe(11)
  })

  it('全部替换改写所有命中，正文只提交一次新内容', () => {
    const saved = vi.fn()
    render(<Harness initial="alpha beta alpha" saved={saved} />)
    fireEvent.click(screen.getByRole('button', { name: zh.find }))
    fireEvent.change(queryField(), { target: { value: 'alpha' } })
    fireEvent.change(replaceField(), { target: { value: 'omega' } })
    fireEvent.click(screen.getByRole('button', { name: zh.replaceAll }))
    expect(saved).toHaveBeenLastCalledWith('omega beta omega')
  })

  it('Escape 关闭查找框并把焦点交回正文', () => {
    render(<Harness initial="alpha" saved={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: zh.find }))
    fireEvent.keyDown(queryField(), { key: 'Escape' })
    expect(screen.queryByRole('group', { name: zh.findReplace })).toBeNull()
    expect(document.activeElement).toBe(sourceField())
  })

  it('正文里有单行选区时，Ctrl+F 拿选区当查找词', () => {
    render(<Harness initial="alpha beta" saved={() => {}} />)
    sourceField().setSelectionRange(6, 10)
    pressFind()
    expect(queryField().value).toBe('beta')
  })
})
