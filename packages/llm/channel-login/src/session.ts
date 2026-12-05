/**
 * 探测内置浏览器里的控制台是否已登录，并读出会话凭据。
 *
 * 两个动作刻意分开，因为它们对凭证的消耗完全不同：
 *
 * - {@link consoleSignedIn} 是**廉价判断**，向导每秒都会问一次。它只读页面里已有的
 *   痕迹（New API 的会话提示 cookie、Sub2API 的 localStorage），不发任何会消耗凭据的
 *   请求。两种网关都对续期接口限流（New API 默认同一 IP 20 分钟 20 次），把续期放进
 *   轮询里会在半分钟内把用户刚完成的登录打成 429。
 * - {@link readConsoleSession} 是**一次性读取**，只在向导确认要建渠道时调用一次。
 *   New API 由页面自己用浏览器的登录态换一次访问令牌，并顺手把轮换后的续期 cookie
 *   读出来落盘；Sub2API 直接读页面存储。
 *
 * 无论哪一步都不由 Host 自己发续期请求：两种网关的续期凭据都是一次性的（New API
 * 轮换后旧值在宽限期外重放会撤销整个登录会话，Sub2API 原子消费旧值），只有浏览器
 * 自己拿着它去换才不会踩到重放判定。
 * @module coding-channel-login/session
 */

import type { ChannelConsoleSession, ChannelGatewayKind } from './types.ts'
import * as newApi from './console/new-api.ts'
import * as sub2api from './console/sub2api.ts'
import type { ConsoleResult } from './console/transport.ts'

/** 页面内读取 Sub2API 登录痕迹的表达式；只读同源存储，不发请求。 */
const SUB2API_HINT = `(() => {
  for (const store of [localStorage, sessionStorage]) {
    const access = store.getItem('auth_token')
    if (typeof access === 'string' && access.length > 0) return true
  }
  return false
})()`

/** 页面内读取 Sub2API 会话凭据的表达式；只读同源存储，不发请求。 */
const SUB2API_SESSION = `(() => {
  for (const store of [localStorage, sessionStorage]) {
    const access = store.getItem('auth_token')
    const refresh = store.getItem('refresh_token')
    if (typeof access === 'string' && access.length > 0) {
      return { accessToken: access, refreshToken: typeof refresh === 'string' ? refresh : '' }
    }
  }
  return null
})()`

/**
 * New API 的登录痕迹：控制台在登录成功后写一个非 HttpOnly 的会话提示 cookie。
 *
 * 只读页面自己的 cookie，不发请求——真正的凭证交换留给 {@link readConsoleSession}。
 */
const NEW_API_HINT = "(() => document.cookie.split(';').some((entry) => entry.trim().startsWith('new_api_has_session=')))()"

/**
 * 页面内用浏览器自身的登录态换出访问令牌，并确认它可用。
 *
 * 请求由页面自己发出：续期 cookie 是 HttpOnly 的，只有浏览器替它带上时才有效。
 * 这一次交换会轮换续期凭据，因此每个登录流程只允许调用一次。
 */
const NEW_API_SESSION = `(async () => {
  const refreshed = await fetch('/api/user/auth/refresh', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: '{}',
    credentials: 'include',
  })
  if (!refreshed.ok) return null
  let bundle = null
  try { bundle = await refreshed.json() } catch { return null }
  const token = bundle?.data?.access_token
  if (typeof token !== 'string' || token.length === 0) return null
  const self = await fetch('/api/user/self', { headers: { accept: 'application/json', authorization: 'Bearer ' + token } })
  if (!self.ok) return null
  let profile = null
  try { profile = await self.json() } catch { return null }
  const user = profile?.data
  return {
    accessToken: token,
    accessExpiresAt: typeof bundle?.data?.access_expires_at === 'number' ? bundle.data.access_expires_at * 1000 : undefined,
    userId: typeof user?.id === 'number' ? user.id : undefined,
    username: typeof user?.username === 'string' ? user.username : undefined,
  }
})()`

/** 探测所需的浏览器能力：页面求值与按地址读 cookie。 */
export interface ConsoleProbeBrowser {
  /** 在该身份的活动页里求值一段 Host 提供的表达式。 */
  evaluate(expression: string): Promise<unknown>
  /** 读取指定地址下的 cookie；只包含这些地址。 */
  cookies(urls: readonly string[]): Promise<readonly { name: string; value: string }[] | undefined>
}

/** 读取 New API 续期 cookie 的地址集合；只包含用户填写的这个站点。 */
export function refreshCookieUrls(baseUrl: string): readonly string[] {
  return [baseUrl, `${baseUrl}/api/user/auth/refresh`]
}

/** 从 cookie 列表里取 New API 的续期凭据。 */
export function pickRefreshCookie(
  cookies: readonly { name: string; value: string }[] | undefined,
): string | undefined {
  const value = cookies?.find(cookie => cookie.name === newApi.NEW_API_REFRESH_COOKIE)?.value
  return value !== undefined && value.length > 0 ? value : undefined
}

/**
 * 廉价判断控制台此刻是否看起来已登录；向导用它决定何时进入下一步。
 *
 * 只看页面里已有的痕迹，不交换任何凭证，因此可以按秒轮询。它可能把已失效的会话
 * 误判为已登录——随后的 {@link readConsoleSession} 会给出准确答案，那时界面退回登录步骤。
 * @param browser - 该身份的浏览器能力。
 * @param kind - 网关种类。
 * @returns 存在登录痕迹时为 true。
 */
export async function consoleSignedIn(
  browser: ConsoleProbeBrowser,
  kind: ChannelGatewayKind,
): Promise<boolean> {
  const marker = await browser.evaluate(kind === 'new-api' ? NEW_API_HINT : SUB2API_HINT)
  return marker === true
}

/**
 * 读一次控制台会话凭据；每个登录流程只应调用一次。
 *
 * New API 的访问令牌由页面自己换出，续期凭据取自交换之后浏览器里的新 cookie——
 * 那是唯一仍然有效的一份。页面的登录态已失效时返回 `not-logged-in`，界面据此退回
 * 登录步骤，不把它当错误展示。
 * @param browser - 该身份的浏览器能力。
 * @param kind - 网关种类。
 * @param baseUrl - 控制台根地址。
 * @param signal - 取消信号。
 * @returns 已登录的会话凭据，或尚未登录的判定。
 */
export async function readConsoleSession(
  browser: ConsoleProbeBrowser,
  kind: ChannelGatewayKind,
  baseUrl: string,
  signal?: AbortSignal,
): Promise<ConsoleResult<ChannelConsoleSession>> {
  if (kind === 'new-api') {
    const probed = await browser.evaluate(NEW_API_SESSION)
    const record = probed !== null && typeof probed === 'object' ? probed as Record<string, unknown> : undefined
    const accessToken = typeof record?.accessToken === 'string' && record.accessToken.length > 0 ? record.accessToken : undefined
    if (accessToken === undefined) {
      return { ok: false, reason: 'not-logged-in', message: 'sign in to the console in the browser view first' }
    }
    // 令牌已经由页面换出，这里只做一次不消耗凭据的复核。
    const self = await newApi.readSelf(baseUrl, accessToken, signal)
    if (!self.ok) return { ok: false, reason: 'not-logged-in', message: 'sign in to the console in the browser view first' }
    // 交换之后浏览器里是轮换过的新凭据；读它才是下次续期能用的那一份。
    const refreshToken = pickRefreshCookie(await browser.cookies(refreshCookieUrls(baseUrl)))
    if (refreshToken === undefined) {
      return { ok: false, reason: 'not-logged-in', message: 'the console session cookie could not be read; sign in again' }
    }
    const expiresAt = typeof record?.accessExpiresAt === 'number' && Number.isFinite(record.accessExpiresAt)
      ? record.accessExpiresAt : undefined
    const username = typeof record?.username === 'string' ? record.username : self.value.username
    return {
      ok: true,
      value: {
        kind,
        baseUrl,
        accessToken,
        refreshToken,
        ...expiresAt === undefined ? {} : { accessExpiresAt: expiresAt },
        userId: self.value.userId,
        ...username === undefined ? {} : { username },
      },
    }
  }

  const stored = await browser.evaluate(SUB2API_SESSION)
  const record = stored !== null && typeof stored === 'object' ? stored as Record<string, unknown> : undefined
  const accessToken = typeof record?.accessToken === 'string' && record.accessToken.length > 0 ? record.accessToken : undefined
  if (accessToken === undefined) {
    return { ok: false, reason: 'not-logged-in', message: 'sign in to the console in the browser view first' }
  }
  const self = await sub2api.readSelf(baseUrl, accessToken, signal)
  if (!self.ok) return { ok: false, reason: 'not-logged-in', message: 'the console session is no longer valid; sign in again' }
  const refreshToken = typeof record?.refreshToken === 'string' ? record.refreshToken : ''
  return {
    ok: true,
    value: {
      kind,
      baseUrl,
      accessToken,
      refreshToken,
      ...self.value.userId === undefined ? {} : { userId: self.value.userId },
      ...self.value.username === undefined ? {} : { username: self.value.username },
    },
  }
}
