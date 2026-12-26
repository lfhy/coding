// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComponentType } from 'react'
import React from 'react'
import { createSnapshotStore } from 'coding-client-runtime/client'
import { Icon } from 'coding-client-ui-icons'
import type { ModelDirectoryState } from '../src/client/directory.ts'
import { ModelSelect } from '../src/client/ModelSelect.tsx'
import { zh } from '../src/client/locales.ts'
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

function renderMenu(initialEnabled = false, phase = 'work') {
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
      state: { sessionId: 's1', enabled, fastMode, waiting: enabled, phase },
    })
  })
  vi.stubGlobal('fetch', fetchMock)
  const directory = createSnapshotStore<ModelDirectoryState>(directoryState())
  const renderSlot: React.ComponentProps<typeof ModelSelect>['renderSlot'] = (name, owner) =>
    React.createElement(name === 'conversation.input.model.options' ? Chip : Label, { ...owner, sessionId: 's1' })
  const load = vi.fn()
  const select = vi.fn(async () => true)
  const view = render(<ModelSelect
    locked={false}
    available
    directory={directory}
    load={load}
    select={select}
    t={translator as never}
    renderSlot={renderSlot}
  />)
  fireEvent.click(screen.getByRole('button', { name: /选择模型/ }))
  return { ...view, menu: screen.getByRole('dialog'), fetchMock, load, select }
}

describe('模型菜单中的持续模式开关', () => {
  it('关闭时原生滑杆右侧只有 ∞ 开关，没有重复的 Max、拖动说明或第二条滑杆', () => {
    const { menu } = renderMenu(false)
    expect(within(menu).getAllByRole('slider')).toHaveLength(1)
    expect(within(menu).getAllByText('Max')).toHaveLength(1)
    expect(within(menu).queryByText(/拖动调节强度/)).toBeNull()
    expect(menu.querySelector('.dsh-continuous-chip__track')).toBeNull()

    const infinity = within(menu).getByRole('switch', { name: '开启持续模式' })
    const rail = menu.querySelector('[class*="sliderRail"]')
    expect(rail).not.toBeNull()
    expect(infinity.parentElement).toBe(rail!.parentElement)
    expect(menu.querySelector('[class*="sliderRow"]')).not.toBeNull()
  })

  it('点击右侧 ∞ 开启持续模式并切换为星光轨道与持续标记，再次点击恢复原生滑杆', async () => {
    const { menu, fetchMock, load, select } = renderMenu(false)
    fireEvent.click(within(menu).getByRole('switch', { name: '开启持续模式' }))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/continuous-mode/api-v2/toggle',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ sessionId: 's1', enabled: true }),
        }),
      )
    })
    expect(screen.getByRole('dialog')).toBe(menu)
    expect(screen.getByRole('switch', { name: '关闭持续模式' }).getAttribute('aria-checked')).toBe('true')
    expect(menu.querySelector('canvas')).toBeNull()
    expect(within(menu).queryByRole('slider')).toBeNull()
    expect(within(menu).queryByText('Max')).toBeNull()
    expect(within(menu).getByText('Persistent', { selector: 'strong' })).toBeTruthy()
    const trigger = screen.getByRole('button', { name: /选择模型，当前 DeepSeek-V4-Flash，推理等级 Persistent/ })
    expect(trigger.textContent).toBe('DeepSeek-V4-FlashPersistent')
    fireEvent.click(trigger)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trigger.textContent).toBe('DeepSeek-V4-FlashPersistent')
    fireEvent.click(trigger)
    expect(screen.getByRole('switch', { name: '关闭持续模式' })).toBeTruthy()

    load.mockClear()
    fireEvent.click(screen.getByRole('switch', { name: '关闭持续模式' }))
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/continuous-mode/api-v2/toggle',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ sessionId: 's1', enabled: false }),
        }),
      )
      expect(screen.getByRole('switch', { name: '开启持续模式' }).getAttribute('aria-checked')).toBe('false')
    })
    await waitFor(() => { expect(load).toHaveBeenCalledOnce() })
    expect(select).not.toHaveBeenCalled()
    expect(screen.getByRole('slider').getAttribute('aria-valuetext')).toBe('Max')
    expect(screen.queryByText('Persistent')).toBeNull()
  })

  it('复核阶段保留提示，右上角先退出持续模式再重置为模型默认档位', async () => {
    const { menu, fetchMock, select } = renderMenu(true, 'audit')
    const infinity = await within(menu).findByRole('switch', { name: '关闭持续模式' })
    expect(infinity.title).toContain('独立复查与打磨')
    expect(within(menu).getByText('Persistent')).toBeTruthy()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const reset = within(menu).getByRole('button', { name: '重置为默认' })
    fireEvent.focus(reset)
    expect(screen.getByRole('tooltip').textContent).toBe('重置为默认')
    fireEvent.click(reset)
    expect(screen.queryByRole('tooltip')).toBeNull()
    await waitFor(() => { expect(within(menu).getByRole('slider').getAttribute('aria-valuetext')).toBe('Max') })
    expect(select).toHaveBeenCalledWith({ provider: 'deepseek-official', model: 'deepseek-v4-flash' })
    expect(fetchMock).toHaveBeenLastCalledWith('/continuous-mode/api-v2/toggle',
      expect.objectContaining({ body: JSON.stringify({ sessionId: 's1', enabled: false }) }))
  })

  it('开启失败时菜单与触发器一起回到原生档位', async () => {
    const { menu, fetchMock } = renderMenu()
    fetchMock.mockRejectedValueOnce(new Error('连接失败'))
    fireEvent.click(within(menu).getByRole('switch', { name: '开启持续模式' }))
    await waitFor(() => { expect(within(menu).getByRole('switch').title).toBe('连接失败') })
    expect(within(menu).getByRole('slider').getAttribute('aria-valuetext')).toBe('Max')
    expect(screen.getByRole('button', { name: /选择模型，当前 .*推理等级 Max/ })).toBeTruthy()
    expect(screen.queryByText('Persistent')).toBeNull()
  })

  it('等待切换时保留弹层和开关焦点，重复点击不再发请求', async () => {
    const { menu, fetchMock } = renderMenu()
    const request = Promise.withResolvers<Response>()
    fetchMock.mockImplementationOnce(async () => request.promise)
    const infinity = within(menu).getByRole('switch')
    fireEvent.mouseDown(infinity, { button: 0 })
    fireEvent.click(infinity)
    expect(document.activeElement).toBe(infinity)
    expect(infinity.getAttribute('aria-disabled')).toBe('true')
    expect(within(menu).getByText('Persistent')).toBeTruthy()
    fireEvent.click(infinity)
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)

    request.resolve(okResponse({ ok: true, state: { sessionId: 's1', enabled: true, fastMode: false, phase: 'work' } }))
    await waitFor(() => { expect(infinity.getAttribute('aria-disabled')).toBe('false') })
    expect(screen.getByRole('dialog')).toBe(menu)
    expect(document.activeElement).toBe(infinity)
  })

  it('闪电独立控制快速模式，切换持续模式时保持点亮，不提交模型档位', async () => {
    const { menu, fetchMock, select } = renderMenu()
    const fast = within(menu).getByRole('button', { name: '快速模式' })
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
    fireEvent.click(within(menu).getByRole('switch'))
    await waitFor(() => { expect(fast.getAttribute('aria-disabled')).toBe('false') })
    expect(fast.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(fast)
    await waitFor(() => { expect(fast.getAttribute('aria-disabled')).toBe('false') })
    expect(fast.getAttribute('aria-pressed')).toBe('false')
    expect(within(menu).getByText('Persistent')).toBeTruthy()
    expect(select).not.toHaveBeenCalled()
  })
})
