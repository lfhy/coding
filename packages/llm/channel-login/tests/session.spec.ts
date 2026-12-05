/**
 * 登录探测的编排契约：廉价判断与一次性读取分开。
 *
 * 廉价判断只看页面里已有的痕迹，向导按秒轮询它；一次性读取才交换凭证，每个登录
 * 流程只走一次——两种网关都对续期接口限流，把交换放进轮询会把刚完成的登录打成 429。
 * 这里用请求计数守住这条边界。
 */

import { afterEach, describe, expect, it } from 'vitest'
import * as newApi from '../src/console/new-api.ts'
import { consoleSignedIn, pickRefreshCookie, readConsoleSession, refreshCookieUrls } from '../src/session.ts'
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

/**
 * v1 系分支的页面替身：没有 `/api/user/auth/refresh`（页面交换返回 null），
 * 登录态是 `localStorage.user` 加一条 gin sessions 的 `session` cookie。
 */
function legacyBrowser(
  user: { id: number; username?: string } | null,
  sessionCookie: string | undefined,
): {
  evaluate(expression: string): Promise<unknown>
  cookies(urls: readonly string[]): Promise<readonly { name: string; value: string }[] | undefined>
} {
  return {
    evaluate: (expression: string) => Promise.resolve(
      expression.includes('return true')
        ? user !== null
        : expression.includes("localStorage.getItem('user')")
          ? user
          // 页面交换访问令牌：v1 分支没有这个接口。
          : null,
    ),
    cookies: () => Promise.resolve(
      sessionCookie === undefined ? [] : [{ name: newApi.NEW_API_SESSION_COOKIE, value: sessionCookie }],
    ),
  }
}

/** 一个页面能力替身：按表达式区分「痕迹判断」与「读取会话」。 */
function browserOf(options: {
  marker?: unknown
  session?: unknown
  cookie?: string
}): {
  evaluate(expression: string): Promise<unknown>
  cookies(urls: readonly string[]): Promise<readonly { name: string; value: string }[] | undefined>
} {
  return {
    // 痕迹判断只读页面里现成的标记；读取会话的表达式返回令牌对象。
    evaluate: (expression: string) => Promise.resolve(
      expression.includes('return true') || expression.includes('new_api_has_session')
        ? options.marker ?? null : options.session ?? null,
    ),
    cookies: () => Promise.resolve(
      options.cookie === undefined ? [] : [{ name: newApi.NEW_API_REFRESH_COOKIE, value: options.cookie }],
    ),
  }
}

describe('廉价判断', () => {
  it('New API 只看页面里的会话提示 cookie，不发请求', async () => {
    expect(await consoleSignedIn(browserOf({ marker: true }), 'new-api', 'https://gw.test')).toBe(true)
    expect(await consoleSignedIn(browserOf({ marker: false }), 'new-api', 'https://gw.test')).toBe(false)
  })

  it('Sub2API 只看页面存储里有没有令牌', async () => {
    expect(await consoleSignedIn(browserOf({ marker: true }), 'sub2api', 'https://gw.test')).toBe(true)
    expect(await consoleSignedIn(browserOf({ marker: null }), 'sub2api', 'https://gw.test')).toBe(false)
  })

  it('页面痕迹被改造掉时，浏览器里的登录 cookie 也算登录痕迹', async () => {
    const withSession = {
      evaluate: () => Promise.resolve(null),
      cookies: () => Promise.resolve([{ name: newApi.NEW_API_SESSION_COOKIE, value: 'sess-1' }]),
    }
    expect(await consoleSignedIn(withSession, 'new-api', 'https://gw.test')).toBe(true)
    const withoutCookie = {
      evaluate: () => Promise.resolve(null),
      cookies: () => Promise.resolve([{ name: 'unrelated', value: 'x' }]),
    }
    expect(await consoleSignedIn(withoutCookie, 'new-api', 'https://gw.test')).toBe(false)
  })

  it('连续轮询不产生任何网络请求', async () => {
    const server = await serve([])
    const browser = browserOf({ marker: true })
    for (let round = 0; round < 5; round++) expect(await consoleSignedIn(browser, 'new-api', server.url)).toBe(true)
    // 廉价判断完全在页面里完成：一条请求都不发。
    expect(server.requests).toEqual([])
  })
})

describe('一次性读取', () => {
  it('Sub2API：页面存储里有令牌且自我描述成功才算已登录', async () => {
    const server = await serve([{
      method: 'GET', path: '/api/v1/user/profile',
      body: { code: 0, message: 'success', data: { id: 9, email: 'bob@example.com' } },
    }])
    const result = await readConsoleSession(
      browserOf({ session: { accessToken: 'jwt-1', refreshToken: 'refresh-1' } }), 'sub2api', server.url,
    )
    expect(result).toEqual({
      ok: true,
      value: {
        kind: 'sub2api', baseUrl: server.url, accessToken: 'jwt-1', refreshToken: 'refresh-1',
        userId: 9, username: 'bob@example.com',
      },
    })
  })

  it('Sub2API：页面里没有令牌时报尚未登录，不当作错误', async () => {
    const result = await readConsoleSession(browserOf({ session: null }), 'sub2api', 'https://gw.example.com')
    expect(result.ok).toBe(false)
    expect(result.ok ? '' : result.reason).toBe('not-logged-in')
  })

  it('Sub2API：令牌已被服务端拒绝时报尚未登录', async () => {
    const server = await serve([{ method: 'GET', path: '/api/v1/user/profile', status: 401, body: { code: 401 } }])
    const result = await readConsoleSession(browserOf({ session: { accessToken: 'stale' } }), 'sub2api', server.url)
    expect(result.ok).toBe(false)
    expect(result.ok ? '' : result.reason).toBe('not-logged-in')
  })

  it('New API：页面换出访问令牌、Host 复核通过后才算已登录', async () => {
    const server = await serve([
      { method: 'GET', path: '/api/user/self', body: { success: true, data: { id: 7, username: 'alice' } } },
    ])
    const result = await readConsoleSession(browserOf({
      session: { accessToken: 'access-1', accessExpiresAt: 1_700_000_000_000, userId: 7, username: 'alice' },
      cookie: 'refresh-1',
    }), 'new-api', server.url)
    expect(result).toEqual({
      ok: true,
      value: {
        kind: 'new-api', baseUrl: server.url, apiVersion: 'v2',
        accessToken: 'access-1', refreshToken: 'refresh-1',
        accessExpiresAt: 1_700_000_000_000, userId: 7, username: 'alice',
      },
    })
  })

  it('New API v1 分支：没有续期接口时改用浏览器会话 cookie', async () => {
    const server = await serve([
      { method: 'GET', path: '/api/user/self', body: { success: true, data: { id: 7, username: 'alice' } } },
    ])
    const result = await readConsoleSession(legacyBrowser({ id: 7, username: 'alice' }, 'sess-1'), 'new-api', server.url)
    expect(result).toEqual({
      ok: true,
      value: {
        kind: 'new-api', baseUrl: server.url, apiVersion: 'v1',
        accessToken: '', refreshToken: '', sessionCookie: 'sess-1', userId: 7, username: 'alice',
      },
    })
    // 会话 cookie 与 `New-Api-User` 一起发出：v1 系分支要求两者一致。
    const request = server.last('GET', '/api/user/self')
    expect(request?.headers.cookie).toBe('session=sess-1')
    expect(request?.headers['new-api-user']).toBe('7')
  })

  it('指定 V1 时只走会话 cookie，不碰续期接口', async () => {
    const server = await serve([
      { method: 'GET', path: '/api/user/self', body: { success: true, data: { id: 7, username: 'alice' } } },
    ])
    const browser = legacyBrowser({ id: 7, username: 'alice' }, 'sess-1')
    const result = await readConsoleSession(browser, 'new-api', server.url, undefined, 'v1')
    expect(result.ok && result.value.sessionCookie).toBe('sess-1')
    // 老分支没有续期接口：一次都不该请求它。
    expect(server.requests.map(request => request.path)).toEqual(['/api/user/self'])
  })

  it('指定 V2 时不回退到会话 cookie', async () => {
    const server = await serve([])
    // 页面换不出访问令牌（V2 的续期接口被拒），浏览器里却有 session cookie。
    const browser = legacyBrowser({ id: 7, username: 'alice' }, 'sess-1')
    const result = await readConsoleSession(browser, 'new-api', server.url, undefined, 'v2')
    expect(result.ok ? '' : result.reason).toBe('not-logged-in')
    // 不回退：没有去读会话 cookie 那条路。
    expect(server.requests).toEqual([])
  })

  it('New API v1 分支：没有登录用户或没有会话 cookie 时报尚未登录', async () => {
    const withoutUser = await readConsoleSession(legacyBrowser(null, 'sess-1'), 'new-api', 'https://gw.example.com')
    expect(withoutUser.ok ? '' : withoutUser.reason).toBe('not-logged-in')
    const withoutCookie = await readConsoleSession(legacyBrowser({ id: 7 }, undefined), 'new-api', 'https://gw.example.com')
    expect(withoutCookie.ok ? '' : withoutCookie.reason).toBe('not-logged-in')
  })

  it('New API：读不到轮换后的续期 cookie 时不谎报已登录', async () => {
    const server = await serve([
      { method: 'GET', path: '/api/user/self', body: { success: true, data: { id: 7 } } },
    ])
    const result = await readConsoleSession(browserOf({ session: { accessToken: 'access-1' } }), 'new-api', server.url)
    expect(result.ok).toBe(false)
    expect(result.ok ? '' : result.reason).toBe('not-logged-in')
  })

  it('New API：Host 复核访问令牌失败时报尚未登录', async () => {
    const server = await serve([{ method: 'GET', path: '/api/user/self', status: 401, body: { success: false } }])
    const result = await readConsoleSession(
      browserOf({ session: { accessToken: 'stale' }, cookie: 'refresh-1' }), 'new-api', server.url,
    )
    expect(result.ok).toBe(false)
    expect(result.ok ? '' : result.reason).toBe('not-logged-in')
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
