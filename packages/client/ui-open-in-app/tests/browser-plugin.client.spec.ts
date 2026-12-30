/** 真实 SlotRegistry 上的浏览器插件注册、注入与 fiber 释放。 */

import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSnapshotStore, SlotRegistry, type SessionListState } from 'coding-client-runtime/client'
import { LocaleRuntime } from 'coding-client-locale/client'
import type { SessionId } from 'coding-session/types'
import type {} from 'coding-client-ui-conversation/client'

import { apply, inject, type OpenInAppActionInjected, type WorkspaceFilesService } from '../src/client/index.ts'
import { apply as nodeApply } from '../src/index.ts'
import { OpenInAppAction } from '../src/client/OpenInAppAction.tsx'
import { WorkspaceWorkbench, type WorkspaceWorkbenchInjected } from '../src/client/WorkspaceWorkbench.tsx'
import {
  HeroPanelToggle, WorkbenchPanelToggles,
  type HeroPanelToggleInjected, type WorkbenchPanelTogglesInjected,
} from '../src/client/WorkbenchPanelToggles.tsx'
import { RetainedTerminalPanel } from '../src/client/RetainedTerminalPanel.tsx'
import { createRetainedWorkbenchStore } from '../src/client/store.ts'
import { en, NS, zh } from '../src/client/locales.ts'

afterEach(() => {
  vi.unstubAllGlobals()
})

const SESSION = 'browser-plugin-session' as SessionId

/** 启动欢迎页、会话页头、工作台与底栏的最小真实 slot tree。 */
async function bench() {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  ctx.slots.register({
    name: 'root',
    children: {
      'sidebar.top.entry': { kind: 'list', scope: 'root' },
      'conversation.hero.actions': { kind: 'list', scope: 'root' },
      'conversation.session.header.utilities': { kind: 'list', scope: 'session' },
      'conversation.view': { kind: 'list', scope: 'session' },
      'workbench': { kind: 'single', scope: 'root' },
      'workbench.bottom': { kind: 'single', scope: 'root' },
    },
  } as never, () => null)
  ctx.provide('locale', new LocaleRuntime(ctx))
  const openWorkbench = vi.fn()
  const closeWorkbench = vi.fn()
  const toggleWorkbench = vi.fn()
  const toggleWorkbenchFullscreen = vi.fn()
  const toggleWorkbenchBottom = vi.fn()
  const closeWorkbenchBottom = vi.fn()
  const toggleHeroPanel = vi.fn()
  const workbench = createSnapshotStore({
    open: false, fullscreen: false, bottomOpen: false,
  })
  const intent = { conversationIntent: 0 }
  ctx.provide('layout', intent)
  Object.assign(intent, {
    toggleSidebar: vi.fn(), openDetails: vi.fn(), closeDetails: vi.fn(),
    openWorkbench, closeWorkbench, toggleWorkbench,
    toggleWorkbenchFullscreen, toggleWorkbenchBottom, closeWorkbenchBottom, toggleHeroPanel,
    workbench: vi.fn(() => workbench),
  })
  // 欢迎页入口从当前会话列表定位可操作的 Session。
  const list = createSnapshotStore<SessionListState>({
    ids: [SESSION],
    byId: { [SESSION]: { id: SESSION, blank: false, cwd: '/w' } },
    current: SESSION as SessionId | undefined,
    phase: 'ready',
    subagentsByParent: {},
    jobsBySession: {},
    currentAddress: undefined,
  } as unknown as SessionListState)
  const open = vi.fn()
  ctx.provide('sessions', { list, open } as never)
  const workspaceList = createSnapshotStore({ recentWorkspaceId: undefined as string | undefined })
  const connectHome = vi.fn(async () => SESSION)
  const connectWorkspace = vi.fn(async () => SESSION)
  const workspaceKeyOf = vi.fn((id: SessionId) => id === SESSION ? 'workspace-browser-plugin' : id)
  ctx.provide('workspaces', { list: workspaceList, connectHome, connectWorkspace, workspaceKeyOf } as never)
  const gitHistory = vi.fn(async () => ({ result: { ok: true as const, value: null } }))
  ctx.provide('connection', { api: { workspace: { gitHistory }, respond: vi.fn(async () => ({ accepted: true })) } } as never)
  const fiber = ctx.plugin({ inject: [...inject], apply })
  await fiber.await()
  return {
    ctx, fiber, intent, openWorkbench, closeWorkbench, toggleWorkbench, toggleWorkbenchFullscreen,
    toggleWorkbenchBottom, closeWorkbenchBottom, toggleHeroPanel,
    sessionList: list, open, connectHome, connectWorkspace, workspaceList, workspaceKeyOf, gitHistory,
  }
}

describe('open-in-app browser half', () => {
  it('declares only the services read by apply', () => {
    expect(inject).toEqual(['slots', 'locale', 'layout', 'sessions', 'workspaces', 'connection'])
  })

  it('registers session-header and hero controls, workbench, and bottom without a sidebar action', async () => {
    const { ctx, fiber } = await bench()
    const [action, headerPanels] = ctx.slots.entries('conversation.session.header.utilities')
    const workbench = ctx.slots.entries('workbench')[0]
    const bottom = ctx.slots.entries('workbench.bottom')[0]
    const heroActions = ctx.slots.entries('conversation.hero.actions')
    expect(action?.component).toBe(OpenInAppAction)
    expect(action?.options).toMatchObject({ id: 'open-in-app', order: -10 })
    expect(workbench?.component).toBe(WorkspaceWorkbench)
    expect(ctx.slots.snapshot('workbench.browser')).toEqual([])
    expect(ctx.slots.snapshot('workbench.browser.tabs')).toEqual([])
    expect(action?.store).toBeUndefined()
    expect(workbench?.store).toBeDefined()
    expect(bottom?.component).toBe(RetainedTerminalPanel)
    expect(ctx.slots.entries('conversation.view')).toEqual([])

    expect(headerPanels?.component).toBe(WorkbenchPanelToggles)
    expect(ctx.slots.entries('sidebar.top.entry')).toEqual([])
    expect(heroActions.map(entry => entry.component)).toEqual([HeroPanelToggle, HeroPanelToggle])
    expect(heroActions.map(entry => [entry.options.id, entry.options.order]))
      .toEqual([['bottom-toggle', 0], ['files-toggle', 10]])
    expect(headerPanels?.options).toMatchObject({ id: 'workbench-panels', order: 20 })
    expect(headerPanels?.locale).toBe(NS)
    const headerInjected = (headerPanels?.inject as unknown as (id: SessionId) => WorkbenchPanelTogglesInjected)(SESSION)
    expect(Object.keys(headerInjected).sort()).toEqual(['hooks', 'toggleBottom', 'toggleWorkbench'])

    await fiber.dispose()
    expect(ctx.slots.entries('conversation.session.header.utilities')).toEqual([])
    expect(ctx.slots.entries('sidebar.top.entry')).toEqual([])
    expect(ctx.slots.entries('conversation.hero.actions')).toEqual([])
    expect(ctx.slots.entries('workbench')).toEqual([])
    expect(ctx.slots.snapshot('workbench.browser')).toEqual([])
    expect(ctx.slots.snapshot('workbench.browser.tabs')).toEqual([])
    expect(ctx.slots.entries('workbench.bottom')).toEqual([])
  })

  it('injects target, launch, workbench, terminal, and layout operations', async () => {
    const fetcher = vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.includes('/open-in-app/target')) {
        return new Response(JSON.stringify({ kind: 'local', apps: ['finder', 'cursor'] }), { status: 200 })
      }
      if (url.includes('/open-in-app/read')) {
        return new Response(JSON.stringify({
          displayPath: '/w/README.md', name: 'README.md', truncated: false, version: 'v1',
          kind: 'text', format: 'markdown', text: '# Readme',
        }), { status: 200 })
      }
      if (url.includes('/open-in-app/save')) {
        return new Response(JSON.stringify({
          displayPath: '/w/README.md', name: 'README.md', version: 'v2', operation: 'update',
        }), { status: 200 })
      }
      if (url.includes('/open-in-app/locate')) {
        return new Response(JSON.stringify({ segments: ['README.md'] }), { status: 200 })
      }
      if (url.includes('/open-in-app/files')) {
        return new Response(JSON.stringify({
          displayPath: '/w', entries: [{ name: 'README.md', type: 'file' }], truncated: false,
        }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true, action: 'launched' }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetcher)
    vi.stubGlobal('location', { origin: 'http://dsh.example' })
    const {
      ctx, fiber, openWorkbench, closeWorkbench, toggleWorkbenchFullscreen, toggleWorkbenchBottom, closeWorkbenchBottom,
    } = await bench()
    const action = ctx.slots.entries('conversation.session.header.utilities')[0]
    const actionFace = (action?.inject as unknown as (id: SessionId) => OpenInAppActionInjected)(SESSION)
    await actionFace.load('/w')
    expect(actionFace.hooks.openInAppTargets.getSnapshot()['/w'])
      .toEqual({ kind: 'local', apps: ['finder', 'cursor'] })
    actionFace.choose('cursor')
    expect(actionFace.hooks.openInAppChoice.getSnapshot()).toBe('cursor')
    expect(actionFace.iconUrl('cursor')).toBe('/open-in-app/icon/cursor')
    await expect(actionFace.launch('cursor', '/w')).resolves.toBe('launched')
    actionFace.openWorkbench()
    expect(openWorkbench).toHaveBeenCalledOnce()
    expect(openWorkbench).toHaveBeenCalledExactlyOnceWith(SESSION)

    const workbench = ctx.slots.entries('workbench')[0]
    const workbenchStore = (workbench?.store as ReturnType<typeof createRetainedWorkbenchStore>).create()
    const workbenchActions = workbenchStore.actions
    const workbenchFace = (workbench?.inject as unknown as (
      actions: typeof workbenchActions,
    ) => WorkspaceWorkbenchInjected)(workbenchActions)
    const chatFileOpener = ctx.get('chatFileOpener') as {
      open: (sessionId: SessionId, path: string) => Promise<void> | undefined
    }
    const opened = chatFileOpener.open(SESSION, 'README.md')
    expect(opened).toBeInstanceOf(Promise)
    await opened
    expect(workbenchStore.getSnapshot().sessions[SESSION]).toMatchObject({
      view: 'files', tabs: [{ type: 'file', name: 'README.md', segments: ['README.md'] }],
    })
    expect(openWorkbench).toHaveBeenLastCalledWith(SESSION)
    await expect(workbenchFace.readFile(SESSION, ['README.md'])).resolves.toEqual({
      path: '/w/README.md', version: 'v1', content: { kind: 'markdown', text: '# Readme' },
    })
    const workspaceFiles = ctx.get('workspaceFiles') as WorkspaceFilesService
    await expect(workspaceFiles.list(SESSION, [])).resolves.toEqual({
      path: '/w', entries: [{ name: 'README.md', type: 'file', segments: ['README.md'] }], truncated: false,
    })
    expect(ctx.slots.entries('workbench.files')).toHaveLength(1)
    await expect(workspaceFiles.read(SESSION, ['README.md'])).resolves.toMatchObject({ version: 'v1' })
    await expect(workspaceFiles.save(SESSION, ['README.md'], 'v1', '# Updated')).resolves.toEqual({
      ok: true, value: { path: '/w/README.md', version: 'v2', operation: 'update' },
    })
    await expect(workspaceFiles.locate(SESSION, '/w/README.md')).resolves.toEqual({ segments: ['README.md'] })
    await expect(workbenchFace.gitHistory(SESSION, { count: 60 }, new AbortController().signal)).resolves.toBeNull()
    workbenchFace.closeWorkbench(SESSION)
    workbenchFace.openWorkbench(SESSION)
    workbenchFace.toggleWorkbenchFullscreen(SESSION)
    workbenchFace.toggleBottom(SESSION)
    expect(closeWorkbench).toHaveBeenCalledWith(SESSION)
    expect(openWorkbench).toHaveBeenCalledTimes(3)
    expect(openWorkbench).toHaveBeenNthCalledWith(3, SESSION)
    expect(toggleWorkbenchFullscreen).toHaveBeenCalledWith(SESSION)
    expect(toggleWorkbenchBottom).toHaveBeenCalledWith('workspace-browser-plugin')

    const bottom = ctx.slots.entries('workbench.bottom')[0]
    const terminalFace = (bottom?.inject as unknown as () => {
      terminalUrl: (id: SessionId) => string
      closeBottom: (id: SessionId) => void
    })()
    expect(terminalFace.terminalUrl(SESSION))
      .toBe('ws://dsh.example/open-in-app/terminal?sessionId=browser-plugin-session&cols=80&rows=24')
    terminalFace.closeBottom(SESSION)
    expect(closeWorkbenchBottom).toHaveBeenCalledExactlyOnceWith('workspace-browser-plugin')
    expect(toggleWorkbenchBottom).toHaveBeenCalledTimes(1)
    await fiber.dispose()
    expect(ctx.get('chatFileOpener')).toBeUndefined()
    expect(ctx.slots.entries('workbench.files')).toEqual([])
  })

  it('opens remote workspace tool paths through Host locate instead of the local opener', async () => {
    const marker = '/home/me/.coding/remote-workspaces/0123456789abcdef0123/hep-chat-0123456789abcdef0123'
    const fetcher = vi.fn(async (input: string | URL, _init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/open-in-app/locate')) {
        return new Response(JSON.stringify({ segments: ['service', 'registry', 'types.go'] }), { status: 200 })
      }
      return new Response(JSON.stringify({}), { status: 404 })
    })
    vi.stubGlobal('fetch', fetcher)
    vi.stubGlobal('location', { origin: 'http://dsh.example' })
    const b = await bench()
    type Opener = { open: (sessionId: SessionId, path: string) => Promise<void> | undefined }
    const openSession = (id: string): void => {
      b.sessionList.set({
        ...b.sessionList.getSnapshot(),
        byId: { [SESSION]: { id: SESSION, blank: false, cwd: id } },
      } as never)
    }
    const opener = b.ctx.get('chatFileOpener') as Opener
    openSession(marker)
    // 工作台未挂载时远端路径既不进预览也不回落到本机打开器。
    expect(opener.open(SESSION, '.')).toBeUndefined()
    await expect(opener.open(SESSION, 'src/a.ts')).rejects.toThrow('没有可用的内置工作台')
    await expect(opener.open(SESSION, '/home/me/hep-chat/src/a.ts')).rejects.toThrow('没有可用的内置工作台')
    // 本地工作区在同样的未挂载状态下仍返回 undefined，交给 Host 的系统打开器。
    openSession('/w')
    expect(opener.open(SESSION, 'README.md')).toBeUndefined()
    openSession(marker)

    const entry = b.ctx.slots.entries('workbench')[0]!
    const store = (entry.store as ReturnType<typeof createRetainedWorkbenchStore>).create()
    const face = (entry.inject as unknown as (actions: typeof store.actions) => WorkspaceWorkbenchInjected)(store.actions)
    expect(face).toBeDefined()
    const opened = opener.open(SESSION, '/home/me/hep-chat/service/registry/types.go')
    expect(opened).toBeInstanceOf(Promise)
    await opened
    const locateCall = fetcher.mock.calls.at(-1)
    expect(String(locateCall?.[0] as URL)).toBe('http://dsh.example/open-in-app/locate')
    expect(locateCall?.[1]).toMatchObject({
      body: JSON.stringify({
        sessionId: SESSION,
        path: '/home/me/hep-chat/service/registry/types.go',
      }),
    })
    expect(store.getSnapshot().sessions[SESSION]).toMatchObject({
      view: 'files', tabs: [{ type: 'file', name: 'types.go', segments: ['service', 'registry', 'types.go'] }],
    })
    expect(b.openWorkbench).toHaveBeenLastCalledWith(SESSION)
    // 工作台已挂载时 `.` 打开文件管理器，不再经过定位。
    await opener.open(SESSION, '.')
    // 工作区相对路径在工作台已挂载时不占用 Host 定位。
    const before = fetcher.mock.calls.length
    await opener.open(SESSION, 'service/registry/types.go')
    expect(fetcher.mock.calls).toHaveLength(before)

    // Host 判定路径不在远端工作区内时，打开失败并交给对话层的错误对话框。
    fetcher.mockImplementationOnce(async () => new Response(JSON.stringify({ code: 'not-found' }), { status: 404 }))
    await expect(opener.open(SESSION, '/etc/outside.ts'))
      .rejects.toThrow('这个文件不在远端工作区内，无法在这里打开：/etc/outside.ts')
    // 本地工作区仍交回 Host 的系统打开器。
    openSession('/w')
    expect(opener.open(SESSION, 'README.md')).toBeInstanceOf(Promise)
    expect(opener.open(SESSION, '/outside/notes.md')).toBeUndefined()
    await b.fiber.dispose()
  })

  it('injects session-bound panel toggles independently of later selection', async () => {
    const { ctx, toggleWorkbench, toggleWorkbenchBottom } = await bench()
    const headerPanels = ctx.slots.entries('conversation.session.header.utilities')[1]
    const face = (headerPanels?.inject as unknown as (id: SessionId) => WorkbenchPanelTogglesInjected)(SESSION)
    const source = face.hooks.workbenchLayout
    expect(source.getSnapshot().open).toBe(false)

    face.toggleWorkbench()
    face.toggleBottom()
    // 右栏入口绑定会话，底栏入口绑定工作区；都不会重定向到当前选择。
    expect(toggleWorkbench).toHaveBeenCalledExactlyOnceWith(SESSION)
    expect(toggleWorkbenchBottom).toHaveBeenCalledExactlyOnceWith('workspace-browser-plugin')
  })

  it('后台会话打开标签时保留其身份，不把同工作区空白会话当作目标', async () => {
    const b = await bench()
    const background = 'background-session' as SessionId
    b.workspaceKeyOf.mockReturnValue('workspace-browser-plugin')
    b.sessionList.set({
      ...b.sessionList.getSnapshot(),
      ids: [SESSION, background],
      byId: {
        [SESSION]: { id: SESSION, blank: true, cwd: '/w' },
        [background]: { id: background, blank: false, cwd: '/w' },
      },
    } as never)
    const entry = b.ctx.slots.entries('workbench')[0]!
    const store = (entry.store as ReturnType<typeof createRetainedWorkbenchStore>).create()
    const attach = entry.inject as unknown as (actions: typeof store.actions) => WorkspaceWorkbenchInjected
    attach(store.actions)
    b.ctx.sidebarRightTabs.register({ id: 'ext.browser', kind: 'browser', title: () => 'Browser' })
    b.ctx.sidebarRight.openTabForSession(background, 'browser')
    expect(b.openWorkbench).toHaveBeenCalledExactlyOnceWith(background)
    expect(b.sessionList.getSnapshot().current).toBe(SESSION)
    expect(store.getSnapshot().sessions[background]?.tabs).toHaveLength(1)
    await b.fiber.dispose()
  })

  it('opens only the requested panel on a blank Session and retains its id', async () => {
    const b = await bench()
    b.sessionList.set({ ...b.sessionList.getSnapshot(), byId: { [SESSION]: { id: SESSION, blank: true } } } as never)
    const [bottom, files] = b.ctx.slots.entries('conversation.hero.actions')
    const bottomFace = (bottom?.inject as unknown as () => HeroPanelToggleInjected)()
    const filesFace = (files?.inject as unknown as () => HeroPanelToggleInjected)()
    expect(bottomFace.panel).toBe('bottom')
    expect(filesFace.panel).toBe('files')
    expect(bottomFace.workbenchSource(SESSION).getSnapshot()).toMatchObject({ open: false, bottomOpen: false })
    expect(filesFace.workbenchSource(SESSION).getSnapshot()).toMatchObject({ open: false, bottomOpen: false })
    await bottomFace.togglePanel()
    expect(b.toggleHeroPanel).toHaveBeenCalledExactlyOnceWith('workspace-browser-plugin', 'bottom', SESSION)
    expect(b.toggleWorkbenchBottom).not.toHaveBeenCalled()
    await filesFace.togglePanel()
    expect(b.toggleHeroPanel).toHaveBeenLastCalledWith('workspace-browser-plugin', 'files', SESSION)
    expect(b.toggleHeroPanel).toHaveBeenCalledTimes(2)
    expect(b.connectHome).not.toHaveBeenCalled()
  })

  it('connects the recent Workspace or Host HOME before opening either panel', async () => {
    const b = await bench()
    const [bottom, files] = b.ctx.slots.entries('conversation.hero.actions')
    const bottomFace = (bottom?.inject as unknown as () => HeroPanelToggleInjected)()
    const filesFace = (files?.inject as unknown as () => HeroPanelToggleInjected)()
    b.sessionList.set({ ...b.sessionList.getSnapshot(), current: undefined })

    await bottomFace.togglePanel()
    expect(b.connectHome).toHaveBeenCalledOnce()
    expect(b.open).toHaveBeenLastCalledWith(SESSION)
    expect(b.toggleHeroPanel).toHaveBeenLastCalledWith('workspace-browser-plugin', 'bottom', SESSION)

    b.workspaceList.set({ recentWorkspaceId: 'workspace-1' })
    await filesFace.togglePanel()
    expect(b.connectWorkspace).toHaveBeenCalledExactlyOnceWith('workspace-1')
    expect(b.connectHome).toHaveBeenCalledOnce()
    expect(b.toggleHeroPanel).toHaveBeenLastCalledWith('workspace-browser-plugin', 'files', SESSION)
  })

  it.each([
    ['bottom', 'files'],
    ['files', 'bottom'],
  ] as const)('shares one HOME connection and honors the last %s → %s panel click', async (first, last) => {
    const b = await bench()
    b.sessionList.set({ ...b.sessionList.getSnapshot(), current: undefined })
    let resolve!: (id: SessionId) => void
    b.connectHome.mockImplementationOnce(() => new Promise<SessionId>((done) => { resolve = done }))
    const faces = Object.fromEntries(b.ctx.slots.entries('conversation.hero.actions').map((entry) => {
      const face = (entry.inject as unknown as () => HeroPanelToggleInjected)()
      return [face.panel, face]
    })) as Record<HeroPanelToggleInjected['panel'], HeroPanelToggleInjected>

    const firstClick = faces[first].togglePanel()
    const lastClick = faces[last].togglePanel()
    expect(b.connectHome).toHaveBeenCalledOnce()
    expect(b.connectWorkspace).not.toHaveBeenCalled()
    resolve(SESSION)
    await Promise.all([firstClick, lastClick])
    expect(b.open).toHaveBeenCalledExactlyOnceWith(SESSION)
    expect(b.toggleHeroPanel).toHaveBeenCalledExactlyOnceWith('workspace-browser-plugin', last, SESSION)
  })

  it('clears a failed shared connection so either button can retry', async () => {
    const b = await bench()
    b.sessionList.set({ ...b.sessionList.getSnapshot(), current: undefined })
    let reject!: (reason: Error) => void
    b.connectHome.mockImplementationOnce(() => new Promise<SessionId>((_, fail) => { reject = fail }))
    const [bottom, files] = b.ctx.slots.entries('conversation.hero.actions')
    const bottomFace = (bottom?.inject as unknown as () => HeroPanelToggleInjected)()
    const filesFace = (files?.inject as unknown as () => HeroPanelToggleInjected)()
    const attempts = [bottomFace.togglePanel(), filesFace.togglePanel()]
    expect(b.connectHome).toHaveBeenCalledOnce()
    reject(new Error('offline'))
    await expect(Promise.allSettled(attempts)).resolves.toEqual([
      expect.objectContaining({ status: 'rejected' }),
      expect.objectContaining({ status: 'rejected' }),
    ])
    await filesFace.togglePanel()
    expect(b.connectHome).toHaveBeenCalledTimes(2)
    expect(b.open).toHaveBeenCalledExactlyOnceWith(SESSION)
    expect(b.toggleHeroPanel).toHaveBeenCalledExactlyOnceWith('workspace-browser-plugin', 'files', SESSION)
  })

  it('does not take selection back if the user switches sessions while connecting', async () => {
    const b = await bench()
    b.sessionList.set({ ...b.sessionList.getSnapshot(), current: undefined })
    let resolve!: (id: SessionId) => void
    b.connectHome.mockImplementationOnce(() => new Promise<SessionId>((done) => { resolve = done }))
    const action = b.ctx.slots.entries('conversation.hero.actions')[1]
    const face = (action?.inject as unknown as () => HeroPanelToggleInjected)()
    const opening = face.togglePanel()
    b.sessionList.set({ ...b.sessionList.getSnapshot(), current: SESSION })
    resolve(SESSION)
    await opening
    expect(b.open).not.toHaveBeenCalled()
    expect(b.toggleHeroPanel).not.toHaveBeenCalled()
  })

  it('abandons a pending Hero panel when New Conversation supersedes its connection', async () => {
    const b = await bench()
    b.sessionList.set({ ...b.sessionList.getSnapshot(), current: undefined })
    let resolveOld!: (id: SessionId) => void
    let resolveNew!: (id: SessionId) => void
    b.connectHome.mockImplementationOnce(() => new Promise<SessionId>((done) => { resolveOld = done }))
      .mockImplementationOnce(() => new Promise<SessionId>((done) => { resolveNew = done }))
    const [bottom, files] = b.ctx.slots.entries('conversation.hero.actions')
    const bottomFace = (bottom?.inject as unknown as () => HeroPanelToggleInjected)()
    const filesFace = (files?.inject as unknown as () => HeroPanelToggleInjected)()
    const staleClick = filesFace.togglePanel()
    b.intent.conversationIntent++
    const currentClick = bottomFace.togglePanel()
    expect(b.connectHome).toHaveBeenCalledTimes(2)
    resolveOld(SESSION)
    await staleClick
    expect(b.open).not.toHaveBeenCalled()
    expect(b.toggleHeroPanel).not.toHaveBeenCalled()
    resolveNew(SESSION)
    await currentClick
    expect(b.open).toHaveBeenCalledExactlyOnceWith(SESSION)
    expect(b.toggleHeroPanel).toHaveBeenCalledExactlyOnceWith('workspace-browser-plugin', 'bottom', SESSION)
  })

  it('keeps the newer Hero connection after the superseded request settles', async () => {
    const b = await bench()
    b.sessionList.set({ ...b.sessionList.getSnapshot(), current: undefined })
    let resolveOld!: (id: SessionId) => void
    let resolveNew!: (id: SessionId) => void
    b.connectHome.mockImplementationOnce(() => new Promise<SessionId>((done) => { resolveOld = done }))
      .mockImplementationOnce(() => new Promise<SessionId>((done) => { resolveNew = done }))
    const action = b.ctx.slots.entries('conversation.hero.actions')[1]
    const face = (action?.inject as unknown as () => HeroPanelToggleInjected)()
    const staleClick = face.togglePanel()
    b.intent.conversationIntent++
    const currentClick = face.togglePanel()
    resolveOld(SESSION)
    await staleClick
    const lastClick = face.togglePanel()
    expect(b.connectHome).toHaveBeenCalledTimes(2)
    resolveNew(SESSION)
    await Promise.all([currentClick, lastClick])
    expect(b.open).toHaveBeenCalledExactlyOnceWith(SESSION)
    expect(b.toggleHeroPanel).toHaveBeenCalledExactlyOnceWith('workspace-browser-plugin', 'files', SESSION)
  })

  it('registers bilingual dictionaries and releases them with the fiber', async () => {
    const { ctx, fiber } = await bench()
    ctx.locale.setLocale('zh')
    const translate = ctx.locale.bind(NS)
    expect(translate('workbench.label')).toBe(zh['workbench.label'])
    ctx.locale.setLocale('en')
    expect(translate('workbench.label')).toBe(en['workbench.label'])
    await fiber.dispose()
    expect(translate('workbench.label')).not.toBe(en['workbench.label'])
  })

  it('keeps English keys identical to the Chinese source', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())
  })
})

describe('ui-open-in-app node half', () => {
  it('keeps an inert Loader seat', () => {
    expect(() => { nodeApply() }).not.toThrow()
  })
})
