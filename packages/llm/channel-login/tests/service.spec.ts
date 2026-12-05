/**
 * Host 侧登录服务的 HTTP 边界：请求体校验、浏览器不可用时的失败原因，
 * 以及设置分节与凭据都由设置页落盘后，渠道详情读回已保存会话的行为。
 */

import { Context } from '@deepseek-ai/cordis'
import WebServer from 'coding-host-webserver'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ChannelLogin from '../src/index.ts'
import { consoleServer, type ConsoleServer } from './console-server.ts'

let ctx: Context | undefined
let consoles: ConsoleServer[] = []

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
  await Promise.all(consoles.map(server => server.close()))
  consoles = []
})

/** 启动带一个假浏览器宿主的登录服务；`stored` 是已保存的设置分节。 */
async function boot(options: {
  stored?: { sessions?: Record<string, unknown>; keys?: Record<string, unknown>; refreshIntervalMs?: number }
  browser?: boolean
} = {}): Promise<string> {
  ctx = new Context()
  ctx.provide('connection', { requestRejection: () => undefined } as never)
  // 真实设置服务会先套 schema 默认值；替身直接给解析后的形状。
  // 真实服务在构造函数里套用 schema 默认值；替身直接给解析后的形状。
  const settings = {
    sessions: {},
    keys: {},
    refreshIntervalMs: 3_600_000,
    ...options.stored,
  }
  const registered = new Map<string, unknown>([['channel-login', settings]])
  const watchers = new Set<() => void>()
  ctx.provide('settings', {
    register: () => ({
      get: () => registered.get('channel-login'),
      watch: (callback: () => void) => { watchers.add(callback); return () => { watchers.delete(callback) } },
      update: async (patch: object) => {
        registered.set('channel-login', { ...(registered.get('channel-login') as object), ...patch })
        for (const notify of watchers) notify()
      },
    }),
    update: async (ns: string, patch: object) => {
      registered.set(ns, { ...(registered.get(ns) as object), ...patch })
      for (const notify of watchers) notify()
    },
    get: (ns: string) => registered.get(ns),
  } as never)
  if (options.browser !== false) {
    ctx.provide('egoBrowser', {
      evaluateSessionPage: async () => null,
      readSessionCookies: async () => [],
      createSessionPage: async () => true,
    } as never)
  }
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 }).await()
  await ctx.plugin(ChannelLogin, settings as never).await()
  return `http://127.0.0.1:${String(ctx.webServer.port)}`
}

/** POST 一个 JSON 请求并取回解析后的响应体。 */
async function post(origin: string, path: string, body: unknown): Promise<{ status: number; payload: Record<string, unknown> }> {
  const response = await fetch(origin + path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  return { status: response.status, payload: await response.json() as Record<string, unknown> }
}

describe('渠道登录服务', () => {
  it('拒绝非 POST、非 JSON 与缺字段的请求', async () => {
    const origin = await boot()
    // 非 POST 没有请求体，字段缺失即拒绝。
    expect((await fetch(`${origin}/api/channel-login/open`)).status).toBe(400)
    expect((await post(origin, '/api/channel-login/open', { baseUrl: 'not a url' })).status).toBe(400)
    expect((await post(origin, '/api/channel-login/probe', { kind: 'other', baseUrl: 'https://gw.test' })).status).toBe(400)
    expect((await post(origin, '/api/channel-login/provision', {})).status).toBe(400)
    // 只有种类与地址、没有会话凭据的创建请求：先读会话，读不到就如实报尚未登录。
    const unread = await post(origin, '/api/channel-login/provision', { kind: 'new-api', baseUrl: 'https://gw.test' })
    expect(unread.payload).toMatchObject({ ok: false, reason: 'not-logged-in' })
    // 探测要站点地址才能按站点读 cookie；缺它按非法请求拒绝。
    expect((await post(origin, '/api/channel-login/probe', { kind: 'new-api' })).status).toBe(400)
    expect((await post(origin, '/api/channel-login/probe', { kind: 'new-api', baseUrl: 'https://gw.test' })).payload)
      .toMatchObject({ ok: true, value: { ready: false } })
    expect((await post(origin, '/api/channel-login/models', { session: {}, key: {}, group: 'vip' })).status).toBe(400)
    expect((await post(origin, '/api/channel-login/saved', {})).status).toBe(400)
  })

  it('浏览器宿主缺失时打开与探测都报浏览器不可用', async () => {
    const origin = await boot({ browser: false })
    const opened = await post(origin, '/api/channel-login/open', { baseUrl: 'https://gw.test' })
    expect(opened.payload).toMatchObject({ ok: false, reason: 'browser-unavailable' })
    const probed = await post(origin, '/api/channel-login/probe', { kind: 'new-api', baseUrl: 'https://gw.test' })
    expect(probed.payload).toMatchObject({ ok: false, reason: 'browser-unavailable' })
  })

  it('打开登录页时返回设置页专用的浏览器身份', async () => {
    const origin = await boot()
    const opened = await post(origin, '/api/channel-login/open', { baseUrl: 'https://gw.test/' })
    expect(opened.payload).toEqual({ ok: true, value: { opened: true, sessionId: 'settings-channel-login' } })
  })

  it('分组会缓存进设置，之后读取不再依赖网关', async () => {
    const console = await consoleServer([
      { method: 'GET', path: '/api/v1/groups/available', body: { code: 0, message: 'success', data: [
        { id: 3, name: 'Codex' }, { id: 4, name: 'Claude' },
      ] } },
    ])
    consoles.push(console)
    const origin = await boot({
      stored: {
        sessions: { 'channel-a': { kind: 'sub2api', baseUrl: console.url, accessToken: 'jwt-1', refreshToken: 'r-1' } },
        keys: { 'channel-a': { id: '5', name: 'coding', group: '3', credentialRef: 'CHANNEL_A_API_KEY' } },
      },
    })
    // 第一次刷新向网关取一次，并写进设置记录。
    const refreshed = await post(origin, '/api/channel-login/groups', { route: 'channel-a' })
    expect(refreshed.payload).toMatchObject({
      ok: true,
      value: { groups: [{ id: '3', name: 'Codex' }, { id: '4', name: 'Claude' }] },
    })
    expect(console.requests.map(request => request.path)).toEqual(['/api/v1/groups/available'])
    // 之后读详情只回缓存，不再打网关。
    const saved = await post(origin, '/api/channel-login/saved', { route: 'channel-a' })
    expect(saved.payload).toMatchObject({
      ok: true,
      value: { present: true, group: '3', groups: [{ id: '3', name: 'Codex' }, { id: '4', name: 'Claude' }] },
    })
    expect(console.requests.map(request => request.path)).toEqual(['/api/v1/groups/available'])
  })

  it('访问令牌已过期时先换一张再列分组', async () => {
    const console = await consoleServer([
      // 第一次用过期令牌被拒，换来的新令牌才拿到分组。
      { method: 'GET', path: '/api/user/self/groups', sequence: [
        { success: false, message: '未登录' }, { success: true, data: { default: { ratio: 1 } } },
      ] },
      { method: 'POST', path: '/api/user/auth/refresh', body: { success: true, data: {
        access_token: 'access-2', refresh_token: 'refresh-2', access_expires_at: 9_999_999_999,
      } } },
    ])
    consoles.push(console)
    const origin = await boot({
      stored: {
        sessions: { 'channel-a': { kind: 'new-api', baseUrl: console.url, accessToken: 'access-1', refreshToken: 'refresh-1' } },
        keys: { 'channel-a': { id: '5', name: 'coding', group: 'default', credentialRef: 'CHANNEL_A_API_KEY' } },
      },
    })
    const refreshed = await post(origin, '/api/channel-login/groups', { route: 'channel-a' })
    expect(refreshed.payload).toMatchObject({ ok: true, value: { groups: [{ id: 'default', name: 'default' }] } })
    // 换来的新凭据落进了设置，下一次不必再换。
    const stored = ctx?.get('settings') as unknown as { get: (ns: string) => { sessions: Record<string, { accessToken: string }> } }
    expect(stored.get('channel-login').sessions['channel-a']?.accessToken).toBe('access-2')
  })

  it('控制台连不上时沿用缓存的分组，并标记这次刷新没成功', async () => {
    const origin = await boot({
      stored: {
        sessions: { 'channel-a': { kind: 'sub2api', baseUrl: 'http://127.0.0.1:9', accessToken: 'jwt-1', refreshToken: 'r-1' } },
        keys: { 'channel-a': {
          id: '5', name: 'coding', group: '3', credentialRef: 'CHANNEL_A_API_KEY',
          groups: [{ id: '3', name: 'Codex' }],
        } },
      },
    })
    const refreshed = await post(origin, '/api/channel-login/groups', { route: 'channel-a' })
    expect(refreshed.payload).toMatchObject({ ok: true, value: { groups: [{ id: '3', name: 'Codex' }], stale: true } })
    // 原因要一起带回来：会话失效和连不上控制台要给的提示不同。
    expect((refreshed.payload as { value: { reason: string } }).value.reason).toBeTypeOf('string')
    // 详情本身只读缓存，离线时照样可用。
    const saved = await post(origin, '/api/channel-login/saved', { route: 'channel-a' })
    expect(saved.payload).toMatchObject({ ok: true, value: { present: true, groups: [{ id: '3', name: 'Codex' }] } })
  })

  it('没有登录记录的渠道读回 present:false', async () => {
    const origin = await boot()
    expect((await post(origin, '/api/channel-login/saved', { route: 'channel-a' })).payload)
      .toEqual({ ok: true, value: { present: false } })
  })

  it('自动检测按 New API、Sub2API 的顺序逐个试', async () => {
    const console = await consoleServer([
      // New API 家族在这里认不出来（页面里没有 New API 的登录痕迹）。
      { method: 'GET', path: '/api/user/self', status: 401, body: { success: false } },
      // Sub2API 认得出。
      { method: 'GET', path: '/api/v1/user/profile', body: { code: 0, message: 'success', data: { id: 9, email: 'bob@example.com' } } },
      { method: 'GET', path: '/api/v1/keys', body: { code: 0, message: 'success', data: { items: [] } } },
      { method: 'POST', path: '/api/v1/keys', body: { code: 0, message: 'success', data: { id: 3, key: 'sk-new', name: 'coding', group_id: 1 } } },
      { method: 'GET', path: '/api/v1/groups/available', body: { code: 0, message: 'success', data: [{ id: 1, name: 'default' }] } },
      { method: 'GET', path: '/v1/models', body: { object: 'list', data: [{ id: 'gpt-5-codex' }] } },
    ])
    consoles.push(console)
    const origin = await boot()
    // 手动认证走自动检测：New API 的令牌不被接受，Sub2API 的接受。
    const provisioned = await post(origin, '/api/channel-login/provision', {
      kind: 'auto',
      baseUrl: console.url,
      credentials: { accessToken: 'jwt-1' },
    })
    expect(provisioned.payload).toMatchObject({
      ok: true,
      value: { session: { kind: 'sub2api' }, models: ['gpt-5-codex'] },
    })
  })

  it('重新登录把浏览器里当前的登录态换进这个渠道', async () => {
    const console = await consoleServer([
      { method: 'GET', path: '/api/v1/groups/available', body: { code: 0, message: 'success', data: [{ id: 4, name: 'Claude' }] } },
    ])
    consoles.push(console)
    const origin = await boot({
      browser: false,
      stored: {
        sessions: { 'channel-a': { kind: 'sub2api', baseUrl: console.url, accessToken: 'old', refreshToken: 'r-1' } },
        keys: { 'channel-a': { id: '5', name: 'coding', group: '3', credentialRef: 'CHANNEL_A_API_KEY' } },
      },
    })
    // 没有浏览器宿主时如实报不可用，而不是静默失败。
    expect((await post(origin, '/api/channel-login/relogin', { route: 'channel-a' })).payload)
      .toMatchObject({ ok: false, reason: 'browser-unavailable' })
    // 不是登录创建的渠道没有可重新登录的会话。
    expect((await post(origin, '/api/channel-login/relogin', { route: 'channel-b' })).payload)
      .toMatchObject({ ok: false, reason: 'login-required' })
  })

  it('刷新分组时给没有分组的老记录补上实际分组', async () => {
    const console = await consoleServer([
      { method: 'GET', path: '/api/user/self/groups', body: { success: true, data: { default: { ratio: 1 } } } },
      { method: 'GET', path: '/api/token/', body: { success: true, data: { items: [{ id: 12, name: 'coding', group: '' }] } } },
      { method: 'POST', path: '/api/token/12/key', body: { success: true, data: { key: 'abcdef' } } },
      { method: 'GET', path: '/api/user/self', body: { success: true, data: { id: 1, username: 'root', group: 'default' } } },
      { method: 'PUT', path: '/api/token/', body: { success: true, data: {} } },
    ])
    consoles.push(console)
    const origin = await boot({
      stored: {
        sessions: { 'channel-a': { kind: 'new-api', baseUrl: console.url, accessToken: 'access-1', refreshToken: 'r-1', userId: 1 } },
        // 早期版本建出来的记录没有 group。
        keys: { 'channel-a': { id: '12', name: 'coding', credentialRef: 'CHANNEL_A_API_KEY' } },
      },
    })
    const refreshed = await post(origin, '/api/channel-login/groups', { route: 'channel-a' })
    expect(refreshed.payload).toMatchObject({ ok: true, value: { group: 'default' } })
    const stored = ctx?.get('settings') as unknown as { get: (ns: string) => { keys: Record<string, { group?: string }> } }
    expect(stored.get('channel-login').keys['channel-a']?.group).toBe('default')
  })

  it('改绑分组时由 Host 自己取会话与密钥，客户端只给路由和分组', async () => {
    const console = await consoleServer([
      { method: 'GET', path: '/api/v1/keys', body: { code: 0, message: 'success', data: { items: [
        { id: 5, key: 'sk-live-1', name: 'coding', group_id: 3 },
      ] } } },
      { method: 'PUT', path: '/api/v1/keys/5', body: { code: 0, message: 'success', data: { id: 5, key: 'sk-live-1', group_id: 4 } } },
      { method: 'GET', path: '/v1/models', body: { object: 'list', data: [{ id: 'claude-opus' }] } },
      { method: 'GET', path: '/api/v1/groups/available', body: { code: 0, message: 'success', data: [{ id: 4, name: 'Claude' }] } },
    ])
    consoles.push(console)
    const origin = await boot({
      stored: {
        sessions: { 'channel-a': { kind: 'sub2api', baseUrl: console.url, accessToken: 'jwt-1', refreshToken: 'r-1' } },
        keys: { 'channel-a': { id: '5', name: 'coding', group: '3', credentialRef: 'CHANNEL_A_API_KEY' } },
      },
    })
    const rebound = await post(origin, '/api/channel-login/models', { route: 'channel-a', group: '4' })
    expect(rebound.payload).toMatchObject({
      ok: true,
      value: { group: '4', models: ['claude-opus'], groups: [{ id: '4', name: 'Claude' }] },
    })
  })

  it('改绑分组后把新分组记进设置分节', async () => {
    const console = await consoleServer([
      { method: 'GET', path: '/api/v1/keys', body: { code: 0, message: 'success', data: { items: [
        { id: 5, key: 'sk-live-1', name: 'coding', group_id: 3 },
      ] } } },
      { method: 'PUT', path: '/api/v1/keys/5', body: { code: 0, message: 'success', data: { id: 5, key: 'sk-live-1', group_id: 4 } } },
      { method: 'GET', path: '/v1/models', body: { object: 'list', data: [{ id: 'claude-opus' }] } },
      { method: 'GET', path: '/api/v1/groups/available', body: { code: 0, message: 'success', data: [{ id: 4, name: 'Claude' }] } },
    ])
    consoles.push(console)
    const origin = await boot({
      stored: {
        sessions: { 'channel-a': { kind: 'sub2api', baseUrl: console.url, accessToken: 'jwt-1', refreshToken: 'r-1' } },
        keys: { 'channel-a': { id: '5', name: 'coding', group: '3', credentialRef: 'CHANNEL_A_API_KEY' } },
      },
    })
    const rebound = await post(origin, '/api/channel-login/models', { route: 'channel-a', group: '4' })
    expect(rebound.payload).toMatchObject({ ok: true, value: { group: '4', models: ['claude-opus'] } })
    // 新分组已经落到设置分节里。
    const stored = ctx?.get('settings') as unknown as { get: (ns: string) => { keys: Record<string, { group?: string }> } }
    expect(stored.get('channel-login').keys['channel-a']?.group).toBe('4')
  })

  it('渠道创建后记下控制台会话与 key 归属，密钥不进设置分节', async () => {
    const origin = await boot()
    const remembered = await post(origin, '/api/channel-login/remember', {
      route: 'channel-a',
      session: { kind: 'sub2api', baseUrl: 'https://gw.test', accessToken: 'jwt-1', refreshToken: 'r-1' },
      key: { id: '5', secret: 'sk-live-1', name: 'coding', group: '3' },
      credentialRef: 'CHANNEL_A_API_KEY',
    })
    expect(remembered.payload).toEqual({ ok: true, value: { remembered: true } })
    const stored = ctx?.get('settings') as unknown as { get: (ns: string) => { keys: Record<string, unknown>; sessions: Record<string, unknown> } }
    const section = stored.get('channel-login')
    expect(section.keys['channel-a']).toEqual({ id: '5', name: 'coding', group: '3', credentialRef: 'CHANNEL_A_API_KEY' })
    expect(JSON.stringify(section)).not.toContain('sk-live-1')
    // 凭据引用名不是合法标识符时拒绝，而不是写一个解析不到的引用。
    expect((await post(origin, '/api/channel-login/remember', {
      route: 'channel-a',
      session: { kind: 'sub2api', baseUrl: 'https://gw.test', accessToken: 'jwt-1', refreshToken: 'r-1' },
      key: { id: '5', secret: 'sk-live-1', name: 'coding' },
      credentialRef: 'not a ref',
    })).status).toBe(400)
  })

  it('凭据引用名由渠道路由推导，非标识符字符换成下划线', async () => {
    const { credentialRefName } = await import('../src/index.ts')
    expect(credentialRefName('channel-3f2a')).toBe('CODING_CHANNEL_CHANNEL_3F2A_KEY')
    expect(credentialRefName('')).toBeUndefined()
  })
})

/** 后台续期：到期的会话续一次，失效的会话清掉而不是每轮重试。 */
describe('后台续期', () => {
  it('续期凭据失效时把会话记录清掉，不留它在每轮里反复重试', async () => {
    const console = await consoleServer([
      { method: 'POST', path: '/api/user/auth/refresh', status: 401, body: { success: false } },
    ])
    consoles.push(console)
    const origin = await boot({
      stored: {
        sessions: { 'channel-a': { kind: 'new-api', baseUrl: console.url, accessToken: 'old', refreshToken: 'gone', accessExpiresAt: 1000 } },
        keys: { 'channel-a': { id: '5', name: 'coding', credentialRef: 'CHANNEL_A_API_KEY' } },
        refreshIntervalMs: 5000,
      },
    })
    expect(origin).toContain('http://127.0.0.1:')
    const read = (): { sessions: Record<string, unknown>; keys: Record<string, unknown> } =>
      (ctx?.get('settings') as unknown as { get: (ns: string) => { sessions: Record<string, unknown>; keys: Record<string, unknown> } })
        .get('channel-login')
    // 直接触发一轮续期：失效的凭据要清掉，而不是留着每轮重试。
    await (ctx?.get('channelLogin') as { refreshDue: () => Promise<void> }).refreshDue()
    expect(read().sessions['channel-a']).toBeUndefined()
    // key 归属记录保留：推理 key 与渠道本身仍然可用。
    expect(read().keys['channel-a']).toBeDefined()
    // 只续期一次：失效的凭据不会被反复重试。
    expect(console.requests.filter(request => request.path === '/api/user/auth/refresh')).toHaveLength(1)
  })

  it('服务卸载时停掉定时器', async () => {
    const origin = await boot()
    expect(origin).toContain('http://127.0.0.1:')
    const logger = vi.spyOn(ctx!.logger, 'warn')
    await ctx?.fiber.dispose()
    ctx = undefined
    expect(logger).not.toHaveBeenCalled()
  })
})
