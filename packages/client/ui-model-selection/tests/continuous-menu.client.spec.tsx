// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComponentType } from 'react'
import type { ModelSelection } from 'coding-api-remotes/client'
import React from 'react'
import { createSnapshotStore, type SessionId } from 'coding-client-runtime/client'
import { bindSnapshotSelector, conversationSnapshot, makeTranslate } from 'coding-client-test-runtime'
import { Icon } from 'coding-client-ui-icons'
import type { ModelDirectoryState } from '../src/client/directory.ts'
import { ModelSelect } from '../src/client/ModelSelect.tsx'
import { createModeTimerStore, PersistentTimerDock } from '../src/client/PersistentTimer.tsx'
import { en, zh } from '../src/client/locales.ts'
import { zh as commonZh } from 'coding-client-locale/src/locales/zh.ts'

interface PluginExports {
  inject: string[]
  apply: (ctx: unknown) => void
}

interface Handoff {
  id: string
  factory: (require: (spec: string) => unknown) => PluginExports
}

type Win = { __ModuleLoader__?: { load(h: Handoff): void } }

type SessionEntry = ComponentType<{ sessionId: string }>
let Chip: SessionEntry
let Label: SessionEntry

beforeAll(() => {
  let handoff: Handoff | undefined
  ;(window as Win).__ModuleLoader__ = {
    load(h) {
      handoff = h
    },
  }
  // 该入口本身是投递到 window.__ModuleLoader__ 的纯 JS 脚本，与浏览器按文本加载的方式一致。
  const source = readFileSync(resolve('packages/experimental/continuous-mode/src/client/index.ts'), 'utf8')
  // oxlint-disable-next-line typescript/no-implied-eval, typescript/no-unsafe-call
  new Function('window', source)(window)
  delete (window as Win).__ModuleLoader__
  expect(handoff).toBeDefined()
  expect(handoff!.id).toBe('coding-continuous-mode')
  const plugin = handoff!.factory((spec) => {
    if (spec === 'react') return React
    if (spec === 'coding-client-ui-icons') return { Icon }
    throw new Error(`unexpected require: ${spec}`)
  })
  expect(plugin.inject).toEqual(['slots'])
  plugin.apply({
    slots: {
      inject: (_name: string, factory: () => void) => { factory() },
      register: (options: { name: string }, component: SessionEntry) => {
        if (options.name === 'conversation.input.model.options') Chip = component
        if (options.name === 'conversation.input.model.label') Label = component
        return () => {}
      },
    },
  })
})

beforeEach(() => {
  document.documentElement.lang = 'zh-CN'
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function translator(key: string, params?: Record<string, unknown>): string {
  const template = (zh as Record<string, string>)[key] ?? (commonZh as Record<string, string>)[key] ?? key
  return params === undefined
    ? template
    : template.replace(/\{(\w+)\}/g, (match, name: string) => name in params ? String(params[name]) : match)
}

const reasoning = {
  efforts: [
    { id: 'off', name: 'Off' },
    { id: 'high', name: 'High' },
    { id: 'max', name: 'Max' },
  ],
  defaultEffort: 'max',
}

function directoryState(): ModelDirectoryState {
  return {
    current: { provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'max' },
    routable: true,
    groups: [{
      id: 'deepseek-official',
      name: 'DeepSeek',
      models: [{ id: 'deepseek-v4-flash', name: 'DeepSeek-V4-Flash', reasoning }],
    }],
    failures: [],
    status: 'ready',
    error: null,
  }
}

function okResponse(body: unknown) {
  return { ok: true, json: async () => body } as Response
}

function renderMenu(initialEnabled = false, phase = 'work', initial = directoryState()) {
  let enabled = initialEnabled
  let fastMode = false
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (init?.method === 'POST') {
      const body = JSON.parse(typeof init.body === 'string' ? init.body : '') as { enabled: boolean }
      if (url === '/continuous-mode/api-v2/toggle') enabled = body.enabled
      else if (url === '/continuous-mode/api-v2/fast-mode') fastMode = body.enabled
      else throw new Error(`unexpected POST: ${url}`)
    }
    return okResponse({
      ok: true,
      state: { sessionId: 's1', enabled, fastMode, paused: false, elapsedMs: 0, waiting: enabled, phase },
    })
  })
  vi.stubGlobal('fetch', fetchMock)
  const directory = createSnapshotStore<ModelDirectoryState>(initial)
  const clock = createModeTimerStore().create()
  const session = createSnapshotStore(conversationSnapshot('s1' as SessionId))
  const useSession = bindSnapshotSelector(session)
  const renderSlot: React.ComponentProps<typeof ModelSelect>['renderSlot'] = (name, owner) =>
    React.createElement(name === 'conversation.input.model.options' ? Chip : Label, {
      ...owner, sessionId: 's1', useSession,
    })
  const load = vi.fn()
  const select = vi.fn(async (current: ModelSelection) => {
    directory.update((state) => { state.current = current })
    return true
  })
  const view = render(<ModelSelect
    actions={clock.actions}
    locked={false}
    available
    directory={directory}
    load={load}
    select={select}
    t={translator as never}
    renderSlot={renderSlot}
  />)
  fireEvent.click(screen.getByRole('button', { name: /选择模型/ }))
  return { ...view, menu: screen.getByRole('dialog'), fetchMock, load, select, directory, clock, session }
}

function slider(): HTMLInputElement {
  return screen.getByRole('slider', { name: '调整推理等级' })
}

async function slideTo(index: number) {
  const input = slider()
  fireEvent.change(input, { target: { value: String(index) } })
  await act(async () => { fireEvent.pointerUp(input) })
}

describe('模型菜单中的持续模式档位', () => {
  it('开启偏好不提前计时，主会话空闲时仍跟随复核和整改，自动结束后清除计时', async () => {
    vi.useFakeTimers()
    const { fetchMock, clock, session } = renderMenu(true)
    const useStore = bindSnapshotSelector(clock)
    const useSession = bindSnapshotSelector(session)
    function Dock() {
      return <PersistentTimerDock session={useSession(s => s)} useStore={useStore} t={translator} />
    }
    render(<Dock />)
    const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
    await advance(0)
    expect(screen.queryByRole('timer')).toBeNull()
    const running = (value: boolean) => { session.update((s) => { s.running = value }) }
    const next = (elapsedMs: number, phase: string, enabled = true) => {
      fetchMock.mockResolvedValueOnce(okResponse({ ok: true, state: {
        sessionId: 's1', enabled, fastMode: false, paused: false, elapsedMs, phase,
        goal: phase === 'work' ? { phase: 'active' } : null,
      } }))
    }
    next(100, 'work')
    await act(async () => { running(true) })
    expect(screen.getByRole('timer', { name: '持续模式计时' }).textContent).toBe('处理中0秒')
    next(3100, 'work')
    await advance(4000)
    expect(screen.getByText('4秒')).toBeTruthy()
    next(4100, 'audit')
    await act(async () => { running(false) })
    await advance(1000)
    expect(screen.getByText('5秒')).toBeTruthy()
    next(5100, 'work')
    await act(async () => { running(true) })
    await advance(1000)
    expect(screen.getByText('6秒')).toBeTruthy()
    next(0, 'work', false)
    await act(async () => { running(false) })
    expect(screen.queryByRole('timer')).toBeNull()
  })

  it('工作轮中断后保留 Persistent，暂停期间隐藏计时并提示从目标栏恢复', async () => {
    const { menu, session, fetchMock, select, clock } = renderMenu(true)
    await within(menu).findByText('Persistent')
    const useSession = bindSnapshotSelector(session)
    const useStore = bindSnapshotSelector(clock)
    function Dock() {
      return <PersistentTimerDock session={useSession(s => s)} useStore={useStore} t={translator} />
    }
    render(<Dock />)
    const change = async (running: boolean, paused: boolean) => {
      fetchMock.mockResolvedValueOnce(okResponse({ ok: true, state: {
        sessionId: 's1', enabled: true, fastMode: false, paused, elapsedMs: 5000, phase: 'work',
        goal: { phase: paused ? 'paused' : 'active' },
      } }))
      await act(async () => { session.update((state) => { state.running = running }) })
    }
    await change(true, false)
    expect(screen.queryByRole('timer')).toBeTruthy()
    await change(false, true)
    expect(screen.queryByRole('timer')).toBeNull()
    expect(slider().getAttribute('aria-valuetext')).toBe('Persistent')
    expect(slider().title).toContain('目标已暂停')
    expect(slider().title).toContain('目标栏恢复')
    await change(true, false)
    expect(slider().title).toContain('深度工作')
    expect(select).not.toHaveBeenCalled()
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
  })

  it('从服务端起点恢复分钟和小时，切换会话不携带旧任务的秒数', () => {
    vi.useFakeTimers()
    const first = createModeTimerStore().create()
    const second = createModeTimerStore().create()
    first.actions.setTimer({ startedAt: Date.now() - 155_000, background: true })
    const session = conversationSnapshot('first' as SessionId)
    const useStore = bindSnapshotSelector(first)
    const view = render(<PersistentTimerDock session={session} useStore={useStore} t={translator} />)
    expect(screen.getByText('2分钟 35秒')).toBeTruthy()
    act(() => { first.actions.setTimer({ startedAt: Date.now() - 3_723_000, background: true }) })
    expect(screen.getByText('1小时 2分钟 3秒')).toBeTruthy()
    view.rerender(<PersistentTimerDock session={session} useStore={useStore} t={makeTranslate(en)} />)
    expect(screen.getByRole('timer', { name: 'Persistent mode timer' }).textContent).toBe('Working1h 2m 3s')
    view.rerender(<PersistentTimerDock session={{ ...session, removed: true }} useStore={useStore} t={translator} />)
    expect(screen.queryByRole('timer')).toBeNull()
    view.rerender(<PersistentTimerDock session={conversationSnapshot('second' as SessionId)}
      useStore={bindSnapshotSelector(second)} t={translator} />)
    expect(screen.queryByRole('timer')).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('冷恢复时等待会话目录就绪，首次收到模式应答前不展示关闭的开关', async () => {
    const { directory, fetchMock } = renderMenu(true, 'work', {
      ...directoryState(), current: null, status: 'loading', groups: [],
    })
    expect(fetchMock).not.toHaveBeenCalled()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    act(() => { directory.set(directoryState()) })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: /选择模型/ }))
    expect(screen.queryByRole('button', { name: '快速模式' })).toBeNull()
    await screen.findByRole('button', { name: '快速模式' })
    expect(slider().getAttribute('aria-valuetext')).toBe('Persistent')
  })

  it('把 ∞ 放在模型原生档位之后，预览不提交，松开时只开启持续模式', async () => {
    const { menu, fetchMock, select } = renderMenu()
    await within(menu).findByRole('button', { name: '快速模式' })
    const input = slider()
    expect(input.max).toBe('3')
    expect(input.value).toBe('2')
    expect(input.getAttribute('aria-valuetext')).toBe('Max')
    expect(input.getAttribute('aria-description')).toContain('持续模式')
    expect(within(menu).getAllByRole('slider')).toHaveLength(1)
    expect(within(menu).queryByRole('switch')).toBeNull()
    fireEvent.change(input, { target: { value: '3' } })
    expect(within(menu).getByText('Persistent', { selector: 'strong' })).toBeTruthy()
    expect(input.getAttribute('aria-valuetext')).toBe('Persistent')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await act(async () => { fireEvent.pointerUp(input) })
    expect(fetchMock).toHaveBeenLastCalledWith('/continuous-mode/api-v2/toggle', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ sessionId: 's1', enabled: true }),
    }))
    expect(slider()).toBe(input)
    expect(input.title).toContain('等待创建目标')
    expect(within(menu).queryByText('Max')).toBeNull()
    expect(screen.getByRole('button', { name: /选择模型，当前 .*推理等级 Persistent/ }).textContent)
      .toBe('DeepSeek-V4-FlashPersistent')
    await slideTo(3)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(select).not.toHaveBeenCalled()
    const fast = await within(menu).findByRole('button', { name: '快速模式' })
    await act(async () => {
      fast.focus()
      fireEvent.click(fast)
    })
    expect(document.activeElement).toBe(fast)
  })

  it('从 ∞ 预览原生档位可取消，左移一档明确提交 Max，即使目录回显临时提升的 Max', async () => {
    const { menu, fetchMock, select } = renderMenu(true)
    await within(menu).findByText('Persistent')
    const input = slider()
    expect(input.value).toBe('3')
    fireEvent.change(input, { target: { value: '1' } })
    expect(within(menu).getByText('High')).toBeTruthy()
    fireEvent.pointerCancel(input)
    expect(input.value).toBe('3')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(select).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: '2' } })
    await act(async () => { fireEvent.keyUp(input, { key: 'ArrowLeft' }) })
    expect(fetchMock).toHaveBeenLastCalledWith('/continuous-mode/api-v2/toggle',
      expect.objectContaining({ body: JSON.stringify({ sessionId: 's1', enabled: false }) }))
    expect(select).toHaveBeenCalledExactlyOnceWith({
      provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'max',
    })
    expect(slider()).toBe(input)
    expect(input.getAttribute('aria-valuetext')).toBe('Max')
    expect(screen.getByRole('dialog')).toBe(menu)
  })

  it('从 ∞ 直接选中 High 时先等待退出，等待期间保持原面板且不重复提交', async () => {
    const { menu, fetchMock, select } = renderMenu(true)
    await within(menu).findByText('Persistent')
    const input = slider()
    const request = Promise.withResolvers<Response>()
    fetchMock.mockImplementationOnce(async () => request.promise)
    await slideTo(1)
    expect(input.disabled).toBe(true)
    expect(select).not.toHaveBeenCalled()
    expect(within(menu).getByText('High')).toBeTruthy()
    fireEvent.pointerUp(input)
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
    request.resolve(okResponse({ ok: true, state: { sessionId: 's1', enabled: false, fastMode: false, paused: false, elapsedMs: 0, phase: 'work' } }))
    await waitFor(() => { expect(input.disabled).toBe(false) })
    expect(select).toHaveBeenCalledExactlyOnceWith({
      provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'high',
    })
    expect(input.getAttribute('aria-valuetext')).toBe('High')
    expect(screen.getByRole('dialog')).toBe(menu)
  })

  it('复核阶段保留提示，右上角先退出持续模式再重置为模型默认档位', async () => {
    const { menu, fetchMock, select } = renderMenu(true, 'audit')
    await within(menu).findByText('Persistent')
    expect(slider().title).toContain('独立复查与打磨')
    const reset = within(menu).getByRole('button', { name: '重置为默认' })
    fireEvent.focus(reset)
    expect(screen.getByRole('tooltip').textContent).toBe('重置为默认')
    fireEvent.click(reset)
    expect(screen.queryByRole('tooltip')).toBeNull()
    await waitFor(() => { expect(slider().getAttribute('aria-valuetext')).toBe('Max') })
    expect(select).toHaveBeenCalledWith({ provider: 'deepseek-official', model: 'deepseek-v4-flash' })
    expect(fetchMock).toHaveBeenLastCalledWith('/continuous-mode/api-v2/toggle',
      expect.objectContaining({ body: JSON.stringify({ sessionId: 's1', enabled: false }) }))
  })

  it.each([true, false])('切换失败时保持模式、档位和弹层，原持续状态为 %s', async (enabled) => {
    const { menu, fetchMock, select } = renderMenu(enabled)
    await within(menu).findByRole('button', { name: '快速模式' })
    fetchMock.mockRejectedValueOnce(new Error('连接失败'))
    await slideTo(enabled ? 1 : 3)
    expect(slider().title).toBe('连接失败')
    expect(slider().getAttribute('aria-valuetext')).toBe(enabled ? 'Persistent' : 'Max')
    expect(select).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBe(menu)
  })

  it('退出 ∞ 后若模型拒绝新档位，显示实际恢复的档位并允许在原处重试', async () => {
    const { menu, directory, load, select } = renderMenu(true)
    await within(menu).findByText('Persistent')
    load.mockImplementation(() => {
      directory.update((state) => {
        state.current = { provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'high' }
        state.status = 'ready'
        state.error = null
      })
    })
    select.mockImplementationOnce(async () => {
      directory.update((state) => {
        state.status = 'error'
        state.error = '提交档位失败'
      })
      return false
    })
    await slideTo(2)
    expect(screen.getByRole('alert').textContent).toContain('提交档位失败')
    expect(slider().getAttribute('aria-valuetext')).toBe('High')
    await slideTo(2)
    expect(slider().getAttribute('aria-valuetext')).toBe('Max')
    expect(screen.getByRole('dialog')).toBe(menu)
  })

  it('持续期间切到没有档位的模型时仍保留退出操作', async () => {
    const { menu, directory } = renderMenu(true)
    await within(menu).findByText('Persistent')
    act(() => { directory.update((state) => { state.groups = [] }) })
    expect(within(menu).queryByRole('slider')).toBeNull()
    fireEvent.click(within(menu).getByRole('switch', { name: '关闭持续模式' }))
    await waitFor(() => { expect(screen.getByRole('dialog', { name: '选择模型' })).toBeTruthy() })
  })

  it('回退至无推理档位的 Auto 时，仍可查看并关闭继承的闪电', async () => {
    const { menu, directory, select } = renderMenu()
    const fast = await within(menu).findByRole('button', { name: '快速模式' })
    fireEvent.click(fast)
    await waitFor(() => { expect(fast.getAttribute('aria-disabled')).toBe('false') })
    fireEvent.keyDown(menu, { key: 'Escape' })
    act(() => { directory.update((state) => {
      state.current = { provider: 'free', model: 'auto' }
      state.groups = [{ id: 'free', name: 'Free', models: [{ id: 'auto', name: 'Auto' }] }]
    }) })
    fireEvent.click(screen.getByRole('button', { name: /选择模型，当前 Auto/ }))
    const inherited = screen.getByRole('button', { name: '快速模式', pressed: true })
    expect(screen.queryByRole('slider')).toBeNull()
    expect(screen.queryByRole('switch')).toBeNull()
    fireEvent.click(inherited)
    await screen.findByRole('dialog', { name: '选择模型' })
    expect(select).not.toHaveBeenCalled()
  })

  it('闪电独立控制快速模式，切换持续模式时保持点亮，不提交模型档位', async () => {
    const { menu, fetchMock, select } = renderMenu()
    const fast = await within(menu).findByRole('button', { name: '快速模式' })
    expect(fast.getAttribute('aria-pressed')).toBe('false')
    fireEvent.focus(fast)
    expect(screen.getByRole('tooltip').textContent).toBe('1.5 倍速度\n用量更多')
    fireEvent.click(fast)
    expect(screen.queryByRole('tooltip')).toBeNull()
    await waitFor(() => { expect(fast.getAttribute('aria-disabled')).toBe('false') })
    expect(fetchMock).toHaveBeenLastCalledWith('/continuous-mode/api-v2/fast-mode', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ sessionId: 's1', enabled: true }),
    }))
    expect(fast.getAttribute('aria-pressed')).toBe('true')
    expect(within(menu).getByRole('slider').getAttribute('aria-valuetext')).toBe('Max')
    await slideTo(3)
    await waitFor(() => { expect(fast.getAttribute('aria-disabled')).toBe('false') })
    expect(fast.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(fast)
    await waitFor(() => { expect(fast.getAttribute('aria-disabled')).toBe('false') })
    expect(fast.getAttribute('aria-pressed')).toBe('false')
    expect(within(menu).getByText('Persistent')).toBeTruthy()
    expect(select).not.toHaveBeenCalled()
  })
})
