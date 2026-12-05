/**
 * 控制台调用共用的传输与校验：地址归一化、JSON 请求、响应形状检查。
 *
 * 这里的请求全部由 Host 侧发起，不经过浏览器：登录后的调用只需要已读到的
 * 令牌与续期凭据，因此页面关掉之后后台续期与分组切换仍然可用。
 * @module coding-channel-login/console/transport
 */

import type { ChannelLoginFailure } from '../types.ts'

/** 一次控制台调用的结果；失败带可操作的原因，不回显凭据。 */
export type ConsoleResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: ChannelLoginFailure; readonly message: string }

/** 失败分支的原因类型；单独导出，供只关心失败原因的调用方标注参数。 */
export type ConsoleFailure = ChannelLoginFailure

/** 控制台根地址的上限；超长地址没有实际意义且会放大日志。 */
const MAX_BASE_URL_LENGTH = 2048

/**
 * 归一化并校验控制台根地址。
 *
 * 只接受无凭据的 http(s) 根地址。带查询串或片段的地址无法判断用户指的是哪个站点，
 * 因此直接拒绝；结尾斜杠去掉，保证拼接稳定。
 * @param value - 用户填写的地址。
 * @returns 归一化后的根地址；不合法时为 undefined。
 */
export function normalizeConsoleUrl(value: string): string | undefined {
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_BASE_URL_LENGTH) return undefined
  if (/[\s\\\u0000-\u0008\u000e-\u001f\u007f]/u.test(trimmed)) return undefined
  let url: URL
  try { url = new URL(trimmed) } catch { return undefined }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
  if (url.username !== '' || url.password !== '') return undefined
  if (url.search !== '' || url.hash !== '') return undefined
  return `${url.origin}${url.pathname.replace(/\/+$/u, '')}`
}

/** 解析 JSON 响应；非 JSON 时按无效响应处理。 */
async function readJson(response: Response): Promise<unknown> {
  const text = await response.text()
  if (text.length === 0) return null
  try { return JSON.parse(text) as unknown } catch { return undefined }
}

/**
 * 发起一次控制台 JSON 请求。
 *
 * 不跟随重定向：令牌与 cookie 只属于用户填写的这个站点，转发给别处等于外泄。
 * 响应非 2xx 或不是 JSON 时返回失败，调用方据 `reason` 决定提示用户重新登录
 * 还是稍后重试。
 * @param url - 完整请求地址。
 * @param init - 方法、请求头与请求体；`redirect` 固定为 `error`。
 * @param signal - 取消信号。
 * @returns 解析后的 JSON 值；失败带原因。
 */
export async function requestJson(
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string },
  signal: AbortSignal | undefined,
  failure: ChannelLoginFailure,
): Promise<ConsoleResult<unknown>> {
  let response: Response
  try {
    response = await fetch(url, {
      ...init,
      redirect: 'error',
      ...signal === undefined ? {} : { signal },
    })
  } catch (error: unknown) {
    return { ok: false, reason: failure, message: error instanceof Error ? error.message : String(error) }
  }
  const value = await readJson(response)
  if (value === undefined) return { ok: false, reason: failure, message: 'the console answered with something that is not JSON' }
  if (!response.ok) {
    // 控制台的说明比状态码有用得多（权限、名称过长、分组不存在都只在这里说）。
    // 只取一行短文本，避免把整段 HTML 错误页带进界面。
    const body = record(value)
    const nested = body?.error !== null && typeof body?.error === 'object'
      ? (body.error as { message?: unknown }).message : undefined
    const detail = typeof body?.message === 'string' ? body.message
      : typeof nested === 'string' ? nested
        : undefined
    const summary = detail === undefined ? '' : `: ${detail.slice(0, 200)}`
    return { ok: false, reason: failure, message: `the console refused the request (HTTP ${String(response.status)})${summary}` }
  }
  return { ok: true, value }
}

/** 取对象字段；非对象时返回 undefined。 */
export function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined
}

/** 取非空字符串字段。 */
export function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/** 取有限数字字段。 */
export function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** 从 `Set-Cookie` 响应头里取某个 cookie 的值。 */
export function cookieValue(setCookie: readonly string[], name: string): string | undefined {
  for (const entry of setCookie) {
    const pair = entry.split(';', 1)[0] ?? ''
    const key = pair.slice(0, pair.indexOf('='))
    if (key === name) return pair.slice(pair.indexOf('=') + 1)
  }
  return undefined
}
