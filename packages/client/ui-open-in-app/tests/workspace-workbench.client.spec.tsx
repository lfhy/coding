// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IconBrowseOutline16 } from 'coding-client-ui-primitives'
import { bindSnapshotSelector, makeTranslate } from 'coding-client-test-runtime'
import type { SessionId } from 'coding-session/types'
import type { GitHistory } from 'coding-host-apiproxy/api'
import { createWorkbenchStore, createRetainedWorkbenchStore, type WorkbenchExternalTab } from '../src/client/store.ts'
import type { SidebarRightTabDefinition } from '../src/client/sidebar-tab-registry.ts'
import type { SidebarRightTabOwnerProps } from '../src/client/sidebar-tab-contract.ts'
import {
  formatBytes,
  sortTreeEntries,
  WorkspaceWorkbench,
  type WorkspaceWorkbenchProps,
} from '../src/client/WorkspaceWorkbench.tsx'
import { zh } from '../src/client/locales.ts'
vi.mock('../src/client/TerminalPanel.tsx', () => ({
  TerminalPanel: ({ shown, panelId, onCompleted }: {
    shown: boolean
    panelId: string
    onCompleted?: () => void
  }) => <section hidden={!shown} id={panelId} data-testid="right-terminal">
    {onCompleted !== undefined && <button type="button" onClick={onCompleted}>模拟 Shell 退出</button>}
  </section>,
}))

import type { WorkspaceFileEntry, WorkspaceEntryAction, WorkspaceEntryActionResult,
  WorkspaceEntryMutationResult, WorkspaceEntryRemovalResult,
  WorkspaceFilePayload, WorkspaceFilesPayload } from '../src/client/wire.ts'

const browserScrollIntoView = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')
beforeEach(() => {
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  if (browserScrollIntoView === undefined) Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
  else Object.defineProperty(Element.prototype, 'scrollIntoView', browserScrollIntoView)
})

const SESSION = 'workbench-session' as SessionId
const t: WorkspaceWorkbenchProps['t'] = makeTranslate(zh)

function listing(path: string, entries: readonly WorkspaceFileEntry[], truncated = false): WorkspaceFilesPayload {
  return { path, entries, truncated }
}

function tabNameFromOwner(owner: unknown): string | undefined {
  if (typeof owner !== 'object' || owner === null || !('tab' in owner)) return undefined
  const tab = owner.tab
  if (typeof tab !== 'object' || tab === null || !('name' in tab)) return undefined
  return typeof tab.name === 'string' ? tab.name : undefined
}

function entryKeyFromOptions(options: unknown): string | undefined {
  if (typeof options !== 'object' || options === null || !('entryKey' in options)) return undefined
  return typeof options.entryKey === 'string' ? options.entryKey : undefined
}

function bench(over: {
  shown?: boolean
  fullscreen?: boolean
  bottomOpen?: boolean
  listFiles?: (segments: readonly string[], signal?: AbortSignal) => Promise<WorkspaceFilesPayload>
  readFile?: (segments: readonly string[], signal?: AbortSignal) => Promise<WorkspaceFilePayload>
  readMedia?: (segments: readonly string[], signal?: AbortSignal) => Promise<Blob>
  entryAction?: (segments: readonly string[], action: WorkspaceEntryAction,
    signal?: AbortSignal) => Promise<WorkspaceEntryActionResult>
  renameEntry?: (segments: readonly string[], name: string,
    signal?: AbortSignal) => Promise<WorkspaceEntryMutationResult>
  removeEntry?: (segments: readonly string[], recursive: boolean,
    signal?: AbortSignal) => Promise<WorkspaceEntryRemovalResult>
  initialView?: 'menu' | 'files' | 'history'
  gitHistory?: (query: { count: number }, signal: AbortSignal) => Promise<GitHistory | null>
  externalDefinitions?: readonly SidebarRightTabDefinition[]
} = {}) {
  const rootInstance = createRetainedWorkbenchStore().create()
  rootInstance.actions.initSession(SESSION)
  const instance = {
    store: { getSnapshot: () => rootInstance.store.getSnapshot().sessions[SESSION]! },
    getSnapshot: () => rootInstance.store.getSnapshot().sessions[SESSION]!,
    actions: Object.fromEntries(Object.entries(rootInstance.actions)
      .map(([key, action]) => [key, (...args: never[]) => { action(SESSION as never, ...args) }])) as ReturnType<ReturnType<typeof createWorkbenchStore>['create']>['actions'],
  }
  if (over.initialView !== undefined) instance.actions.setView(over.initialView)
  const closeWorkbench = vi.fn()
  const toggleWorkbenchFullscreen = vi.fn()
  const toggleBottom = vi.fn()
  const openSidebarTab = vi.fn((_sessionId: SessionId, kind: string) => {
    const definition = over.externalDefinitions?.find(candidate => candidate.kind === kind)
    if (definition === undefined) return
    const address = `sidebar://${kind}`
    instance.actions.openExternalTab({ definitionId: definition.id, kind,
      name: definition.title(address), address, multiple: definition.multiple ?? false })
  })
  const openCreatedSidebarTab = vi.fn((_sessionId: SessionId, kind: string, address: string,
    launcherId: string, params?: WorkbenchExternalTab['params']) => {
    const definition = over.externalDefinitions?.find(candidate => candidate.kind === kind)
    if (definition === undefined) return
    instance.actions.openExternalTab({ definitionId: definition.id, kind,
      name: definition.title(address), address, ...(params === undefined ? {} : { params }),
      launcherId, multiple: definition.multiple ?? false })
  })
  const renderSlot = vi.fn((name: string, _owner?: unknown, _options?: unknown) => <div data-testid={name} />)
  const listFiles = vi.fn(over.listFiles ?? (async () => listing('/workspace', [])))
  const readFile = vi.fn(over.readFile ?? (async (): Promise<WorkspaceFilePayload> => ({
    path: '/workspace/file', version: 'v1', content: { kind: 'text', text: '' },
  })))
  const readMedia = vi.fn(over.readMedia ?? (async () => new Blob(['video-bytes'], { type: 'video/mp4' })))
  const entryAction = vi.fn(over.entryAction ?? (async (): Promise<WorkspaceEntryActionResult> => ({ ok: true })))
  const renameEntry = vi.fn(over.renameEntry ?? (async (
    segments: readonly string[], name: string,
  ): Promise<WorkspaceEntryMutationResult> => ({
    ok: true, value: { segments: [...segments.slice(0, -1), name], name, type: 'file' },
  })))
  const removeEntry = vi.fn(over.removeEntry ?? (async (): Promise<WorkspaceEntryRemovalResult> => ({
    ok: true, value: { type: 'file' },
  })))
  const gitHistory = vi.fn(over.gitHistory ?? (async () => null))
  const props = {
    sessionId: SESSION,
    shown: over.shown ?? true,
    fullscreen: over.fullscreen ?? false,
    bottomOpen: over.bottomOpen ?? false,
    closeWorkbench,
    toggleWorkbenchFullscreen,
    toggleBottom,
    closeSidebarTab: (_sessionId: SessionId, tabId: string) => { instance.actions.closeExternalTab(tabId) },
    measureSidebar: vi.fn(), refreshSidebarTab: vi.fn(),
    openSidebarTab,
    openCreatedSidebarTab,
    useStore: bindSnapshotSelector(rootInstance.store),
    useGuideActions: (select: (available: boolean) => boolean) => select(false),
    renderSlotChain: (_key: string, _owner: object, opts: { fallback: React.ReactNode }) => opts.fallback,
    useSidebarRightTabs: (selector: (definitions: readonly SidebarRightTabDefinition[]) => unknown) =>
      selector(over.externalDefinitions ?? []),
    actions: rootInstance.actions,
    useSessions: (selector: (state: { ids: readonly SessionId[]; current: SessionId }) => unknown) =>
      selector({ ids: [SESSION], current: SESSION }),
    renderSlot: (key: string, owner: object, opts?: { fallback: React.ReactNode }) =>
      key === 'sidebar.right.tab.guide.entry' ? opts?.fallback : renderSlot(key, owner, opts),
    listFiles: (_sessionId: SessionId, segments: readonly string[], signal?: AbortSignal) => listFiles(segments, signal),
    readFile: (_sessionId: SessionId, segments: readonly string[], signal?: AbortSignal) => readFile(segments, signal),
    readMedia: (_sessionId: SessionId, segments: readonly string[], signal?: AbortSignal) => readMedia(segments, signal),
    entryAction: (_sessionId: SessionId, segments: readonly string[], action: WorkspaceEntryAction,
      signal?: AbortSignal) => entryAction(segments, action, signal),
    renameEntry: (_sessionId: SessionId, segments: readonly string[], name: string, signal?: AbortSignal) =>
      renameEntry(segments, name, signal),
    removeEntry: (_sessionId: SessionId, segments: readonly string[], recursive: boolean, signal?: AbortSignal) =>
      removeEntry(segments, recursive, signal),
    gitHistory: (_sessionId: SessionId, query: { count: number }, signal: AbortSignal) => gitHistory(query, signal),
    terminalUrl: (id: SessionId) => `ws://test/terminal?sessionId=${id}`,
    t,
  } as unknown as WorkspaceWorkbenchProps
  return { instance, rootInstance, props, closeWorkbench, openSidebarTab, openCreatedSidebarTab, renderSlot,
    toggleWorkbenchFullscreen, toggleBottom, listFiles, readFile, readMedia, entryAction, renameEntry,
    removeEntry, gitHistory }
}

describe('workspace workbench helpers', () => {
  it('sorts directories first and formats every size band', () => {
    const entries: WorkspaceFileEntry[] = [
      { name: 'z.ts', type: 'file', segments: ['z.ts'] },
      { name: 'beta', type: 'directory', segments: ['beta'] },
      { name: 'alpha', type: 'directory', segments: ['alpha'] },
      { name: 'a.ts', type: 'file', segments: ['a.ts'] },
    ]
    expect(sortTreeEntries(entries).map(entry => entry.name)).toEqual(['alpha', 'beta', 'a.ts', 'z.ts'])
    expect([
      formatBytes(undefined), formatBytes(42), formatBytes(2 * 1024), formatBytes(20 * 1024),
      formatBytes(2 * 1024 * 1024), formatBytes(20 * 1024 * 1024),
      formatBytes(2 * 1024 * 1024 * 1024),
    ]).toEqual(['', '42 B', '2.0 KiB', '20 KiB', '2.0 MiB', '20 MiB', '2.0 GiB'])
  })
})

describe('WorkspaceWorkbench shell', () => {
  it('lists third-party guide entries in the add menu and opens their subtab', () => {
    const b = bench({ externalDefinitions: [{ id: 'plugin:notes', kind: 'notes',
      title: () => 'Notes', guide: [{ id: 'new', order: 30,
        title: () => 'Open notes', description: () => 'A private note' }] }] })
    b.renderSlot.mockImplementation((name, owner?: unknown) => name === 'sidebar.right.pane.tab.title'
      ? <span>{tabNameFromOwner(owner)}</span> : <div data-testid={name} />)
    render(<WorkspaceWorkbench {...b.props} />)
    expect(screen.getByRole('button', { name: /Open notes/ }).textContent).toContain('A private note')
    fireEvent.click(screen.getByRole('button', { name: /Open notes/ }))
    expect(b.openSidebarTab).toHaveBeenCalledExactlyOnceWith(SESSION, 'notes')
    expect(screen.getByRole('tab', { name: 'Notes' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('tabpanel', { name: 'Notes' })).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: zh['tabs.add'] }))
    expect(screen.getByRole('tab', { name: 'Notes' }).tabIndex).toBe(-1)
    expect(screen.getByRole('tab', { name: zh['tabs.new'] }).tabIndex).toBe(0)
  })

  it('isolates throwing third-party guide labels without breaking built-in menu actions', () => {
    const b = bench({ externalDefinitions: [
      { id: 'plugin:bad-title', kind: 'bad-title', title: () => 'Bad title',
        guide: [{ id: 'open', order: 10, title: () => { throw new Error('title failed') } }] },
      { id: 'plugin:bad-description', kind: 'bad-description', title: () => 'Bad description',
        guide: [{ id: 'open', order: 20, title: () => 'Hidden entry',
          description: () => { throw new Error('description failed') } }] },
      { id: 'plugin:healthy', kind: 'healthy', title: () => 'Healthy',
        guide: [{ id: 'open', order: 30, title: () => 'Healthy entry' }] },
    ] })
    b.renderSlot.mockImplementation((name, owner?: unknown) => name === 'sidebar.right.pane.tab.title'
      ? <span>{tabNameFromOwner(owner)}</span> : <div data-testid={name} />)
    render(<WorkspaceWorkbench {...b.props} />)
    expect(screen.queryByRole('button', { name: 'Hidden entry' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Healthy entry' })).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: zh['workbench.menu.files'] }))
    expect(screen.getByRole('tab', { name: zh['files.tab'] })).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: zh['tabs.add'] }))
    fireEvent.click(screen.getByRole('button', { name: 'Healthy entry' }))
    expect(b.openSidebarTab).toHaveBeenCalledExactlyOnceWith(SESSION, 'healthy')
    expect(screen.getByRole('tab', { name: 'Healthy' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByRole('tab', { name: zh['tabs.new'] })).toBeNull()
    expect(screen.getByRole('tab', { name: zh['files.tab'] })).toBeDefined()
  })

  it('disables guide entries rejected by the provider and contains a late opening error', () => {
    const b = bench({ externalDefinitions: [
      { id: 'plugin:blocked', kind: 'blocked', title: () => 'Blocked', canOpen: () => false,
        guide: [{ id: 'open', order: 10, title: () => 'Blocked page' }] },
      { id: 'plugin:late', kind: 'late', title: () => 'Late',
        guide: [{ id: 'open', order: 20, title: () => 'Late page' }] },
    ] })
    b.openSidebarTab.mockImplementationOnce(() => { throw new Error('provider unavailable') })
    render(<WorkspaceWorkbench {...b.props} />)
    const blocked = screen.getByRole('button', { name: 'Blocked page' }) as HTMLButtonElement
    expect(blocked.disabled).toBe(true)
    fireEvent.click(blocked)
    expect(b.openSidebarTab).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Late page' }))
    expect(screen.getByRole('alert').textContent).toBe(zh['workbench.menu.unavailable'])
    expect(b.instance.getSnapshot().view).toBe('menu')
  })

  it('dispatches an existing tab through the in-force replacement, then restores the builtin', () => {
    const builtin: SidebarRightTabDefinition = { id: 'builtin:notes', kind: 'notes',
      title: () => 'Notes', keepMounted: true }
    const extension: SidebarRightTabDefinition = { id: 'extension:notes', kind: 'notes',
      title: () => 'Extension Notes', keepMounted: true }
    const b = bench({ externalDefinitions: [builtin] })
    b.renderSlot.mockImplementation((name, owner?: unknown, options?: unknown) => {
      if (name === 'sidebar.right.pane.tab.title') return <span>{tabNameFromOwner(owner)}</span>
      if (name === 'sidebar.right.pane.tab') return <div data-testid="provider-body">{entryKeyFromOptions(options)}</div>
      return <div data-testid={name} />
    })
    act(() => { b.instance.actions.openExternalTab({ definitionId: builtin.id, kind: builtin.kind,
      name: 'Notes', address: 'sidebar://notes' }) })
    const mounted = render(<WorkspaceWorkbench {...b.props} />)
    expect(screen.getByTestId('provider-body').textContent).toBe(builtin.id)
    const externalHook = ((selector: (definitions: readonly SidebarRightTabDefinition[]) => unknown) =>
      selector([extension])) as WorkspaceWorkbenchProps['useSidebarRightTabs']
    mounted.rerender(<WorkspaceWorkbench {...b.props} useSidebarRightTabs={externalHook} />)
    expect(screen.getByTestId('provider-body').textContent).toBe(extension.id)
    expect(b.instance.getSnapshot().tabs.find(tab => tab.type === 'external')?.definitionId).toBe(builtin.id)
    mounted.rerender(<WorkspaceWorkbench {...b.props} />)
    expect(screen.getByTestId('provider-body').textContent).toBe(builtin.id)
  })

  it('dispatches a registered child tab body and title, retaining only opted-in inactive bodies', () => {
    const mounts = vi.fn()
    const unmounts = vi.fn()
    function ExternalBody({ name }: { name: string }) {
      useEffect(() => {
        mounts(name)
        return () => { unmounts(name) }
      }, [name])
      return <div data-testid={`external-${name}`}>{name} content</div>
    }
    const definitions: readonly SidebarRightTabDefinition[] = [
      { id: 'plugin:retained', kind: 'retained', keepMounted: true, title: () => 'Retained' },
      { id: 'plugin:ephemeral', kind: 'ephemeral', title: () => 'Ephemeral' },
    ]
    const b = bench({ externalDefinitions: definitions })
    b.renderSlot.mockImplementation((name, owner?: unknown, options?: unknown) => {
      if (name === 'sidebar.right.pane.tab.title') return <span>{tabNameFromOwner(owner)}</span>
      if (name === 'sidebar.right.pane.tab') return <ExternalBody name={tabNameFromOwner(owner) ?? ''} />
      return <div data-testid={name} data-entry-key={entryKeyFromOptions(options)} />
    })
    act(() => {
      b.instance.actions.openExternalTab({ definitionId: 'plugin:retained', kind: 'retained',
        name: 'Retained', address: 'sidebar://retained' })
    })
    const mounted = render(<WorkspaceWorkbench {...b.props} />)
    const retained = screen.getByRole('tab', { name: 'Retained' })
    const retainedPanel = mounted.container.querySelector(`[id="${retained.getAttribute('aria-controls')}"]`) as HTMLElement
    expect(retainedPanel.getAttribute('aria-labelledby')).toBe(retained.id)
    expect(retainedPanel.hidden).toBe(false)
    expect(screen.getByTestId('external-Retained')).toBeDefined()
    const bodyCall = b.renderSlot.mock.calls.findLast(([name]) => name === 'sidebar.right.pane.tab')
    const bodyOwner = bodyCall?.[1] as SidebarRightTabOwnerProps | undefined
    expect(bodyOwner?.tab).toMatchObject({ kind: 'retained', address: 'sidebar://retained' })
    expect(bodyOwner).toMatchObject({ shown: true, tabDomId: retained.id, panelDomId: retainedPanel.id })
    expect(typeof bodyOwner?.selectTab).toBe('function')
    expect(typeof bodyOwner?.closeTab).toBe('function')
    expect(bodyCall?.[2]).toMatchObject({ entryKey: 'plugin:retained', hookContext: bodyOwner })
    act(() => {
      b.instance.actions.openExternalTab({ definitionId: 'plugin:ephemeral', kind: 'ephemeral',
        name: 'Ephemeral', address: 'sidebar://ephemeral' })
    })
    expect(retainedPanel.hidden).toBe(true)
    expect(retainedPanel.hasAttribute('inert')).toBe(true)
    expect(screen.getByTestId('external-Retained')).toBeDefined()
    expect(screen.getByTestId('external-Ephemeral')).toBeDefined()
    const ephemeral = screen.getByRole('tab', { name: 'Ephemeral' })
    expect(ephemeral.getAttribute('aria-selected')).toBe('true')
    fireEvent.click(retained)
    expect(screen.queryByTestId('external-Ephemeral')).toBeNull()
    expect(unmounts).toHaveBeenCalledWith('Ephemeral')
    expect(mounts).toHaveBeenCalledWith('Retained')
    fireEvent.click(screen.getByRole('button', { name: zh['tabs.close'].replace('{name}', 'Retained') }))
    expect(screen.queryByTestId('external-Retained')).toBeNull()
    expect(unmounts).toHaveBeenCalledWith('Retained')
    expect(screen.getByRole('tab', { name: 'Ephemeral' }).getAttribute('aria-selected')).toBe('true')
  })

  it('功能菜单的终端与其他入口采用同尺寸的引导图标', () => {
    const b = bench()
    render(<WorkspaceWorkbench {...b.props} />)
    const menu = screen.getByRole('navigation', { name: zh['workbench.menu.label'] })
    const icons = within(menu).getAllByRole('button', { hidden: true })
      .map(button => button.querySelector('svg'))
    expect(icons).toHaveLength(3)
    for (const icon of icons) {
      expect(icon?.getAttribute('width')).toBe('26')
      expect(icon?.getAttribute('height')).toBe('26')
    }
    const terminal = within(menu).getByRole('button', { name: zh['workbench.menu.terminal'] })
    expect(terminal.querySelectorAll('svg path[stroke]')).toHaveLength(2)
    expect(terminal.querySelector('.semi-icon')).toBeNull()
  })

  it('waits for the workbench to be shown before reading the workspace root', async () => {
    const b = bench({ shown: false, initialView: 'files' })
    const mounted = render(<WorkspaceWorkbench {...b.props} />)
    expect(b.listFiles).not.toHaveBeenCalled()
    mounted.rerender(<WorkspaceWorkbench {...b.props} shown />)
    await waitFor(() => {
      expect(b.listFiles).toHaveBeenCalledExactlyOnceWith([], expect.any(AbortSignal))
    })
  })

  it('keeps the terminal panel control in the top bar when fullscreen hides the conversation header', () => {
    const b = bench({ fullscreen: true, bottomOpen: true, initialView: 'files' })
    const mounted = render(<WorkspaceWorkbench {...b.props} />)
    const fullscreen = screen.getByRole('button', { name: zh['workbench.fullscreen.exit'] })
    expect(fullscreen.getAttribute('aria-pressed')).toBe('true')
    const bottom = screen.getByRole('button', { name: zh['workbench.bottom.hide'] })
    expect(bottom.getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByRole('button', { name: /文件侧栏/ })).toBeNull()
    fireEvent.click(bottom)
    expect(b.toggleBottom).toHaveBeenCalledOnce()
    mounted.rerender(<WorkspaceWorkbench {...b.props} bottomOpen={false} />)
    const showBottom = screen.getByRole('button', { name: zh['workbench.bottom.show'] })
    expect(showBottom.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(showBottom)
    expect(b.toggleBottom).toHaveBeenCalledTimes(2)
    fireEvent.click(fullscreen)
    fireEvent.click(screen.getByRole('button', { name: zh['workbench.close'] }))
    expect(b.toggleWorkbenchFullscreen).toHaveBeenCalledOnce()
    expect(b.closeWorkbench).toHaveBeenCalledOnce()
    const topbar = screen.getByRole('region', { name: zh['workbench.label'] })
      .querySelector('header') as HTMLElement
    expect(topbar.hasAttribute('data-window-drag-region')).toBe(true)
    expect(within(topbar).getAllByRole('button')
      .filter(button => !button.classList.contains('tabSelect') && !button.classList.contains('tabClose')))
      .toHaveLength(6)
    expect(within(topbar).getByRole('button', { name: zh['dock.split'] })).toBeDefined()
  })

  it('opens Agent Browser through the external guide and retains file tabs on selection', () => {
    const b = bench({ externalDefinitions: [{ id: 'ego-browser', kind: 'ego-browser:watch',
      title: () => 'Agent 浏览器', guide: [{ id: 'watch', order: 10, title: () => 'Agent 浏览器', icon: IconBrowseOutline16 }] }] })
    b.renderSlot.mockImplementation((name, owner?: unknown) => name === 'sidebar.right.pane.tab.title'
      ? <span>{tabNameFromOwner(owner)}</span> : <div data-testid={name} />)
    b.instance.actions.openFile({ name: 'kept.txt', segments: ['kept.txt'] })
    render(<WorkspaceWorkbench {...b.props} />)
    fireEvent.click(screen.getByRole('button', { name: zh['workbench.menu.back'] }))
    expect(screen.queryByRole('button', { name: '浏览器' })).toBeNull()
    const guide = screen.getByRole('button', { name: 'Agent 浏览器' })
    expect(guide.querySelector('svg path')).not.toBeNull()
    fireEvent.click(guide)
    expect(b.openSidebarTab).toHaveBeenCalledExactlyOnceWith(SESSION, 'ego-browser:watch')
    expect(b.instance.getSnapshot()).toMatchObject({ view: 'external', tabs: [{ type: 'file' }, { type: 'external' }] })
    expect(screen.getByRole('tabpanel', { name: 'Agent 浏览器' }).contains(
      screen.getByTestId('sidebar.right.pane.tab'))).toBe(true)
    fireEvent.click(screen.getByRole('tab', { name: 'kept.txt' }))
    expect(b.instance.getSnapshot()).toMatchObject({ view: 'files', tabs: [{ type: 'file' }, { type: 'external' }] })
  })

  it.each([{ targetId: 'new-target' }, undefined])('共享新增入口选择浏览器时新建目标，普通菜单选择仍只打开现有视图（params=%j）', async (params) => {
    const create = vi.fn(async () => ({ address: 'sidebar://ego-browser%3Awatch/new-target',
      ...(params === undefined ? {} : { params }) }))
    const b = bench({ externalDefinitions: [{ id: 'ego-browser', kind: 'ego-browser:watch', multiple: true,
      title: () => 'Agent 浏览器', guide: [{ id: 'watch', order: 10, title: () => 'Agent 浏览器', create }] }] })
    render(<WorkspaceWorkbench {...b.props} />)
    fireEvent.click(screen.getByRole('button', { name: 'Agent 浏览器' }))
    expect(create).not.toHaveBeenCalled()
    expect(b.openSidebarTab).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: '添加工作台标签' }))
    const launcher = b.instance.getSnapshot().activeId ?? ''
    expect(create).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Agent 浏览器' }))
    await waitFor(() => { expect(b.openCreatedSidebarTab).toHaveBeenCalledWith(SESSION,
      'ego-browser:watch', 'sidebar://ego-browser%3Awatch/new-target', launcher, params) })
    expect(b.instance.getSnapshot().activeId).not.toBe(launcher)
    expect(b.instance.getSnapshot().tabs.some(tab => tab.id === launcher)).toBe(false)
    const tab = b.instance.getSnapshot().tabs.find(tab => tab.id === b.instance.getSnapshot().activeId)
    expect(tab).toMatchObject({ type: 'external', address: 'sidebar://ego-browser%3Awatch/new-target' })
    if (params === undefined) expect(tab).not.toHaveProperty('params')
    else expect(tab).toHaveProperty('params', params)
  })

  it('navigates workbench tabs by arrow, Home and End without changing the feature menu on other keys', () => {
    const b = bench()
    render(<WorkspaceWorkbench {...b.props} />)
    const tabs = screen.getByRole('tablist', { name: zh['tabs.label'] })
    fireEvent.keyDown(tabs, { key: 'ArrowLeft' })
    expect(b.instance.getSnapshot().view).toBe('menu')
    fireEvent.click(screen.getByRole('button', { name: zh['workbench.menu.files'] }))
    act(() => { b.instance.actions.openFile({ name: 'note.txt', segments: ['note.txt'] }) })
    const manager = screen.getByRole('tab', { name: zh['files.tab'] })
    const preview = screen.getByRole('tab', { name: 'note.txt' })
    fireEvent.keyDown(preview, { key: 'ArrowLeft' })
    expect(manager.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(manager)
    fireEvent.keyDown(manager, { key: 'ArrowRight' })
    expect(preview.getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(preview, { key: 'Home' })
    expect(manager.getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(manager, { key: 'End' })
    expect(preview.getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(preview, { key: 'Escape' })
    expect(preview.getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(screen.getByRole('button', { name: zh['tabs.add'] }), { key: 'ArrowLeft' })
    expect(preview.getAttribute('aria-selected')).toBe('true')
  })

  it('并排模式不显示遗留文件侧栏开关，也不重复终端底栏开关', () => {
    const b = bench({ fullscreen: false, bottomOpen: true, initialView: 'files' })
    render(<WorkspaceWorkbench {...b.props} />)
    const topbar = screen.getByRole('region', { name: zh['workbench.label'] })
      .querySelector('header') as HTMLElement
    expect(within(topbar).queryByRole('button', { name: /文件侧栏/ })).toBeNull()
    expect(within(topbar).queryByRole('button', { name: zh['workbench.bottom.hide'] })).toBeNull()
    expect(screen.getByRole('complementary', { name: zh['files.label'] }).parentElement?.hidden).toBe(false)
    expect(b.toggleBottom).not.toHaveBeenCalled()
  })

  it('打开变更记录的单实例子标签并在文件、历史之间切换', async () => {
    const commits = [{ id: 'a'.repeat(40), parents: [], subject: '实现工作台', author: 'Alice',
      authoredAt: '2026-01-01T00:00:00Z', refs: ['main'] }]
    const b = bench({ gitHistory: async () => ({ commits, current: 'main', branches: ['main'], truncated: false }) })
    render(<WorkspaceWorkbench {...b.props} />)
    fireEvent.click(screen.getByRole('button', { name: zh['workbench.menu.review'] }))
    const historyTab = screen.getByRole('tab', { name: zh['workbench.menu.review'] })
    expect(historyTab.getAttribute('aria-selected')).toBe('true')
    await screen.findByRole('button', { name: '实现工作台' })
    expect(b.gitHistory).toHaveBeenCalledExactlyOnceWith({ count: 60 }, expect.any(AbortSignal))
    expect(historyTab.getAttribute('aria-controls')).toBe(screen.getByRole('tabpanel', {
      name: zh['workbench.menu.review'],
    }).id)
    fireEvent.click(screen.getByRole('button', { name: zh['tabs.add'] }))
    fireEvent.click(screen.getByRole('button', { name: zh['workbench.menu.files'] }))
    expect(screen.getByRole('tab', { name: zh['files.tab'] }).getAttribute('aria-selected')).toBe('true')
    fireEvent.click(historyTab)
    expect(historyTab.getAttribute('aria-selected')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: zh['workbench.menu.back'] }))
    fireEvent.click(screen.getByRole('button', { name: zh['workbench.menu.review'] }))
    expect(b.instance.getSnapshot().tabs.filter(tab => tab.type === 'history')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: zh['tabs.close'].replace('{name}', zh['workbench.menu.review']) }))
    expect(screen.queryByRole('tab', { name: zh['workbench.menu.review'] })).toBeNull()
    expect(screen.getByRole('tab', { name: zh['files.tab'] }).getAttribute('aria-selected')).toBe('true')
  })

  it('starts on a labeled new-tab page and only enters wired features', async () => {
    const b = bench()
    render(<WorkspaceWorkbench {...b.props} />)
    const menu = screen.getByRole('navigation', { name: zh['workbench.menu.label'] })
    const topbar = screen.getByRole('region', { name: zh['workbench.label'] })
      .querySelector('header') as HTMLElement
    expect(within(topbar).getAllByRole('button')).toHaveLength(5)
    expect(within(topbar).queryByRole('button', { name: /文件侧栏/ })).toBeNull()
    expect(within(topbar).getByRole('button', { name: zh['tabs.add'] })).toBeDefined()
    expect(within(topbar).queryByRole('button', { name: zh['workbench.menu.back'] })).toBeNull()
    const named = screen.getByRole('tab', { name: zh['tabs.new'] })
    expect(named.getAttribute('aria-selected')).toBe('true')
    expect(document.getElementById(named.getAttribute('aria-controls')!)?.contains(menu)).toBe(true)
    expect(b.instance.store.getSnapshot()).toMatchObject({ view: 'menu',
      tabs: [{ type: 'launcher', fresh: false }] })
    expect(b.listFiles).not.toHaveBeenCalled()
    const items = within(menu).getAllByRole('button')
    expect(items.map(item => item.textContent)).toEqual([
      '变更记录', '终端', '文件',
    ])
    expect(items[0]?.hasAttribute('disabled')).toBe(false)
    expect(items[2]?.hasAttribute('disabled')).toBe(false)
    fireEvent.click(items[0] as HTMLButtonElement)
    expect(b.instance.store.getSnapshot().view).toBe('history')
    expect(screen.getByRole('tab', { name: zh['workbench.menu.review'] }).getAttribute('aria-selected')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: zh['workbench.menu.back'] }))
    fireEvent.click(items[1] as HTMLButtonElement)
    expect(b.toggleBottom).not.toHaveBeenCalled()
    expect(b.instance.store.getSnapshot().view).toBe('terminal')
    expect(screen.getByRole('tab', { name: 'coding 1' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByTestId('right-terminal').hasAttribute('hidden')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: zh['workbench.menu.back'] }))
    fireEvent.click(items[2] as HTMLButtonElement)
    expect(b.instance.store.getSnapshot().view).toBe('files')
    expect(screen.getByRole('tab', { name: zh['files.tab'] }).getAttribute('aria-selected')).toBe('true')
    await waitFor(() => { expect(b.listFiles).toHaveBeenCalledOnce() })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: zh['workbench.menu.back'] }))
    expect(b.renderSlot).not.toHaveBeenCalledWith('workbench.browser', expect.anything())
  })

  it('uses one shared add action to create a launcher tab without discarding existing tabs', () => {
    const b = bench()
    b.instance.actions.openFile({ name: 'note.txt', segments: ['note.txt'] })
    render(<WorkspaceWorkbench {...b.props} />)
    const add = screen.getByRole('button', { name: zh['tabs.add'] })
    expect(screen.getAllByRole('button', { name: zh['tabs.add'] })).toHaveLength(1)
    fireEvent.click(add)
    expect(b.instance.getSnapshot()).toMatchObject({ view: 'menu', activeId: 'launcher:1' })
    const launcher = screen.getByRole('tab', { name: zh['tabs.new'] })
    expect(launcher.getAttribute('aria-selected')).toBe('true')
    const launcherPanel = document.getElementById(launcher.getAttribute('aria-controls')!)
    expect(launcherPanel?.getAttribute('aria-labelledby')).toBe(launcher.id)
    expect(launcherPanel?.contains(screen.getByRole('navigation', { name: zh['workbench.menu.label'] }))).toBe(true)
    expect(screen.getByRole('tab', { name: 'note.txt' }).tabIndex).toBe(-1)
    expect(launcher.tabIndex).toBe(0)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: zh['workbench.menu.terminal'] }))
    expect(screen.getByRole('tab', { name: 'note.txt' })).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: zh['workbench.menu.terminal'] }))
    expect(screen.queryByRole('tab', { name: zh['tabs.new'] })).toBeNull()
    expect(b.instance.getSnapshot().tabs.map(tab => tab.type)).toEqual(['file', 'terminal'])
    fireEvent.click(add)
    fireEvent.click(screen.getByRole('button', { name: zh['workbench.menu.files'] }))
    expect(b.instance.getSnapshot()).toMatchObject({ view: 'files', activeId: 'file-manager' })
    expect(screen.getByRole('tab', { name: zh['files.tab'] }).getAttribute('aria-selected')).toBe('true')
    fireEvent.click(add)
    fireEvent.click(screen.getByRole('button', { name: zh['workbench.menu.files'] }))
    expect(b.instance.getSnapshot().tabs.filter(tab => tab.type === 'file-manager')).toHaveLength(1)
    expect(b.instance.getSnapshot().tabs).toHaveLength(3)
    fireEvent.click(screen.getByRole('button', { name: zh['tabs.close'].replace('{name}', zh['files.tab']) }))
    expect(screen.queryByRole('tab', { name: zh['files.tab'] })).toBeNull()
    expect(screen.getByRole('tab', { name: 'note.txt' })).toBeDefined()
  })

  it('keeps multiple launcher tabs independent and keyboard-selectable, then closes locally', () => {
    const b = bench()
    render(<WorkspaceWorkbench {...b.props} />)
    // 打开边栏补的空闲入口先占一个标签，共享 + 每次再新增一个。
    expect(b.instance.getSnapshot().tabs.map(tab => tab.id)).toEqual(['launcher:1'])
    const add = screen.getByRole('button', { name: zh['tabs.add'] })
    fireEvent.click(add)
    fireEvent.click(add)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: zh['workbench.menu.terminal'] }))
    const launchers = screen.getAllByRole('tab', { name: zh['tabs.new'] })
    expect(launchers).toHaveLength(3)
    expect(launchers.map(tab => tab.getAttribute('aria-selected'))).toEqual(['false', 'false', 'true'])
    expect(document.getElementById(launchers[0]!.getAttribute('aria-controls')!)?.hasAttribute('hidden')).toBe(true)
    fireEvent.keyDown(launchers[2]!, { key: 'Home' })
    expect(launchers[0]?.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(launchers[0])
    expect(document.getElementById(launchers[0]!.getAttribute('aria-controls')!)?.hasAttribute('hidden')).toBe(false)
    expect(b.instance.getSnapshot().tabs.map(tab => tab.id)).toEqual(['launcher:1', 'launcher:2', 'launcher:3'])
    fireEvent.click(screen.getAllByRole('button', { name: zh['tabs.close'].replace('{name}', zh['tabs.new']) })[0]!)
    expect(b.instance.getSnapshot()).toMatchObject({ view: 'menu', activeId: 'launcher:2' })
    fireEvent.click(screen.getAllByRole('button', { name: zh['tabs.close'].replace('{name}', zh['tabs.new']) })[0]!)
    expect(b.instance.getSnapshot()).toMatchObject({ view: 'menu', activeId: 'launcher:3' })
    fireEvent.click(screen.getByRole('button', { name: zh['tabs.close'].replace('{name}', zh['tabs.new']) }))
    expect(b.instance.getSnapshot()).toMatchObject({ view: 'menu', activeId: null, tabs: [] })
    expect(b.closeWorkbench).toHaveBeenCalledOnce()
    expect(b.renderSlot).not.toHaveBeenCalled()
  })

  it('打开右侧边栏时如果没有标签页就弹出新标签页，关闭最后一个标签后收起', () => {
    const b = bench({ shown: false })
    const mounted = render(<WorkspaceWorkbench {...b.props} shown={false} />)
    expect(b.instance.getSnapshot()).toMatchObject({ view: 'menu', tabs: [] })
    mounted.rerender(<WorkspaceWorkbench {...b.props} shown />)
    const launcher = screen.getByRole('tab', { name: zh['tabs.new'] })
    expect(launcher.getAttribute('aria-selected')).toBe('true')
    expect(b.instance.getSnapshot().tabs).toMatchObject([{ type: 'launcher', fresh: false }])
    expect(screen.getByRole('navigation', { name: zh['workbench.menu.label'] })).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: zh['tabs.close'].replace('{name}', zh['tabs.new']) }))
    expect(b.closeWorkbench).toHaveBeenCalledOnce()
    expect(b.instance.getSnapshot()).toMatchObject({ view: 'menu', activeId: null, tabs: [] })
    // 收起后不会立刻补回新标签页，重新显示才再弹一个。
    mounted.rerender(<WorkspaceWorkbench {...b.props} shown={false} />)
    expect(b.instance.getSnapshot().tabs).toEqual([])
    mounted.rerender(<WorkspaceWorkbench {...b.props} shown />)
    expect(b.instance.getSnapshot().tabs).toMatchObject([{ type: 'launcher', id: 'launcher:2' }])
    expect(screen.getByRole('tab', { name: zh['tabs.new'] }).getAttribute('aria-selected')).toBe('true')
  })

  it('返回功能菜单落到新标签页，重复返回只切回同一个标签', () => {
    const b = bench()
    b.instance.actions.openFile({ name: 'note.txt', segments: ['note.txt'] })
    render(<WorkspaceWorkbench {...b.props} />)
    fireEvent.click(screen.getByRole('button', { name: zh['workbench.menu.back'] }))
    expect(b.instance.getSnapshot().tabs.map(tab => tab.type)).toEqual(['file', 'launcher'])
    expect(screen.getByRole('tab', { name: zh['tabs.new'] }).getAttribute('aria-selected')).toBe('true')
    fireEvent.click(screen.getByRole('tab', { name: 'note.txt' }))
    expect(b.instance.getSnapshot().view).toBe('files')
    fireEvent.click(screen.getByRole('button', { name: zh['workbench.menu.back'] }))
    expect(b.instance.getSnapshot().tabs.map(tab => tab.type)).toEqual(['file', 'launcher'])
    expect(screen.getByRole('tab', { name: zh['tabs.new'] }).getAttribute('aria-selected')).toBe('true')
    expect(b.closeWorkbench).not.toHaveBeenCalled()
  })

  it('空闲新标签页只查看现有入口，共享 + 的新标签页才允许替用户新建', async () => {
    const create = vi.fn(async () => ({ address: 'sidebar://ego-browser%3Awatch/new-target' }))
    const b = bench({ externalDefinitions: [{ id: 'ego-browser', kind: 'ego-browser:watch', multiple: true,
      title: () => 'Agent 浏览器', guide: [{ id: 'watch', order: 10, title: () => 'Agent 浏览器', create }] }] })
    render(<WorkspaceWorkbench {...b.props} />)
    fireEvent.click(screen.getByRole('button', { name: 'Agent 浏览器' }))
    expect(create).not.toHaveBeenCalled()
    expect(b.openSidebarTab).toHaveBeenCalledExactlyOnceWith(SESSION, 'ego-browser:watch')
    fireEvent.click(screen.getByRole('button', { name: zh['tabs.add'] }))
    const launcher = b.instance.getSnapshot().activeId ?? ''
    fireEvent.click(screen.getByRole('button', { name: 'Agent 浏览器' }))
    await waitFor(() => { expect(create).toHaveBeenCalledOnce() })
    expect(b.openCreatedSidebarTab).toHaveBeenCalledWith(SESSION,
      'ego-browser:watch', 'sidebar://ego-browser%3Awatch/new-target', launcher, undefined)
  })

  it('scrolls the selected launcher into view without stealing focus from its menu', () => {
    const previous = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')
    const scrolled: Array<{ target: Element; options: ScrollIntoViewOptions }> = []
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true,
      value: function (this: Element, options: ScrollIntoViewOptions) { scrolled.push({ target: this, options }) } })
    try {
      const b = bench()
      b.instance.actions.openTerminal()
      b.instance.actions.openFileManager()
      render(<WorkspaceWorkbench {...b.props} />)
      fireEvent.click(screen.getByRole('button', { name: zh['tabs.add'] }))
      const launcher = screen.getByRole('tab', { name: zh['tabs.new'] })
      const item = launcher.parentElement
      expect(item?.contains(screen.getByRole('button', { name: zh['tabs.close'].replace('{name}', zh['tabs.new']) }))).toBe(true)
      expect(scrolled.at(-1)).toEqual({ target: item,
        options: { block: 'nearest', inline: 'nearest', behavior: 'instant' } })
      expect(document.activeElement).toBe(screen.getByRole('button', { name: zh['workbench.menu.terminal'] }))
    } finally {
      if (previous === undefined) Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
      else Object.defineProperty(Element.prototype, 'scrollIntoView', previous)
    }
  })

  it('preserves the file manager while hidden and focuses the adjacent preview after closing it', () => {
    const b = bench()
    const mounted = render(<WorkspaceWorkbench {...b.props} />)
    fireEvent.click(screen.getByRole('button', { name: zh['workbench.menu.files'] }))
    const manager = screen.getByRole('tab', { name: zh['files.tab'] })
    expect(manager.getAttribute('aria-selected')).toBe('true')
    act(() => { b.instance.actions.openFile({ name: 'note.txt', segments: ['note.txt'] }) })
    fireEvent.click(manager)
    expect(manager.getAttribute('aria-selected')).toBe('true')
    mounted.rerender(<WorkspaceWorkbench {...b.props} shown={false} />)
    mounted.rerender(<WorkspaceWorkbench {...b.props} />)
    expect(screen.getByRole('tab', { name: zh['files.tab'] })).toBe(manager)
    fireEvent.click(screen.getByRole('button', { name: zh['tabs.close'].replace('{name}', zh['files.tab']) }))
    const preview = screen.getByRole('tab', { name: 'note.txt' })
    expect(preview.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(preview)
  })

  it('closes the right sidebar when the last tab goes away, keeping it for earlier tabs', () => {
    const b = bench()
    b.instance.actions.openFileManager()
    b.instance.actions.openFile({ name: 'note.txt', segments: ['note.txt'] })
    render(<WorkspaceWorkbench {...b.props} />)
    fireEvent.click(screen.getByRole('button', { name: zh['tabs.close'].replace('{name}', 'note.txt') }))
    expect(b.closeWorkbench).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: zh['tabs.close'].replace('{name}', zh['files.tab']) }))
    expect(b.closeWorkbench).toHaveBeenCalledOnce()
    expect(b.instance.getSnapshot()).toMatchObject({ view: 'menu', activeId: null, tabs: [] })
  })

  it('closes the right sidebar when the last external tab is closed', () => {
    const definition: SidebarRightTabDefinition = { id: 'plugin:notes', kind: 'notes', title: () => 'Notes' }
    const b = bench({ externalDefinitions: [definition] })
    b.instance.actions.openExternalTab({ definitionId: definition.id, kind: 'notes',
      name: 'Notes', address: 'sidebar://notes' })
    render(<WorkspaceWorkbench {...b.props} />)
    fireEvent.click(screen.getByRole('button', { name: zh['tabs.close'].replace('{name}', 'Notes') }))
    expect(b.closeWorkbench).toHaveBeenCalledOnce()
    expect(b.instance.getSnapshot().tabs).toEqual([])
  })

  it('closes the right sidebar when a shell exit removes the last terminal tab', () => {
    const b = bench()
    b.instance.actions.openTerminal()
    render(<WorkspaceWorkbench {...b.props} />)
    fireEvent.click(screen.getByRole('button', { name: '模拟 Shell 退出' }))
    expect(b.closeWorkbench).toHaveBeenCalledOnce()
    expect(b.instance.getSnapshot().tabs).toEqual([])
  })

  it('收起被目录同步移除的最后一个外部标签，而不是只处理用户关闭', () => {
    const definition: SidebarRightTabDefinition = { id: 'ego-browser', kind: 'ego-browser:watch',
      title: () => 'Agent 浏览器', multiple: true, reuseAddress: true }
    const fallback = 'sidebar://ego-browser%3Awatch'
    const b = bench({ externalDefinitions: [definition] })
    b.instance.actions.openExternalTab({ definitionId: definition.id, kind: definition.kind,
      name: 'Agent 浏览器', address: `${fallback}/target`, multiple: true, reuseAddress: true })
    render(<WorkspaceWorkbench {...b.props} />)
    act(() => {
      b.instance.actions.syncExternalTabs({ kind: definition.kind, definitionId: definition.id,
        fallback: { address: fallback, name: 'Agent 浏览器' }, pages: [] })
    })
    expect(b.instance.getSnapshot()).toMatchObject({ view: 'menu', tabs: [] })
    expect(b.closeWorkbench).toHaveBeenCalledExactlyOnceWith(SESSION)
  })

  it('工作台已隐藏时清空标签不再重复收起，重新打开先弹出新标签页', () => {
    const b = bench({ shown: false })
    b.instance.actions.openFileManager()
    const mounted = render(<WorkspaceWorkbench {...b.props} shown={false} />)
    act(() => { b.instance.actions.closeTab('file-manager') })
    expect(b.closeWorkbench).not.toHaveBeenCalled()
    expect(b.instance.getSnapshot()).toMatchObject({ view: 'menu', activeId: null, tabs: [] })
    mounted.rerender(<WorkspaceWorkbench {...b.props} shown />)
    expect(b.instance.getSnapshot().tabs).toMatchObject([{ type: 'launcher', fresh: false }])
  })

  it('切到收起右栏的会话不补新标签页，显式打开后才补', () => {
    const other = 'other-session' as SessionId
    const ids = [SESSION, other]
    let current = SESSION
    const b = bench()
    b.instance.actions.openFileManager()
    const props = { ...b.props,
      useSessions: (selector: (state: { ids: readonly SessionId[]; current: SessionId }) => unknown) =>
        selector({ ids, current }) } as WorkspaceWorkbenchProps
    const mounted = render(<WorkspaceWorkbench {...props} />)
    current = other
    mounted.rerender(<WorkspaceWorkbench {...props} shown={false} />)
    expect(b.closeWorkbench).not.toHaveBeenCalled()
    expect(screen.queryByRole('tab', { name: zh['tabs.new'] })).toBeNull()
    expect(b.rootInstance.store.getSnapshot().sessions[other]?.tabs).toEqual([])

    mounted.rerender(<WorkspaceWorkbench {...props} shown />)
    expect(screen.getByRole('tab', { name: zh['tabs.new'], selected: true })).toBeDefined()
    current = SESSION
    mounted.rerender(<WorkspaceWorkbench {...props} />)
    expect(b.instance.getSnapshot()).toMatchObject({ activeId: 'file-manager' })
    expect(screen.queryByRole('tab', { name: zh['tabs.new'] })).toBeNull()
  })

  it('窄屏预览独占内容，返回文件管理器仍保留目录筛选与展开', async () => {
    let resize: ResizeObserverCallback | undefined
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: ResizeObserverCallback) { resize = callback }
      observe(): void {}
      disconnect(): void {}
    })
    const b = bench({ listFiles: async segments => segments.length === 0
      ? listing('/workspace', [
        { name: 'src', type: 'directory', segments: ['src'] },
        { name: 'note.txt', type: 'file', segments: ['note.txt'] },
      ])
      : listing('/workspace/src', [
        { name: 'nested.txt', type: 'file', segments: ['src', 'nested.txt'] },
      ]) })
    const mounted = render(<WorkspaceWorkbench {...b.props} />)
    fireEvent.click(screen.getByRole('button', { name: zh['workbench.menu.files'] }))
    act(() => { resize?.([], {} as ResizeObserver) })
    act(() => {
      resize?.([{ contentRect: { width: 0 } } as ResizeObserverEntry], {} as ResizeObserver)
    })
    expect(screen.getByRole('region', { name: zh['workbench.label'] }).hasAttribute('data-narrow')).toBe(false)
    act(() => {
      resize?.([{ contentRect: { width: 440 } } as ResizeObserverEntry], {} as ResizeObserver)
    })
    const region = screen.getByRole('region', { name: zh['workbench.label'] })
    expect(region.getAttribute('data-narrow')).toBe('true')
    const tree = screen.getByRole('complementary', { name: zh['files.label'] }).parentElement as HTMLElement
    expect(tree.hidden).toBe(false)
    const manager = screen.getByRole('tab', { name: zh['files.tab'] })
    expect(manager.getAttribute('aria-selected')).toBe('true')
    const managerId = manager.getAttribute('aria-controls')
    expect(managerId).not.toBeNull()
    const managerPanels = () => mounted.container.querySelectorAll(`[id="${managerId}"][role="tabpanel"]`)
    expect(managerPanels()).toHaveLength(1)
    expect(managerPanels()[0]?.hasAttribute('hidden')).toBe(false)
    expect(managerPanels()[0]?.querySelector('[role="tree"]')).not.toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: 'src' }))
    await screen.findByRole('button', { name: 'nested.txt' })
    const filter = screen.getByRole('searchbox', { name: zh['files.filter'] })
    fireEvent.change(filter, { target: { value: 'note' } })
    fireEvent.click(await screen.findByRole('button', { name: 'note.txt' }))
    expect(screen.getByRole('tab', { name: 'note.txt' }).getAttribute('aria-selected')).toBe('true')
    expect(tree.hidden).toBe(true)
    expect(managerPanels()).toHaveLength(1)
    expect(managerPanels()[0]?.hasAttribute('hidden')).toBe(true)
    expect(screen.queryByRole('button', { name: /文件侧栏/ })).toBeNull()
    expect(b.instance.getSnapshot().filesExpanded).toContain(JSON.stringify(['src']))
    fireEvent.click(manager)
    expect(tree.hidden).toBe(false)
    expect(managerPanels()).toHaveLength(1)
    expect(managerPanels()[0]?.hasAttribute('hidden')).toBe(false)
    expect(filter).toHaveProperty('value', 'note')
    fireEvent.change(filter, { target: { value: '' } })
    expect(screen.getByRole('button', { name: 'nested.txt' })).toBeDefined()
    fireEvent.click(screen.getByRole('tab', { name: 'note.txt' }))
    expect(tree.hidden).toBe(true)
    act(() => {
      resize?.([{ contentRect: { width: 800 } } as ResizeObserverEntry], {} as ResizeObserver)
    })
    expect(region.hasAttribute('data-narrow')).toBe(false)
    expect(tree.hidden).toBe(false)
    expect(managerPanels()).toHaveLength(1)
    expect(managerPanels()[0]?.hasAttribute('hidden')).toBe(true)
    expect(screen.queryByRole('button', { name: /文件侧栏/ })).toBeNull()
  })

  it('工作台隐藏后保留目录与筛选状态，恢复时不重复读取', async () => {
    const b = bench({ initialView: 'files' })
    const mounted = render(<WorkspaceWorkbench {...b.props} />)
    await screen.findByText(zh['files.empty'])
    expect(mounted.container.querySelector('aside')?.hidden).toBe(false)
    act(() => { b.instance.actions.setFilesQuery('kept') })
    mounted.rerender(<WorkspaceWorkbench {...b.props} shown={false} />)
    expect(mounted.container.querySelector('section')?.hidden).toBe(true)
    expect(b.instance.getSnapshot()).toMatchObject({ filesQuery: 'kept' })
    mounted.rerender(<WorkspaceWorkbench {...b.props} shown />)
    await waitFor(() => { expect(mounted.container.querySelector('aside')?.hidden).toBe(false) })

    expect(b.listFiles).toHaveBeenCalledExactlyOnceWith([], expect.any(AbortSignal))
  })

  it('lazily expands provider segments, filters files, refreshes, and opens a tab', async () => {
    const listFiles = vi.fn(async (segments: readonly string[]) => segments.length === 0
      ? listing('/remote/project', [
        { name: 'README.md', type: 'file', size: 1_536, segments: ['opaque-root', 'README.md'] },
        { name: 'src', type: 'directory', segments: ['opaque-root', 'src'] },
        { name: 'alpha.txt', type: 'file', segments: ['opaque-root', 'alpha.txt'] },
        { name: 'pipe', type: 'other', segments: ['opaque-root', 'pipe'] },
      ], true)
      : listing('/remote/project/src', [
        { name: 'main.ts', type: 'file', size: 42, segments: ['opaque-root', 'src', 'main.ts'] },
      ]))
    const readFile = vi.fn(async (segments: readonly string[]) => ({
      path: `/provider/${segments.at(-1) ?? ''}`,
      version: 'v1',
      content: { kind: 'text' as const, text: 'first line\nsecond line' },
    }))
    const b = bench({ listFiles, readFile, initialView: 'files' })
    render(<WorkspaceWorkbench {...b.props} />)

    await screen.findByRole('button', { name: 'src' })
    const tree = screen.getByRole('tree', { name: zh['files.label'] })
    const rows = within(tree).getAllByRole('button')
    expect(rows.map(row => row.textContent).slice(0, 3)).toEqual(['src', 'alpha.txt', 'README.md1.5 KiB'])
    expect(screen.getByText(zh['files.truncated'])).toBeDefined()

    const filter = screen.getByRole('searchbox', { name: zh['files.filter'] })
    fireEvent.change(filter, { target: { value: 'read' } })
    expect(screen.queryByRole('button', { name: /alpha\.txt/ })).toBeNull()
    expect(screen.getByRole('button', { name: /README\.md/ })).toBeDefined()
    fireEvent.change(filter, { target: { value: '' } })

    fireEvent.click(screen.getByRole('button', { name: 'src' }))
    const child = await screen.findByRole('button', { name: /main\.ts/ })
    expect(listFiles).toHaveBeenLastCalledWith(['opaque-root', 'src'], expect.any(AbortSignal))
    fireEvent.click(child)
    const tab = await screen.findByRole('tab', { name: /main\.ts/ })
    expect(tab.getAttribute('aria-selected')).toBe('true')
    await screen.findByText((_, element) => element?.tagName === 'PRE'
      && element.textContent === 'first line\nsecond line')
    expect(readFile).toHaveBeenCalledExactlyOnceWith(
      ['opaque-root', 'src', 'main.ts'], expect.any(AbortSignal),
    )

    fireEvent.click(screen.getByRole('button', { name: 'src' }))
    fireEvent.click(screen.getByRole('button', { name: 'src' }))
    expect(listFiles).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('button', { name: zh['tabs.close'].replace('{name}', 'main.ts') }))
    expect(screen.getByRole('navigation', { name: zh['workbench.menu.label'] })).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: zh['workbench.menu.files'] }))
    expect(await screen.findByText(zh['workbench.empty.detail'])).toBeDefined()

    const calls = listFiles.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: zh['preview.refresh'] }))
    expect(screen.getByText(zh['files.loading'])).toBeDefined()
    await waitFor(() => { expect(listFiles.mock.calls.length).toBeGreaterThan(calls) })
  })

  it('renders Markdown, code, text, image, and unsupported previews in switchable tabs', async () => {
    const payloads: Record<string, WorkspaceFilePayload> = {
      'doc.md': { path: '/w/doc.md', version: 'v1', content: { kind: 'markdown', text: '# Heading' } },
      'code.ts': { path: '/w/code.ts', version: 'v1', content: { kind: 'code', text: 'const x = 1\n', language: 'ts' } },
      'notes.txt': { path: '/w/notes.txt', version: 'v1', content: { kind: 'text', text: 'plain\ntext' } },
      'page.html': { path: '/w/page.html', version: 'v1', content: { kind: 'html', text: '<h1>Safe preview</h1><script>window.evil = true</script>' } },
      'icon.svg': { path: '/w/icon.svg', version: 'v1', content: { kind: 'svg', text: '<svg xmlns="http://www.w3.org/2000/svg"><circle/></svg>' } },
      'logo.png': { path: '/w/logo.png', version: 'v1', content: { kind: 'image', mimeType: 'image/png', data: 'AAAA' } },
      'archive.zip': { path: '/w/archive.zip', version: 'v1', content: { kind: 'unsupported', mimeType: 'application/zip' } },
      'unknown.bin': { path: '/w/unknown.bin', version: 'v1', content: { kind: 'unsupported' } },
    }
    const b = bench({ initialView: 'files',
      readFile: async segments => payloads[segments.at(-1) ?? ''] as WorkspaceFilePayload,
    })
    for (const name of Object.keys(payloads)) b.instance.actions.openFile({ name, segments: [name] })
    render(<WorkspaceWorkbench {...b.props} />)
    await screen.findByText('Heading')

    for (const name of Object.keys(payloads)) {
      fireEvent.click(screen.getByRole('tab', { name: new RegExp(name.replace('.', '\\.')) }))
      const article = screen.getByRole('article', { name })
      expect(article.hidden).toBe(false)
      if (name === 'code.ts') {
        const pre = article.querySelector('pre.shiki')
        expect(pre?.textContent).toBe('const x = 1\n')
        expect(pre?.querySelectorAll('span[style]').length).toBeGreaterThan(1)
        expect(within(article).queryByRole('button', { name: '复制' })).toBeNull()
      }
      if (name === 'notes.txt') {
        expect(within(article).getByText((_, element) => element?.tagName === 'PRE'
          && element.textContent === 'plain\ntext')).toBeDefined()
      }
      if (name === 'page.html') {
        const mode = within(article).getByRole('group', { name: zh['preview.view.mode'] })
        expect(within(mode).getByRole('button', { name: zh['preview.view.rendered'] }).getAttribute('aria-pressed'))
          .toBe('true')
        const frame = within(article).getByTitle('page.html') as HTMLIFrameElement
        expect(frame.hasAttribute('sandbox')).toBe(true)
        expect(frame.srcdoc).toContain('Content-Security-Policy')
        fireEvent.click(within(mode).getByRole('button', { name: zh['preview.view.source'] }))
        expect(within(article).getByText((_, element) => element?.tagName === 'PRE'
          && element.textContent?.includes('<script>window.evil = true</script>'))).toBeDefined()
      }
      if (name === 'icon.svg') {
        const mode = within(article).getByRole('group', { name: zh['preview.view.mode'] })
        const image = within(article).getByRole('img', { name: 'icon.svg' }) as HTMLImageElement
        expect(image.src).toContain('data:image/svg+xml;base64,')
        fireEvent.click(within(mode).getByRole('button', { name: zh['preview.view.source'] }))
        expect(within(article).getByText((_, element) => element?.tagName === 'PRE'
          && element.textContent?.includes('<svg'))).toBeDefined()
      }
      if (name === 'logo.png') {
        const image = within(article).getByRole('img', { name: 'logo.png' }) as HTMLImageElement
        expect(image.src).toContain('data:image/png;base64,AAAA')
      }
      if (name === 'archive.zip') {
        expect(within(article).getByText(
          zh['preview.unsupported.mime'].replace('{mime}', 'application/zip'),
        )).toBeDefined()
      }
      if (name === 'unknown.bin') expect(within(article).getByText(zh['preview.unsupported'])).toBeDefined()
      if (name === 'doc.md') {
        const calls = b.readFile.mock.calls.length
        fireEvent.click(within(article).getByRole('button', { name: zh['preview.refresh'] }))
        await waitFor(() => { expect(b.readFile.mock.calls.length).toBeGreaterThan(calls) })
      }
    }
  })

  it('shows recoverable tree and preview errors', async () => {
    const listFiles = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(listing('/w', [
        { name: 'bad.txt', type: 'file', segments: ['bad.txt'] },
      ]))
    const readFile = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ path: '/w/bad.txt', content: { kind: 'text', text: 'recovered' } })
    const b = bench({ listFiles, readFile, initialView: 'files' })
    render(<WorkspaceWorkbench {...b.props} />)
    expect((await screen.findByRole('alert')).textContent).toContain(zh['files.error'])
    fireEvent.click(screen.getByRole('button', { name: zh['files.retry'] }))
    fireEvent.click(await screen.findByRole('button', { name: /bad\.txt/ }))
    expect((await screen.findByRole('alert')).textContent).toContain(zh['preview.error'])
    fireEvent.click(screen.getByRole('button', { name: zh['preview.retry'] }))
    expect(await screen.findByText('recovered')).toBeDefined()
  })

  it('drops late directory and file settlements after unmount', async () => {
    const signals: AbortSignal[] = []
    let rejectList: (error: Error) => void = () => {}
    const reads: Array<{
      resolve: (payload: WorkspaceFilePayload) => void
      reject: (error: Error) => void
    }> = []
    const b = bench({ initialView: 'files',
      listFiles: (_segments, signal) => {
        if (signal !== undefined) signals.push(signal)
        return new Promise((_resolve, reject) => { rejectList = reject })
      },
      readFile: (_segments, signal) => {
        if (signal !== undefined) signals.push(signal)
        return new Promise((resolve, reject) => { reads.push({ resolve, reject }) })
      },
    })
    b.instance.actions.openFile({ name: 'resolve.txt', segments: ['resolve.txt'] })
    b.instance.actions.openFile({ name: 'reject.txt', segments: ['reject.txt'] })
    const mounted = render(<WorkspaceWorkbench {...b.props} />)
    await waitFor(() => { expect(signals).toHaveLength(3) })
    mounted.unmount()
    expect(signals.every(signal => signal.aborted)).toBe(true)
    rejectList(new Error('late list failure'))
    reads[0]?.resolve({ path: '/resolve.txt', version: 'v1', content: { kind: 'text', text: 'late' } })
    reads[1]?.reject(new Error('late read failure'))
    await Promise.resolve()
    await Promise.resolve()
  })

  it('supersedes an in-flight refresh of the same provider segment key', async () => {
    const requests: Array<{
      signal: AbortSignal | undefined
      resolve: (value: WorkspaceFilesPayload) => void
    }> = []
    const b = bench({ initialView: 'files',
      listFiles: (_segments, signal) => new Promise((resolve) => { requests.push({ signal, resolve }) }),
    })
    render(<WorkspaceWorkbench {...b.props} />)
    await waitFor(() => { expect(requests).toHaveLength(1) })
    fireEvent.click(screen.getByRole('button', { name: zh['preview.refresh'] }))
    await waitFor(() => { expect(requests).toHaveLength(2) })
    expect(requests[0]?.signal?.aborted).toBe(true)
    requests[0]?.resolve(listing('/stale', []))
    requests[1]?.resolve(listing('/fresh', [
      { name: 'fresh.txt', type: 'file', segments: ['fresh.txt'] },
    ]))
    expect(await screen.findByRole('button', { name: /fresh\.txt/ })).toBeDefined()
  })

  it('plays a video preview through the media route and drops the object URL on close', async () => {
    const createObjectURL = vi.fn(() => 'blob:video')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL }))
    const b = bench({ initialView: 'files',
      readFile: async segments => ({
        path: `/w/${segments.at(-1) ?? ''}`,
        version: 'v1',
        content: { kind: 'video' as const, mimeType: 'video/mp4' },
      }),
    })
    const mounted = render(<WorkspaceWorkbench {...b.props} />)
    b.instance.actions.openFile({ name: 'clip.mp4', segments: ['clip.mp4'] })
    mounted.rerender(<WorkspaceWorkbench {...b.props} />)
    const video = await waitFor(() => {
      const found = mounted.container.querySelector('video')
      if (found === null) throw new Error('video element not mounted')
      return found
    })
    expect(video.tagName).toBe('VIDEO')
    expect(video.getAttribute('src')).toBe('blob:video')
    expect(video.hasAttribute('controls')).toBe(true)
    expect(b.readMedia).toHaveBeenCalledExactlyOnceWith(['clip.mp4'], expect.any(AbortSignal))
    // 视频没有渲染/原文两种形态，头部不应出现切换胶囊。
    expect(screen.queryByRole('group', { name: zh['preview.view.mode'] })).toBeNull()

    mounted.unmount()
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:video')
  })

  it('right-click menu opens, reveals and hands entries to system apps', async () => {
    const b = bench({ initialView: 'files',
      listFiles: async segments => segments.length === 0
        ? listing('/w', [
          { name: 'clip.mp4', type: 'file', segments: ['clip.mp4'] },
          { name: 'src', type: 'directory', segments: ['src'] },
        ])
        : listing('/w/src', []),
      entryAction: async (_segments, action) => action === 'reveal'
        ? { ok: false, error: { status: 409, code: 'workspace-unavailable' } }
        : { ok: true },
    })
    render(<WorkspaceWorkbench {...b.props} />)
    const tree = await screen.findByRole('tree', { name: zh['files.label'] })
    const row = await within(tree).findByRole('button', { name: /clip\.mp4/ })
    fireEvent.contextMenu(row)
    fireEvent.click(await screen.findByRole('menuitem', { name: zh['files.menu.openExternal'] }))
    await waitFor(() => { expect(b.entryAction.mock.calls[0]?.slice(0, 2)).toEqual([['clip.mp4'], 'open']) })

    fireEvent.contextMenu(row)
    fireEvent.click(await screen.findByRole('menuitem', { name: zh['files.menu.reveal'] }))
    // 远端工作区拒绝时给出可读提示，而不是系统打开器失败。
    expect(await screen.findByText(zh['files.action.remote'])).toBeDefined()

    fireEvent.contextMenu(row)
    fireEvent.click(await screen.findByRole('menuitem', { name: zh['files.menu.open'] }))
    await waitFor(() => { expect(b.readFile).toHaveBeenCalledWith(['clip.mp4'], expect.any(AbortSignal)) })

    const folder = screen.getByRole('button', { name: 'src' })
    fireEvent.contextMenu(folder)
    fireEvent.click(await screen.findByRole('menuitem', { name: zh['files.menu.open'] }))
    await waitFor(() => {
      expect(b.instance.getSnapshot().filesExpanded).toContain(JSON.stringify(['src']))
    })
  })

  it('renames an entry, reloads the parent level and rewrites an open tab', async () => {
    const b = bench({ initialView: 'files',
      listFiles: async () => listing('/w', [
        { name: 'old.txt', type: 'file', segments: ['old.txt'] },
      ]),
    })
    render(<WorkspaceWorkbench {...b.props} />)
    fireEvent.click(await within(screen.getByRole('tree', { name: zh['files.label'] }))
      .findByRole('button', { name: /old\.txt/ }))
    await screen.findByRole('tab', { name: 'old.txt' })

    fireEvent.contextMenu(within(screen.getByRole('tree', { name: zh['files.label'] }))
      .getByRole('button', { name: /old\.txt/ }))
    fireEvent.click(await screen.findByRole('menuitem', { name: zh['files.menu.rename'] }))
    const field = await screen.findByRole('textbox', { name: zh['files.rename.label'] })
    fireEvent.change(field, { target: { value: 'new.txt' } })
    fireEvent.click(screen.getByRole('button', { name: zh['files.rename.confirm'] }))

    await waitFor(() => { expect(b.renameEntry.mock.calls[0]?.slice(0, 2)).toEqual([['old.txt'], 'new.txt']) })
    expect(await screen.findByText(zh['files.action.renamed'].replace('{name}', 'new.txt'))).toBeDefined()
    // 父目录重读一次，标签 identity 跟着新段链走。
    await waitFor(() => { expect(b.listFiles).toHaveBeenCalledTimes(2) })
    await waitFor(() => { expect(screen.getByRole('tab', { name: 'new.txt' })).toBeDefined() })
  })

  it('reports a rename conflict inline and keeps the dialog open', async () => {
    const b = bench({ initialView: 'files',
      listFiles: async () => listing('/w', [{ name: 'a.txt', type: 'file', segments: ['a.txt'] }]),
      renameEntry: async () => ({ ok: false, error: { status: 409, code: 'file-conflict' } }),
    })
    render(<WorkspaceWorkbench {...b.props} />)
    fireEvent.contextMenu(await within(screen.getByRole('tree', { name: zh['files.label'] }))
      .findByRole('button', { name: /a\.txt/ }))
    fireEvent.click(await screen.findByRole('menuitem', { name: zh['files.menu.rename'] }))
    fireEvent.change(await screen.findByRole('textbox', { name: zh['files.rename.label'] }),
      { target: { value: 'taken.txt' } })
    fireEvent.click(screen.getByRole('button', { name: zh['files.rename.confirm'] }))
    expect(await screen.findByText(zh['files.action.conflict'])).toBeDefined()
    expect(screen.getByRole('textbox', { name: zh['files.rename.label'] })).toBeDefined()
  })

  it('deletes a folder recursively after confirmation and closes its tabs', async () => {
    const b = bench({ initialView: 'files',
      listFiles: async segments => segments.length === 0
        ? listing('/w', [{ name: 'src', type: 'directory', segments: ['src'] }])
        : listing('/w/src', [{ name: 'main.ts', type: 'file', segments: ['src', 'main.ts'] }]),
      removeEntry: async () => ({ ok: true, value: { type: 'directory' } }),
    })
    render(<WorkspaceWorkbench {...b.props} />)
    fireEvent.click(await screen.findByRole('button', { name: 'src' }))
    fireEvent.click(await screen.findByRole('button', { name: /main\.ts/ }))
    await screen.findByRole('tab', { name: /main\.ts/ })

    const tree = screen.getByRole('tree', { name: zh['files.label'] })
    fireEvent.contextMenu(within(tree).getByRole('button', { name: 'src' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: zh['files.menu.delete'] }))
    expect(await screen.findByText(zh['files.delete.directory'].replace('{name}', 'src'))).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: zh['files.delete.confirm'] }))

    await waitFor(() => { expect(b.removeEntry.mock.calls[0]?.slice(0, 2)).toEqual([['src'], true]) })
    expect(await screen.findByText(zh['files.action.deleted'].replace('{name}', 'src'))).toBeDefined()
    // 删除目录会带走后代标签，避免留下指向已消失路径的预览。
    await waitFor(() => { expect(screen.queryByRole('tab', { name: /main\.ts/ })).toBeNull() })
  })
})
