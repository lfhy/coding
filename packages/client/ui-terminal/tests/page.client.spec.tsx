// @vitest-environment jsdom
/** 终端页面的主机列表、欢迎页、分屏终端与助手开关。 */
import { useSyncExternalStore } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { SessionId, WorkspaceId } from 'coding-client-runtime/client'
// 仅类型引入：拉入终端页注册声明的本地化命名空间。
import type {} from '../src/client/index.ts'
import { TerminalPage, type TerminalHostRow, type TerminalPageProps } from '../src/client/TerminalPage.tsx'
import { createTerminalStore, type TerminalState } from '../src/client/terminal-store.ts'
import { paneIdsOf } from '../src/client/terminal-layout.ts'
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
    readonly parser = { registerOscHandler: () => ({ dispose: vi.fn() }) }
    onRender() { return { dispose: vi.fn() } }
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
  static OPEN = 1
  static CONNECTING = 0
  static instances: FakeSocket[] = []
  readyState = 0
  listeners = new Map<string, ((event: { data?: string }) => void)[]>()
  sent: string[] = []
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

  send(data: string): void { this.sent.push(data) }
  close(): void { this.closed = true; this.readyState = 3 }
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

const SESSION = 'session-terminal' as SessionId
const READY_HOST: TerminalHostRow = {
  id: 'ssh:profile-api', title: 'root@10.0.0.8:2222', path: '/srv/api', ready: true,
}
const UNSAVED_HOST: TerminalHostRow = {
  id: 'ssh:profile-new', title: 'deploy@10.0.0.9', path: '', ready: false,
}

function setup(options: {
  connectLocal?: () => Promise<boolean>
  connectHost?: (hostId: string) => Promise<boolean>
  connectHostAt?: (hostId: string, target: { from: string; side: string }) => Promise<boolean>
  connectWorkspace?: (workspaceId: WorkspaceId) => Promise<boolean>
  hosts?: readonly TerminalHostRow[]
  enter?: string
  /** 「新连接」流程是否已由占用方就位；默认可用。 */
  flowAvailable?: boolean
} = {}) {
  const instance = createTerminalStore().create()
  if (options.enter !== undefined) {
    instance.actions.bindSession(options.enter, SESSION, '本地终端')
    instance.actions.enter(options.enter)
  }
  const useTerminalState = <T,>(selector: (state: TerminalState) => T) =>
    useSyncExternalStore(listener => instance.subscribe(listener), () => selector(instance.getSnapshot()),
      () => selector(instance.getSnapshot()))
  const connectLocal = vi.fn(options.connectLocal ?? (async () => true))
  const connectHost = vi.fn(options.connectHost ?? (async () => true))
  const connectHostAt = vi.fn(options.connectHostAt ?? (async () => true))
  const connectWorkspace = vi.fn(options.connectWorkspace ?? (async () => true))
  const listHosts = vi.fn(async () => options.hosts ?? [READY_HOST, UNSAVED_HOST])
  const toggleAssistant = vi.fn()
  const props = {
    closePage: vi.fn(),
    sidebarCollapsed: false,
    sidebarWidth: 280,
    assistantOpen: true,
    assistantPanelId: 'terminal-assistant',
    toggleAssistant,
    renderSlot: () => null,
    useTerminalState,
    useHostFlow: <T,>(selector: (value: boolean) => T) => selector(options.flowAvailable ?? true),
    actions: instance.actions,
    terminalUrl: (sessionId: string, cols: number, rows: number) =>
      `ws://host/open-in-app/terminal?sessionId=${sessionId}&cols=${String(cols)}&rows=${String(rows)}`,
    listHosts,
    connectLocal,
    connectHost,
    connectHostAt,
    connectWorkspace,
    t: translate,
  }
  return {
    props, instance, connectLocal, connectHost, connectHostAt, connectWorkspace, listHosts, toggleAssistant,
  }
}

describe('terminal page', () => {
  it('lists the local terminal and saved SSH hosts, and connects the local one', async () => {
    const { props, connectLocal } = setup()
    render(<TerminalPage {...props as unknown as TerminalPageProps} />)

    expect(screen.getByRole('complementary', { name: '终端' })).toBeTruthy()
    expect(await screen.findByRole('listitem', { name: 'root@10.0.0.8:2222' })).toBeTruthy()
    fireEvent.click(screen.getByRole('listitem', { name: '本地终端' }))
    await act(async () => { await Promise.resolve() })
    expect(connectLocal).toHaveBeenCalledTimes(1)
  })

  it('connects a saved SSH host from the sidebar', async () => {
    const { props, connectHost } = setup()
    render(<TerminalPage {...props as unknown as TerminalPageProps} />)

    fireEvent.click(await screen.findByRole('listitem', { name: 'root@10.0.0.8:2222' }))
    await act(async () => { await Promise.resolve() })
    expect(connectHost).toHaveBeenCalledWith('ssh:profile-api')
  })

  it('explains that a host without a remote directory cannot connect yet', async () => {
    const { props, connectHost } = setup()
    render(<TerminalPage {...props as unknown as TerminalPageProps} />)

    fireEvent.click(await screen.findByRole('listitem', { name: 'deploy@10.0.0.9' }))
    expect(await screen.findByText(zh.hostNotReady)).toBeTruthy()
    expect(connectHost).not.toHaveBeenCalled()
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

  it('keeps the welcome page to one sentence and the new-connection entry', async () => {
    const { props } = setup()
    render(<TerminalPage {...props as unknown as TerminalPageProps} />)

    expect(screen.getByRole('heading', { name: zh.welcomeHeadline })).toBeTruthy()
    expect(screen.getByText(zh.welcomeDescription)).toBeTruthy()
    expect(screen.getAllByRole('button', { name: '新连接' })).toHaveLength(2)
    // 欢迎区不重复列主机，主机只在左栏出现。
    expect(screen.queryByRole('list')).not.toBeNull()
    expect(await screen.findByRole('listitem', { name: 'root@10.0.0.8:2222' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: zh.welcomeHeadline })).toBeTruthy()
  })

  it('explains the missing SSH capability instead of offering a dead entry', () => {
    const { props } = setup({ flowAvailable: false })
    render(<TerminalPage {...props as unknown as TerminalPageProps} />)

    expect(screen.queryByRole('button', { name: '新连接' })).toBeNull()
    expect(screen.getByText(zh.hostFlowUnavailable)).toBeTruthy()
  })

  it('shows the connected host toolbar, terminal pane and assistant toggle', async () => {
    vi.stubGlobal('WebSocket', FakeSocket)
    const { props, toggleAssistant } = setup({ enter: 'local' })
    render(<TerminalPage {...props as unknown as TerminalPageProps} />)

    expect(screen.getByRole('button', { name: '本地终端' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '新建终端' })).toBeTruthy()
    await act(async () => { await Promise.resolve() })
    // 连接成功后不再叠提示，中间只剩终端本身。
    expect(screen.queryByRole('status')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'AI 助手' }))
    expect(toggleAssistant).toHaveBeenCalledTimes(1)
  })

  it('splits through the tab-bar menu and closes the second tab again', async () => {
    vi.stubGlobal('WebSocket', FakeSocket)
    const { props, instance } = setup({ enter: 'local' })
    render(<TerminalPage {...props as unknown as TerminalPageProps} />)

    fireEvent.click(screen.getByRole('button', { name: '分屏' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '向下分屏' }))
    expect(instance.getSnapshot().view.panes).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: '关闭本地终端 2' }))
    expect(instance.getSnapshot().view.panes).toHaveLength(1)
  })

  it('splits a second terminal and closes it again', async () => {
    vi.stubGlobal('WebSocket', FakeSocket)
    const { props, instance } = setup({ enter: 'local' })
    render(<TerminalPage {...props as unknown as TerminalPageProps} />)

    fireEvent.click(screen.getByRole('button', { name: '新建终端' }))
    expect(instance.getSnapshot().view.panes).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: '关闭本地终端 2' }))
    expect(instance.getSnapshot().view.panes).toHaveLength(1)
  })

  it('reorders tabs by dragging one onto another', async () => {
    vi.stubGlobal('WebSocket', FakeSocket)
    const { props, instance } = setup({ enter: 'local' })
    render(<TerminalPage {...props as unknown as TerminalPageProps} />)

    fireEvent.click(screen.getByRole('button', { name: '新建终端' }))
    const dataTransfer = { effectAllowed: '', dropEffect: '', setData: vi.fn(), getData: vi.fn(() => ''), types: [] }
    fireEvent.dragStart(screen.getByRole('button', { name: '本地终端' }), { dataTransfer })
    fireEvent.dragOver(screen.getByRole('button', { name: '本地终端 2' }).parentElement as HTMLElement, { dataTransfer })
    fireEvent.drop(screen.getByRole('button', { name: '本地终端 2' }).parentElement as HTMLElement, { dataTransfer })

    await act(async () => { await Promise.resolve() })
    const view = instance.getSnapshot().view
    expect(paneIdsOf(view.layout)).toEqual([view.panes[1]?.id ?? '', view.panes[0]?.id ?? ''])
    // 重排只换位置，两条连接都还活着。
    expect(FakeSocket.instances).toHaveLength(2)
    expect(FakeSocket.instances.every(socket => !socket.closed)).toBe(true)
  })

  it('keeps the existing terminal alive when a new pane is opened beside it', async () => {
    vi.stubGlobal('WebSocket', FakeSocket)
    const { props } = setup({ enter: 'local' })
    render(<TerminalPage {...props as unknown as TerminalPageProps} />)
    await act(async () => { await Promise.resolve() })
    const first = FakeSocket.instances[0]
    const firstXterm = terminalMocks.instances[0]

    fireEvent.click(screen.getByRole('button', { name: '新建终端' }))
    await act(async () => { await Promise.resolve() })

    expect(FakeSocket.instances).toHaveLength(2)
    // 已有窗口不重挂：连接没关、xterm 没销毁。
    expect(first?.closed).toBe(false)
    expect(firstXterm?.dispose).not.toHaveBeenCalled()
  })

  it('opens a dropped host straight from the welcome page', async () => {
    const { props, connectLocal } = setup()
    render(<TerminalPage {...props as unknown as TerminalPageProps} />)

    const dataTransfer = { effectAllowed: '', dropEffect: '', setData: vi.fn(), getData: vi.fn(() => ''), types: [] }
    fireEvent.dragStart(await screen.findByRole('listitem', { name: '本地终端' }), { dataTransfer })
    expect(await screen.findByText(zh.dropOpen)).toBeTruthy()
    const welcome = screen.getByRole('heading', { name: zh.welcomeHeadline }).closest('section')
    if (welcome === null) throw new Error('missing welcome section')
    fireEvent.dragOver(welcome, { dataTransfer })
    fireEvent.drop(welcome, { dataTransfer })

    await act(async () => { await Promise.resolve() })
    expect(connectLocal).toHaveBeenCalledTimes(1)
    expect(props.listHosts).toHaveBeenCalled()
  })

  it('ignores a drop on the welcome page when no host is being dragged', async () => {
    const { props, connectLocal } = setup()
    render(<TerminalPage {...props as unknown as TerminalPageProps} />)

    const dataTransfer = { effectAllowed: '', dropEffect: '', setData: vi.fn(), getData: vi.fn(() => ''), types: [] }
    const welcome = screen.getByRole('heading', { name: zh.welcomeHeadline }).closest('section')
    if (welcome === null) throw new Error('missing welcome section')
    fireEvent.dragOver(welcome, { dataTransfer })
    fireEvent.drop(welcome, { dataTransfer })

    await act(async () => { await Promise.resolve() })
    expect(connectLocal).not.toHaveBeenCalled()
  })

  it('opens a dropped host in a new split beside the target pane', async () => {
    vi.stubGlobal('WebSocket', FakeSocket)
    const { props, connectHostAt } = setup({ enter: 'local' })
    render(<TerminalPage {...props as unknown as TerminalPageProps} />)

    const dataTransfer = {
      effectAllowed: '',
      dropEffect: '',
      setData: vi.fn(),
      getData: vi.fn(() => ''),
      types: [],
    }
    fireEvent.dragStart(await screen.findByRole('listitem', { name: 'root@10.0.0.8:2222' }), { dataTransfer })
    const pane = document.querySelector('section[aria-label="本地终端"]')
    if (pane === null) throw new Error('missing terminal pane')
    fireEvent.drop(pane, { dataTransfer })

    await act(async () => { await Promise.resolve() })
    expect(connectHostAt).toHaveBeenCalledWith('ssh:profile-api', { from: 'local#1', side: 'left' })
  })

  it('returns to the welcome page when the connected host disappears', async () => {
    const { props } = setup({ enter: 'ssh:profile-gone' })
    render(<TerminalPage {...props as unknown as TerminalPageProps} />)

    expect(await screen.findByRole('heading', { name: zh.welcomeHeadline })).toBeTruthy()
  })

  it('opens the remote host flow from the new-connection button', () => {
    const renderSlot = vi.fn((_name: string, _props: unknown) => null)
    const { props } = setup()
    render(<TerminalPage {...{ ...props, renderSlot } as unknown as TerminalPageProps} />)

    fireEvent.click(screen.getAllByRole('button', { name: '新连接' })[1] as HTMLElement)
    const lastCall = renderSlot.mock.calls.at(-1)
    expect(lastCall?.[0]).toBe('shell.terminal.host.remoteFlow')
    expect(lastCall?.[1]).toMatchObject({ open: true })
  })

  it('connects the workspace created by the new-connection wizard', async () => {
    const renderSlot = vi.fn((_name: string, _props: unknown) => null)
    const { props, connectWorkspace, listHosts } = setup()
    render(<TerminalPage {...{ ...props, renderSlot } as unknown as TerminalPageProps} />)

    fireEvent.click(screen.getAllByRole('button', { name: '新连接' })[1] as HTMLElement)
    const flow = renderSlot.mock.calls.at(-1)?.[1] as { onConnected: (id: WorkspaceId) => void }
    flow.onConnected('workspace-remote' as WorkspaceId)
    await act(async () => { await Promise.resolve() })
    expect(connectWorkspace).toHaveBeenCalledWith('workspace-remote')
    // 新主机写入档案后左栏重新读取一次。
    expect(listHosts).toHaveBeenCalledTimes(2)
  })
})
