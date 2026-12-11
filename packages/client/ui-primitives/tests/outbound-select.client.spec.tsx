// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { OutboundSelect } from '../src/OutboundSelect.tsx'
import type {
  OutboundSelectLabels, OutboundSelectMode, OutboundSelectProps, OutboundSelectSystemProps, OutboundSelectSystemValue,
} from '../src/OutboundSelect.tsx'

afterEach(cleanup)

const labels: OutboundSelectLabels = {
  group: '出站方式', direct: '直连', pool: '代理池', custom: '自定义代理', url: '代理地址',
}

/** 不提供系统选项的调用方仍只需要原有的值和回调类型。 */
function legacyProps(): OutboundSelectProps {
  return {
    value: { mode: 'direct' }, labels, onChange: vi.fn(), onCustomUrlChange: vi.fn(),
  }
}

describe('OutboundSelect', () => {
  it('原有 props 类型与两种调用方式的回调推断保持可用', () => {
    const props: ComponentProps<typeof OutboundSelect> = legacyProps()
    const onChange = vi.fn()
    const view = render(<OutboundSelect {...props} onChange={(next) => {
      const mode: OutboundSelectMode = next.mode
      onChange(mode)
    }} />)
    fireEvent.click(screen.getByRole('button', { name: '代理池' }))
    expect(onChange).toHaveBeenLastCalledWith('pool')
    view.rerender(<OutboundSelect
      value={{ mode: 'system' }} labels={labels} systemOption={{ label: '跟随系统' }}
      onCustomUrlChange={() => {}}
      onChange={(next) => {
        const mode: OutboundSelectSystemValue['mode'] = next.mode
        onChange(mode)
      }}
    />)
    fireEvent.click(screen.getByRole('button', { name: '跟随系统' }))
    expect(onChange).toHaveBeenLastCalledWith('system')
  })

  it('默认仅呈现原有三种选项，切换仍按原格式回传', () => {
    const props = legacyProps()
    const view = render(<OutboundSelect {...props} />)
    const group = within(screen.getByRole('group', { name: '出站方式' }))
    expect(group.getAllByRole('button').map(button => button.textContent)).toEqual(['直连', '代理池', '自定义代理'])
    expect(group.getByRole('button', { name: '直连' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByRole('textbox')).toBeNull()

    fireEvent.click(group.getByRole('button', { name: '代理池' }))
    expect(props.onChange).toHaveBeenLastCalledWith({ mode: 'pool' })
    fireEvent.click(group.getByRole('button', { name: '自定义代理' }))
    expect(props.onChange).toHaveBeenLastCalledWith({ mode: 'custom', customUrl: '' })
    expect(group.getByRole('button', { name: '直连' }).getAttribute('aria-pressed')).toBe('true')

    view.rerender(<OutboundSelect {...props} value={{ mode: 'pool' }} />)
    expect(group.getByRole('button', { name: '代理池' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(group.getByRole('button', { name: '直连' }))
    expect(props.onChange).toHaveBeenLastCalledWith({ mode: 'direct' })
  })

  it('显式启用系统选项后按受控值回显，并只回传所选模式', () => {
    const props: OutboundSelectSystemProps = {
      value: { mode: 'direct' }, labels, systemOption: { label: '跟随系统' },
      onChange: vi.fn(), onCustomUrlChange: vi.fn(),
    }
    const view = render(<OutboundSelect {...props} />)
    const group = within(screen.getByRole('group', { name: '出站方式' }))
    expect(group.getAllByRole('button').map(button => button.textContent))
      .toEqual(['跟随系统', '直连', '代理池', '自定义代理'])
    fireEvent.click(group.getByRole('button', { name: '跟随系统' }))
    expect(props.onChange).toHaveBeenLastCalledWith({ mode: 'system' })
    expect(group.getByRole('button', { name: '直连' }).getAttribute('aria-pressed')).toBe('true')

    view.rerender(<OutboundSelect {...props} value={{ mode: 'system' }} />)
    expect(group.getByRole('button', { name: '跟随系统' }).getAttribute('aria-pressed')).toBe('true')
    expect(group.getByRole('button', { name: '直连' }).getAttribute('aria-pressed')).toBe('false')
    expect(screen.queryByRole('textbox')).toBeNull()
    fireEvent.click(group.getByRole('button', { name: '代理池' }))
    expect(props.onChange).toHaveBeenLastCalledWith({ mode: 'pool' })
  })

  it('自定义模式保留地址草稿、校验状态与独立输入回调', () => {
    const props: OutboundSelectSystemProps = {
      value: { mode: 'custom', customUrl: 'http://proxy.example:8080' }, labels,
      systemOption: { label: '跟随系统' }, invalid: true, urlPlaceholder: '代理地址',
      onChange: vi.fn(), onCustomUrlChange: vi.fn(),
    }
    const view = render(<OutboundSelect {...props} />)
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: '代理地址' })
    expect(input.value).toBe('http://proxy.example:8080')
    expect(input.getAttribute('placeholder')).toBe('代理地址')
    expect(input.getAttribute('aria-invalid')).toBe('true')
    fireEvent.change(input, { target: { value: 'http://other.example' } })
    expect(props.onCustomUrlChange).toHaveBeenCalledWith('http://other.example')
    fireEvent.click(screen.getByRole('button', { name: '自定义代理' }))
    expect(props.onChange).toHaveBeenLastCalledWith({ mode: 'custom', customUrl: 'http://proxy.example:8080' })
    fireEvent.click(screen.getByRole('button', { name: '跟随系统' }))
    expect(props.onChange).toHaveBeenLastCalledWith({ mode: 'system' })
    view.rerender(<OutboundSelect {...props} invalid={false} value={{ mode: 'system' }} />)
    expect(screen.queryByRole('textbox')).toBeNull()
    view.rerender(<OutboundSelect {...props} invalid={false} value={{ mode: 'custom' }} />)
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: '代理地址' }).value).toBe('')
    expect(screen.getByRole('textbox', { name: '代理地址' }).hasAttribute('aria-invalid')).toBe(false)
  })

  it('系统选项可聚焦并响应键盘激活', () => {
    const props: OutboundSelectSystemProps = {
      value: { mode: 'direct' }, labels, systemOption: { label: '跟随系统' },
      onChange: vi.fn(), onCustomUrlChange: vi.fn(),
    }
    render(<OutboundSelect {...props} />)
    const system = screen.getByRole<HTMLButtonElement>('button', { name: '跟随系统' })
    system.focus()
    expect(document.activeElement).toBe(system)
    fireEvent.keyDown(system, { key: 'Enter', code: 'Enter' })
    // jsdom 不合成浏览器按键默认动作，补发键盘激活产生的零 detail 点击。
    fireEvent.click(system, { detail: 0 })
    fireEvent.keyUp(system, { key: 'Enter', code: 'Enter' })
    expect(props.onChange).toHaveBeenCalledExactlyOnceWith({ mode: 'system' })
  })

  it('所有选项均为可聚焦按钮；禁用时不允许切换或编辑', () => {
    const props: OutboundSelectSystemProps = {
      value: { mode: 'custom', customUrl: '草稿' }, labels, systemOption: { label: '跟随系统' },
      onChange: vi.fn(), onCustomUrlChange: vi.fn(),
    }
    const view = render(<OutboundSelect {...props} />)
    const buttons = screen.getAllByRole<HTMLButtonElement>('button')
    expect(buttons.map(button => [button.type, button.tabIndex])).toEqual([
      ['button', 0], ['button', 0], ['button', 0], ['button', 0],
    ])
    buttons[0]?.focus()
    expect(document.activeElement).toBe(buttons[0])
    view.rerender(<OutboundSelect {...props} disabled />)
    expect(screen.getAllByRole<HTMLButtonElement>('button').every(button => button.disabled)).toBe(true)
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: '代理地址' }).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '跟随系统' }))
    expect(props.onChange).not.toHaveBeenCalled()
    expect(props.onCustomUrlChange).not.toHaveBeenCalled()
  })
})
