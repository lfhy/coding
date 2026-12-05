// @vitest-environment jsdom
/**
 * 渠道详情里的密钥分组行：只对登录渠道创建的渠道出现；切换分组时改绑网关上的 key、
 * 重拉该分组的模型目录，并把新目录写回这条渠道的 profile。
 */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChannelGroupRow } from '../src/client/ChannelGroupRow.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

/** 分组行的替身应答。 */
interface SavedStub {
  present: boolean
  groups: { id: string; name: string }[]
  modelsByGroup: Readonly<Record<string, readonly string[]>>
  calls: { path: string; body: unknown }[]
}

let stub: SavedStub
let originalFetch: typeof globalThis.fetch

beforeEach(() => {
  stub = {
    present: true,
    groups: [{ id: '3', name: 'Codex' }, { id: '4', name: 'Claude' }],
    modelsByGroup: { '3': ['gpt-4o', 'claude'], '4': ['claude-opus'] },
    calls: [],
  }
  originalFetch = globalThis.fetch
  const stubFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const path = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    stub.calls.push({ path, body })
    const respond = (value: unknown): Response => new Response(JSON.stringify(value), {
      status: 200, headers: { 'content-type': 'application/json' },
    })
    if (path === '/api/channel-login/saved') {
      return respond(stub.present
        ? { ok: true, value: {
          present: true,
          session: { kind: 'sub2api', baseUrl: 'https://gw.test', accessToken: 'jwt-1', refreshToken: 'r-1' },
          key: { id: '5', secret: 'sk-live-1', name: 'coding', group: '3' },
          groups: stub.groups,
        } }
        : { ok: true, value: { present: false } })
    }
    if (path === '/api/channel-login/models') {
      const group = (body as { group?: string } | undefined)?.group ?? '3'
      return respond({ ok: true, value: {
        key: { id: '5', secret: 'sk-live-1', name: 'coding', group },
        models: stub.modelsByGroup[group] ?? [],
        groups: stub.groups,
      } })
    }
    return new Response('{}', { status: 404 })
  }
  globalThis.fetch = stubFetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
})

/** 渲染分组行；`onModels` 记录写回渠道 profile 的目录。 */
function mount() {
  const written: (readonly string[])[] = []
  const managed: boolean[] = []
  const onModels = vi.fn(async (models: readonly string[]) => {
    written.push(models)
    return undefined
  })
  render(<ChannelGroupRow route="channel-a" t={key => en[key]} disabled={false}
    onModels={onModels} onManaged={(value) => { managed.push(value) }} />)
  return { written, onModels, managed }
}

describe('渠道详情的密钥分组', () => {
  it('登录渠道创建的渠道显示当前分组并上报「由登录托管」，手填渠道不显示这一行', async () => {
    const { managed } = mount()
    await waitFor(() => { expect(managed).toEqual([true]) })
    await waitFor(() => {
      expect(screen.getByRole('button', { name: en.loginGroup }).textContent).toContain('Codex')
    })
    cleanup()

    stub.present = false
    render(<ChannelGroupRow route="channel-b" t={key => en[key]} disabled={false} onModels={async () => undefined} />)
    await waitFor(() => {
      expect(stub.calls.filter(call => call.path === '/api/channel-login/saved').length).toBe(2)
    })
    expect(screen.queryByRole('button', { name: en.loginGroup })).toBeNull()
  })

  it('手填渠道会明确上报「不由登录托管」，详情据此保留密钥字段', async () => {
    stub.present = false
    const managed: boolean[] = []
    render(<ChannelGroupRow route="channel-b" t={key => en[key]} disabled={false}
      onModels={async () => undefined} onManaged={(value) => { managed.push(value) }} />)
    await waitFor(() => { expect(managed).toEqual([false]) })
  })

  it('切换分组时改绑网关上的 key，并把新目录写回渠道 profile', async () => {
    const { written } = mount()
    await waitFor(() => { expect(screen.getByRole('button', { name: en.loginGroup })).toBeTruthy() })
    fireEvent.click(screen.getByRole('button', { name: en.loginGroup }))
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Claude' }))

    await waitFor(() => { expect(written).toEqual([['claude-opus']]) })
    const rebind = stub.calls.findLast(call => call.path === '/api/channel-login/models')
    expect(rebind?.body).toMatchObject({ route: 'channel-a', group: '4', key: { id: '5' } })
    // 触发按钮跟着显示新分组。
    expect(screen.getByRole('button', { name: en.loginGroup }).textContent).toContain('Claude')
  })

  it('网关拒绝改绑时给出诊断，不写回渠道目录', async () => {
    globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
      const path = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (path === '/api/channel-login/saved') {
        return new Response(JSON.stringify({ ok: true, value: {
          present: true,
          session: { kind: 'sub2api', baseUrl: 'https://gw.test', accessToken: 'jwt-1', refreshToken: 'r-1' },
          key: { id: '5', secret: 'sk-live-1', name: 'coding', group: '3' },
          groups: stub.groups,
        } }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({ ok: false, reason: 'login-required' }), { status: 200 })
    }
    const { written } = mount()
    await waitFor(() => { expect(screen.getByRole('button', { name: en.loginGroup })).toBeTruthy() })
    fireEvent.click(screen.getByRole('button', { name: en.loginGroup }))
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Claude' }))
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(en.loginGroupFailed)
    })
    expect(written).toEqual([])
  })

  it('目标分组没有模型时把 key 切回原分组并提示', async () => {
    stub.modelsByGroup = { '3': ['gpt-4o', 'claude'], '4': [] }
    const { written } = mount()
    await waitFor(() => { expect(screen.getByRole('button', { name: en.loginGroup })).toBeTruthy() })
    fireEvent.click(screen.getByRole('button', { name: en.loginGroup }))
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Claude' }))

    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(en.loginGroupEmpty) })
    // 不写空目录；网关上的 key 被切回原分组。
    expect(written).toEqual([])
    expect(stub.calls.findLast(call => call.path === '/api/channel-login/models')?.body).toMatchObject({ group: '3' })
    expect(screen.getByRole('button', { name: en.loginGroup }).textContent).toContain('Codex')
  })

  it('设置只读时不接受切换', async () => {
    render(<ChannelGroupRow route="channel-a" t={key => en[key]} disabled onModels={async () => undefined} />)
    await waitFor(() => {
      expect(screen.getByRole<HTMLButtonElement>('button', { name: en.loginGroup })).toBeTruthy()
    })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.loginGroup }).disabled).toBe(true)
  })
})
