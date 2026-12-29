// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  Button, ChatAssistantBody, ChatComposerAction, ChatComposerCard, ChatUserBubble,
  ConnectionBanner, Input, MarkdownTextarea, Menu, Modal, Pill,
} from 'coding-client-ui-primitives'
import { POINTER_GRACE_MS } from '../src/pointer-grace.ts'

afterEach(cleanup)

describe('Button', () => {
  it('renders children, icon, and forwards clicks', () => {
    const onClick = vi.fn()
    render(<Button variant="primary" icon={<svg data-testid="ic" />} onClick={onClick}>Go</Button>)
    const button = screen.getByRole('button', { name: 'Go' })
    expect(screen.getByTestId('ic')).toBeDefined()
    fireEvent.click(button)
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('disabled blocks interaction', () => {
    const onClick = vi.fn()
    render(<Button disabled onClick={onClick}>No</Button>)
    fireEvent.click(screen.getByRole('button'))
    expect(onClick).not.toHaveBeenCalled()
  })

  it('outline variant renders a bordered cancel-style button', () => {
    render(<Button variant="outline">Cancel</Button>)
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDefined()
  })
})

describe('ChatSurfaces', () => {
  it('renders the same message shapes without assuming a session owner', () => {
    const { container } = render(<>
      <ChatUserBubble>原样用户文字</ChatUserBubble>
      <ChatAssistantBody streaming>助手正文</ChatAssistantBody>
    </>)
    expect(screen.getByText('原样用户文字')).toBeTruthy()
    expect(screen.getByText('助手正文').closest('[data-streaming="true"]')).not.toBeNull()
    expect(container.querySelectorAll('[data-streaming]')).toHaveLength(1)
  })

  it('forwards the card anchor and action ref while keeping native button behavior', () => {
    const card = { current: null as HTMLDivElement | null }
    const button = { current: null as HTMLButtonElement | null }
    const onClick = vi.fn()
    const view = render(<ChatComposerCard ref={card} data-composer-card>
      <ChatComposerAction ref={button} aria-label="发送消息" onClick={onClick} />
    </ChatComposerCard>)
    expect(card.current).toBe(view.container.firstElementChild)
    expect(button.current).toBe(screen.getByRole('button', { name: '发送消息' }))
    expect(button.current?.querySelector('svg')).not.toBeNull()
    fireEvent.click(button.current!)
    expect(onClick).toHaveBeenCalledOnce()
    view.rerender(<ChatComposerCard ref={card} data-composer-card>
      <ChatComposerAction ref={button} kind="stop" disabled aria-label="停止生成" onClick={onClick} />
    </ChatComposerCard>)
    expect(screen.getByRole('button', { name: '停止生成' }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(button.current!)
    expect(onClick).toHaveBeenCalledOnce()
  })
})

describe('Pill', () => {
  it('is a span when static, a button when clickable', () => {
    const { rerender } = render(<Pill active>tab</Pill>)
    expect(screen.queryByRole('button')).toBeNull()
    rerender(<Pill onClick={() => {}}>tab</Pill>)
    expect(screen.getByRole('button', { name: 'tab' })).toBeDefined()
  })

  it('active and className land on both static and interactive forms', () => {
    const { container, rerender } = render(<Pill className="x">tab</Pill>)
    const asSpan = container.firstElementChild as HTMLElement
    expect(asSpan.classList.contains('x')).toBe(true)
    rerender(<Pill active className="x" onClick={() => {}}>tab</Pill>)
    const asButton = screen.getByRole('button')
    expect(asButton.classList.contains('x')).toBe(true)
  })
})

describe('Input', () => {
  it('forwards value/onChange and renders the leading icon', () => {
    const onChange = vi.fn()
    render(<Input icon={<svg data-testid="ic" />} value="q" onChange={onChange} placeholder="search" />)
    const input = screen.getByPlaceholderText<HTMLInputElement>('search')
    expect(input.value).toBe('q')
    fireEvent.change(input, { target: { value: 'qq' } })
    expect(onChange).toHaveBeenCalled()
    expect(screen.getByTestId('ic')).toBeDefined()
  })
})

describe('MarkdownTextarea', () => {
  it('保留原生文本域引用、选区及输入事件', () => {
    const ref = { current: null as HTMLTextAreaElement | null }
    const onChange = vi.fn()
    const { rerender } = render(<MarkdownTextarea ref={ref} aria-label="笔记" defaultValue="草稿" onChange={onChange} />)
    const textarea = screen.getByRole<HTMLTextAreaElement>('textbox', { name: '笔记' })
    expect(ref.current).toBe(textarea)
    expect(textarea.getAttribute('spellcheck')).toBe('false')
    textarea.setSelectionRange(0, 2)
    expect(textarea.value.slice(textarea.selectionStart, textarea.selectionEnd)).toBe('草稿')
    fireEvent.change(textarea, { target: { value: '新草稿' } })
    expect(onChange).toHaveBeenCalledOnce()
    rerender(<MarkdownTextarea ref={ref} aria-label="笔记" spellCheck readOnly />)
    expect(textarea.getAttribute('spellcheck')).toBe('true')
    expect(textarea.readOnly).toBe(true)
  })
})

describe('Menu', () => {
  const items = [
    { id: 'a', label: 'Alpha' },
    { id: 'b', label: 'Beta', disabled: true },
  ]

  it('shows items only while open; select fires onSelect', () => {
    const onSelect = vi.fn()
    const { rerender } = render(
      <Menu open={false} anchor={<span>trigger</span>} items={items} onSelect={onSelect} onClose={() => {}} />)
    expect(screen.queryByRole('menu')).toBeNull()
    rerender(
      <Menu open anchor={<span>trigger</span>} items={items} selectedId="a" onSelect={onSelect} onClose={() => {}} />)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Alpha' }))
    expect(onSelect).toHaveBeenCalledWith('a')
  })

  it('disabled item does not select; Escape and outside pointerdown close', () => {
    const onSelect = vi.fn()
    const onClose = vi.fn()
    render(
      <Menu open anchor={<span>trigger</span>} items={items} onSelect={onSelect} onClose={onClose} />)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Beta' }))
    expect(onSelect).not.toHaveBeenCalled()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    fireEvent.pointerDown(document.body)
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('inside pointerdown does not close', () => {
    const onClose = vi.fn()
    render(
      <Menu open anchor={<span>trigger</span>} items={items} onSelect={() => {}} onClose={onClose} />)
    fireEvent.pointerDown(screen.getByRole('menuitem', { name: 'Alpha' }))
    expect(onClose).not.toHaveBeenCalled()
  })

  it('selects a trailing action independently from its row and keeps sibling buttons accessible', () => {
    const onSelect = vi.fn()
    const { container } = render(<Menu open anchor={<span>trigger</span>} items={[
      { id: 'folder', label: 'Folder', action: { id: 'new-folder', label: '新建子目录', icon: <svg data-testid="action-icon" /> } },
      { id: 'plain', label: 'Plain' },
    ]} onSelect={onSelect} onClose={() => {}} />)
    const row = screen.getByRole('menuitem', { name: 'Folder' })
    const action = screen.getByRole('menuitem', { name: '新建子目录' })
    expect(action.getAttribute('title')).toBe('新建子目录')
    expect(action.querySelector('[aria-hidden="true"]')?.contains(screen.getByTestId('action-icon'))).toBe(true)
    expect(row.parentElement).toBe(action.parentElement)
    expect(container.querySelector('button button')).toBeNull()
    expect(screen.getByRole('menuitem', { name: 'Plain' }).parentElement?.querySelectorAll('button')).toHaveLength(1)
    fireEvent.click(action)
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('new-folder')
    fireEvent.click(row)
    expect(onSelect).toHaveBeenNthCalledWith(2, 'folder')
  })

  it('navigates the trailing action as its own target and skips either disabled action', () => {
    const onSelect = vi.fn()
    render(<Menu open keyboardNavigation anchor={<span>trigger</span>} items={[
      { id: 'a', label: 'Alpha', action: { id: 'a-action', label: 'Action A', icon: <svg /> } },
      { id: 'b', label: 'Beta', action: { id: 'b-action', label: 'Action B', icon: <svg />, disabled: true } },
      { id: 'c', label: 'Gamma', disabled: true, action: { id: 'c-action', label: 'Action C', icon: <svg /> } },
      { id: 'd', label: 'Delta' },
    ]} onSelect={onSelect} onClose={() => {}} />)
    const a = screen.getByRole('menuitem', { name: 'Alpha' })
    const actionA = screen.getByRole('menuitem', { name: 'Action A' })
    const b = screen.getByRole('menuitem', { name: 'Beta' })
    const d = screen.getByRole('menuitem', { name: 'Delta' })
    expect(document.activeElement).toBe(a)
    fireEvent.keyDown(a, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(actionA)
    fireEvent.keyDown(actionA, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(b)
    fireEvent.keyDown(b, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(d)
    fireEvent.keyDown(d, { key: 'Home' })
    expect(document.activeElement).toBe(a)
    fireEvent.keyDown(a, { key: 'End' })
    expect(document.activeElement).toBe(d)
    fireEvent.keyDown(d, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(b)
    for (const name of ['Action B', 'Action C']) {
      const disabled = screen.getByRole('menuitem', { name }) as HTMLButtonElement
      expect(disabled.disabled).toBe(true)
      fireEvent.click(disabled)
    }
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('does not open a parent submenu when its trailing action is hovered or focused', () => {
    const onSelect = vi.fn()
    render(<Menu open anchor={<span>trigger</span>} items={[{
      id: 'parent', label: 'Parent',
      action: { id: 'new', label: 'Create child', icon: <svg /> },
      submenu: [{ id: 'child', label: 'Child', action: { id: 'nested', label: 'Nested action', icon: <svg /> } }],
    }]} onSelect={onSelect} onClose={() => {}} />)
    const row = screen.getByRole('menuitem', { name: 'Parent' })
    const action = screen.getByRole('menuitem', { name: 'Create child' })
    fireEvent.mouseEnter(action)
    expect(screen.queryByRole('menuitem', { name: 'Child' })).toBeNull()
    fireEvent.focus(action)
    expect(screen.queryByRole('menuitem', { name: 'Child' })).toBeNull()
    fireEvent.click(action)
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('new')
    fireEvent.focus(row)
    const nested = screen.getByRole('menuitem', { name: 'Nested action' })
    fireEvent.focus(nested)
    fireEvent.click(nested)
    expect(onSelect).toHaveBeenNthCalledWith(2, 'nested')
  })

  it('maxHeight caps the card so the item area scrolls instead of growing', () => {
    const many = Array.from({ length: 12 }, (_, index) => ({ id: `i${index}`, label: `Item ${index}` }))
    render(
      <Menu open anchor={<span>trigger</span>} maxHeight={320} items={many} onSelect={() => {}} onClose={() => {}} />)

    // 行数不裁剪：限高只把溢出交给滚动，所有条目仍然可访问。
    expect(screen.getAllByRole('menuitem')).toHaveLength(12)
    expect(screen.getByRole('menu').style.maxHeight).toBe('min(320px, calc(100vh - 24px))')
  })

  it('treats an owner-rendered external trigger as inside, so its own click can toggle', () => {
    const onClose = vi.fn()
    const trigger = document.createElement('button')
    document.body.append(trigger)
    render(
      <Menu
        open
        anchor={null}
        anchorRef={{ current: trigger }}
        items={items}
        onSelect={() => {}}
        onClose={onClose}
      />)

    // 外置触发器不属于菜单 DOM；它不在豁免名单里时，pointerdown 会先关闭菜单，
    // 随后的 click 又把它打开，于是触发器永远合不上。
    fireEvent.pointerDown(trigger)
    expect(onClose).not.toHaveBeenCalled()
    // 页面其他位置仍是外部点击。
    fireEvent.pointerDown(document.body)
    expect(onClose).toHaveBeenCalledTimes(1)
    trigger.remove()
  })

  it('selected item shows the trailing check; align=end, side=top, and className apply', () => {
    const { container } = render(
      <Menu
        open
        align="end"
        side="top"
        className="x"
        anchor={<span>trigger</span>}
        items={items}
        selectedId="a"
        onSelect={() => {}}
        onClose={() => {}}
      />)
    expect((container.firstElementChild as HTMLElement).classList.contains('x')).toBe(true)
    const menu = screen.getByRole('menu')
    expect(menu.className).toMatch(/sideTop|alignEnd/)
    const selected = screen.getByRole('menuitem', { name: 'Alpha' })
    expect(selected.hasAttribute('aria-checked')).toBe(false)
    expect(selected.querySelector('svg')).not.toBeNull()
    const other = screen.getByRole('menuitem', { name: 'Beta' })
    expect(other.hasAttribute('aria-checked')).toBe(false)
    expect(other.querySelector('svg')).toBeNull()
    fireEvent.keyDown(document, { key: 'a' })
  })

  it('announces checked state for multi-select rows without changing ordinary menu semantics', () => {
    render(<Menu open anchor={<span>trigger</span>} items={items} selectedIds={['a']} multiSelect highlightSelected
      onSelect={() => {}} onClose={() => {}} />)
    const selected = screen.getByRole('menuitemcheckbox', { name: 'Alpha' })
    const other = screen.getByRole('menuitemcheckbox', { name: 'Beta' })
    expect(selected.getAttribute('aria-checked')).toBe('true')
    expect(other.getAttribute('aria-checked')).toBe('false')
    expect(selected.querySelector('svg')).not.toBeNull()
    expect(other.querySelector('svg')).toBeNull()
    expect(selected.className).toMatch(/selectedHighlight/)
    expect(other.className).not.toMatch(/selectedHighlight/)
  })

  it('renders a leading icon and a separator between groups', () => {
    render(
      <Menu
        open
        compact
        anchor={<span>trigger</span>}
        items={[
          { id: 'a', label: 'Alpha', icon: <svg data-testid="ic" /> },
          { type: 'separator', id: 's1' },
          { id: 'c', label: 'Create' },
        ]}
        onSelect={() => {}}
        onClose={() => {}}
      />)
    expect(screen.getByTestId('ic')).toBeDefined()
    expect(screen.getByRole('separator')).toBeDefined()
  })

  it('renders a non-interactive heading label and a danger row', () => {
    const onSelect = vi.fn()
    render(
      <Menu
        open
        anchor={<span>trigger</span>}
        items={[
          { type: 'label', id: 'h', text: 'Group by' },
          { id: 'del', label: 'Delete', danger: true },
        ]}
        onSelect={onSelect}
        onClose={() => {}}
      />)
    const heading = screen.getByText('Group by')
    expect(heading.getAttribute('role')).toBe('presentation')
    // The heading is not a menu item — only the danger row is interactive.
    expect(screen.getAllByRole('menuitem')).toHaveLength(1)
    const danger = screen.getByRole('menuitem', { name: 'Delete' })
    expect(danger.className).toMatch(/danger/)
    fireEvent.click(danger)
    expect(onSelect).toHaveBeenCalledWith('del')
  })

  it('closeOnPointerLeave closes a grace after the pointer leaves trigger and list; default never does', () => {
    vi.useFakeTimers()
    try {
      const onClose = vi.fn()
      const { rerender } = render(
        <Menu open closeOnPointerLeave anchor={<span>trigger</span>} items={items} onSelect={() => {}} onClose={onClose} />)
      const wrapper = screen.getByText('trigger').parentElement as HTMLElement
      fireEvent.pointerLeave(wrapper)
      // Still open through the grace: the pointer may be crossing the gap.
      act(() => { vi.advanceTimersByTime(POINTER_GRACE_MS - 1) })
      expect(onClose).not.toHaveBeenCalled()
      act(() => { vi.advanceTimersByTime(1) })
      expect(onClose).toHaveBeenCalledTimes(1)
      rerender(
        <Menu open anchor={<span>trigger</span>} items={items} onSelect={() => {}} onClose={onClose} />)
      fireEvent.pointerLeave(wrapper)
      act(() => { vi.advanceTimersByTime(POINTER_GRACE_MS * 10) })
      expect(onClose).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('coming back inside the grace keeps the list open (trigger and list are one region)', () => {
    vi.useFakeTimers()
    try {
      const onClose = vi.fn()
      render(
        <Menu open closeOnPointerLeave anchor={<span>trigger</span>} items={items} onSelect={() => {}} onClose={onClose} />)
      const wrapper = screen.getByText('trigger').parentElement as HTMLElement
      fireEvent.pointerLeave(wrapper)
      act(() => { vi.advanceTimersByTime(POINTER_GRACE_MS - 50) })
      fireEvent.pointerEnter(wrapper)
      act(() => { vi.advanceTimersByTime(POINTER_GRACE_MS * 10) })
      expect(onClose).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a close from selection disarms the pending grace close', () => {
    vi.useFakeTimers()
    try {
      const onClose = vi.fn()
      const { rerender } = render(
        <Menu open closeOnPointerLeave anchor={<span>trigger</span>} items={items} onSelect={() => {}} onClose={onClose} />)
      const wrapper = screen.getByText('trigger').parentElement as HTMLElement
      fireEvent.pointerLeave(wrapper)
      // The owner closes for its own reason (selection/Escape) mid-grace; the
      // armed timer must not survive to shut a list reopened right after.
      rerender(
        <Menu open={false} closeOnPointerLeave anchor={<span>trigger</span>} items={items} onSelect={() => {}} onClose={onClose} />)
      act(() => { vi.advanceTimersByTime(POINTER_GRACE_MS * 10) })
      expect(onClose).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaving a closed list arms nothing', () => {
    vi.useFakeTimers()
    try {
      const onClose = vi.fn()
      render(
        <Menu open={false} closeOnPointerLeave anchor={<span>trigger</span>} items={items} onSelect={() => {}} onClose={onClose} />)
      fireEvent.pointerLeave(screen.getByText('trigger').parentElement as HTMLElement)
      act(() => { vi.advanceTimersByTime(POINTER_GRACE_MS * 10) })
      expect(onClose).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a list click does not bubble to the anchor row (portal synthetic-event path)', () => {
    const rowClick = vi.fn()
    render(
      <div onClick={rowClick}>
        <Menu open anchor={<span>trigger</span>} items={items} onSelect={() => {}} onClose={() => {}} />
      </div>)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Alpha' }))
    expect(rowClick).not.toHaveBeenCalled()
  })

  it('opens a submenu on hover and selects a nested item', () => {
    const onSelect = vi.fn()
    render(
      <Menu
        open
        compact
        anchor={<span>trigger</span>}
        items={[
          { id: 'plain', label: 'Plain' },
          {
            id: 'new',
            label: 'New Workspace',
            submenu: [
              { id: 'ok', label: 'Create ok', icon: <svg data-testid="sub-ic" /> },
            ],
          },
        ]}
        onSelect={onSelect}
        onClose={() => {}}
      />)
    const plain = screen.getByRole('menuitem', { name: 'Plain' })
    fireEvent.mouseEnter(plain.parentElement as HTMLElement)
    fireEvent.focus(plain)
    const parent = screen.getByRole('menuitem', { name: 'New Workspace' })
    const wrap = parent.parentElement as HTMLElement
    fireEvent.click(parent)
    expect(onSelect).not.toHaveBeenCalled()
    fireEvent.focus(parent)
    fireEvent.mouseEnter(wrap)
    expect(screen.getByTestId('sub-ic')).toBeDefined()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Create ok' }))
    expect(onSelect).toHaveBeenCalledWith('ok')
    fireEvent.mouseLeave(wrap)
    expect(screen.queryByRole('menuitem', { name: 'Create ok' })).toBeNull()
  })

  it('portal mode prefers getAnchorRect over measuring its own wrapper', () => {
    const rect = { left: 40, right: 72, top: 100, bottom: 128, width: 32, height: 28, x: 40, y: 100, toJSON: () => ({}) } as DOMRect
    render(
      <Menu
        portal
        open
        getAnchorRect={() => rect}
        anchor={null}
        items={items}
        onSelect={() => {}}
        onClose={() => {}}
      />)
    const menu = screen.getByRole('menu')
    // side=bottom, align=start: below the host-supplied rect, left-aligned.
    expect(menu.style.left).toBe('40px')
    expect(menu.style.top).toBe('132px')
  })

  it('portal mode can match the anchor width for an overlaid multi-select', () => {
    const rect = { left: 40, right: 340, top: 100, bottom: 128, width: 300, height: 28,
      x: 40, y: 100, toJSON: () => ({}) } as DOMRect
    render(<Menu portal open compact matchAnchorWidth getAnchorRect={() => rect}
      anchor={null} items={items} onSelect={() => {}} onClose={() => {}} />)
    const menu = screen.getByRole('menu')
    expect(menu.style.width).toBe('300px')
    expect(menu.style.left).toBe('40px')
    expect(menu.className).toMatch(/matchAnchorWidth/)
  })

  it('keeps keyboard-navigable options inside their modal and returns focus on Tab', () => {
    const target = document.createElement('div')
    target.setAttribute('role', 'dialog')
    document.body.append(target)
    const onClose = vi.fn()
    try {
      render(<Menu portal open multiSelect keyboardNavigation portalContainer={target}
        anchor={<button type="button">trigger</button>} items={[items[0]!, { id: 'b', label: 'Beta' }]} selectedIds={['a']}
        onSelect={() => {}} onClose={onClose} />)
      const selected = screen.getByRole('menuitemcheckbox', { name: 'Alpha' })
      const other = screen.getByRole('menuitemcheckbox', { name: 'Beta' })
      expect(target.contains(screen.getByRole('menu'))).toBe(true)
      expect(document.activeElement).toBe(selected)
      fireEvent.keyDown(selected, { key: 'ArrowDown' })
      expect(document.activeElement).toBe(other)
      fireEvent.keyDown(other, { key: 'Home' })
      expect(document.activeElement).toBe(selected)
      fireEvent.keyDown(selected, { key: 'End' })
      expect(document.activeElement).toBe(other)
      fireEvent.keyDown(other, { key: 'Tab' })
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'trigger' }))
    } finally {
      target.remove()
    }
  })

  it('repositions a portal menu when selected chips resize its anchor', () => {
    let bottom = 128
    const getAnchorRect = () => ({ left: 40, right: 340, top: 100, bottom, width: 300,
      height: bottom - 100, x: 40, y: 100, toJSON: () => ({}) }) as DOMRect
    const props = { portal: true, open: true, matchAnchorWidth: true, getAnchorRect,
      anchor: <span>trigger</span>, items, onSelect: () => {}, onClose: () => {} }
    const { rerender } = render(<Menu {...props} selectedIds={['a']} />)
    expect(screen.getByRole('menu').style.top).toBe('132px')
    bottom = 154
    rerender(<Menu {...props} selectedIds={['a', 'b']} />)
    expect(screen.getByRole('menu').style.top).toBe('158px')
  })

  it('portal mode skips the frame when getAnchorRect returns null (no menu until a rect exists)', () => {
    render(
      <Menu
        portal
        open
        getAnchorRect={() => null}
        anchor={null}
        items={items}
        onSelect={() => {}}
        onClose={() => {}}
      />)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('portal mode renders the list under body, positions it fixed, and still closes on outside pointerdown', () => {
    const onSelect = vi.fn()
    const onClose = vi.fn()
    const { container } = render(
      <Menu portal open anchor={<span>trigger</span>} items={items} onSelect={onSelect} onClose={onClose} />)
    const menu = screen.getByRole('menu')
    // Outside the anchor wrapper subtree — overflow-clipping ancestors can't crop it.
    expect(container.contains(menu)).toBe(false)
    expect(menu.parentElement).toBe(document.body)
    expect(menu.style.top).not.toBe('')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Alpha' }))
    expect(onSelect).toHaveBeenCalledWith('a')
    fireEvent.pointerDown(menu)
    expect(onClose).not.toHaveBeenCalled()
    // Non-Node targets (e.g. window itself) are ignored, not treated as outside.
    const nonNodeTarget = new Event('pointerdown', { bubbles: true })
    Object.defineProperty(nonNodeTarget, 'target', { value: window })
    document.dispatchEvent(nonNodeTarget)
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.pointerDown(document.body)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('portal mode resolves align=end / side=top to clamped left/top coordinates', () => {
    render(
      <Menu portal open align="end" side="top" anchor={<span>trigger</span>} items={items} onSelect={() => {}} onClose={() => {}} />)
    const menu = screen.getByRole('menu')
    expect(menu.style.left).not.toBe('')
    expect(menu.style.top).not.toBe('')
    expect(menu.style.right).toBe('')
    expect(menu.style.bottom).toBe('')
  })

  it('renders footer rows in a pinned section below the items; they still select', () => {
    const onSelect = vi.fn()
    render(
      <Menu
        open
        anchor={<span>trigger</span>}
        items={items}
        footer={[{ id: 'new', label: 'Create new' }]}
        onSelect={onSelect}
        onClose={() => {}}
      />)
    const footerItem = screen.getByRole('menuitem', { name: 'Create new' })
    expect((footerItem.closest('div[class*="footer"]'))).not.toBeNull()
    expect(screen.getByRole('menuitem', { name: 'Alpha' }).closest('div[class*="footer"]')).toBeNull()
    fireEvent.click(footerItem)
    expect(onSelect).toHaveBeenCalledWith('new')
  })

  it('caps the list height for internal scrolling unless a submenu row is present', () => {
    const { rerender } = render(
      <Menu open anchor={<span>trigger</span>} items={items} onSelect={() => {}} onClose={() => {}} />)
    expect(screen.getByRole('menu').className).toMatch(/scrollable/)
    rerender(
      <Menu
        open
        anchor={<span>trigger</span>}
        items={[{ id: 'p', label: 'Parent', submenu: [{ id: 's', label: 'Sub' }] }]}
        onSelect={() => {}}
        onClose={() => {}}
      />)
    expect(screen.getByRole('menu').className).not.toMatch(/scrollable/)
  })
})

describe('Modal', () => {
  it('keeps Tab inside an opt-in blocking dialog', () => {
    render(<Modal open trapFocus title="Model settings" onClose={() => {}}
      footer={<><button type="button">Save</button>
        <div {...{ inert: '' }}><button type="button">Closing menu item</button></div></>}>
      <button type="button">Vision</button>
    </Modal>)
    const close = screen.getByRole('button', { name: 'Close' })
    const save = screen.getByRole('button', { name: 'Save' })
    save.focus()
    fireEvent.keyDown(save, { key: 'Tab' })
    expect(document.activeElement).toBe(close)
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(save)
  })

  it('keeps a short visible title while identifying a specific row to assistive technology', () => {
    render(<Modal open title="Model settings" ariaLabel="Model settings 2" onClose={() => {}}>fields</Modal>)
    expect(screen.getByRole('dialog', { name: 'Model settings 2' })).toBeDefined()
    expect(screen.getByRole('heading', { name: 'Model settings' })).toBeDefined()
  })

  it('is absent while closed; Escape and mask click call onClose', () => {
    const onClose = vi.fn()
    const { rerender } = render(
      <Modal open={false} onClose={onClose} title="Create new workspace">body</Modal>)
    expect(screen.queryByRole('dialog')).toBeNull()
    rerender(
      <Modal open onClose={onClose} title="Create new workspace" closeLabel="Configure later" description="Name it." contentClassName="scrolling-content" footer={<button type="button">Create</button>}>
        <input aria-label="name" />
      </Modal>)
    const dialog = screen.getByRole('dialog', { name: 'Create new workspace' })
    expect(dialog).toBeDefined()
    // The full-page layer escapes caller stacking contexts but remains in
    // this document/current WebUI window.
    expect(dialog.parentElement?.parentElement).toBe(document.body)
    expect(screen.getByRole('button', { name: 'Configure later' })).toBeDefined()
    expect(screen.getByText('Name it.')).toBeDefined()
    expect(screen.getByText('Name it.').parentElement?.className).toContain('scrolling-content')
    fireEvent.keyDown(document, { key: 'a' })
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    // Mask is the presentation sibling behind the dialog.
    const mask = document.querySelector('[aria-hidden="true"]') as HTMLElement
    fireEvent.click(mask)
    expect(onClose).toHaveBeenCalledTimes(2)
  })
})

describe('ConnectionBanner', () => {
  it('renders only while reconnecting', () => {
    const { container, rerender } = render(<ConnectionBanner reconnecting={false} />)
    expect(container.firstChild).toBeNull()
    rerender(<ConnectionBanner reconnecting />)
    expect(container.textContent).toContain('重连')
  })
})
