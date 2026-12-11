/**
 * ACP 认证声明、请求和响应的边界校验；错误不包含远端数据。
 * @module coding-acp-client/auth
 */

import { isDeepStrictEqual } from 'node:util'
import type { AuthMethod, AuthenticateRequest } from '@agentclientprotocol/sdk'
import {
  zAuthMethodAgent,
  zAuthMethodEnvVar,
  zAuthMethodTerminal,
  zAuthenticateRequest,
  zAuthenticateResponse,
} from '@agentclientprotocol/sdk/dist/schema/zod.gen.js'
import type { AcpClientCapabilities } from './types.ts'

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
}

/** 仅允许可信调用方声明非敏感布尔扩展，不伪称支持文件、终端或交互请求。 */
export function clientCapabilities(value: unknown): AcpClientCapabilities {
  if (value === undefined) return {}
  try {
    const copy: unknown = structuredClone(value)
    if (!record(copy) || Object.keys(copy).some(key => key !== '_meta' && key !== 'auth')) throw new Error()
    const metadata = (item: unknown): boolean => record(item) && Object.values(item).every(field => typeof field === 'boolean')
    if (Object.hasOwn(copy, '_meta') && !metadata(copy._meta)) throw new Error()
    if (Object.hasOwn(copy, 'auth')) {
      if (!record(copy.auth) || Object.keys(copy.auth).some(key => key !== '_meta')) throw new Error()
      if (Object.hasOwn(copy.auth, '_meta') && !metadata(copy.auth._meta)) throw new Error()
    }
    return copy
  } catch {
    throw new Error('ACP 客户端能力声明无效')
  }
}

/** 允许 SDK 补默认值，但不允许它丢弃认证声明的任何字段。 */
function preservesFields(raw: unknown, parsed: unknown): boolean {
  if (Object.is(raw, parsed)) return true
  if (Array.isArray(raw)) {
    return Array.isArray(parsed) && raw.length === parsed.length
      && raw.every((value, index) => preservesFields(value, parsed[index]))
  }
  if (record(raw)) {
    return record(parsed) && Object.keys(raw).every(key => Object.hasOwn(parsed, key) && preservesFields(raw[key], parsed[key]))
  }
  return isDeepStrictEqual(raw, parsed)
}

/** 仅接受远端明确声明且没有歧义的认证方法。 */
export function authenticationMethods(value: unknown): AuthMethod[] {
  const raw = (value as { authMethods?: unknown }).authMethods
  if (raw === undefined) return []
  if (!Array.isArray(raw)) throw new Error('ACP 认证方法声明无效')
  const ids = new Set<string>()
  for (const method of raw) {
    if (!method || typeof method !== 'object' || Array.isArray(method)) throw new Error('ACP 认证方法声明无效')
    const { type, id } = method as { type?: unknown; id?: unknown }
    const schema = type === undefined || type === 'agent' ? zAuthMethodAgent
      : type === 'env_var' ? zAuthMethodEnvVar : type === 'terminal' ? zAuthMethodTerminal : undefined
    const parsed = schema?.safeParse(method)
    const preserved = parsed?.success && preservesFields(method, { ...parsed.data, ...type === undefined ? {} : { type } })
    if (!preserved || typeof id !== 'string' || !id.trim()
      || Buffer.byteLength(id) > 1024 || /[\u0000-\u001f\u007f]/u.test(id) || ids.has(id)) {
      throw new Error('ACP 认证方法声明无效')
    }
    ids.add(id)
  }
  return structuredClone(raw) as AuthMethod[]
}

/** 校验调用方选择，不回显方法标识或携带的认证数据。 */
export function authenticationRequest(value: unknown, ids: ReadonlySet<string>): AuthenticateRequest {
  const result = zAuthenticateRequest.safeParse(value)
  if (!result.success || !isDeepStrictEqual(value, result.data) || !ids.has(result.data.methodId)) {
    throw new Error('ACP 认证请求无效')
  }
  return result.data as AuthenticateRequest
}

/** 不把空值、被校验器丢弃的字段或错误响应当作认证成功。 */
export function authenticationResponse(value: unknown): void {
  const result = zAuthenticateResponse.safeParse(value)
  if (!result.success || !isDeepStrictEqual(value, result.data)) throw new Error('ACP 认证响应无效')
}
