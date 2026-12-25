// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComponentType } from 'react'
import React from 'react'
import { createSnapshotStore } from 'coding-client-runtime/client'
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

type ChipProps = { sessionId: string }
type LabelProps = { model: { name: string }; placement: string; sessionId: string }

let Chip: ComponentType<ChipProps>
let Label: ComponentType<LabelProps>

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
    throw new Error(`unexpected require: ${spec}`)
  })
  expect(plugin.inject).toEqual(['slots'])
  plugin.apply({
    slots: {
      inject: (_name: string, factory: () => void) => { factory() },
      register: (options: { name: string }, component: ComponentType<never>) => {
        if (options.name === 'conversation.input.model.options') Chip = component as unknown as ComponentType<ChipProps>
        if (options.name === 'conversation.input.model.label') Label = component as unknown as ComponentType<LabelProps>
        return () => {}
      },
    },
  })
})

beforeEach(() => {
  document.documentElement.lang = 'zh-CN'
  // jsdom 未安装 canvas 原生实现；测试只关心轨道 DOM 与开关行为。
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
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

function renderMenu(initialEnabled = false) {
  let enabled = initialEnabled
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.startsWith('/continuous-mode/api-v2/toggle') && init?.method === 'POST') {
      const body = JSON.parse(typeof init.body === 'string' ? init.body : '') as { enabled: boolean }
      enabled = body.enabled
      return okResponse({
        ok: true,
        state: { sessionId: 's1', enabled, waiting: enabled, phase: 'work' },
      })
    }
    return okResponse({
      ok: true,
      state: { sessionId: 's1', enabled, waiting: false, phase: 'work' },
    })
  })
  vi.stubGlobal('fetch', fetchMock)
  const directory = createSnapshotStore<ModelDirectoryState>(directoryState())
  const renderSlot: React.ComponentProps<typeof ModelSelect>['renderSlot'] = name => (
    name === 'conversation.input.model.options'
      ? React.createElement(Chip, { sessionId: 's1' })
      : name === 'conversation.input.model.label'
        ? React.createElement(Label, { model: { name: 'DeepSeek-V4-Flash' }, placement: 'trigger', sessionId: 's1' })
        : null
  )
  const view = render(<ModelSelect
    locked={false}
    available
    directory={directory}
    load={vi.fn()}
    select={vi.fn(async () => true)}
    t={translator as never}
    renderSlot={renderSlot}
  />)
  fireEvent.click(screen.getByRole('button', { name: /选择模型/ }))
  return { ...view, menu: screen.getByRole('dialog'), fetchMock }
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
    const { container, menu, fetchMock } = renderMenu(false)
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
    const starlight = () => menu.querySelector('.dsh-continuous-chip__starlight')
    await waitFor(() => {
      expect(screen.getByRole('switch', { name: '关闭持续模式' }).getAttribute('aria-checked')).toBe('true')
      expect(starlight()).not.toBeNull()
      expect(starlight()!.querySelector('canvas')).not.toBeNull()
      expect(starlight()!.parentElement).toBe(menu.querySelector('[class*="sliderRow"]'))
    })
    await waitFor(() => {
      expect(screen.getByText('持续')).toBeTruthy()
    })

    fireEvent.click(screen.getByRole('switch', { name: '关闭持续模式' }))
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/continuous-mode/api-v2/toggle',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ sessionId: 's1', enabled: false }),
        }),
      )
      expect(starlight()).toBeNull()
      expect(screen.getByRole('switch', { name: '开启持续模式' }).getAttribute('aria-checked')).toBe('false')
    })
    expect(container.querySelector('[class*="sliderGroup"]')).not.toBeNull()
  })
})
