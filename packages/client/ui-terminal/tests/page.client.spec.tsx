// @vitest-environment jsdom
/** 终端页面的主机列表、欢迎页、分屏终端与助手开关。 */
import { useSyncExternalStore } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { WorkspaceId, WorkspaceView } from 'coding-client-runtime/client'
// 仅类型引入：拉入终端页注册声明的本地化命名空间。
import type {} from '../src/client/index.ts'
import { TerminalPage, hostRows, type TerminalPageProps } from '../src/client/TerminalPage.tsx'
import { createTerminalStore, type TerminalState } from '../src/client/terminal-store.ts'
import { zh } from '../src/client/locales.ts'
import { translate } from './translate.client.ts'

const terminalMocks = vi.hoisted(() => ({
  instances: [] as Array<{ focus: ReturnType<typeof vi.fn>; writes: string[]; dispose: ReturnType<typeof vi.fn> }>,
}))

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80
    rows = 24
    options: Record<string, unknown> = {}
    textarea: HTMLTextAreaElement | undefined
    writes: string[] = []
    focus = vi.fn()
    dispose = vi.fn()

    constructor(options: Record<string, unknown>) {
      this.options = { ...options }
      terminalMocks.instances.push(this)
    }

    loadAddon(addon: { activate(terminal: unknown): void }): void { addon.activate(this) }
    open(node: HTMLElement): void {
      this.textarea = document.createElement('textarea')
      node.append(this.textarea)
    }
    onData() { return { dispose: vi.fn() } }
    write(value: string): void { this.writes.push(value) }
  },
}))

vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    activate(): void {}
    fit(): void {}
  },
}))

class FakeSocket {
  static instances: FakeSocket[] = []
  readyState = 0
  listeners = new Map<string, ((event: { data?: string }) => void)[]>()
  closed = false

  constructor(readonly url: string) {
    FakeSocket.instances.push(this)
    queueMicrotask(() => {
      this.readyState = 1
      this.emit('message', { data: JSON.stringify({ type: 'ready', pid: 7, shell: { name: 'bash', path: '/bin/bash' }, cwd: '/repo', cols: 80, rows: 24 }) })
    })
  }

  addEventListener(name: string, listener: (event: { data?: string }) => void): void {
    const existing = this.listeners.get(name) ?? []
    existing.push(listener)
    this.listeners.set(name, existing)
  }

  emit(name: string, event: { data?: string }): void {
    for (const listener of this.listeners.get(name) ?? []) listener(event)
  }

  send(): void {}
  close(): void { this.closed = true }
}

class ResizeObserverStub {
  observe(): void {}
  disconnect(): void {}
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', ResizeObserverStub)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  FakeSocket.instances = []
  terminalMocks.instances = []
  vi.unstubAllGlobals()
})

const SESSION = 'session-terminal' as WorkspaceView['sessionIds'][number]
const LOCAL_WORKSPACE: WorkspaceView = {
  workspaceId: 'workspace-local' as WorkspaceId,
  path: '/repo', title: '示例项目', sessionIds: [SESSION],
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z',
}
const REMOTE_WORKSPACE: WorkspaceView = {
  workspaceId: 'workspace-remote' as WorkspaceId,
  path: '/tmp/remote-workspaces/0123456789abcdef0123/api-0123456789abcdef0123',
  title: '远端项目', sessionIds: [], createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-03T00:00:00Z',
}

const WORKSPACE_LIST = {
  items: [LOCAL_WORKSPACE, REMOTE_WORKSPACE],
  archivedSessionIds: [],
  state: 'idle' as const,
  phase: 'ready' as const,
  error: null,
  baselinesReady: true,
  recentWorkspaceId: undefined,
}

function setup(options: {
  connectLocal?: () => Promise<boolean>
  connectWorkspace?: (workspaceId: WorkspaceId) => Promise<boolean>
  workspaces?: readonly WorkspaceView[]
  enter?: string
} = {}) {
  const instance = createTerminalStore().create()
  if (options.enter !== undefined) {
    instance.actions.bindSession(options.enter, SESSION, '本地终端')
    instance.actions.enter(options.enter)
    instance.actions.openPane(options.enter)
  }
  const useTerminalState = <T,>(selector: (state: TerminalState) => T) =>
    useSyncExternalStore(listener => instance.subscribe(listener), () => selector(instance.getSnapshot()),
      () => selector(instance.getSnapshot()))
  const connectLocal = vi.fn(options.connectLocal ?? (async () => true))
  const connectWorkspace = vi.fn(options.connectWorkspace ?? (async () => true))
  const toggleAssistant = vi.fn()
  const props = {
    closePage: vi.fn(),
    sidebarCollapsed: false,
    sidebarWidth: 280,
    assistantOpen: true,
    assistantPanelId: 'terminal-assistant',
    toggleAssistant,
    useWorkspaces: ((selector: (state: unknown) => unknown) => selector(options.workspaces === undefined
      ? WORKSPACE_LIST
      : { ...WORKSPACE_LIST, items: options.workspaces })) as never,
    renderSlot: () => null,
    useTerminalState,
    actions: instance.actions,
    terminalUrl: (sessionId: string, cols: number, rows: number) =>
      `ws://host/open-in-app/terminal?sessionId=${sessionId}&cols=${String(cols)}&rows=${String(rows)}`,
    connectLocal,
    connectWorkspace,
    createWorkspace: vi.fn(async () => LOCAL_WORKSPACE),
    t: translate,
  }
  return { props, instance, connectLocal, connectWorkspace, toggleAssistant }
}

describe('host rows', () => {
  it('keeps the local terminal first and marks remote workspaces', () => {
    const rows = hostRows([LOCAL_WORKSPACE, REMOTE_WORKSPACE], '本地终端')
    expect(rows.map(row => row.id)).toEqual(['local', 'workspace-remote', 'workspace-local'])
    expect(rows[0]).toMatchObject({ title: '本地终端', remote: false })
    expect(rows[1]?.remote).toBe(true)
    expect(rows[2]?.remote).toBe(false)
  })
})

describe('terminal page', () => {
  it('lists hosts in the sidebar and connects the local terminal', async () => {
    const { props, connectLocal } = setup()
    render(<TerminalPage {...props as unknown as TerminalPageProps} />)

    expect(screen.getByRole('complementary', { name: '终端' })).toBeTruthy()
    fireEvent.click(screen.getByRole('listitem', { name: '本地终端' }))
    await act(async () => { await Promise.resolve() })
    expect(connectLocal).toHaveBeenCalledTimes(1)
  })

  it('connects a workspace host from the welcome list', async () => {
    const { props, connectWorkspace } = setup()
    render(<TerminalPage {...props as unknown as TerminalPageProps} />)

    const list = screen.getAllByRole('list').at(-1)
    if (list === undefined) throw new Error('missing host list')
    fireEvent.click(within(list).getByRole('button', { name: /远端项目/u }))
    await act(async () => { await Promise.resolve() })
    expect(connectWorkspace).toHaveBeenCalledWith('workspace-remote')
  })

  it('reports a connection failure with the shared toast', async () => {
    const { props } = setup({ connectLocal: async () => { throw new Error('boom') } })
    render(<TerminalPage {...props as unknown as TerminalPageProps} />)

    fireEvent.click(screen.getByRole('listitem', { name: '本地终端' }))
    expect(await screen.findByText('无法连接这台主机，请重试。')).toBeTruthy()
  })

  it('warns when the terminal preset is unavailable', async () => {
    const { props } = setup({ connectLocal: async () => false })
    render(<TerminalPage {...props as unknown as TerminalPageProps} />)

    fireEvent.click(screen.getByRole('listitem', { name: '本地终端' }))
    expect(await screen.findByText('终端模式暂不可用，已按当前模式连接。')).toBeTruthy()
  })

  it('renders the welcome page with the host list and a new-connection button', () => {
    const { props } = setup()
    render(<TerminalPage {...props as unknown as TerminalPageProps} />)

    expect(screen.getByRole('heading', { name: zh.welcomeHeadline })).toBeTruthy()
    expect(screen.getAllByRole('button', { name: '新连接' })).toHaveLength(2)
  })

  it('shows the connected host toolbar, terminal pane and assistant toggle', async () => {
    vi.stubGlobal('WebSocket', FakeSocket)
    const { props, toggleAssistant } = setup({ enter: 'local' })
    render(<TerminalPage {...props as unknown as TerminalPageProps} />)

    expect(screen.getByRole('heading', { name: '本地终端' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '新建终端' })).toBeTruthy()
    await act(async () => { await Promise.resolve() })
    expect(screen.getByRole('status').textContent).toBe('已连接')
    fireEvent.click(screen.getByRole('button', { name: 'AI 助手' }))
    expect(toggleAssistant).toHaveBeenCalledTimes(1)
  })

  it('splits a second terminal and closes it again', async () => {
    vi.stubGlobal('WebSocket', FakeSocket)
    const { props, instance } = setup({ enter: 'local' })
    render(<TerminalPage {...props as unknown as TerminalPageProps} />)

    fireEvent.click(screen.getByRole('button', { name: '新建终端' }))
    expect(instance.getSnapshot().views.local?.panes).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: '关闭本地终端 2' }))
    expect(instance.getSnapshot().views.local?.panes).toHaveLength(1)
  })

  it('returns to the welcome page when the connected workspace disappears', () => {
    const { props } = setup({ enter: 'workspace-gone' })
    render(<TerminalPage {...props as unknown as TerminalPageProps} />)

    expect(screen.getByRole('heading', { name: zh.welcomeHeadline })).toBeTruthy()
  })

  it('opens the directory flow from the new-connection button', () => {
    const renderSlot = vi.fn((_name: string, _props: unknown) => null)
    const { props } = setup()
    render(<TerminalPage {...{ ...props, renderSlot } as unknown as TerminalPageProps} />)

    fireEvent.click(screen.getAllByRole('button', { name: '新连接' })[1] as HTMLElement)
    const lastCall = renderSlot.mock.calls.at(-1)
    expect(lastCall?.[0]).toBe('shell.terminal.welcome.directoryFlow')
    expect(lastCall?.[1]).toMatchObject({ open: true })
  })
})
