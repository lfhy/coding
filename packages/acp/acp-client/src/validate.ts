/**
 * 在 ACP 进程边界校验 SDK 类型及本客户端依赖的语义。
 * @module coding-acp-client/validate
 */

import { isDeepStrictEqual } from 'node:util'
import type {
  InitializeResponse,
  LoadSessionResponse,
  NewSessionResponse,
  PromptResponse,
  RequestPermissionRequest,
  SessionConfigOption,
  SessionNotification,
  SetSessionConfigOptionResponse,
} from '@agentclientprotocol/sdk'
import {
  zInitializeResponse,
  zLoadSessionResponse,
  zNewSessionResponse,
  zPromptResponse,
  zRequestPermissionRequest,
  zSessionConfigOption,
  zSessionNotification,
  zSetSessionConfigOptionResponse,
} from '@agentclientprotocol/sdk/dist/schema/zod.gen.js'
import type { AcpSessionId } from './types.ts'

/** 校验外部标识而不更改其内容，避免跨进程命名空间被误用。 */
export function sessionId(value: unknown): AcpSessionId {
  if (typeof value !== 'string' || !value.trim() || Buffer.byteLength(value) > 1024 || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new Error('ACP 会话标识无效')
  }
  return value as AcpSessionId
}

function validate(schema: { safeParse: (value: unknown) => { success: boolean; data?: unknown } }, value: unknown, label: string): unknown {
  const result = schema.safeParse(value)
  if (!result.success) throw new Error(`ACP ${label}格式无效`)
  return result.data
}

/** SDK 对部分数组跳过非法项，本客户端对配置列表要求完整。 */
function options(value: unknown): SessionConfigOption[] {
  if (!Array.isArray(value) || !value.every((option) => {
    const parsed = zSessionConfigOption.safeParse(option)
    return parsed.success && isDeepStrictEqual(option, parsed.data)
  })) {
    throw new Error('ACP 会话配置格式无效')
  }
  const ids = value.map((option: SessionConfigOption) => option.id)
  if (new Set(ids).size !== ids.length || ids.some(id => !id)) throw new Error('ACP 会话配置标识无效')
  return value as SessionConfigOption[]
}

/** 校验握手协商结果。 */
export function initializeResponse(value: unknown): InitializeResponse {
  return validate(zInitializeResponse, value, '初始化响应') as InitializeResponse
}

/** 校验创建或恢复响应，包括不可丢弃非法项的配置列表。 */
export function sessionResponse(value: unknown, load: boolean): NewSessionResponse | LoadSessionResponse {
  const raw = value as { configOptions?: unknown } | null
  if (raw?.configOptions != null) options(raw.configOptions)
  return (load
    ? validate(zLoadSessionResponse, value, '恢复响应')
    : validate(zNewSessionResponse, value, '创建响应')) as NewSessionResponse | LoadSessionResponse
}

/** 校验配置变更的完整回执。 */
export function configResponse(value: unknown): SetSessionConfigOptionResponse {
  options((value as { configOptions?: unknown } | null)?.configOptions)
  return validate(zSetSessionConfigOptionResponse, value, '配置响应') as SetSessionConfigOptionResponse
}

/** 校验轮次的结束原因。 */
export function promptResponse(value: unknown): PromptResponse {
  return validate(zPromptResponse, value, '轮次响应') as PromptResponse
}

/** 校验会话更新并保留 SDK 定义的内容和扩展元数据。 */
export function notification(value: unknown): SessionNotification {
  const raw = value as { update?: { sessionUpdate?: unknown; configOptions?: unknown } } | null
  if (raw?.update?.sessionUpdate === 'config_option_update') options(raw.update.configOptions)
  const result = validate(zSessionNotification, value, '会话更新') as SessionNotification
  sessionId(result.sessionId)
  return result
}

/** 校验权限请求及唯一选项 ID。 */
export function permissionRequest(value: unknown): RequestPermissionRequest {
  const result = validate(zRequestPermissionRequest, value, '权限请求') as RequestPermissionRequest
  // SDK 对部分非法字段会回退或丢项；审批必须基于与远端请求完全一致的信息。
  if (!isDeepStrictEqual(value, result)) throw new Error('ACP 权限请求包含无法验证的内容')
  sessionId(result.sessionId)
  const ids = result.options.map(option => option.optionId)
  if (new Set(ids).size !== ids.length || ids.some(id => !id)) throw new Error('ACP 权限选项标识无效')
  return result
}
