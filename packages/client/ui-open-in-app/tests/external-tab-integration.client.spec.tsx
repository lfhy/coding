// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { useEffect } from 'react'
import * as React from 'react'
import * as jsx from 'react/jsx-runtime'
import * as primitives from 'coding-client-ui-primitives'
import * as runtimeExports from 'coding-client-runtime/client'
import { createClientModuleSystem, type ClientModuleLoaderTarget, type DshWindow } from 'coding-client-modules/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { SlotTestRuntime } from 'coding-client-test-runtime'
import { LocaleRuntime } from 'coding-client-locale/client'
import { createSnapshotStore } from 'coding-client-runtime/client'
import type { PropsRuntime } from 'coding-client-ui-slots'
import { apply, inject, type SidebarRightTabInfo } from '../src/client/index.ts'

let runtime: SlotTestRuntime | undefined

afterEach(async () => {
  cleanup()
  await runtime?.dispose()
  runtime = undefined
  vi.unstubAllGlobals()
})

async function bench() {
  runtime = await SlotTestRuntime.create()
  const locale = new LocaleRuntime(runtime.ctx)
  locale.setLocale('zh')
  runtime.provide('locale', locale)
  runtime.slots.installLocale(locale)
  const openWorkbench = vi.fn()
  runtime.provide('layout', {
    openWorkbench, closeWorkbench: vi.fn(), toggleWorkbenchFullscreen: vi.fn(),
    toggleWorkbenchBottom: vi.fn(), closeWorkbenchBottom: vi.fn(),
    workbench: () => createSnapshotStore({ open: true, fullscreen: false, bottomOpen: false, floating: false }),
  })
  const first = await runtime.sessions.add({ id: 'external-first' })
  const second = await runtime.sessions.add({ id: 'external-second' }, { current: false })
  await runtime.declare({ workbench: { kind: 'single', scope: 'root' } })
  runtime.provide('connection', { api: { workspace: { gitHistory: vi.fn() } } })
  await runtime.mount({ inject: [...inject], apply })
  const workbench = runtime.renderSlot('workbench', {
    shown: true, fullscreen: false, bottomOpen: false,
  })
  return { runtime, workbench, first, second, openWorkbench }
}

describe('外部工作台标签的真实插件与 slot 装配', () => {
  it('引导入口和新增入口绘制 keyed 内容、可选标题，并按 Session 与显隐保留及卸载清理', async () => {
    const b = await bench()
    const mounted = vi.fn()
    const unmounted = vi.fn()
    type BodyProps = PropsRuntime<'sidebar.right.pane.tab'>
    type TitleProps = PropsRuntime<'sidebar.right.pane.tab.title'>
    function NoteBody(props: BodyProps) {
      const owner = props.useTabInfo()
      useEffect(() => {
        mounted(props.sessionId, owner.tab.id)
        return () => { unmounted(props.sessionId, owner.tab.id) }
      }, [owner.tab.id, props.sessionId])
      return <article data-testid="extension-body" data-session={props.sessionId}
        data-instance={owner.tab.id} data-shown={owner.shown}>
        {owner.tab.address}
      </article>
    }
    function NoteTitle(props: TitleProps) {
      return <span>插件标题：{props.useTabInfo().tab.name}</span>
    }
    const contribution = await b.runtime.mount({
      inject: ['slots', 'sidebarRightTabs'],
      apply(ctx: Context) {
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: 'fixture.notes', kind: 'notes', title: () => '笔记', keepMounted: true,
          guide: [{ id: 'open-note', order: 10, title: () => '打开笔记' }],
        }), 'test: notes definition')
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: 'fixture.plain', kind: 'plain', title: () => '普通标签',
          guide: [{ id: 'open-plain', order: 20, title: () => '打开普通标签' }],
        }), 'test: plain definition')
        ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab', key: 'fixture.notes',
        }, NoteBody))
        ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab.title', key: 'fixture.notes',
        }, NoteTitle))
        ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab', key: 'fixture.plain',
        }, ({ tab }: BodyProps) => <article data-testid="plain-body">{tab.address}</article>))
      },
    })

    expect(b.workbench.view.getByRole('button', { name: '打开笔记' })).toBeTruthy()
    fireEvent.click(b.workbench.view.getByRole('button', { name: '打开笔记' }))
    const titled = b.workbench.view.getByRole('tab', { name: '插件标题：笔记' })
    const firstBody = b.workbench.view.getByTestId('extension-body')
    expect(firstBody.textContent).toBe('sidebar://notes')
    expect(firstBody.dataset.session).toBe(b.first)
    expect(firstBody.dataset.shown).toBe('true')
    expect(titled.getAttribute('aria-controls')).toBe(firstBody.closest('[role="tabpanel"]')?.id)
    expect(b.openWorkbench).toHaveBeenLastCalledWith(b.first)

    fireEvent.click(b.workbench.view.getByRole('button', { name: '添加工作台标签' }))
    expect(b.workbench.view.getByTestId('extension-body')).toBe(firstBody)
    expect(firstBody.dataset.shown).toBe('false')
    fireEvent.click(b.workbench.view.getByRole('button', { name: '打开普通标签' }))
    expect(b.workbench.view.getByRole('tab', { name: '普通标签' })).toBeTruthy()
    expect(b.workbench.view.getByTestId('plain-body').textContent).toBe('sidebar://plain')
    expect(firstBody.isConnected).toBe(true)
    expect(firstBody.closest('[role="tabpanel"]')?.hasAttribute('hidden')).toBe(true)
    b.workbench.update({ shown: false, fullscreen: false, bottomOpen: false })
    expect(firstBody.isConnected).toBe(true)
    expect(firstBody.dataset.shown).toBe('false')
    b.workbench.update({ shown: true, fullscreen: false, bottomOpen: false })

    await b.runtime.sessions.setCurrent(b.second)
    expect(b.workbench.view.queryByTestId('extension-body')).toBeNull()
    expect(b.workbench.view.queryByRole('tab', { name: '普通标签' })).toBeNull()
    fireEvent.click(b.workbench.view.getByRole('button', { name: '打开笔记' }))
    const secondBody = b.workbench.view.getByTestId('extension-body')
    expect(secondBody.dataset.session).toBe(b.second)
    expect(secondBody).not.toBe(firstBody)
    expect(secondBody.dataset.instance).toBe(firstBody.dataset.instance)
    expect(unmounted).toHaveBeenCalledWith(b.first, firstBody.dataset.instance)
    await b.runtime.sessions.setCurrent(b.first)
    expect(b.workbench.view.getByRole('tab', { name: '普通标签' })).toBeTruthy()
    expect(b.workbench.view.getByTestId('extension-body').dataset.session).toBe(b.first)

    fireEvent.click(b.workbench.view.getByRole('button', { name: '关闭 笔记' }))
    expect(b.workbench.view.queryByTestId('extension-body')).toBeNull()
    expect(b.workbench.view.getByRole('tab', { name: '普通标签' })).toBeTruthy()
    await contribution.dispose()
    expect(b.workbench.view.queryByRole('tab', { name: '普通标签' })).toBeNull()
    expect(b.workbench.view.queryByRole('button', { name: '打开笔记' })).toBeNull()
    expect(b.workbench.view.queryByRole('button', { name: '打开普通标签' })).toBeNull()
    expect(b.runtime.slots.entries('sidebar.right.pane.tab')).toEqual([])
    expect(b.runtime.slots.entries('sidebar.right.pane.tab.title')).toEqual([])
    await b.runtime.sessions.setCurrent(b.second)
    expect(b.workbench.view.queryByRole('tab', { name: '插件标题：笔记' })).toBeNull()
    expect(mounted).toHaveBeenCalledWith(b.first, expect.any(String))
    expect(mounted).toHaveBeenCalledWith(b.second, expect.any(String))
  })

  it('新标签入口允许官方风格的自定义按钮、更多菜单与标签菜单，控件使用发起标签的上下文', async () => {
    const b = await bench()
    const surface = b.runtime.ctx.sidebarRight
    const plugin = await b.runtime.mount({
      inject: ['slots', 'sidebarRightTabs'],
      apply(ctx: Context) {
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: 'official.sample', kind: 'sample', title: () => '样例',
          guide: [{ id: 'new', order: 15, title: () => '样例按钮' }],
        }), 'test: sample')
        ctx.slots.inject('sidebar.right.tab.guide.entry', () => ctx.slots.register({
          name: 'sidebar.right.tab.guide.entry', key: 'official.sample',
        }, ({ useTabInfo, entryId, kind }: PropsRuntime<'sidebar.right.tab.guide.entry'>) => {
          const { tab } = useTabInfo()
          return <button onClick={() => { tab.actions.openTab(kind, { replaceTab: true, params: { entryId } }) }}>
            定制入口 {tab.kind}
          </button>
        }))
        ctx.slots.inject('sidebar.right.tab.guide.actions', () => ctx.slots.register({
          name: 'sidebar.right.tab.guide.actions', id: 'sample.pins',
        }, ({ entries, onPinnedChange, onDismiss }: PropsRuntime<'sidebar.right.tab.guide.actions'>) =>
          <>{entries.map(entry => <button key={entry.id} type="button" onClick={() => {
            onPinnedChange(entry.id, !entry.pinned)
            onDismiss()
          }}>{entry.pinned ? '隐藏' : '显示'}{entry.label}</button>)}</>))
        ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab', key: 'official.sample',
        }, ({ useTabInfo }: PropsRuntime<'sidebar.right.pane.tab'>) => {
          const { tab } = useTabInfo()
          return <output>{JSON.stringify(tab.navigation.params)}</output>
        }))
        ctx.slots.inject('sidebar.right.tab.menu.item', () => ctx.slots.register({
          name: 'sidebar.right.tab.menu.item', id: 'sample.inspect',
        }, ({ tab, dismiss }: PropsRuntime<'sidebar.right.tab.menu.item'>) =>
          <button type="button" onClick={dismiss}>查看 {tab.kind}</button>))
      },
    })
    const view = b.workbench.view
    const guide = () => view.getByRole('button', { name: '定制入口 guide' })
    expect(guide()).toBeDefined()
    fireEvent.click(view.getByRole('button', { name: '更多' }))
    fireEvent.click(screen.getByRole('button', { name: '隐藏样例按钮' }))
    expect(view.queryByRole('button', { name: '定制入口 guide' })).toBeNull()
    fireEvent.click(view.getByRole('button', { name: '更多' }))
    fireEvent.click(screen.getByRole('button', { name: '显示样例按钮' }))
    fireEvent.click(guide())
    expect(view.getByText('{"entryId":"new"}')).toBeTruthy()
    expect(surface.tabsIn(b.first).map(item => item.kind)).toEqual(['sample'])
    fireEvent.contextMenu(view.getByRole('tab', { name: '样例' }))
    fireEvent.click(screen.getByRole('button', { name: '查看 sample' }))
    expect(screen.queryByRole('menu')).toBeNull()
    await plugin.dispose()
    await b.runtime.mount({
      inject: ['slots'],
      apply(ctx: Context) {
        ctx.slots.inject('sidebar.right.tab.guide', () => ctx.slots.register({
          name: 'sidebar.right.tab.guide', select: () => ({}),
        }, ({ useTabInfo }: PropsRuntime<'sidebar.right.tab.guide'>) => <p>当前入口 {useTabInfo().tab.kind}</p>))
      },
    })
    act(() => { b.workbench.update({ shown: false, fullscreen: false, bottomOpen: false }) })
    act(() => { b.workbench.update({ shown: true, fullscreen: false, bottomOpen: false }) })
    expect(await view.findByText('当前入口 guide')).toBeTruthy()
  })

  it('后台懒加载、预挂载、标题可见性与关闭信号彼此独立', async () => {
    const b = await bench()
    const observed = new Map<string, SidebarRightTabInfo>()
    const refresh = vi.fn()
    const surface = b.runtime.ctx.sidebarRight
    const plugin = await b.runtime.mount({
      inject: ['slots', 'sidebarRightTabs'],
      apply(ctx: Context) {
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: 'fixture.docs', kind: 'docs', multiple: true, keepMounted: true, patterns: ['*.md'],
          title: address => address.split('/').at(-1) ?? '文档',
        }), 'test: keep')
        ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab', key: 'fixture.docs',
        }, ({ useTabInfo }: PropsRuntime<'sidebar.right.pane.tab'>) => {
          const info = useTabInfo()
          observed.set(info.tab.title, info)
          useEffect(() => info.tab.actions.bindCommands({ refresh }), [info.tab.actions])
          return <output>{info.tab.contentId}</output>
        }))
      },
    })
    const start = surface.active()
    act(() => {
      surface.openResource('dsh-resource://file/a.md', { openMode: 'background-lazy' })
      surface.openResource('dsh-resource://file/b.md', { openMode: 'background-eager' })
    })
    expect(surface.active()).toEqual(start)
    expect(observed.has('a.md')).toBe(false)
    expect(observed.get('b.md')?.tab.visible).toBe(false)
    const first = surface.tabsIn(b.first).find(tab => tab.title === 'a.md')
    if (!first) throw new Error('后台标签未登记')
    act(() => { surface.focus(first.id) })
    const live = observed.get('a.md')
    if (!live) throw new Error('选中后标签未挂载')
    expect(live.tab.visible).toBe(true)
    expect(surface.refresh(b.first, first.id)).toBe(true)
    expect(refresh).toHaveBeenCalledOnce()
    act(() => { surface.openResource('dsh-resource://file/a.md', { params: { line: 12 } }) })
    expect(observed.get('a.md')?.tab.navigation).toMatchObject({ revision: 1, params: { line: 12 } })
    expect(observed.get('a.md')?.tab.actions).toBe(live.tab.actions)
    await b.runtime.sessions.setCurrent(b.second)
    expect(live.tab.signal.aborted).toBe(false)
    const other = surface.active()
    act(() => { live.tab.actions.openResource('dsh-resource://file/c.md') })
    expect(surface.active()).toEqual(other)
    expect(surface.tabsIn(b.first).some(tab => tab.title === 'c.md')).toBe(true)
    act(() => { live.tab.actions.close() })
    expect(live.tab.signal.aborted).toBe(true)
    live.tab.actions.openResource('dsh-resource://file/stale.md')
    expect(surface.tabsIn(b.first).some(tab => tab.title === 'stale.md')).toBe(false)
    expect(surface.refresh(b.first, first.id)).toBe(false)
    await plugin.dispose()
    expect(observed.get('b.md')?.tab.signal.aborted).toBe(true)
  })

  it('通过 Coding 加载器运行原版 dsh 0.4 浏览器插件，导航、标题、样式和回收共用真实接口', async () => {
    const b = await bench()
    const id = '@deepseek-ai/dsh-client-ui-sidebar-browser'
    const target: ClientModuleLoaderTarget = {
      mode: 'queue', pendingQueue: [],
      load: (entry) => { target.pendingQueue.push(entry) },
      create: options => createClientModuleSystem(target, { id: 'coding-client-modules', exports: {} }, options),
    }
    const host = window as DshWindow
    host.__ModuleLoader__ = target
    const loader = target.create({
      boot: { rev: 'test', entries: [] },
      staticModules: { 'react': React, 'react/jsx-runtime': jsx, 'coding-client-ui-primitives': primitives },
    })
    target.load({ id: 'coding-client-runtime', factory: () => runtimeExports })
    try {
      // 执行 npm 包发布的注册脚本，不替换其 apply、渲染器、状态或页面控制器。
      await import('@deepseek-ai/dsh-client-ui-sidebar-browser/client')
      const plugin = await loader.import(id) as { inject: string[]; apply(ctx: Context): void }
      const contribution = await b.runtime.mount(plugin)
      const { sidebarRight, sidebarRightTabs } = b.runtime.ctx
      expect(sidebarRightTabs.get('browser')?.id).toBe(id)
      expect(loader.loadCache.get(id)?.styles).toContain(`${id}/src/client/view/Browser.module.css`)
      expect(document.querySelector(`style[data-plugin="${id}"]`)?.textContent).toContain('toolbar')
      const view = b.workbench.view
      fireEvent.click(await view.findByRole('button', { name: /浏览器.*浏览网页/u }))
      const input = await view.findByRole('textbox', { name: '输入 HTTP(S) 地址' })
      expect(view.getByRole('tab', { name: '浏览器' })).toBeTruthy()
      const first = sidebarRight.active()
      if (!first) throw new Error('缺少浏览器标签')
      expect(input).toHaveProperty('value', '')
      const url = 'https://example.invalid/fixture'
      act(() => { sidebarRight.openTab('browser', { params: { url } }) })
      const second = sidebarRight.active()
      if (!second) throw new Error('缺少第二个浏览器标签')
      expect(second.id).not.toBe(first.id)
      expect(second.contentId).not.toBe(first.contentId)
      expect(sidebarRight.openTabs.getSnapshot().filter(row => row.kind === 'browser')).toHaveLength(2)
      await waitFor(() => { expect(view.getByRole('textbox', { name: '输入 HTTP(S) 地址' })).toHaveProperty('value', url) })
      await waitFor(() => { expect(document.querySelector('iframe')?.getAttribute('src')).toBe(url) })
      act(() => { sidebarRight.focus(first.id) })
      expect(view.getByRole('textbox', { name: '输入 HTTP(S) 地址' })).toHaveProperty('value', '')
      act(() => { sidebarRight.close(second.id) })
      expect(sidebarRight.openTabs.getSnapshot().filter(row => row.kind === 'browser')).toHaveLength(1)
      await contribution.dispose()
      expect(sidebarRightTabs.get('browser')).toBeUndefined()
      expect(sidebarRight.openTabs.getSnapshot().some(row => row.kind === 'browser')).toBe(false)
      expect(view.queryByRole('textbox', { name: '输入 HTTP(S) 地址' })).toBeNull()
    } finally {
      loader.invalidate(id)
      delete host.__ModuleLoader__
    }
    expect(document.querySelector(`style[data-plugin="${id}"]`)).toBeNull()
  })
})
