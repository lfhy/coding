/**
 * Sub2API 控制台：登录态探测、令牌续期、创建与改绑推理 key、分组与模型目录。
 *
 * 全部调用由 Host 直接发起，鉴权只用 JWT 访问令牌；续期把 refresh token 放在请求体
 * 里，因此不依赖浏览器页面是否还开着。接口形态对照 `../sub2api` 的
 * `backend/internal/server/routes/{auth,user}.go` 与 `handler/api_key_handler.go`。
 * @module coding-channel-login/console/sub2api
 */

import type {
  ChannelApiKey, ChannelConsoleSession, ChannelGroup,
} from '../types.ts'
import {
  finite, normalizeConsoleUrl, record, requestJson, text,
  type ConsoleFailure, type ConsoleResult,
} from './transport.ts'

/** 访问令牌在到期前多少毫秒就视为需要续期。 */
const REFRESH_MARGIN_MS = 60_000

/** 构造带会话鉴权的请求头。 */
function authHeaders(session: ChannelConsoleSession): Record<string, string> {
  return { accept: 'application/json', authorization: `Bearer ${session.accessToken}` }
}

/** 只带访问令牌的探测请求头。 */
function probeHeaders(baseUrl: string, accessToken: string): Record<string, string> {
  return authHeaders({ kind: 'sub2api', baseUrl, accessToken, refreshToken: '' })
}

/** Sub2API 统一用 `{ code, message, data }` 包一层，`code` 为 0 才算成功。 */
function unwrap(value: unknown, failure: ConsoleFailure): ConsoleResult<unknown> {
  const body = record(value)
  if (body === undefined) return { ok: false, reason: failure, message: 'the console answered with an unexpected shape' }
  if (body.code !== 0) {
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
 * 读取当前登录用户，用于探测登录是否完成。
 * @param baseUrl - 控制台根地址。
 * @param accessToken - 页面里读到的访问令牌。
 * @param signal - 取消信号。
 * @returns 用户 id 与用户名；未登录或令牌无效时失败。
 */
export async function readSelf(
  baseUrl: string,
  accessToken: string,
  signal?: AbortSignal,
): Promise<ConsoleResult<{ userId?: number; username?: string }>> {
  // 真实 Sub2API 的「当前用户」接口是 /api/v1/auth/me（早期按 /user/profile 写的，
  // 那个路径在服务端不存在，会被当成未登录）。
  const response = await requestJson(`${baseUrl}/api/v1/auth/me`, { headers: probeHeaders(baseUrl, accessToken) }, signal, 'not-logged-in')
  if (!response.ok) return response
  const data = unwrapRecord(response.value, 'not-logged-in')
  if (!data.ok) return data
  // id 在服务端是 int64，个别部署会序列化成字符串。
  const rawId = data.value.id
  const userId = finite(rawId) ?? (typeof rawId === 'string' && /^\d+$/u.test(rawId) ? Number(rawId) : undefined)
  const username = text(data.value.username) ?? text(data.value.email)
  return { ok: true, value: { ...userId === undefined ? {} : { userId }, ...username === undefined ? {} : { username } } }
}

/**
 * 用保存的 refresh token 续期，并取回新的令牌对。
 *
 * 服务端每次续期都会轮换 refresh token，旧值立刻失效，因此调用方必须把返回值里
 * 的 `refreshToken` 落盘。
 * @param session - 已保存的控制台会话。
 * @param signal - 取消信号。
 * @returns 新的访问令牌、续期凭据与到期时间；续期凭据失效时失败。
 */
export async function refreshSession(
  session: ChannelConsoleSession,
  signal?: AbortSignal,
): Promise<ConsoleResult<{ accessToken: string; refreshToken: string; accessExpiresAt?: number }>> {
  const response = await requestJson(`${session.baseUrl}/api/v1/auth/refresh`, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ refresh_token: session.refreshToken }),
  }, signal, 'login-required')
  if (!response.ok) return { ok: false, reason: 'login-required', message: 'the console session expired; sign in again' }
  const data = unwrapRecord(response.value, 'login-required')
  if (!data.ok) return data
  const accessToken = text(data.value.access_token)
  if (accessToken === undefined) {
    return { ok: false, reason: 'login-required', message: 'the console did not return a renewed access token' }
  }
  const expiresIn = finite(data.value.expires_in)
  return {
    ok: true,
    value: {
      accessToken,
      refreshToken: text(data.value.refresh_token) ?? session.refreshToken,
      ...expiresIn === undefined ? {} : { accessExpiresAt: Date.now() + expiresIn * 1000 },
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
 * @returns 分组列表，按 id 升序。
 */
export async function listGroups(
  session: ChannelConsoleSession,
  signal?: AbortSignal,
): Promise<ConsoleResult<readonly ChannelGroup[]>> {
  const response = await requestJson(`${session.baseUrl}/api/v1/groups/available`, { headers: authHeaders(session) }, signal, 'group-listing-failed')
  if (!response.ok) return response
  const data = unwrap(response.value, 'group-listing-failed')
  if (!data.ok || !Array.isArray(data.value)) {
    return { ok: false, reason: 'group-listing-failed', message: 'the console did not list any group' }
  }
  const groups = data.value.flatMap((entry: unknown) => {
    const item = record(entry)
    const id = finite(item?.id)
    if (item === undefined || id === undefined) return []
    const description = text(item.description)
    return [{ id: String(id), name: text(item.name) ?? String(id), ...description === undefined ? {} : { description } }]
  })
  return { ok: true, value: groups }
}

/** 一把已存在的 `coding` key；用它避免重复创建。 */
async function findCodingKey(
  session: ChannelConsoleSession,
  signal?: AbortSignal,
): Promise<ConsoleResult<ChannelApiKey | undefined>> {
  const response = await requestJson(`${session.baseUrl}/api/v1/keys?page=1&page_size=100`, { headers: authHeaders(session) }, signal, 'key-creation-failed')
  if (!response.ok) return response
  const page = unwrapRecord(response.value, 'key-creation-failed')
  if (!page.ok) return page
  const items = Array.isArray(page.value.items) ? page.value.items : undefined
  if (items === undefined) return { ok: false, reason: 'key-creation-failed', message: 'the console did not list existing keys' }
  const found = items.flatMap((entry: unknown) => {
    const item = record(entry)
    if (item === undefined || item.name !== 'coding') return []
    const id = finite(item.id)
    const secret = text(item.key)
    if (id === undefined || secret === undefined) return []
    const group = finite(item.group_id)
    return [{ id: String(id), name: 'coding', secret, ...group === undefined ? {} : { group: String(group) } }]
  })[0]
  return { ok: true, value: found }
}

/**
 * 取得名为 `coding` 的推理 key：已存在就复用，不存在就新建。
 *
 * 复用而不是每次新建，是因为重复创建会不断堆积无用 key，而这些 key 都按用户
 * 配额计费；复用也让分组切换只需要改绑既有 key。
 * @param session - 已保存的控制台会话。
 * @param group - 要绑定的分组 id；省略则不绑定。
 * @param signal - 取消信号。
 * @returns key 记录与完整 key 值。
 */
export async function ensureKey(
  session: ChannelConsoleSession,
  group?: string,
  signal?: AbortSignal,
): Promise<ConsoleResult<ChannelApiKey>> {
  const existing = await findCodingKey(session, signal)
  if (!existing.ok) return existing
  if (existing.value !== undefined) {
    if (group !== undefined && existing.value.group !== group) {
      return updateKeyGroup(session, existing.value, group, signal)
    }
    return settleGroup(session, existing.value, signal)
  }
  const created = await requestJson(`${session.baseUrl}/api/v1/keys`, {
    method: 'POST',
    headers: { ...authHeaders(session), 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'coding', ...group === undefined ? {} : { group_id: Number(group) } }),
  }, signal, 'key-creation-failed')
  if (!created.ok) return created
  const data = unwrapRecord(created.value, 'key-creation-failed')
  if (!data.ok) return data
  const id = finite(data.value.id)
  const secret = text(data.value.key)
  if (id === undefined || secret === undefined) {
    return { ok: false, reason: 'key-creation-failed', message: 'the console did not return the created key' }
  }
  const groupId = finite(data.value.group_id)
  const created_key: ChannelApiKey = {
    id: String(id), name: 'coding', secret, ...groupId === undefined ? {} : { group: String(groupId) },
  }
  return settleGroup(session, created_key, signal)
}

/**
 * 把没绑分组的 key 落到第一个可用分组上。
 *
 * 服务端允许 key 不绑分组（按默认路由走），但界面上显示成「不绑定分组」既看不出实际
 * 归属，也没法确认切换是否生效；建完就显式写上一个。
 * @param session - 该渠道的控制台会话。
 * @param key - 刚建好或已存在的 key。
 * @param signal - 取消信号。
 * @returns 绑好分组的 key；列不出分组时原样返回。
 */
async function settleGroup(
  session: ChannelConsoleSession,
  key: ChannelApiKey,
  signal?: AbortSignal,
): Promise<ConsoleResult<ChannelApiKey>> {
  if (key.group !== undefined && key.group.length > 0) return { ok: true, value: key }
  const groups = await listGroups(session, signal)
  const first = groups.ok ? groups.value[0] : undefined
  if (first === undefined) return { ok: true, value: key }
  return updateKeyGroup(session, key, first.id, signal)
}

/**
 * 把既有 key 改绑到另一个分组。
 * @param session - 已保存的控制台会话。
 * @param key - 既有 key 记录。
 * @param group - 目标分组 id。
 * @param signal - 取消信号。
 * @returns 改绑后的 key 记录；完整 key 值不变。
 */
export async function updateKeyGroup(
  session: ChannelConsoleSession,
  key: ChannelApiKey,
  group: string,
  signal?: AbortSignal,
): Promise<ConsoleResult<ChannelApiKey>> {
  const response = await requestJson(`${session.baseUrl}/api/v1/keys/${key.id}`, {
    method: 'PUT',
    headers: { ...authHeaders(session), 'content-type': 'application/json' },
    body: JSON.stringify({ name: key.name, group_id: Number(group) }),
  }, signal, 'key-creation-failed')
  if (!response.ok) return response
  return { ok: true, value: { ...key, group } }
}

/**
 * 列出 key 当前分组下可用的模型。
 *
 * 走网关侧的 `/v1/models` 并带上推理 key：模型目录由 key 绑定的分组决定，与真正
 * 发起对话时的判定一致，因此切换分组后必须重新拉取。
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
