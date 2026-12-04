/**
 * 登录探测的编排契约：只在页面里读存储、按地址读 cookie，
 * 探测到已登录就返回可直接用于后续调用的凭据，否则报「尚未登录」而不是错误。
 *
 * 探测绝不自己续期：两种网关的续期凭据都是一次性的，向导连续轮询时同一条凭据
 * 被换两次会把用户刚完成的登录撤销掉。这里用请求计数守住这条边界。
 */

import { afterEach, describe, expect, it } from 'vitest'
import * as newApi from '../src/console/new-api.ts'
import { probeConsoleSession, pickRefreshCookie, refreshCookieUrls } from '../src/session.ts'
import { consoleServer, type ConsoleServer } from './console-server.ts'

let servers: ConsoleServer[] = []

afterEach(async () => {
  await Promise.all(servers.map(server => server.close()))
  servers = []
})

async function serve(routes: Parameters<typeof consoleServer>[0]): Promise<ConsoleServer> {
  const server = await consoleServer(routes)
  servers.push(server)
  return server
}

/** 一个只在页面里读存储的假浏览器。 */
function storageBrowser(stored: Record<string, string>): {
  evaluate(expression: string): Promise<unknown>
  cookies(urls: readonly string[]): Promise<readonly { name: string; value: string }[] | undefined>
} {
  return {
    evaluate: () => Promise.resolve(
      typeof stored['auth_token'] === 'string'
        ? { accessToken: stored['auth_token'], refreshToken: stored['refresh_token'] ?? '' }
        : null,
    ),
    cookies: () => Promise.resolve([]),
  }
}

/** New API 的假浏览器：页面里换出的访问令牌由调用方给出。 */
function newApiBrowser(options: {
  cookie?: string
  pageToken?: { accessToken: string; accessExpiresAt?: number; userId?: number; username?: string } | null
}): {
  evaluate(expression: string): Promise<unknown>
  cookies(urls: readonly string[]): Promise<readonly { name: string; value: string }[] | undefined>
} {
  return {
    evaluate: () => Promise.resolve(options.pageToken ?? null),
    cookies: () => Promise.resolve(
      options.cookie === undefined ? [] : [{ name: newApi.NEW_API_REFRESH_COOKIE, value: options.cookie }],
    ),
  }
}

describe('登录探测', () => {
  it('Sub2API：页面存储里有令牌且自我描述成功才算已登录', async () => {
    const server = await serve([{
      method: 'GET', path: '/api/v1/user/profile',
      body: { code: 0, message: 'success', data: { id: 9, email: 'bob@example.com' } },
    }])
    const result = await probeConsoleSession(
      storageBrowser({ auth_token: 'jwt-1', refresh_token: 'refresh-1' }), 'sub2api', server.url,
    )
    expect(result).toEqual({
      ok: true,
      value: {
        kind: 'sub2api', baseUrl: server.url, accessToken: 'jwt-1', refreshToken: 'refresh-1',
        userId: 9, username: 'bob@example.com',
      },
    })
  })

  it('Sub2API：页面里还没有令牌时报尚未登录，不当作错误', async () => {
    const result = await probeConsoleSession(storageBrowser({}), 'sub2api', 'https://gw.example.com')
    expect(result.ok).toBe(false)
    expect(result.ok ? '' : result.reason).toBe('not-logged-in')
  })

  it('Sub2API：令牌已被服务端拒绝时报尚未登录', async () => {
    const server = await serve([{ method: 'GET', path: '/api/v1/user/profile', status: 401, body: { code: 401 } }])
    const result = await probeConsoleSession(storageBrowser({ auth_token: 'stale' }), 'sub2api', server.url)
    expect(result.ok).toBe(false)
    expect(result.ok ? '' : result.reason).toBe('not-logged-in')
  })

  it('New API：读不到续期 cookie 时报尚未登录，不去问页面', async () => {
    const result = await probeConsoleSession(newApiBrowser({}), 'new-api', 'https://gw.example.com')
    expect(result.ok).toBe(false)
    expect(result.ok ? '' : result.reason).toBe('not-logged-in')
  })

  it('New API：页面换出访问令牌且 Host 复核成功才算已登录', async () => {
    const server = await serve([
      { method: 'GET', path: '/api/user/self', body: { success: true, data: { id: 7, username: 'alice' } } },
    ])
    const result = await probeConsoleSession(newApiBrowser({
      cookie: 'refresh-1',
      pageToken: { accessToken: 'access-1', accessExpiresAt: 1_700_000_000_000, userId: 7, username: 'alice' },
    }), 'new-api', server.url)
    expect(result).toEqual({
      ok: true,
      value: {
        kind: 'new-api', baseUrl: server.url, accessToken: 'access-1', refreshToken: 'refresh-1',
        accessExpiresAt: 1_700_000_000_000, userId: 7, username: 'alice',
      },
    })
    // 探测不续期：Host 只复核访问令牌，续期凭据原样带回。
    expect(server.requests.some(request => request.path.includes('/api/user/auth/refresh'))).toBe(false)
  })

  it('New API：页面还没换出访问令牌时报尚未登录', async () => {
    const result = await probeConsoleSession(
      newApiBrowser({ cookie: 'refresh-1', pageToken: null }), 'new-api', 'https://gw.example.com',
    )
    expect(result.ok).toBe(false)
    expect(result.ok ? '' : result.reason).toBe('not-logged-in')
  })

  it('New API：Host 复核访问令牌失败时报尚未登录', async () => {
    const server = await serve([{ method: 'GET', path: '/api/user/self', status: 401, body: { success: false } }])
    const result = await probeConsoleSession(
      newApiBrowser({ cookie: 'refresh-1', pageToken: { accessToken: 'stale' } }), 'new-api', server.url,
    )
    expect(result.ok).toBe(false)
    expect(result.ok ? '' : result.reason).toBe('not-logged-in')
  })

  it('连续探测不会多换一次续期凭据', async () => {
    const server = await serve([
      { method: 'GET', path: '/api/user/self', body: { success: true, data: { id: 7, username: 'alice' } } },
    ])
    const browser = newApiBrowser({ cookie: 'refresh-1', pageToken: { accessToken: 'access-1' } })
    for (let round = 0; round < 3; round++) {
      const result = await probeConsoleSession(browser, 'new-api', server.url)
      expect(result.ok).toBe(true)
    }
    // 向导会轮询探测；每次都只复核访问令牌，续期凭据一条都不换。
    expect(server.requests.filter(request => request.path.includes('/api/user/auth/refresh'))).toEqual([])
    expect(server.requests).toHaveLength(3)
  })

  it('只读取用户填写的这个站点的 cookie，续期 cookie 的路径单独覆盖', () => {
    expect(refreshCookieUrls('https://gw.example.com')).toEqual([
      'https://gw.example.com', 'https://gw.example.com/api/user/auth/refresh',
    ])
    expect(pickRefreshCookie([{ name: 'other', value: 'x' }])).toBeUndefined()
    expect(pickRefreshCookie([{ name: newApi.NEW_API_REFRESH_COOKIE, value: '' }])).toBeUndefined()
    expect(pickRefreshCookie([{ name: newApi.NEW_API_REFRESH_COOKIE, value: 'v' }])).toBe('v')
  })
})
