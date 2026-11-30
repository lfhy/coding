// @vitest-environment jsdom
/** 桌面端桥存在时，ui-workspace 提供主机档案与远端连接流程。 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { SlotRegistry } from 'coding-client-runtime/client'
import type { RemoteHostsSource, RemoteWorkspaceActivation } from 'coding-client-runtime/client'
import { LocaleRuntime } from 'coding-client-locale/client'
import { apply, inject } from 'coding-client-ui-workspace/client'
import { TerminalRemoteHostFlow } from '../src/client/TerminalRemoteHostFlow.tsx'

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

const PROFILE = {
  id: 'profile-api',
  host: '10.0.0.8',
  port: 2222,
  username: 'root',
  mode: 'basic',
  remoteRoot: '/srv/api',
  markerPath: '/local/markers/api',
  updatedAt: '2026-01-02T00:00:00.000Z',
}

/** 装一份最小桌面桥，并装配 ui-workspace 需要的服务。 */
async function bench() {
  const reconnectWorkspace = vi.fn(async () => ({ kind: 'ready', mode: 'basic', connectionId: 'connection-2' }))
  vi.stubGlobal('codingDesktop', {
    remoteSSH: {
      connect: vi.fn(async () => ({ kind: 'ready', mode: 'basic', connectionId: 'connection-1' })),
      cancelConnect: vi.fn(async () => {}),
      listDirectories: vi.fn(async () => ({ path: '/', entries: [] })),
      selectDirectory: vi.fn(async () => ({ markerPath: '/local/markers/api', remotePath: '/srv/api' })),
      close: vi.fn(async () => {}),
      rejectHostKey: vi.fn(async () => {}),
      profiles: vi.fn(async () => [PROFILE]),
      forgetProfile: vi.fn(async () => {}),
      reconnectWorkspace,
      subscribeProgress: vi.fn(() => () => {}),
    },
  })
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  ctx.provide('layout', { beginNewConversation: vi.fn() } as never)
  ctx.provide('workspaces', {
    create: vi.fn(async (input: { path: string }) => ({ workspaceId: 'ws-remote', path: input.path, title: 'api' })),
  } as never)
  ctx.provide('sessions', { open: vi.fn() } as never)
  ctx.provide('connection', {
    hostDescription: { getSnapshot: () => undefined, subscribe: () => () => {} },
  } as never)
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('zh')
  ctx.provide('locale', locale)
  return { ctx, reconnectWorkspace, slots: ctx.get('slots') as SlotRegistry }
}

describe('ui-workspace desktop services', () => {
  it('exposes the saved SSH hosts and the remote activation behind optional services', async () => {
    const b = await bench()
    await b.ctx.plugin({ inject: [...inject], apply }).await()

    const hosts = b.ctx.get('remoteHosts') as RemoteHostsSource
    await expect(hosts.hosts()).resolves.toEqual([PROFILE])

    const activation = b.ctx.get('remoteWorkspace') as RemoteWorkspaceActivation
    await activation.activate('/local/markers/api')
    expect(b.reconnectWorkspace).toHaveBeenCalledWith('/local/markers/api')
  })

  it('occupies the terminal host flow with the same SSH wizard', async () => {
    const b = await bench()
    await b.ctx.plugin({ inject: [...inject], apply }).await()
    b.slots.register({
      name: 'root',
      children: { 'shell.terminal.host.remoteFlow': { kind: 'single', scope: 'root' } },
    } as never, () => null)
    await Promise.resolve()

    const [entry] = b.slots.entries('shell.terminal.host.remoteFlow')
    expect(entry?.component).toBe(TerminalRemoteHostFlow)
    expect(entry?.locale).toBe('workspace')
  })

  it('keeps the host services absent without a desktop bridge', async () => {
    const b = await bench()
    // 普通 Web 没有 preload 桥：卸载后再装配，两个可选服务都不应出现。
    vi.stubGlobal('codingDesktop', undefined)
    await b.ctx.plugin({ inject: [...inject], apply }).await()
    expect(b.ctx.get('remoteHosts')).toBeUndefined()
    expect(b.ctx.get('remoteWorkspace')).toBeUndefined()
  })
})
