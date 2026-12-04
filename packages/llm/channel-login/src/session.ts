/**
 * 探测内置浏览器里的控制台是否已登录，并读出会话凭据。
 *
 * 两种网关的登录态存放位置不同，因此探测方式也不同：
 *
 * - New API 的访问令牌只存在前端内存里，页面脚本读不到；续期凭据在 HttpOnly
 *   cookie `new_api_refresh` 中。因此探测先读 cookie，再用它换一次访问令牌——
 *   换得到就说明登录有效，换不到就是还没登录或会话已失效。
 * - Sub2API 把 `auth_token` 与 `refresh_token` 放在 localStorage，页面内直接可读。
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
    // 用续期凭据换访问令牌：换得到即登录有效，换不到即会话已失效。
    const renewed = await newApi.refreshSession({ kind, baseUrl, accessToken: '', refreshToken }, signal)
    if (!renewed.ok) return { ok: false, reason: 'not-logged-in', message: 'the console session is no longer valid; sign in again' }
    const self = await newApi.readSelf(baseUrl, renewed.value.accessToken, signal)
    if (!self.ok) return { ok: false, reason: 'not-logged-in', message: 'sign in to the console in the browser view first' }
    return {
      ok: true,
      value: {
        kind,
        baseUrl,
        accessToken: renewed.value.accessToken,
        refreshToken: renewed.value.refreshToken,
        ...renewed.value.accessExpiresAt === undefined ? {} : { accessExpiresAt: renewed.value.accessExpiresAt },
        userId: self.value.userId,
        ...self.value.username === undefined ? {} : { username: self.value.username },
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
