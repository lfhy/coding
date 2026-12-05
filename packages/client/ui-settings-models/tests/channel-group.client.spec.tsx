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
  /** 模拟控制台会话已失效：分组列不出来，重新登录能恢复。 */
  expired: boolean
  /** 让改绑分组失败，并给出控制台自己的说明。 */
  switchFailure?: string
  /** 让刷新分组这一步直接失败。 */
  groupsFailure?: string
  /** 控制台连不上（会话还在，只是请求打不通）。 */
  unreachable?: boolean
}

let stub: SavedStub
let originalFetch: typeof globalThis.fetch

beforeEach(() => {
  stub = {
    present: true,
    groups: [{ id: '3', name: 'Codex' }, { id: '4', name: 'Claude' }],
    modelsByGroup: { '3': ['gpt-4o', 'claude'], '4': ['claude-opus'] },
    calls: [],
    expired: false,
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
      // 只依据 Host 里的设置记录回答；控制台连不上也不影响这一行出现。
      if (!stub.present) return respond({ ok: true, value: { present: false } })
      // 只回缓存，不打网络：切渠道时这一行立刻可用。
      return respond({ ok: true, value: {
        present: true, group: '3', baseUrl: 'https://gw.test',
        groups: stub.expired ? [] : stub.groups,
      } })
    }
    if (path === '/api/channel-login/groups') {
      if (stub.groupsFailure !== undefined) {
        return respond({ ok: false, reason: 'group-listing-failed', message: stub.groupsFailure })
      }
      if (stub.unreachable) {
        return respond({ ok: true, value: { groups: stub.groups, stale: true, reason: 'unreachable' } })
      }
      if (stub.expired) return respond({ ok: true, value: { groups: [], stale: true, reason: 'not-logged-in' } })
      return respond({ ok: true, value: { groups: stub.groups } })
    }
    if (path === '/api/channel-login/open') return respond({ ok: true, value: { opened: true, sessionId: 'settings-channel-login' } })
    if (path === '/api/channel-login/relogin') {
      if (stub.expired) stub.expired = false
      return respond({ ok: true, value: { groups: stub.groups } })
    }
    if (path === '/api/channel-login/models') {
      if (stub.switchFailure !== undefined) {
        return respond({ ok: false, reason: 'key-creation-failed', message: stub.switchFailure })
      }
      const group = (body as { group?: string } | undefined)?.group ?? '3'
      return respond({ ok: true, value: { group, models: stub.modelsByGroup[group] ?? [], groups: stub.groups } })
    }
    return new Response('{}', { status: 404 })
  }
  globalThis.fetch = stubFetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
})

/** 渲染分组行；`onModels` 记录写回渠道 profile 的目录。 */
function mount(managed = true) {
  const written: (readonly string[])[] = []
  const onModels = vi.fn(async (models: readonly string[]) => {
    written.push(models)
    return undefined
  })
  render(<ChannelGroupRow route="channel-a" managed={managed} group="3" t={key => en[key]}
    disabled={false} onModels={onModels} />)
  return { written, onModels }
}

describe('渠道详情的密钥分组', () => {
  it('登录创建的渠道立刻显示当前分组，不等任何请求', async () => {
    mount()
    // 首帧就有标签，切渠道时不会闪一下。
    expect(screen.getByRole('button', { name: en.loginGroup }).textContent).toContain('3')
    await waitFor(() => {
      expect(screen.getByRole('button', { name: en.loginGroup }).textContent).toContain('Codex')
    })
  })

  it('手填渠道不渲染这一行，也不去问 Host', () => {
    mount(false)
    expect(screen.queryByRole('button', { name: en.loginGroup })).toBeNull()
    expect(stub.calls.filter(call => call.path === '/api/channel-login/saved')).toEqual([])
  })

  it('切换分组时改绑网关上的 key，并把新目录写回渠道 profile', async () => {
    const { written } = mount()
    await waitFor(() => { expect(screen.getByRole('button', { name: en.loginGroup })).toBeTruthy() })
    fireEvent.click(screen.getByRole('button', { name: en.loginGroup }))
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Claude' }))

    await waitFor(() => { expect(written).toEqual([['claude-opus']]) })
    const rebind = stub.calls.findLast(call => call.path === '/api/channel-login/models')
    expect(rebind?.body).toEqual({ route: 'channel-a', group: '4' })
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

  it('没有缓存的分组时自动向控制台取一次，不必先点刷新', async () => {
    stub.expired = true
    mount()
    // 缓存为空：组件自己就发一次刷新，用户不用先点按钮。
    await waitFor(() => {
      expect(stub.calls.filter(call => call.path === '/api/channel-login/groups').length).toBe(1)
    })
    await waitFor(() => { expect(screen.getByText(en.loginGroupExpired)).toBeTruthy() })
    // 取不到也不禁用下拉，旁边的刷新与恢复动作都在。
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.loginGroup }).disabled).toBe(false)
    expect(screen.getByRole('button', { name: en.loginGroupRefresh })).toBeTruthy()
    expect(screen.getByRole('button', { name: en.loginGroupRelogin })).toBeTruthy()

    stub.expired = false
    fireEvent.click(screen.getByRole('button', { name: en.loginGroupRefresh }))
    await waitFor(() => { expect(screen.queryByText(en.loginGroupExpired)).toBeNull() })
    fireEvent.click(screen.getByRole('button', { name: en.loginGroup }))
    expect(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Claude' })).toBeTruthy()
  })

  it('切换失败时显示控制台自己的说明，而不是一句笼统的话', async () => {
    stub.switchFailure = 'the console refused the request (HTTP 403): 无权访问 vip 分组'
    mount()
    await waitFor(() => { expect(screen.getByText('Codex')).toBeTruthy() })
    fireEvent.click(screen.getByRole('button', { name: en.loginGroup }))
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Claude' }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toContain('无权访问 vip 分组') })
    // 失败后标签回到原来的分组。
    expect(screen.getByRole('button', { name: en.loginGroup }).textContent).toContain('Codex')
  })

  it('刷新分组失败时仍然给出重新登录的动作', async () => {
    stub.groupsFailure = 'the console refused the request (HTTP 502)'
    mount()
    await waitFor(() => { expect(screen.getByText('Codex')).toBeTruthy() })
    fireEvent.click(screen.getByRole('button', { name: en.loginGroupRefresh }))
    // 报错不能把恢复动作一起藏起来：否则用户没有下一步可点。
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toContain('HTTP 502') })
    expect(screen.getByRole('button', { name: en.loginGroupOpenConsole })).toBeTruthy()
    expect(screen.getByRole('button', { name: en.loginGroupRelogin })).toBeTruthy()
  })

  it('只是连不上控制台时提示再刷新一次，不误报会话失效', async () => {
    mount()
    await waitFor(() => { expect(screen.getByText('Codex')).toBeTruthy() })
    stub.unreachable = true
    fireEvent.click(screen.getByRole('button', { name: en.loginGroupRefresh }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(en.loginGroupRefreshFailed) })
    // 缓存的分组仍在，恢复动作也在。
    expect(screen.getByRole('button', { name: en.loginGroup }).textContent).toContain('Codex')
    expect(screen.getByRole('button', { name: en.loginGroupRelogin })).toBeTruthy()
  })

  it('刷新失败时保留缓存的分组并提示', async () => {
    mount()
    await waitFor(() => { expect(screen.getByText('Codex')).toBeTruthy() })
    // 缓存里已有分组：刷新失败不该把它清空。
    stub.expired = true
    fireEvent.click(screen.getByRole('button', { name: en.loginGroupRefresh }))
    await waitFor(() => { expect(screen.getByText(en.loginGroupExpired)).toBeTruthy() })
    fireEvent.click(screen.getByRole('button', { name: en.loginGroup }))
    expect(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Codex' })).toBeTruthy()
  })

  it('会话失效时给出打开控制台与重新登录两个动作', async () => {
    stub.expired = true
    mount()
    await waitFor(() => { expect(screen.getByText(en.loginGroupExpired)).toBeTruthy() })
    expect(screen.getByRole('button', { name: en.loginGroupOpenConsole })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: en.loginGroupRelogin }))
    await waitFor(() => { expect(screen.queryByText(en.loginGroupExpired)).toBeNull() })
    fireEvent.click(screen.getByRole('button', { name: en.loginGroup }))
    expect(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Claude' })).toBeTruthy()
  })

  it('设置只读时不接受切换', async () => {
    render(<ChannelGroupRow route="channel-a" managed group="3" t={key => en[key]} disabled
      onModels={async () => undefined} />)
    await waitFor(() => {
      expect(screen.getByRole<HTMLButtonElement>('button', { name: en.loginGroup })).toBeTruthy()
    })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.loginGroup }).disabled).toBe(true)
  })
})
