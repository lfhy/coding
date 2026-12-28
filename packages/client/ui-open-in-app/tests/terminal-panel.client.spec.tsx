// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { bindSnapshotSelector, makeTranslate } from 'coding-client-test-runtime'
import { createSnapshotStore, type SessionListState } from 'coding-client-runtime/client'
import type { SessionId } from 'coding-session/types'
import { WorkspaceWorkbench, type WorkspaceWorkbenchProps } from '../src/client/WorkspaceWorkbench.tsx'
import { WorkbenchPanelToggles } from '../src/client/WorkbenchPanelToggles.tsx'
import { createRetainedWorkbenchStore } from '../src/client/store.ts'
import { RetainedTerminalPanel } from '../src/client/RetainedTerminalPanel.tsx'
import { parseTerminalServerFrame, TerminalPanel, type TerminalPanelProps } from '../src/client/TerminalPanel.tsx'
import { zh } from '../src/client/locales.ts'

const terminalMocks = vi.hoisted(() => ({
  instances: [] as Array<{
    cols: number
    rows: number
    options: Record<string, unknown>
    textarea: HTMLTextAreaElement | undefined
    node: HTMLElement | undefined
    data: ((value: string) => void) | undefined
    writes: string[]
    focus: ReturnType<typeof vi.fn>
    dispose: ReturnType<typeof vi.fn>
    inputDispose: ReturnType<typeof vi.fn>
  }>,
  fitCount: 0,
  fitSize: undefined as { cols: number; rows: number } | undefined,
}))

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80
    rows = 24
    options: Record<string, unknown> = {}
    textarea: HTMLTextAreaElement | undefined
    node: HTMLElement | undefined
    data: ((value: string) => void) | undefined
    writes: string[] = []
    focus = vi.fn(() => { this.textarea?.focus() })
    dispose = vi.fn()
    inputDispose = vi.fn()

    constructor(options: Record<string, unknown>) {
      this.options = { ...options }
      terminalMocks.instances.push(this)
    }

    loadAddon(addon: { activate(terminal: { cols: number; rows: number }): void }): void { addon.activate(this) }
    open(node: HTMLElement): void {
      this.node = node
      this.textarea = document.createElement('textarea')
      node.append(this.textarea)
    }
    readonly parser = { registerOscHandler: () => ({ dispose: vi.fn() }) }
    onRender() { return { dispose: vi.fn() } }
    onData(listener: (value: string) => void) {
      this.data = listener
      return { dispose: this.inputDispose }
    }
    write(value: string): void { this.writes.push(value) }
  },
}))

vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    private terminal: { cols: number; rows: number } | undefined
    activate(terminal: { cols: number; rows: number }): void { this.terminal = terminal }
    fit(): void {
      terminalMocks.fitCount += 1
      if (this.terminal && terminalMocks.fitSize) Object.assign(this.terminal, terminalMocks.fitSize)
    }
  },
}))

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = []
  readonly disconnect = vi.fn()
  readonly observe = vi.fn()

  constructor(readonly callback: ResizeObserverCallback) {
    FakeResizeObserver.instances.push(this)
  }

  trigger(): void {
    this.callback([], this as unknown as ResizeObserver)
  }
}

class FakeWebSocket extends EventTarget {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3
  static instances: FakeWebSocket[] = []

  readonly sent: string[] = []
  readyState = FakeWebSocket.CONNECTING
  readonly close = vi.fn(() => {
    this.readyState = FakeWebSocket.CLOSED
  })

  constructor(readonly url: string) {
    super()
    FakeWebSocket.instances.push(this)
  }

  send(value: string): void { this.sent.push(value) }

  open(): void {
    this.readyState = FakeWebSocket.OPEN
    this.dispatchEvent(new Event('open'))
  }

  message(value: unknown): void {
    this.dispatchEvent(new MessageEvent('message', { data: value }))
  }

  fail(): void { this.dispatchEvent(new Event('error')) }

  finish(): void {
    this.readyState = FakeWebSocket.CLOSED
    this.dispatchEvent(new CloseEvent('close'))
  }
}

const SESSION = 'terminal-session' as SessionId
const OTHER_SESSION = 'other-session' as SessionId
const RETAINED_IDS = [SESSION, OTHER_SESSION]
const t: TerminalPanelProps['t'] = makeTranslate(zh)

function retainedProps(sessionId: SessionId | undefined = SESSION, shown = true) {
  return {
    sessionId, shown, t,
    useSessions: (selector: (state: SessionListState) => unknown) => selector({ ids: RETAINED_IDS } as SessionListState),
    terminalUrl: (id: SessionId) => `ws://dsh.internal/open-in-app/terminal?sessionId=${id}`,
    closeBottom: vi.fn(),
    workspaceKey: (id: SessionId) => id,
  } as unknown as Parameters<typeof RetainedTerminalPanel>[0]
}

function props(shown = true): TerminalPanelProps {
  return {
    sessionId: SESSION,
    shown,
    terminalUrl: (cols: number, rows: number) => `ws://dsh.internal/open-in-app/terminal?sessionId=terminal-session&cols=${cols}&rows=${rows}`,
    closeBottom: vi.fn(),
    t,
  }
}

beforeEach(() => {
  terminalMocks.instances.length = 0
  terminalMocks.fitCount = 0
  terminalMocks.fitSize = undefined
  FakeResizeObserver.instances.length = 0
  FakeWebSocket.instances.length = 0
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  vi.stubGlobal('WebSocket', FakeWebSocket)
})

afterEach(() => {
  cleanup()
  document.body.style.removeProperty('color')
  document.body.removeAttribute('data-ds-dark-theme')
  document.head.querySelector('[data-test-terminal-theme]')?.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function rightWorkbench() {
  const instance = createRetainedWorkbenchStore().create()
  const list = createSnapshotStore<Pick<SessionListState, 'ids' | 'current'>>({ ids: RETAINED_IDS, current: SESSION })
  const bottomToggle = vi.fn()
  const workbenchProps = {
    shown: true, fullscreen: false, bottomOpen: false, t,
    useStore: bindSnapshotSelector(instance.store), actions: instance.actions,
    useGuideActions: (select: (available: boolean) => boolean) => select(false),
    renderSlotChain: (_key: string, _owner: object, opts: { fallback: React.ReactNode }) => opts.fallback,
    useSidebarRightTabs: (selector: (definitions: readonly never[]) => unknown) => selector([]),
    useSessions: bindSnapshotSelector(list),
    terminalUrl: retainedProps().terminalUrl,
    listFiles: vi.fn(async () => ({ path: '/w', entries: [], truncated: false })),
    readFile: vi.fn(async () => ({ path: '/w/a.txt', content: { kind: 'text', text: 'file output' } })),
    openWorkbench: vi.fn(), closeWorkbench: vi.fn(), toggleWorkbenchFullscreen: vi.fn(),
    openSidebarTab: vi.fn(), measureSidebar: vi.fn(), refreshSidebarTab: vi.fn(),
    toggleBottom: bottomToggle,
    renderSlot: vi.fn(() => null),
  } as unknown as WorkspaceWorkbenchProps
  return { instance, list, props: workbenchProps, bottomToggle }
}

describe('右侧和底栏终端', () => {
  it('终端在分栏、浮窗和停靠之间移动时沿用同一棵 xterm 树和同一条连接', () => {
    const b = rightWorkbench()
    render(<WorkspaceWorkbench {...b.props} />)
    fireEvent.click(screen.getByRole('button', { name: zh['workbench.menu.terminal'] }))
    const terminal = terminalMocks.instances[0]
    const input = terminal?.node?.querySelector('textarea')
    if (!input) throw new Error('缺少终端输入框')
    fireEvent.click(screen.getByRole('button', { name: zh['dock.split'] }))
    expect(screen.getAllByRole('tablist')).toHaveLength(2)
    expect(document.querySelectorAll('[data-dockkit-pane]')).toHaveLength(2)
    expect(input.isConnected).toBe(true)
    expect(screen.getByRole('separator', { name: zh['dock.divider'] })).toBeTruthy()
    fireEvent.contextMenu(screen.getByRole('tab', { name: 'coding 1' }))
    fireEvent.click(screen.getByRole('menuitem', { name: zh['dock.float'] }))
    expect(input.closest('[data-dockkit-float]')).toBeTruthy()
    expect(screen.queryByRole('separator', { name: zh['dock.divider'] })).toBeNull()
    const floating = screen.getByRole('separator', { name: zh['dock.resizeFloat'] })
    fireEvent.keyDown(floating, { key: 'ArrowRight' })
    expect(floating.getAttribute('aria-valuenow')).toBe('396')
    fireEvent.click(screen.getByRole('button', { name: zh['dock.restore'] }))
    expect(input.closest('[data-dockkit-pane]')).toBeTruthy()
    expect(input.closest('[data-dockkit-float]')).toBeNull()
    expect(FakeWebSocket.instances).toHaveLength(1)
    expect(terminalMocks.instances).toHaveLength(1)
    expect(terminal?.dispose).not.toHaveBeenCalled()
  })

  it('菜单和页头分别打开各自终端，输入输出与关闭互不串线', async () => {
    const b = rightWorkbench()
    const closeBottom = vi.fn()
    function BothPanels() {
      const [bottomOpen, setBottomOpen] = useState(false)
      return <>
        <WorkbenchPanelToggles {...{
          sessionId: SESSION, t,
          useWorkbenchLayout: (selector: (value: unknown) => unknown) => selector({ open: true, bottomOpen }),
          toggleBottom: () => { setBottomOpen(value => !value) }, toggleWorkbench: vi.fn(),
        } as unknown as Parameters<typeof WorkbenchPanelToggles>[0]} />
        <WorkspaceWorkbench {...b.props} bottomOpen={bottomOpen} />
        <section aria-label="终端底栏"><RetainedTerminalPanel {...retainedProps(SESSION, bottomOpen)}
          closeBottom={() => { closeBottom(); setBottomOpen(false) }} /></section>
      </>
    }
    const mounted = render(<BothPanels />)
    expect(FakeWebSocket.instances).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: zh['workbench.menu.terminal'] }))
    expect(FakeWebSocket.instances).toHaveLength(1)
    expect(b.bottomToggle).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: zh['workbench.bottom.show'] })).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: zh['workbench.bottom.show'] }))
    expect(FakeWebSocket.instances).toHaveLength(2)
    const right = within(screen.getByRole('region', { name: zh['workbench.label'] }))
    const bottom = within(screen.getByRole('region', { name: '终端底栏' }))
    expect(right.getByRole('tab', { name: 'coding 1' }).getAttribute('aria-selected')).toBe('true')
    expect(bottom.getByRole('tab', { name: 'coding 1' }).getAttribute('aria-selected')).toBe('true')
    const [rightSocket, bottomSocket] = FakeWebSocket.instances
    const [rightTerminal, bottomTerminal] = terminalMocks.instances
    act(() => {
      for (const socket of FakeWebSocket.instances) {
        socket.open()
        socket.message('{"type":"ready","pid":123,"shell":{"name":"zsh","path":"/bin/zsh"},"cwd":"/w","cols":80,"rows":24}')
      }
      rightSocket?.message('{"type":"output","data":"right output"}')
      bottomSocket?.message('{"type":"output","data":"bottom output"}')
      rightTerminal?.data?.('right input\r')
      bottomTerminal?.data?.('bottom input\r')
    })
    expect(rightTerminal?.writes).toEqual(['right output'])
    expect(bottomTerminal?.writes).toEqual(['bottom output'])
    expect(rightSocket?.sent.map((value): unknown => JSON.parse(value))).toContainEqual({ type: 'input', data: 'right input\r' })
    expect(bottomSocket?.sent.map((value): unknown => JSON.parse(value))).toContainEqual({ type: 'input', data: 'bottom input\r' })
    expect(rightSocket?.sent.some(value => value.includes('bottom input'))).toBe(false)
    expect(bottomSocket?.sent.some(value => value.includes('right input'))).toBe(false)
    expect(right.getByRole('tab', { name: 'coding 1' }).id).not.toBe(bottom.getByRole('tab', { name: 'coding 1' }).id)
    fireEvent.click(right.getByRole('button', { name: zh['tabs.close'].replace('{name}', 'coding 1') }))
    expect(rightSocket?.close).toHaveBeenCalledOnce()
    expect(rightTerminal?.dispose).toHaveBeenCalledOnce()
    expect(bottomSocket?.close).not.toHaveBeenCalled()
    expect(bottomTerminal?.dispose).not.toHaveBeenCalled()
    expect(closeBottom).not.toHaveBeenCalled()
    expect(right.getByRole('navigation', { name: zh['workbench.menu.label'] })).toBeDefined()
    fireEvent.click(right.getByRole('button', { name: zh['workbench.menu.terminal'] }))
    const nextRight = FakeWebSocket.instances[2]
    fireEvent.click(bottom.getByRole('button', { name: zh['terminal.closeTab'].replace('{name}', 'coding 1') }))
    await waitFor(() => { expect(closeBottom).toHaveBeenCalledOnce() })
    expect(bottomSocket?.close).toHaveBeenCalledOnce()
    expect(nextRight?.close).not.toHaveBeenCalled()
    expect(right.getByRole('tab', { name: 'coding 2' })).toBeDefined()
    mounted.unmount()
    expect(nextRight?.close).toHaveBeenCalledOnce()
  })

  it('混合类型和终端标签切换保留PTY，隐藏及会话切换保留输出，移除才释放', () => {
    const b = rightWorkbench()
    const mounted = render(<WorkspaceWorkbench {...b.props} />)
    fireEvent.click(screen.getByRole('button', { name: zh['workbench.menu.terminal'] }))
    fireEvent.click(screen.getByRole('button', { name: zh['tabs.add'] }))
    fireEvent.click(screen.getByRole('button', { name: zh['workbench.menu.terminal'] }))
    const [first, second] = FakeWebSocket.instances
    const [firstTerminal, secondTerminal] = terminalMocks.instances
    act(() => {
      first?.message('{"type":"output","data":"first scrollback"}')
      second?.message('{"type":"output","data":"second scrollback"}')
    })
    fireEvent.keyDown(screen.getByRole('tab', { name: 'coding 2' }), { key: 'Home' })
    expect(screen.getByRole('tab', { name: 'coding 1' }).getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'coding 1' }))
    fireEvent.click(screen.getByRole('button', { name: zh['tabs.add'] }))
    fireEvent.click(screen.getByRole('button', { name: zh['workbench.menu.terminal'] }))
    expect(document.activeElement).toBe(terminalMocks.instances[2]?.textarea)
    fireEvent.click(screen.getByRole('button', { name: zh['tabs.close'].replace('{name}', 'coding 3') }))
    act(() => {
      b.instance.actions.openFile(SESSION, { name: 'a.txt', segments: ['a.txt'] })
      b.instance.actions.openExternalTab(SESSION, { definitionId: 'agent-browser', kind: 'ego-browser:watch',
        name: 'Agent 浏览器', address: 'sidebar://ego-browser%3Awatch' })
    })
    expect(screen.getByRole('tab', { name: 'a.txt' })).toBeDefined()
    expect(screen.getByRole('tab', { name: 'coding 1' })).toBeDefined()
    fireEvent.click(screen.getByRole('tab', { name: 'Agent 浏览器' }))
    expect(b.instance.getSnapshot().sessions[SESSION]).toMatchObject({ view: 'external' })
    fireEvent.click(screen.getByRole('tab', { name: 'coding 1' }), { detail: 1 })
    expect(firstTerminal?.writes).toEqual(['first scrollback'])
    expect(secondTerminal?.writes).toEqual(['second scrollback'])
    expect(document.activeElement).toBe(firstTerminal?.textarea)
    expect(FakeWebSocket.instances).toHaveLength(3)
    expect(first?.close).not.toHaveBeenCalled()
    expect(second?.close).not.toHaveBeenCalled()
    fireEvent.keyDown(screen.getByRole('tab', { name: 'coding 1' }), { key: 'ArrowRight' })
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'coding 2' }))
    mounted.rerender(<WorkspaceWorkbench {...b.props} shown={false} />)
    mounted.rerender(<WorkspaceWorkbench {...b.props} />)
    expect(document.activeElement).toBe(secondTerminal?.textarea)
    fireEvent.click(screen.getByRole('tab', { name: 'coding 1' }), { detail: 1 })
    mounted.rerender(<WorkspaceWorkbench {...b.props} shown={false} />)
    act(() => { b.list.set({ ids: RETAINED_IDS, current: OTHER_SESSION }) })
    mounted.rerender(<WorkspaceWorkbench {...b.props} />)
    expect(FakeWebSocket.instances).toHaveLength(3)
    fireEvent.click(screen.getByRole('button', { name: zh['workbench.menu.terminal'] }))
    const other = FakeWebSocket.instances[3]
    act(() => { b.list.set({ ids: RETAINED_IDS, current: SESSION }) })
    expect(FakeWebSocket.instances).toHaveLength(4)
    expect(firstTerminal?.writes).toEqual(['first scrollback'])
    expect(first?.close).not.toHaveBeenCalled()
    expect(other?.close).not.toHaveBeenCalled()
    act(() => { b.list.set({ ids: RETAINED_IDS, current: undefined }) })
    expect(first?.close).not.toHaveBeenCalled()
    act(() => { b.list.set({ ids: [OTHER_SESSION], current: OTHER_SESSION }) })
    expect(first?.close).toHaveBeenCalledOnce()
    expect(second?.close).toHaveBeenCalledOnce()
    expect(firstTerminal?.dispose).toHaveBeenCalledOnce()
    expect(other?.close).not.toHaveBeenCalled()
    mounted.unmount()
    expect(other?.close).toHaveBeenCalledOnce()
  })

  it('右侧shell退出关闭所属tab，意外断连保持tab并只重连对应socket', () => {
    const b = rightWorkbench()
    render(<WorkspaceWorkbench {...b.props} />)
    fireEvent.click(screen.getByRole('button', { name: zh['workbench.menu.terminal'] }))
    fireEvent.click(screen.getByRole('button', { name: zh['tabs.add'] }))
    fireEvent.click(screen.getByRole('button', { name: zh['workbench.menu.terminal'] }))
    const [first, second] = FakeWebSocket.instances
    act(() => { second?.finish() })
    expect(screen.getByRole('tab', { name: 'coding 2' })).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: zh['terminal.reconnect'] }))
    expect(FakeWebSocket.instances).toHaveLength(3)
    expect(first?.close).not.toHaveBeenCalled()
    const reconnected = FakeWebSocket.instances[2]
    act(() => {
      reconnected?.message('{"type":"exit","exitCode":0,"signal":null}')
      reconnected?.finish()
    })
    expect(screen.queryByRole('tab', { name: 'coding 2' })).toBeNull()
    expect(screen.getByRole('tab', { name: 'coding 1' }).getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'coding 1' }))
    act(() => { first?.message('{"type":"exit","exitCode":0,"signal":null}'); first?.finish() })
    expect(screen.getByRole('navigation', { name: zh['workbench.menu.label'] })).toBeDefined()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: zh['workbench.menu.terminal'] }))
    expect(b.bottomToggle).not.toHaveBeenCalled()
  })

  it('关闭活动终端后将键盘焦点交给相邻终端标签', () => {
    const b = rightWorkbench()
    render(<WorkspaceWorkbench {...b.props} />)
    fireEvent.click(screen.getByRole('button', { name: zh['workbench.menu.terminal'] }))
    fireEvent.click(screen.getByRole('button', { name: zh['tabs.add'] }))
    fireEvent.click(screen.getByRole('button', { name: zh['workbench.menu.terminal'] }))
    const close = screen.getByRole('button', { name: zh['tabs.close'].replace('{name}', 'coding 2') })
    close.focus()
    fireEvent.click(close)
    const adjacent = screen.getByRole('tab', { name: 'coding 1' })
    expect(adjacent.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(adjacent)
    expect(FakeWebSocket.instances[0]?.close).not.toHaveBeenCalled()
    expect(FakeWebSocket.instances[1]?.close).toHaveBeenCalledOnce()
  })
})

describe('terminal frame parser', () => {
  it('accepts the complete Host frame union', () => {
    expect(parseTerminalServerFrame('{"type":"ready","pid":123,"shell":{"name":"zsh","path":"/bin/zsh"},"cwd":"/w","cols":80,"rows":24}')).toEqual({
      type: 'ready', pid: 123, shell: { name: 'zsh', path: '/bin/zsh' }, cwd: '/w', cols: 80, rows: 24,
    })
    expect(parseTerminalServerFrame('{"type":"output","data":"hi"}')).toEqual({ type: 'output', data: 'hi' })
    expect(parseTerminalServerFrame('{"type":"exit","exitCode":0,"signal":null}'))
      .toEqual({ type: 'exit', exitCode: 0, signal: null })
    expect(parseTerminalServerFrame('{"type":"exit","exitCode":null,"signal":"SIGTERM"}'))
      .toEqual({ type: 'exit', exitCode: null, signal: 'SIGTERM' })
    expect(parseTerminalServerFrame('{"type":"error","code":"terminal-failed","message":"bad"}'))
      .toEqual({ type: 'error', code: 'terminal-failed', message: 'bad' })
  })

  it('rejects binary, malformed JSON, non-record, and invalid discriminants', () => {
    for (const value of [
      new Uint8Array(), '{', 'null', '[]',
      '{"type":"ready"}',
      '{"type":"ready","pid":0,"shell":{"name":"zsh","path":"/bin/zsh"},"cwd":"/w","cols":80,"rows":24}',
      '{"type":"ready","pid":1,"shell":null,"cwd":"/w","cols":80,"rows":24}',
      '{"type":"output","data":1}',
      '{"type":"exit","exitCode":1.5,"signal":null}',
      '{"type":"exit","exitCode":0,"signal":1}',
      '{"type":"error","code":"other","message":"bad"}',
      '{"type":"error","code":"terminal-failed","message":1}',
      '{"type":"unknown"}',
    ]) {
      expect(() => parseTerminalServerFrame(value)).toThrow('invalid terminal frame')
    }
  })
})

describe('TerminalPanel', () => {
  const id = 'bd2f383e-7295-4771-b107-f4a3cfafc558'
  const ready = {
    type: 'ready', pid: 123, shell: { name: 'zsh', path: '/bin/zsh' }, cwd: '/w', cols: 80, rows: 24,
  }

  it('仅在收到规范的标识后重连旧进程，关闭标签发送关闭帧', () => {
    expect(() => parseTerminalServerFrame(JSON.stringify({ ...ready, resumeId: 'bad' }))).toThrow('invalid terminal frame')
    const mounted = render(<TerminalPanel {...props()} />)
    const first = FakeWebSocket.instances[0]!
    expect(new URL(first.url).searchParams.has('resumeId')).toBe(false)
    act(() => {
      first.open()
      first.message(JSON.stringify({ ...ready, resumeId: id }))
      first.finish()
    })
    fireEvent.click(screen.getByRole('button', { name: zh['terminal.reconnect'] }))
    const second = FakeWebSocket.instances[1]!
    expect(new URL(second.url).searchParams.get('resumeId')).toBe(id)
    act(() => {
      second.open()
      second.message(JSON.stringify({ ...ready, resumeId: id }))
    })
    mounted.unmount()
    expect(second.sent.at(-1)).toBe('{"type":"close"}')
  })

  it('首个底栏终端独享刷新恢复位置，其他标签和会话不会误接', () => {
    const key = 'coding.terminal.first.terminal-session'
    sessionStorage.setItem(key, id)
    const first = render(<TerminalPanel {...props()} restoreFirst />)
    expect(new URL(FakeWebSocket.instances[0]!.url).searchParams.get('resumeId')).toBe(id)
    const other = render(<TerminalPanel {...props()} />)
    expect(new URL(FakeWebSocket.instances[1]!.url).searchParams.has('resumeId')).toBe(false)
    const different = render(<TerminalPanel {...props()} restoreFirst terminalUrl={() => 'ws://dsh.internal/terminal?sessionId=other'} />)
    expect(new URL(FakeWebSocket.instances[2]!.url).searchParams.has('resumeId')).toBe(false)
    act(() => { FakeWebSocket.instances[0]!.message(JSON.stringify({ ...ready, resumeId: id })) })
    other.unmount()
    different.unmount()
    expect(sessionStorage.getItem(key)).toBe(id)
    first.unmount()
    expect(sessionStorage.getItem(key)).toBeNull()
  })

  it('浏览器禁止存储时保留标签内的重连能力', () => {
    vi.stubGlobal('sessionStorage', {
      getItem() { throw new Error('禁止读取') },
      setItem() { throw new Error('禁止保存') },
      removeItem() { throw new Error('禁止清除') },
    })
    const mounted = render(<TerminalPanel {...props()} restoreFirst />)
    const first = FakeWebSocket.instances[0]!
    act(() => {
      first.open()
      first.message(JSON.stringify({ ...ready, resumeId: id }))
      first.finish()
    })
    fireEvent.click(screen.getByRole('button', { name: zh['terminal.reconnect'] }))
    expect(new URL(FakeWebSocket.instances[1]!.url).searchParams.get('resumeId')).toBe(id)
    mounted.unmount()
  })

  it('用可见终端实测尺寸建连，ready 前后的 resize 保持同一 PTY 和历史输出', () => {
    terminalMocks.fitSize = { cols: 68, rows: 9 }
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(680)
    const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(180)
    try {
      const mounted = render(<TerminalPanel {...props()} />)
      const terminal = terminalMocks.instances[0]!
      const socket = FakeWebSocket.instances[0]!
      expect(socket.url).toContain('cols=68&rows=9')
      expect(terminalMocks.fitCount).toBeGreaterThan(0)
      terminalMocks.fitSize = { cols: 62, rows: 8 }
      act(() => { FakeResizeObserver.instances[0]?.trigger() })
      expect(terminal).toMatchObject({ cols: 62, rows: 8 })
      expect(socket.sent).toEqual([])
      socket.open()
      act(() => { socket.message('{"type":"ready","pid":123,"shell":{"name":"zsh","path":"/bin/zsh"},"cwd":"/w","cols":68,"rows":9}') })
      expect(socket.sent.map(value => JSON.parse(value) as unknown)).toContainEqual({ type: 'resize', cols: 62, rows: 8 })
      act(() => { socket.message('{"type":"output","data":"history remains"}') })
      terminalMocks.fitSize = { cols: 60, rows: 7 }
      act(() => { FakeResizeObserver.instances[0]?.trigger() })
      expect(socket.sent.map(value => JSON.parse(value) as unknown)).toContainEqual({ type: 'resize', cols: 60, rows: 7 })
      expect(terminal.writes).toEqual(['history remains'])
      expect(FakeWebSocket.instances).toHaveLength(1)
      mounted.rerender(<TerminalPanel {...props()} />)
      expect(FakeWebSocket.instances).toHaveLength(1)
      mounted.unmount()
    } finally {
      width.mockRestore()
      height.mockRestore()
    }
  })

  it('亮色与暗色主题都以反转的终端前景和背景绘制选区', async () => {
    const theme = document.createElement('style')
    theme.dataset.testTerminalTheme = ''
    theme.textContent = `
      .screen { color: rgb(15, 17, 21); background-color: rgb(255, 255, 255); }
      body[data-ds-dark-theme] .screen { color: rgb(249, 250, 251); background-color: rgb(21, 21, 23); }
    `
    document.head.append(theme)
    const mounted = render(<TerminalPanel {...props()} />)
    const terminal = terminalMocks.instances[0]
    const node = terminal?.node as HTMLElement
    // jsdom 不加载 CSS Modules，用相同的局部类名模拟终端屏幕的主题颜色。
    node.classList.add('screen')
    document.body.style.color = 'rgb(15, 17, 21)'
    await waitFor(() => {
      expect(terminal?.options.theme).toMatchObject({
        background: 'rgb(255, 255, 255)',
        foreground: 'rgb(15, 17, 21)',
        selectionBackground: 'rgb(15, 17, 21)',
        selectionInactiveBackground: 'rgb(15, 17, 21)',
        selectionForeground: 'rgb(255, 255, 255)',
      })
    })
    document.body.setAttribute('data-ds-dark-theme', '')
    await waitFor(() => {
      expect(terminal?.options.theme).toMatchObject({
        background: 'rgb(21, 21, 23)',
        foreground: 'rgb(249, 250, 251)',
        selectionBackground: 'rgb(249, 250, 251)',
        selectionInactiveBackground: 'rgb(249, 250, 251)',
        selectionForeground: 'rgb(21, 21, 23)',
      })
    })
    mounted.unmount()
  })

  it('上、下方向键原样送到同一连接，历史重绘不创建新终端', () => {
    const mounted = render(<TerminalPanel {...props()} />)
    const socket = FakeWebSocket.instances[0]!
    const terminal = terminalMocks.instances[0]!
    socket.open()
    act(() => { socket.message('{"type":"ready","pid":123,"shell":{"name":"zsh","path":"/bin/zsh"},"cwd":"/w","cols":80,"rows":24}') })
    act(() => {
      socket.message('{"type":"output","data":"completed command\\r\\nnext prompt"}')
      terminal.data?.('\u001b[A')
      socket.message('{"type":"output","data":"\\rhistory entry"}')
      terminal.data?.('\u001b[B')
      socket.message('{"type":"output","data":"\\rnext prompt"}')
    })
    expect(socket.sent.map(value => JSON.parse(value) as unknown)).toEqual(expect.arrayContaining([
      { type: 'input', data: '\u001b[A' },
      { type: 'input', data: '\u001b[B' },
    ]))
    expect(terminal.writes).toEqual(['completed command\r\nnext prompt', '\rhistory entry', '\rnext prompt'])
    expect(FakeWebSocket.instances).toHaveLength(1)
    expect(terminal.dispose).not.toHaveBeenCalled()
    mounted.unmount()
  })

  it('carries output, input, resize, visibility, and cleanup through one retained socket', async () => {
    const mounted = render(<TerminalPanel {...props()} />)
    const connection = FakeWebSocket.instances[0] as FakeWebSocket
    const terminal = terminalMocks.instances[0]
    expect(connection.url).toContain('terminal-session')
    expect(terminal?.options).toMatchObject({ cursorStyle: 'block', cursorInactiveStyle: 'outline' })
    const palette = getComputedStyle(terminal?.node as HTMLElement)
    expect(terminal?.options.theme).toMatchObject({
      background: palette.backgroundColor,
      foreground: palette.color,
      cursor: palette.color,
      cursorAccent: palette.backgroundColor,
      selectionBackground: palette.color,
      selectionInactiveBackground: palette.color,
      selectionForeground: palette.backgroundColor,
    })
    document.body.style.color = 'rgb(23, 45, 67)'
    await waitFor(() => {
      expect(terminal?.options.theme).toMatchObject({
        cursor: 'rgb(23, 45, 67)',
        selectionBackground: 'rgb(23, 45, 67)',
        selectionInactiveBackground: 'rgb(23, 45, 67)',
        selectionForeground: getComputedStyle(terminal?.node as HTMLElement).backgroundColor,
      })
    })
    expect(screen.getByRole('status').textContent).toBe(zh['terminal.connecting'])

    terminal?.data?.('before-open')
    expect(connection.sent).toEqual([])
    const node = terminal?.node as HTMLElement
    Object.defineProperty(node, 'clientWidth', { configurable: true, value: 640 })
    Object.defineProperty(node, 'clientHeight', { configurable: true, value: 240 })
    if (terminal !== undefined) { terminal.cols = 1; terminal.rows = 0 }
    connection.open()
    expect(connection.sent).toEqual([])

    if (terminal !== undefined) { terminal.cols = 90; terminal.rows = 18 }
    FakeResizeObserver.instances[0]?.trigger()
    expect(connection.sent).toEqual([])
    terminal?.data?.('echo hi\r')
    expect(connection.sent).toEqual([])

    connection.message('{"type":"ready","pid":123,"shell":{"name":"zsh","path":"/bin/zsh"},"cwd":"/w","cols":80,"rows":24}')
    await waitFor(() => { expect(screen.getByRole('status').textContent).toBe(zh['terminal.connected']) })
    expect(JSON.parse(connection.sent.at(-1) ?? '{}')).toEqual({ type: 'resize', cols: 90, rows: 18 })
    if (terminal !== undefined) { terminal.cols = 1; terminal.rows = 0 }
    const sentBeforeInvalidResize = connection.sent.length
    FakeResizeObserver.instances[0]?.trigger()
    expect(connection.sent).toHaveLength(sentBeforeInvalidResize)
    if (terminal !== undefined) { terminal.cols = 90; terminal.rows = 18 }
    terminal?.data?.('echo hi\r')
    expect(JSON.parse(connection.sent.at(-1) ?? '{}')).toEqual({ type: 'input', data: 'echo hi\r' })
    connection.message('{"type":"output","data":"hello\\r\\n"}')
    expect(terminal?.writes).toEqual(['hello\r\n'])

    mounted.rerender(<TerminalPanel {...props(false)} />)
    expect(FakeWebSocket.instances).toHaveLength(1)
    expect(connection.close).not.toHaveBeenCalled()
    expect(mounted.container.querySelector('section')?.hidden).toBe(true)
    mounted.rerender(<TerminalPanel {...props(true)} />)
    expect(terminal?.focus).toHaveBeenCalled()
    expect(terminal?.textarea?.getAttribute('aria-label')).toBe(zh['terminal.label'])

    connection.readyState = FakeWebSocket.CLOSING
    const sentBeforeClosingInput = connection.sent.length
    terminal?.data?.('ignored while closing')
    expect(connection.sent).toHaveLength(sentBeforeClosingInput)
    connection.readyState = FakeWebSocket.OPEN

    mounted.unmount()
    expect(connection.close).toHaveBeenCalledOnce()
    expect(terminal?.inputDispose).toHaveBeenCalledOnce()
    expect(terminal?.dispose).toHaveBeenCalledOnce()
    expect(FakeResizeObserver.instances[0]?.disconnect).toHaveBeenCalledOnce()
    connection.fail()
  })

  it('reports protocol and Host errors and reconnects without replacing xterm', async () => {
    render(<TerminalPanel {...props()} />)
    const first = FakeWebSocket.instances[0] as FakeWebSocket
    first.message(new Uint8Array())
    expect((await screen.findByRole('status')).textContent)
      .toBe(zh['terminal.error'].replace('{message}', zh['terminal.protocolError']))
    fireEvent.click(screen.getByRole('button', { name: zh['terminal.reconnect'] }))
    await waitFor(() => { expect(FakeWebSocket.instances).toHaveLength(2) })
    expect(first.close).toHaveBeenCalledOnce()
    expect(terminalMocks.instances).toHaveLength(1)

    const second = FakeWebSocket.instances[1] as FakeWebSocket
    second.message('{"type":"error","code":"terminal-unavailable","message":"permission denied"}')
    await waitFor(() => {
      expect(screen.getByRole('status').textContent)
        .toBe(zh['terminal.error'].replace('{message}', 'permission denied'))
    })
    second.fail()
    await waitFor(() => {
      expect(screen.getByRole('status').textContent)
        .toBe(zh['terminal.error'].replace('{message}', zh['terminal.disconnected']))
    })
    second.finish()
    await waitFor(() => { expect(screen.getByRole('status').textContent).toBe(zh['terminal.disconnected']) })
  })

  it('shows an exited terminal and reconnects from a closed socket', async () => {
    render(<TerminalPanel {...props()} />)
    const first = FakeWebSocket.instances[0] as FakeWebSocket
    first.open()
    first.message('{"type":"exit","exitCode":7,"signal":null}')
    expect((await screen.findByRole('status')).textContent)
      .toBe(zh['terminal.exited'].replace('{code}', '7'))
    first.message('{"type":"exit","exitCode":null,"signal":"SIGTERM"}')
    expect((await screen.findByRole('status')).textContent)
      .toBe(zh['terminal.exited'].replace('{code}', '—'))
    first.finish()
    expect(screen.getByRole('status').textContent)
      .toBe(zh['terminal.exited'].replace('{code}', '—'))
    fireEvent.click(screen.getByRole('button', { name: zh['terminal.reconnect'] }))
    await waitFor(() => { expect(FakeWebSocket.instances).toHaveLength(2) })
  })

  it('surfaces a synchronous WebSocket construction failure', async () => {
    class ThrowingWebSocket {
      static readonly OPEN = 1
      constructor() { throw new Error('constructor failed') }
    }
    vi.stubGlobal('WebSocket', ThrowingWebSocket)
    render(<TerminalPanel {...props()} />)
    expect((await screen.findByRole('status')).textContent)
      .toBe(zh['terminal.error'].replace('{message}', 'constructor failed'))
    cleanup()
    class StringThrowingWebSocket {
      static readonly OPEN = 1
      constructor() { throw 'string failure' }
    }
    vi.stubGlobal('WebSocket', StringThrowingWebSocket)
    render(<TerminalPanel {...props()} />)
    expect((await screen.findByRole('status')).textContent)
      .toBe(zh['terminal.error'].replace('{message}', 'string failure'))
  })

  it('defers terminal allocation until the bottom panel is first shown', async () => {
    const mounted = render(<RetainedTerminalPanel {...retainedProps(SESSION, false)} />)
    expect(FakeWebSocket.instances).toEqual([])
    expect(terminalMocks.instances).toEqual([])
    mounted.rerender(<RetainedTerminalPanel {...retainedProps(SESSION, true)} />)
    await waitFor(() => { expect(FakeWebSocket.instances).toHaveLength(1) })
    expect(terminalMocks.instances).toHaveLength(1)
    mounted.rerender(<RetainedTerminalPanel {...retainedProps(SESSION, false)} />)
    expect(FakeWebSocket.instances).toHaveLength(1)
  })

  it('shares one terminal tab set across sessions of the same workspace', async () => {
    const shared = (id: SessionId) => ({
      ...retainedProps(id),
      workspaceKey: () => 'workspace-1',
    })
    const mounted = render(<RetainedTerminalPanel {...shared(SESSION)} />)
    await waitFor(() => { expect(FakeWebSocket.instances).toHaveLength(1) })
    const first = FakeWebSocket.instances[0] as FakeWebSocket

    // 同工作区切到另一个会话：不新建 PTY，原终端保持挂载。
    mounted.rerender(<RetainedTerminalPanel {...shared(OTHER_SESSION)} />)
    await waitFor(() => { expect(FakeWebSocket.instances).toHaveLength(1) })
    expect(first.close).not.toHaveBeenCalled()
    mounted.unmount()
  })

  it('preserves each session PTY across conversation switches and releases removed sessions', async () => {
    const firstProps = retainedProps()
    const mounted = render(<RetainedTerminalPanel {...firstProps} />)
    const first = FakeWebSocket.instances[0] as FakeWebSocket
    const firstTerminal = terminalMocks.instances[0]
    act(() => { first.message('{"type":"output","data":"retained output"}') })

    mounted.rerender(<RetainedTerminalPanel {...firstProps} sessionId={OTHER_SESSION} shown />)
    await waitFor(() => { expect(FakeWebSocket.instances).toHaveLength(2) })
    const second = FakeWebSocket.instances[1] as FakeWebSocket
    expect(second.url).toContain('other-session')
    expect(first.close).not.toHaveBeenCalled()
    expect(firstTerminal?.dispose).not.toHaveBeenCalled()

    mounted.rerender(<RetainedTerminalPanel {...firstProps} sessionId={SESSION} shown />)
    expect(FakeWebSocket.instances).toHaveLength(2)
    expect(first.close).not.toHaveBeenCalled()
    expect(firstTerminal?.writes).toEqual(['retained output'])
    expect(second.close).not.toHaveBeenCalled()

    mounted.rerender(<RetainedTerminalPanel {...firstProps} sessionId={undefined} shown={false} />)
    expect(first.close).not.toHaveBeenCalled()
    expect(second.close).not.toHaveBeenCalled()

    const reducedIds = [OTHER_SESSION]
    const reduced = {
      ...firstProps,
      useSessions: ((selector: (state: SessionListState) => unknown) =>
        selector({ ids: reducedIds } as SessionListState)) as typeof firstProps.useSessions,
    }
    mounted.rerender(<RetainedTerminalPanel {...reduced} />)
    expect(first.close).toHaveBeenCalledOnce()
    expect(second.close).not.toHaveBeenCalled()
    mounted.unmount()
    expect(second.close).toHaveBeenCalledOnce()
  })

  it('keeps independent PTYs and output on tab switches, closes one tab, and hides the panel separately', async () => {
    const p = retainedProps()
    const mounted = render(<RetainedTerminalPanel {...p} />)
    expect(screen.getByRole('tab', { name: 'coding 1' }).getAttribute('aria-selected')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: zh['terminal.newTab'] }))
    expect(FakeWebSocket.instances).toHaveLength(2)
    expect(terminalMocks.instances).toHaveLength(2)
    const [first, second] = FakeWebSocket.instances
    const [firstTerminal, secondTerminal] = terminalMocks.instances
    expect(screen.getByRole('tab', { name: 'coding 2' }).getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(secondTerminal?.textarea)
    const secondTab = screen.getByRole('tab', { name: 'coding 2' })
    secondTab.focus()
    fireEvent.keyDown(secondTab, { key: 'Home' })
    expect(screen.getByRole('tab', { name: 'coding 1' }).getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'coding 1' }))
    fireEvent.keyDown(screen.getByRole('tab', { name: 'coding 1' }), { key: 'ArrowLeft' })
    expect(screen.getByRole('tab', { name: 'coding 2' }).getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(secondTab)
    second?.message('{"type":"ready","pid":123,"shell":{"name":"zsh","path":"/bin/zsh"},"cwd":"/w","cols":80,"rows":24}')
    await waitFor(() => { expect(screen.getByRole('status').textContent).toBe(zh['terminal.connected']) })
    expect(document.activeElement).toBe(secondTab)
    second?.message('{"type":"output","data":"second"}')
    first?.message('{"type":"output","data":"first"}')
    fireEvent.click(screen.getByRole('tab', { name: 'coding 1' }), { detail: 1 })
    expect(document.activeElement).toBe(firstTerminal?.textarea)
    expect(firstTerminal?.writes).toEqual(['first'])
    expect(secondTerminal?.writes).toEqual(['second'])
    expect(firstTerminal?.focus).toHaveBeenCalled()
    expect(first?.close).not.toHaveBeenCalled()
    expect(second?.close).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('tab', { name: 'coding 2' }))
    const closeFirst = screen.getByRole('button', { name: zh['terminal.closeTab'].replace('{name}', 'coding 1') })
    closeFirst.focus()
    fireEvent.click(closeFirst)
    expect(first?.close).toHaveBeenCalledOnce()
    expect(firstTerminal?.dispose).toHaveBeenCalledOnce()
    expect(second?.close).not.toHaveBeenCalled()
    expect(screen.getByRole('tab', { name: 'coding 2' }).getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(secondTerminal?.textarea)

    fireEvent.click(screen.getByRole('button', { name: zh['workbench.bottom.hide'] }))
    expect(p.closeBottom).toHaveBeenCalledOnce()
    mounted.rerender(<RetainedTerminalPanel {...p} shown={false} />)
    expect(second?.close).not.toHaveBeenCalled()
    mounted.rerender(<RetainedTerminalPanel {...p} shown />)
    expect(secondTerminal?.focus).toHaveBeenCalled()
    expect(document.activeElement).toBe(secondTerminal?.textarea)
    const closeSecond = screen.getByRole('button', { name: zh['terminal.closeTab'].replace('{name}', 'coding 2') })
    closeSecond.focus()
    fireEvent.click(closeSecond)
    expect(second?.close).toHaveBeenCalledOnce()
    expect(screen.queryAllByRole('tab')).toEqual([])
    expect(p.closeBottom).toHaveBeenCalledTimes(2)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: zh['terminal.newTab'] }))
    mounted.rerender(<RetainedTerminalPanel {...p} shown={false} />)
    mounted.rerender(<RetainedTerminalPanel {...p} shown />)
    expect(screen.getByRole('tab', { name: 'coding 3' })).toBeDefined()
    expect(FakeWebSocket.instances).toHaveLength(3)
  })

  it('removes only the completed tab after its exit frame and socket close', async () => {
    const p = retainedProps()
    render(<RetainedTerminalPanel {...p} />)
    fireEvent.click(screen.getByRole('button', { name: zh['terminal.newTab'] }))
    const [first, second] = FakeWebSocket.instances
    act(() => { second?.message('{"type":"exit","exitCode":7,"signal":null}') })
    expect(screen.getByRole('tab', { name: 'coding 2' })).toBeDefined()
    expect(p.closeBottom).not.toHaveBeenCalled()

    act(() => { second?.finish() })
    expect(screen.queryByRole('tab', { name: 'coding 2' })).toBeNull()
    expect(screen.getByRole('tab', { name: 'coding 1' }).getAttribute('aria-selected')).toBe('true')
    expect(p.closeBottom).not.toHaveBeenCalled()
    act(() => { second?.finish() })
    expect(p.closeBottom).not.toHaveBeenCalled()

    act(() => { first?.message('{"type":"exit","exitCode":0,"signal":null}') })
    expect(screen.getByRole('tab', { name: 'coding 1' })).toBeDefined()
    act(() => { first?.finish() })
    await waitFor(() => { expect(p.closeBottom).toHaveBeenCalledOnce() })
    expect(screen.queryAllByRole('tab')).toEqual([])
  })

  it('retains unexpectedly disconnected tabs and ignores stale reconnect generations', async () => {
    const p = retainedProps()
    render(<RetainedTerminalPanel {...p} />)
    const first = FakeWebSocket.instances[0] as FakeWebSocket
    act(() => { first.finish() })
    expect(screen.getByRole('tab', { name: 'coding 1' })).toBeDefined()
    expect(p.closeBottom).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: zh['terminal.reconnect'] }))
    await waitFor(() => { expect(FakeWebSocket.instances).toHaveLength(2) })
    act(() => {
      first.message('{"type":"exit","exitCode":0,"signal":null}')
      first.finish()
    })
    expect(screen.getByRole('tab', { name: 'coding 1' })).toBeDefined()
    expect(p.closeBottom).not.toHaveBeenCalled()
    const second = FakeWebSocket.instances[1] as FakeWebSocket
    act(() => { second.fail(); second.finish() })
    expect(screen.getByRole('button', { name: zh['terminal.reconnect'] })).toBeDefined()
    expect(p.closeBottom).not.toHaveBeenCalled()
  })

  it('closes the bottom once when independent terminal exits arrive in one batch', () => {
    const p = retainedProps()
    render(<RetainedTerminalPanel {...p} />)
    fireEvent.click(screen.getByRole('button', { name: zh['terminal.newTab'] }))
    const [first, second] = FakeWebSocket.instances
    act(() => {
      first?.message('{"type":"exit","exitCode":0,"signal":null}')
      second?.message('{"type":"exit","exitCode":1,"signal":null}')
      first?.finish()
      second?.finish()
    })
    expect(screen.queryAllByRole('tab')).toEqual([])
    expect(p.closeBottom).toHaveBeenCalledOnce()
  })
})
