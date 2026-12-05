/**
 * New API 控制台：登录态探测、令牌续期、创建与改绑推理 key、分组与模型目录。
 *
 * 全部调用由 Host 直接发起，鉴权只用已读到的访问令牌（`Authorization: Bearer`）
 * 与用户 id（`New-Api-User`）；续期用 `new_api_refresh` cookie 的值自己构造请求，
 * 因此不依赖浏览器页面是否还开着。接口形态对照 `../new-api` 的
 * `router/api-router.go`、`controller/token.go` 与 `controller/group.go`。
 * @module coding-channel-login/console/new-api
 */

import type {
  ChannelApiKey, ChannelConsoleSession, ChannelGroup,
} from '../types.ts'
import {
  cookieValue, finite, normalizeConsoleUrl, record, requestJson, text,
  type ConsoleFailure, type ConsoleResult,
} from './transport.ts'

/** 续期 cookie 的名字，见 `service/auth_session.go` 的 `RefreshCookieName`。 */
export const NEW_API_REFRESH_COOKIE = 'new_api_refresh'

/** 访问令牌在到期前多少毫秒就视为需要续期；留出一次请求的余量。 */
const REFRESH_MARGIN_MS = 60_000

/** v1 系分支的浏览器会话 cookie 名（gin sessions 的默认名）。 */
export const NEW_API_SESSION_COOKIE = 'session'

/** `/api/user/self` 里我们关心的字段：用户 id、用户名与它所属的分组。 */
export interface SelfView {
  userId: number
  username?: string
  /** 用户自己的分组；新建 key 不指定分组时应当落到这里。 */
  group?: string
}

/** 构造带会话鉴权的请求头。 */
function authHeaders(session: ChannelConsoleSession): Record<string, string> {
  return {
    accept: 'application/json',
    // v1 系分支用会话 cookie 鉴权，没有可续期的访问令牌；v2 用 Bearer。
    ...session.sessionCookie === undefined
      ? { authorization: `Bearer ${session.accessToken}` }
      : { cookie: `${NEW_API_SESSION_COOKIE}=${session.sessionCookie}` },
    ...session.userId === undefined ? {} : { 'new-api-user': String(session.userId) },
  }
}

/** 只带访问令牌的探测请求头；此时还没有用户 id。 */
function probeHeaders(baseUrl: string, accessToken: string): Record<string, string> {
  return authHeaders({ kind: 'new-api', baseUrl, accessToken, refreshToken: '' })
}

/** New API 统一用 `{ success, message, data }` 包一层；失败时把 message 当诊断。 */
function unwrap(value: unknown, failure: ConsoleFailure): ConsoleResult<unknown> {
  const body = record(value)
  if (body === undefined) return { ok: false, reason: failure, message: 'the console answered with an unexpected shape' }
  if (body.success !== true) {
    return { ok: false, reason: failure, message: text(body.message) ?? 'the console refused the request' }
  }
  return { ok: true, value: body.data }
}

/** 解包统一响应并取出对象型的 data；失败时原样返回。 */
function unwrapRecord(value: unknown, failure: ConsoleFailure): ConsoleResult<Record<string, unknown>> {
  const unwrapped = unwrap(value, failure)
  if (!unwrapped.ok) return unwrapped
  const data = record(unwrapped.value)
  return data === undefined
    ? { ok: false, reason: failure, message: 'the console answered with an unexpected shape' }
    : { ok: true, value: data }
}

/**
 * 读取当前登录用户，用于探测登录是否完成并取得 `New-Api-User` 需要的 id。
 * @param baseUrl - 控制台根地址。
 * @param accessToken - 页面里读到的访问令牌。
 * @param signal - 取消信号。
 * @returns 用户 id 与用户名；未登录或令牌无效时失败。
 */
export async function readSelf(
  baseUrl: string,
  accessToken: string,
  signal?: AbortSignal,
): Promise<ConsoleResult<SelfView>> {
  return readSelfWith(probeHeaders(baseUrl, accessToken), baseUrl, signal)
}

/**
 * 用浏览器会话 cookie 读取当前用户；v1 系分支没有访问令牌，只能这样确认登录。
 * @param baseUrl - 控制台根地址。
 * @param sessionCookie - 浏览器会话 cookie 的值。
 * @param userId - 页面里读到的登录用户 id；v1 系分支要求它随 `New-Api-User` 头发送。
 * @param signal - 取消信号。
 * @returns 用户 id 与用户名；cookie 无效时失败。
 */
export async function readSelfWithCookie(
  baseUrl: string,
  sessionCookie: string,
  userId: number,
  signal?: AbortSignal,
): Promise<ConsoleResult<SelfView>> {
  // v1 系分支要求 `New-Api-User` 与登录用户一致，而它只能从页面里读到。
  return readSelfWith({
    accept: 'application/json',
    cookie: `${NEW_API_SESSION_COOKIE}=${sessionCookie}`,
    'new-api-user': String(userId),
  }, baseUrl, signal)
}

/** 用给定的请求头读一次当前用户；`New-Api-User` 先由调用方补上，这里只填 user id 前的那次。 */
async function readSelfWith(
  headers: Record<string, string>,
  baseUrl: string,
  signal?: AbortSignal,
): Promise<ConsoleResult<SelfView>> {
  const response = await requestJson(`${baseUrl}/api/user/self`, { headers }, signal, 'not-logged-in')
  if (!response.ok) return response
  const data = unwrapRecord(response.value, 'not-logged-in')
  if (!data.ok) return data
  const userId = finite(data.value.id)
  if (userId === undefined) return { ok: false, reason: 'not-logged-in', message: 'the console did not report a user id' }
  const username = text(data.value.username)
  // 用户自己的分组就是新建 key 该落的默认分组；控制台把它放在 `group` 里。
  const group = text(data.value.group)
  return { ok: true, value: { userId, ...username === undefined ? {} : { username }, ...group === undefined ? {} : { group } } }
}

/**
 * 用保存的 refresh cookie 值续期，并取回新的访问令牌与轮换后的 cookie。
 *
 * 服务端每次续期都会轮换 refresh secret，旧值立刻失效，因此调用方必须把返回值
 * 里的 `refreshToken` 落盘，否则下一次续期会被判为重放而撤销整个登录会话。
 * @param session - 已保存的控制台会话。
 * @param signal - 取消信号。
 * @returns 新的访问令牌、到期时间与轮换后的续期凭据；续期凭据失效时失败。
 */
export async function refreshSession(
  session: ChannelConsoleSession,
  signal?: AbortSignal,
): Promise<ConsoleResult<{ accessToken: string; refreshToken: string; accessExpiresAt?: number }>> {
  let response: Response
  try {
    response = await fetch(`${session.baseUrl}/api/user/auth/refresh`, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        cookie: `${NEW_API_REFRESH_COOKIE}=${session.refreshToken}`,
      },
      redirect: 'error',
      ...signal === undefined ? {} : { signal },
    })
  } catch (error: unknown) {
    return { ok: false, reason: 'login-required', message: error instanceof Error ? error.message : String(error) }
  }
  const value = await response.json().catch(() => undefined) as unknown
  if (!response.ok || record(value)?.success !== true) {
    return { ok: false, reason: 'login-required', message: 'the console session expired; sign in again' }
  }
  const data = record(record(value)?.data)
  const accessToken = text(data?.access_token)
  if (accessToken === undefined) {
    return { ok: false, reason: 'login-required', message: 'the console did not return a renewed access token' }
  }
  const rotated = cookieValue(response.headers.getSetCookie(), NEW_API_REFRESH_COOKIE) ?? session.refreshToken
  const expiresAt = finite(data?.access_expires_at)
  return {
    ok: true,
    value: {
      accessToken,
      refreshToken: rotated,
      ...expiresAt === undefined ? {} : { accessExpiresAt: expiresAt * 1000 },
    },
  }
}

/** 访问令牌是否已接近到期。 */
export function needsRefresh(session: ChannelConsoleSession, now: number = Date.now()): boolean {
  return session.accessExpiresAt !== undefined && session.accessExpiresAt - REFRESH_MARGIN_MS <= now
}

/**
 * 列出该账号可绑定的分组。
 * @param session - 已保存的控制台会话。
 * @param signal - 取消信号。
 * @returns 分组列表；`auto` 之外的分组名按字典序排列。
 */
export async function listGroups(
  session: ChannelConsoleSession,
  signal?: AbortSignal,
): Promise<ConsoleResult<readonly ChannelGroup[]>> {
  const response = await requestJson(`${session.baseUrl}/api/user/self/groups`, { headers: authHeaders(session) }, signal, 'group-listing-failed')
  if (!response.ok) return response
  const data = unwrapRecord(response.value, 'group-listing-failed')
  if (!data.ok) return data
  const groups = Object.entries(data.value).flatMap(([id, entry]) => {
    const description = text(record(entry)?.desc)
    return [{ id, name: id, ...description === undefined ? {} : { description } }]
  })
  return { ok: true, value: groups }
}

/** 一把已存在的 `coding` key；用它避免重复创建。 */
async function findCodingToken(
  session: ChannelConsoleSession,
  signal?: AbortSignal,
): Promise<ConsoleResult<ChannelApiKey | undefined>> {
  const response = await requestJson(`${session.baseUrl}/api/token/?p=1&page_size=100`, { headers: authHeaders(session) }, signal, 'key-creation-failed')
  if (!response.ok) return response
  const page = unwrapRecord(response.value, 'key-creation-failed')
  if (!page.ok) return page
  const items = Array.isArray(page.value.items) ? page.value.items : undefined
  if (items === undefined) return { ok: false, reason: 'key-creation-failed', message: 'the console did not list existing keys' }
  const found = items.flatMap((entry: unknown) => {
    const item = record(entry)
    if (item === undefined || item.name !== 'coding') return []
    const id = finite(item.id)
    if (id === undefined) return []
    const group = text(item.group)
    return [{ id: String(id), name: 'coding', ...group === undefined ? {} : { group } }]
  })[0]
  if (found === undefined) return { ok: true, value: undefined }
  // 列表只给掩码后的 key，完整值要单独取。
  const full = await requestJson(`${session.baseUrl}/api/token/${found.id}/key`, { method: 'POST', headers: authHeaders(session) }, signal, 'key-creation-failed')
  if (!full.ok) return full
  const revealed = unwrapRecord(full.value, 'key-creation-failed')
  if (!revealed.ok) return revealed
  const secret = text(revealed.value.key)
  if (secret === undefined) return { ok: false, reason: 'key-creation-failed', message: 'the console did not return the full key' }
  return { ok: true, value: { ...found, secret: `sk-${secret.replace(/^sk-/u, '')}` } }
}

/**
 * 取得名为 `coding` 的推理 key：已存在就复用，不存在就新建。
 *
 * 复用而不是每次新建，是因为重复创建会不断堆积无用令牌，而这些令牌都按用户
 * 令牌上限计费；复用也让分组切换只需要改绑既有 key。
 * @param session - 已保存的控制台会话。
 * @param group - 要绑定的分组名；省略则不绑定。
 * @param signal - 取消信号。
 * @returns key 记录与完整 key 值。
 */
export async function ensureKey(
  session: ChannelConsoleSession,
  group?: string,
  signal?: AbortSignal,
): Promise<ConsoleResult<ChannelApiKey>> {
  const existing = await findCodingToken(session, signal)
  if (!existing.ok) return existing
  if (existing.value !== undefined) {
    if (group !== undefined && existing.value.group !== group) {
      return updateKeyGroup(session, existing.value, group, signal)
    }
    // 没指定分组且现有的 key 也没绑分组：补上用户自己的分组，别让它停在「不绑定」。
    return settleGroup(session, existing.value, signal)
  }
  const created = await requestJson(`${session.baseUrl}/api/token/`, {
    method: 'POST',
    headers: { ...authHeaders(session), 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'coding',
      expired_time: -1,
      remain_quota: 0,
      unlimited_quota: true,
      model_limits_enabled: false,
      model_limits: '',
      allow_ips: '',
      ...group === undefined ? {} : { group },
    }),
  }, signal, 'key-creation-failed')
  if (!created.ok) return created
  const again = await findCodingToken(session, signal)
  if (!again.ok) return again
  if (again.value === undefined) return { ok: false, reason: 'key-creation-failed', message: 'the console did not return the created key' }
  return settleGroup(session, again.value, signal)
}

/**
 * 把「没有分组」的 key 绑到用户自己的分组上。
 *
 * 控制台允许 key 不绑分组，此时它按用户分组路由；但界面上显示成「不绑定分组」既
 * 不符合实际、也让用户没法确认自己在哪个分组，所以建完就显式写上。
 * @param session - 该渠道的控制台会话。
 * @param key - 刚建好或已存在的 key。
 * @param signal - 取消信号。
 * @returns 绑好分组的 key；读不到用户分组时原样返回。
 */
async function settleGroup(
  session: ChannelConsoleSession,
  key: ChannelApiKey,
  signal?: AbortSignal,
): Promise<ConsoleResult<ChannelApiKey>> {
  if (key.group !== undefined && key.group.length > 0) return { ok: true, value: key }
  // v1 系分支没有访问令牌，只能用会话 cookie 读自己。
  const self = session.sessionCookie === undefined
    ? await readSelf(session.baseUrl, session.accessToken, signal)
    : await readSelfWithCookie(session.baseUrl, session.sessionCookie, session.userId ?? 0, signal)
  const group = self.ok ? self.value.group : undefined
  if (group === undefined || group.length === 0) return { ok: true, value: key }
  return updateKeyGroup(session, key, group, signal)
}

/**
 * 把既有 key 改绑到另一个分组。
 * @param session - 已保存的控制台会话。
 * @param key - 既有 key 记录。
 * @param group - 目标分组名。
 * @param signal - 取消信号。
 * @returns 改绑后的 key 记录；完整 key 值不变。
 */
export async function updateKeyGroup(
  session: ChannelConsoleSession,
  key: ChannelApiKey,
  group: string,
  signal?: AbortSignal,
): Promise<ConsoleResult<ChannelApiKey>> {
  const response = await requestJson(`${session.baseUrl}/api/token/`, {
    method: 'PUT',
    headers: { ...authHeaders(session), 'content-type': 'application/json' },
    body: JSON.stringify({
      id: Number(key.id),
      name: key.name,
      expired_time: -1,
      remain_quota: 0,
      unlimited_quota: true,
      model_limits_enabled: false,
      model_limits: '',
      allow_ips: '',
      group,
    }),
  }, signal, 'key-creation-failed')
  if (!response.ok) return response
  return { ok: true, value: { ...key, group } }
}

/**
 * 列出某个分组下可用的模型。
 *
 * 走网关侧的 `/v1/models` 并带上推理 key：它反映的是 key 实际能调用的模型，
 * 与真正发起对话时的判定一致；控制台侧的 `/api/user/models` 只按分组配置回答。
 * @param baseUrl - 控制台根地址。
 * @param apiKey - 推理 key 的完整值。
 * @param signal - 取消信号。
 * @returns 模型 id 列表。
 */
export async function listModels(
  baseUrl: string,
  apiKey: string,
  signal?: AbortSignal,
): Promise<ConsoleResult<readonly string[]>> {
  const response = await requestJson(`${baseUrl}/v1/models`, {
    headers: { accept: 'application/json', authorization: `Bearer ${apiKey}` },
  }, signal, 'model-listing-failed')
  if (!response.ok) return response
  const data = record(response.value)?.data
  if (!Array.isArray(data)) return { ok: false, reason: 'model-listing-failed', message: 'the gateway did not list any model' }
  return { ok: true, value: data.flatMap((entry: unknown) => {
    const id = text(record(entry)?.id)
    return id === undefined ? [] : [id]
  }) }
}

/** 归一化控制台根地址；New API 与 Sub2API 共用同一规则。 */
export const normalizeBaseUrl = normalizeConsoleUrl
