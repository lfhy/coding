/**
 * 探测内置浏览器里的控制台是否已登录，并读出会话凭据。
 *
 * 两种网关的登录态存放位置不同，因此探测方式也不同：
 *
 * - New API 的访问令牌只存在前端内存里，页面脚本读不到；续期凭据在 HttpOnly
 *   cookie `new_api_refresh` 中。探测只读这条 cookie，不再自己续期。
 * - Sub2API 把 `auth_token` 与 `refresh_token` 放在 localStorage，页面内直接可读。
 *
 * 探测绝不发起续期：两种网关的续期凭据都是一次性的（New API 轮换后旧值在宽限期外
 * 重放会撤销整个登录会话，Sub2API 原子消费旧值），而登录向导会连续轮询探测，同一条
 * 凭据被换两次就会把用户刚完成的登录撤销掉。续期只由 {@link ../index.ts} 的后台循环
 * 在访问令牌快到期时做一次，并立刻把轮换后的新凭据落盘。
 *
 * 每次探测只做一次判断，不在 Host 侧等待用户操作：用户扫码、输密码或过二次验证
 * 要多久都由界面决定，界面自己轮询。
 * @module coding-channel-login/session
 */

import type { ChannelConsoleSession, ChannelGatewayKind } from './types.ts'
import * as newApi from './console/new-api.ts'
import * as sub2api from './console/sub2api.ts'
import type { ConsoleResult } from './console/transport.ts'

/** 页面内读取 Sub2API 登录态的表达式；只读同源存储，不发请求。 */
const SUB2API_STORAGE_PROBE = `(() => {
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
 * 页面内用浏览器自身的登录态确认 New API 是否已登录，并取回访问令牌。
 *
 * 请求由页面自己发出：续期 cookie 是 HttpOnly 的，只有浏览器替它带上时才有效；
 * Host 侧再构造一次请求既拿不到这条 cookie，也会多换一次续期凭据。
 */
const NEW_API_SESSION_PROBE = `(async () => {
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
 * 探测控制台是否已登录；已登录时返回可直接用于后续调用的会话凭据。
 *
 * New API 的访问令牌由页面自己用浏览器的登录态换出，续期凭据取自浏览器当前的
 * cookie——两条都是「此刻有效」的那一份，因此连续探测不会互相撤销。
 *
 * 页面还没登录时返回 `not-logged-in`，界面据此继续等待并提示用户在浏览器视图里
 * 完成登录；不把它当错误展示。
 * @param browser - 该身份的浏览器能力。
 * @param kind - 网关种类。
 * @param baseUrl - 控制台根地址。
 * @param signal - 取消信号。
 * @returns 已登录的会话凭据，或尚未登录的判定。
 */
export async function probeConsoleSession(
  browser: ConsoleProbeBrowser,
  kind: ChannelGatewayKind,
  baseUrl: string,
  signal?: AbortSignal,
): Promise<ConsoleResult<ChannelConsoleSession>> {
  if (kind === 'new-api') {
    const refreshToken = pickRefreshCookie(await browser.cookies(refreshCookieUrls(baseUrl)))
    if (refreshToken === undefined) {
      return { ok: false, reason: 'not-logged-in', message: 'sign in to the console in the browser view first' }
    }
    const probed = await browser.evaluate(NEW_API_SESSION_PROBE)
    const record = probed !== null && typeof probed === 'object' ? probed as Record<string, unknown> : undefined
    const accessToken = typeof record?.accessToken === 'string' && record.accessToken.length > 0 ? record.accessToken : undefined
    if (accessToken === undefined) {
      return { ok: false, reason: 'not-logged-in', message: 'sign in to the console in the browser view first' }
    }
    // 页面换出的访问令牌要经 Host 复核一次；这一步不消耗续期凭据。
    const self = await newApi.readSelf(baseUrl, accessToken, signal)
    if (!self.ok) return { ok: false, reason: 'not-logged-in', message: 'sign in to the console in the browser view first' }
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

  const stored = await browser.evaluate(SUB2API_STORAGE_PROBE)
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
