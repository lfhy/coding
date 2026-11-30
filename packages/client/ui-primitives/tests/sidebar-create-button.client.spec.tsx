// @vitest-environment jsdom
/** 侧栏首行新建入口：展开、收起、禁用与点击。 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { IconNewChatOutline16 } from '../src/index.ts'
import { SidebarCreateButton } from '../src/SidebarCreateButton.tsx'

afterEach(cleanup)

describe('SidebarCreateButton', () => {
  it('renders the row with its label and forwards clicks', () => {
    const onClick = vi.fn()
    render(<SidebarCreateButton label="新建对话" icon={<IconNewChatOutline16 />} onClick={onClick} />)

    const button = screen.getByRole('button', { name: '新建对话' })
    expect(button.textContent).toBe('新建对话')
    expect(button.hasAttribute('title')).toBe(false)
    fireEvent.click(button)
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('collapses to an icon button that keeps the label as its accessible name', () => {
    render(<SidebarCreateButton label="新连接" icon={<IconNewChatOutline16 />} compact onClick={vi.fn()} />)

    const button = screen.getByRole('button', { name: '新连接' })
    expect(button.textContent).toBe('')
    expect(button.getAttribute('title')).toBe('新连接')
  })

  it('does not fire while disabled', () => {
    const onClick = vi.fn()
    render(<SidebarCreateButton label="新连接" icon={<IconNewChatOutline16 />} disabled onClick={onClick} />)

    fireEvent.click(screen.getByRole('button', { name: '新连接' }))
    expect(onClick).not.toHaveBeenCalled()
  })
})
