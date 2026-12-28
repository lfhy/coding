/** 真实 Cordis/slot 接线下的外部标签会话隔离与贡献者释放。 */

import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { SlotRegistry } from 'coding-client-runtime/client'
import { LocaleRuntime } from 'coding-client-locale/client'
import type { SessionId } from 'coding-session/types'
import type { createRetainedWorkbenchStore, WorkbenchExternalTab } from '../src/client/store.ts'
import { apply, inject } from '../src/client/index.ts'
import type { SidebarRightTabDefinition } from '../src/client/sidebar-tab-registry.ts'
import type { SidebarRightTabOwnerProps, SidebarRightTabSlotInject } from '../src/client/sidebar-tab-contract.ts'
import type { WorkspaceWorkbenchInjected } from '../src/client/WorkspaceWorkbench.tsx'

const FIRST = 'first-session' as SessionId
const SECOND = 'second-session' as SessionId

async function bench() {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  const disposeRoot = ctx.slots.register({
    name: 'root',
    children: {
      'workbench': { kind: 'single', scope: 'root' },
      'workbench.bottom': { kind: 'single', scope: 'root' },
      'conversation.session.header.utilities': { kind: 'list', scope: 'session' },
      'conversation.hero.actions': { kind: 'list', scope: 'root' },
    },
  } as never, () => null)
  ctx.provide('locale', new LocaleRuntime(ctx))
  let open = true
  let fullscreen = false
  const openWorkbench = vi.fn(() => { open = true; fullscreen = false })
  ctx.provide('layout', {
    openWorkbench, closeWorkbench: () => { open = false }, toggleWorkbench: () => { open = !open },
    workbench: () => ({ getSnapshot: () => ({ open, fullscreen, floating: false, bottomOpen: false }) }),
    toggleWorkbenchFullscreen: () => { fullscreen = !fullscreen }, toggleWorkbenchBottom: vi.fn(),
    closeWorkbenchBottom: vi.fn(), toggleHeroPanel: vi.fn(),
  } as never)
  let current: SessionId | undefined = FIRST
  ctx.provide('sessions', { list: { getSnapshot: () => ({
    current, byId: { [FIRST]: {}, [SECOND]: {} },
  }) } } as never)
  ctx.provide('workspaces', { list: { getSnapshot: () => ({ recentWorkspaceId: undefined }) } } as never)
  ctx.provide('connection', { api: { workspace: { gitHistory: vi.fn() } } } as never)
  const fiber = ctx.plugin({ inject: [...inject], apply })
  await fiber.await()
  const entry = ctx.slots.entries('workbench')[0]
  const store = (entry?.store as ReturnType<typeof createRetainedWorkbenchStore>).create()
  const face = (entry?.inject as unknown as (actions: typeof store.actions) => WorkspaceWorkbenchInjected)(store.actions)
  return { ctx, fiber, store, openWorkbench, entry, face, disposeRoot,
    setCurrent: (sessionId: SessionId | undefined) => { current = sessionId },
  }
}

const definition: SidebarRightTabDefinition = {
  id: 'ext.notes', kind: 'notes', patterns: ['*.md'], title: address => `Notes ${address}`,
  guide: [{ id: 'notes', order: 10, title: () => 'Notes' }],
}

function externalTabs(store: ReturnType<ReturnType<typeof createRetainedWorkbenchStore>['create']>, sessionId: SessionId) {
  return store.getSnapshot().sessions[sessionId]?.tabs.filter((tab): tab is WorkbenchExternalTab => tab.type === 'external') ?? []
}

describe('右侧工作台插件服务', () => {
  it('以 keyed 内容/标题 slot、稳定注册表源和同一位置的 useTabInfo 装配', async () => {
    const { ctx, fiber, store, entry, face } = await bench()
    const content = ctx.slots.snapshot('sidebar.right.pane.tab')
    const title = ctx.slots.snapshot('sidebar.right.pane.tab.title')
    expect(content).toMatchObject([{ name: 'sidebar.right.pane.tab', kind: 'keyed', scope: 'session' }])
    expect(title).toMatchObject([{ name: 'sidebar.right.pane.tab.title', kind: 'keyed', scope: 'session' }])
    const source = face.hooks.sidebarRightTabs
    const initial = source.getSnapshot()
    const notify = vi.fn()
    const unsubscribe = source.subscribe(notify)
    const stop = ctx.sidebarRightTabs.register(definition)
    expect(source.getSnapshot()).not.toBe(initial)
    expect(source.getSnapshot()).toBe(source.getSnapshot())
    expect(source.getSnapshot()).toEqual([definition])
    expect(notify).toHaveBeenCalledOnce()

    ctx.sidebarRight.openTab('notes')
    const tab = externalTabs(store, FIRST)[0]
    if (!tab) throw new Error('缺少已打开的笔记')
    const owner: SidebarRightTabOwnerProps = {
      tab,
      shown: true, tabDomId: 'tab', panelDomId: 'panel', selectTab: vi.fn(), closeTab: vi.fn(),
    }
    const contentInject = entry?.children?.['sidebar.right.pane.tab']?.inject as SidebarRightTabSlotInject
    const titleInject = entry?.children?.['sidebar.right.pane.tab.title']?.inject as SidebarRightTabSlotInject
    const standard = { sessionId: FIRST } as Parameters<typeof contentInject.hooks.tabInfo>[0]
    const body = contentInject.hooks.tabInfo(standard, owner)()
    const titleInfo = titleInject.hooks.tabInfo(standard, owner)()
    expect(body).toMatchObject({ ...owner, panel: { id: 'pane1', isFloating: false }, sidebar: { expanded: true } })
    expect(titleInfo.tab.actions).toBe(body.tab.actions)
    expect(titleInfo.tab.signal).toBe(body.tab.signal)
    expect(body.tab.navigation.address).toBe('sidebar://notes')
    expect(body.tab.visible).toBe(true)
    stop()
    expect(body.tab.signal.aborted).toBe(true)
    expect(source.getSnapshot()).toEqual([])
    expect(notify).toHaveBeenCalledTimes(2)
    unsubscribe()
    await fiber.dispose()
    expect(ctx.slots.snapshot('sidebar.right.pane.tab')).toEqual([])
    expect(ctx.slots.snapshot('sidebar.right.pane.tab.title')).toEqual([])
    expect(ctx.get('sidebarRightTabs')).toBeUndefined()
    expect(ctx.get('sidebarRight')).toBeUndefined()
  })

  it('同种类单实例按 Session 隔离，打开、切换、更新和关闭由 workbench store 处理', async () => {
    const { ctx, fiber, store, openWorkbench } = await bench()
    ctx.sidebarRightTabs.register(definition)
    ctx.sidebarRight.openResourceForSession(FIRST, 'dsh-resource://file/a.md')
    ctx.sidebarRight.openResourceForSession(SECOND, 'dsh-resource://file/b.md')
    ctx.sidebarRight.openResourceForSession(FIRST, 'dsh-resource://file/c.md', { kind: 'notes', params: { line: 4 } })
    expect(externalTabs(store, FIRST)).toMatchObject([{
      definitionId: definition.id, name: 'Notes dsh-resource://file/c.md', params: { line: 4 }, revision: 1,
    }])
    expect(externalTabs(store, SECOND)).toMatchObject([{ address: 'dsh-resource://file/b.md' }])
    const tabId = externalTabs(store, FIRST)[0]?.id ?? ''
    store.actions.setView(FIRST, 'menu')
    ctx.sidebarRight.focusTab(FIRST, tabId)
    expect(store.getSnapshot().sessions[FIRST]?.activeId).toBe(tabId)
    ctx.sidebarRight.updateTab(FIRST, tabId, { address: 'sidebar://editor', name: 'Editor' })
    expect(externalTabs(store, FIRST)[0]).toMatchObject({ name: 'Editor', address: 'sidebar://editor', revision: 2 })
    ctx.sidebarRight.closeTab(FIRST, tabId)
    expect(store.getSnapshot().sessions[FIRST]).toMatchObject({ view: 'menu', tabs: [] })
    expect(externalTabs(store, SECOND)).toHaveLength(1)
    ctx.sidebarRight.openTab('notes')
    expect(externalTabs(store, FIRST)[0]?.address).toBe('sidebar://notes')
    ctx.sidebarRight.openTabForSession(SECOND, 'notes', { params: { line: 8 } })
    expect(externalTabs(store, SECOND)[0]?.params).toEqual({ line: 8 })
    expect(openWorkbench).toHaveBeenCalledTimes(6)
    await fiber.dispose()
  })

  it('多页面目录经会话服务同步到工作台，不重复打开边栏或抢走文件标签焦点', async () => {
    const { ctx, fiber, store, openWorkbench } = await bench()
    ctx.sidebarRightTabs.register({ ...definition, multiple: true })
    ctx.sidebarRight.openTabForSession(FIRST, 'notes')
    const fallbackId = externalTabs(store, FIRST)[0]?.id
    const fallback = { address: 'sidebar://notes', name: 'Notes' }
    const firstPage = { address: 'sidebar://notes/one', name: '第一页', params: { targetId: 'one' } }
    const secondPage = { address: 'sidebar://notes/two', name: '第二页', params: { targetId: 'two' } }
    ctx.sidebarRight.syncTabsForSession(FIRST, { kind: 'notes', fallback, pages: [firstPage] })
    expect(externalTabs(store, FIRST)).toMatchObject([{
      id: fallbackId, definitionId: definition.id, address: firstPage.address, params: firstPage.params, revision: 1,
    }])
    store.actions.openFileManager(FIRST)
    ctx.sidebarRight.syncTabsForSession(FIRST, { kind: 'notes', fallback, pages: [firstPage, secondPage] })
    expect(externalTabs(store, FIRST).map(tab => tab.address)).toEqual([firstPage.address, secondPage.address])
    expect(store.getSnapshot().sessions[FIRST]).toMatchObject({ view: 'files', activeId: 'file-manager' })
    expect(store.getSnapshot().sessions[SECOND]).toBeUndefined()
    expect(openWorkbench).toHaveBeenCalledOnce()
    await fiber.dispose()
  })

  it('目录类型的入口切回已有页面，定向打开复用同一地址的视图', async () => {
    const { ctx, fiber, store } = await bench()
    ctx.sidebarRightTabs.register({ ...definition, multiple: true, reuseAddress: true })
    const fallback = { address: 'sidebar://notes', name: 'Notes' }
    const page = { address: 'sidebar://notes/one', name: '第一页', params: { targetId: 'one' } }
    ctx.sidebarRight.openTabForSession(FIRST, 'notes')
    ctx.sidebarRight.syncTabsForSession(FIRST, { kind: 'notes', fallback, pages: [page] })
    ctx.sidebarRight.openTabForSession(FIRST, 'notes')
    expect(externalTabs(store, FIRST)).toHaveLength(1)
    ctx.sidebarRight.openResourceForSession(FIRST, page.address,
      { kind: 'notes', params: page.params, reuseAddress: true })
    expect(externalTabs(store, FIRST)).toHaveLength(1)
    expect(externalTabs(store, FIRST)[0]?.address).toBe(page.address)
    await fiber.dispose()
  })

  it('未注册、单实例类型或工作台已卸载时忽略目录，不建立会话状态', async () => {
    const { ctx, fiber, store, disposeRoot } = await bench()
    const fallback = { address: 'sidebar://notes', name: 'Notes' }
    const pages = [{ address: 'sidebar://notes/one', name: '第一页', params: { targetId: 'one' } }]
    ctx.sidebarRight.syncTabsForSession(SECOND, { kind: 'notes', fallback, pages })
    ctx.sidebarRightTabs.register(definition)
    ctx.sidebarRight.syncTabsForSession(SECOND, { kind: 'notes', fallback, pages })
    expect(store.getSnapshot().sessions[SECOND]).toBeUndefined()
    disposeRoot()
    ctx.sidebarRightTabs.register({ ...definition, id: 'ext.browser', kind: 'browser', multiple: true })
    ctx.sidebarRight.syncTabsForSession(SECOND, { kind: 'browser', fallback, pages })
    expect(store.getSnapshot().sessions[SECOND]).toBeUndefined()
    await fiber.dispose()
  })

  it('贡献者 fiber 卸载撤销定义并清理各 Session 实例', async () => {
    const { ctx, fiber, store } = await bench()
    const plugin = ctx.plugin({ inject: ['sidebarRightTabs'], apply(child: Context) {
      child.effect(() => child.sidebarRightTabs.register(definition), 'test: external tab')
    } })
    await plugin.await()
    ctx.sidebarRight.openResourceForSession(FIRST, 'dsh-resource://file/a.md')
    await plugin.dispose()
    expect(ctx.sidebarRightTabs.entries()).toEqual([])
    expect(externalTabs(store, FIRST)).toHaveLength(0)
    expect(() => { ctx.sidebarRight.openResourceForSession(FIRST, 'dsh-resource://file/b.md') })
      .toThrow('no registered tab type')
    await fiber.dispose()
  })

  it('extension 临时接管不会清除仍注册的 builtin 标签，撤销后只清 extension 实例', async () => {
    const { ctx, fiber, store } = await bench()
    const builtin: SidebarRightTabDefinition = {
      id: 'builtin.notes', kind: 'notes', priority: 'builtin',
      title: () => 'Built in', patterns: ['*.md'],
    }
    const stopBuiltin = ctx.sidebarRightTabs.register(builtin)
    ctx.sidebarRight.openTab('notes')
    const stopExtension = ctx.sidebarRightTabs.register({ ...definition, multiple: true })
    expect(externalTabs(store, FIRST)).toMatchObject([{ definitionId: 'builtin.notes' }])
    ctx.sidebarRight.openTab('notes')
    expect(externalTabs(store, FIRST)).toHaveLength(2)
    stopExtension()
    expect(externalTabs(store, FIRST)).toMatchObject([{ definitionId: 'builtin.notes' }])
    expect(ctx.sidebarRightTabs.get('notes')).toBe(builtin)
    stopBuiltin()
    expect(externalTabs(store, FIRST)).toHaveLength(0)
    await fiber.dispose()
  })

  it('shadowed builtin 真正注销时清除旧标签，但保留 extension 实例', async () => {
    const { ctx, fiber, store } = await bench()
    const stopBuiltin = ctx.sidebarRightTabs.register({
      id: 'builtin.notes', kind: 'notes', priority: 'builtin', title: () => 'Built in',
    })
    ctx.sidebarRight.openTab('notes')
    const stopExtension = ctx.sidebarRightTabs.register({ ...definition, multiple: true })
    ctx.sidebarRight.openTab('notes')
    expect(externalTabs(store, FIRST).map(tab => tab.definitionId)).toEqual(['builtin.notes', 'ext.notes'])
    stopBuiltin()
    expect(externalTabs(store, FIRST).map(tab => tab.definitionId)).toEqual(['ext.notes'])
    stopExtension()
    await fiber.dispose()
  })

  it('工作台 slot 卸载后拒绝使用旧 store actions', async () => {
    const { ctx, fiber, disposeRoot } = await bench()
    ctx.sidebarRightTabs.register(definition)
    disposeRoot()
    expect(() => { ctx.sidebarRight.openTab('notes') }).toThrow('workbench actions are not wired')
    await fiber.dispose()
  })

  it('openTab 读取实时选中 Session，没有选中会话时明确拒绝', async () => {
    const { ctx, fiber, store, setCurrent } = await bench()
    ctx.sidebarRightTabs.register(definition)
    setCurrent(SECOND)
    ctx.sidebarRight.openTab('notes')
    expect(externalTabs(store, SECOND)).toHaveLength(1)
    expect(externalTabs(store, FIRST)).toHaveLength(0)
    setCurrent(undefined)
    expect(() => { ctx.sidebarRight.openTab('notes') }).toThrow('no current session')
    await fiber.dispose()
  })

  it('同一地址默认复用，显式新建、按 key 的内容和浮窗各有自己的身份', async () => {
    const { ctx, store, fiber } = await bench()
    ctx.sidebarRightTabs.register(definition)
    const side = ctx.sidebarRight
    expect(side.mounted.getSnapshot()).toBe(FIRST)
    side.openResource('dsh-resource://file/a.md')
    const first = side.active()
    if (!first) throw new Error('缺少首个标签')
    side.openResource('dsh-resource://file/a.md', { params: { line: 2 } })
    expect(side.active()?.id).toBe(first.id)
    expect(externalTabs(store, FIRST)[0]?.params).toEqual({ line: 2 })
    side.openResource('dsh-resource://file/a.md', { revealIfOpened: false })
    expect(side.active()?.id).not.toBe(first.id)
    side.openContent('notes', { body: 'one' }, { key: 'chapter/1' })
    const content = side.active()
    expect(content?.contentId).toBe('sidebar://notes/content/chapter%2F1')
    side.openContent('notes', { body: 'two' }, { key: 'chapter/1', destination: 'float' })
    expect(side.active()?.id).toBe(content?.id)
    expect(side.openTabs.getSnapshot()).toHaveLength(3)
    const floating = store.getSnapshot().sessions[FIRST]?.dock.floats[0]
    if (!floating) throw new Error('内容没有移到浮窗')
    side.dock(floating)
    expect(store.getSnapshot().sessions[FIRST]?.dock.floats).toEqual([])
    side.focus(first.id)
    expect(side.active()?.id).toBe(first.id)
    const blocked = side.registerCloseHandler('notes', () => { throw new Error('待保存') })
    expect(() => { side.close(first.id) }).toThrow('待保存')
    expect(side.active()?.id).toBe(first.id)
    blocked()
    const closed = vi.fn()
    side.registerCloseHandler('notes', closed)
    side.close(first.id)
    side.close(first.id)
    expect(closed).toHaveBeenCalledExactlyOnceWith(FIRST, first)
    expect(side.openTabs.getSnapshot()).toHaveLength(2)
    await fiber.dispose()
    expect(side.mounted.getSnapshot()).toBeUndefined()
    expect(side.openTabs.getSnapshot()).toHaveLength(0)
  })

  it('工作台最大化时保留当前展示方式，插件分栏遵守宽度和栏数限制', async () => {
    const { ctx, store, fiber, openWorkbench, face } = await bench()
    ctx.sidebarRightTabs.register(definition)
    const side = ctx.sidebarRight
    side.openTab('notes')
    const first = side.active()
    if (!first) throw new Error('缺少首个标签')
    face.measureSidebar(540)
    expect(side.split()).toBeUndefined()
    face.measureSidebar(910)
    const second = side.split()
    if (!second) throw new Error('缺少第二栏')
    expect(side.split()).toBeUndefined()
    side.openTab('notes', { paneId: second })
    expect(side.active()?.id).not.toBe(first.id)
    expect(externalTabs(store, FIRST)).toHaveLength(2)
    const other = side.active()
    if (!other) throw new Error('缺少第二栏的标签')
    side.openTab('notes', { paneId: second, params: { line: 10 } })
    expect(side.active()?.id).toBe(other.id)
    const layout = ctx.layout.workbench(FIRST)
    expect(layout.getSnapshot().open).toBe(true)
    openWorkbench.mockClear()
    side.enterFullscreen()
    expect(side.isFullscreen()).toBe(true)
    side.openResource('dsh-resource://file/abc.md', { replaceTab: other.id })
    expect(side.isFullscreen()).toBe(true)
    expect(openWorkbench).not.toHaveBeenCalled()
    expect(side.tabsIn(FIRST).some(tab => tab.id === other.id)).toBe(false)
    side.exitFullscreen()
    expect(side.isFullscreen()).toBe(false)
    side.hide(first.id)
    expect(side.isExpanded()).toBe(false)
    expect(side.tabsIn(FIRST)).toHaveLength(2)
    side.toggleExpanded()
    expect(side.isExpanded()).toBe(true)
    await fiber.dispose()
  })
})
