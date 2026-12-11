/**
 * 单个 ACP 会话的公开输入与回调类型。
 * @module coding-acp-client/types
 */

import type {
  ImageContent,
  AuthenticateRequest,
  InitializeResponse,
  RequestPermissionRequest,
  SessionConfigOption,
  SessionNotification,
  TextContent,
} from '@agentclientprotocol/sdk'
import type { Branded } from 'coding-brand'
import type { SubprocessHandle, SubprocessSpawnSpec } from 'coding-subprocess'

/** 已校验的外部会话标识；仅在对应的远端 Agent 命名空间内有效。 */
export type AcpSessionId = Branded<'AcpSessionId'>

/** 支持发送的 ACP 输入块。 */
export type AcpPromptBlock = (TextContent & { type: 'text' }) | (ImageContent & { type: 'image' })

/** 远端最近报告的认证状态，不代表凭据已验证或某次登录已完成。 */
export type AcpAuthState = 'authenticated' | 'unauthenticated' | 'not_required' | 'unknown'

/** 仅包含当前连接的认证状态与已验证的能力声明。 */
export interface AcpAuthStatus {
  readonly supported: boolean
  readonly state: AcpAuthState
}

/** 可信调用方负责兑现的非敏感认证扩展声明；不声明本包不支持的客户端方法。 */
export interface AcpClientCapabilities {
  _meta?: Readonly<Record<string, boolean>>
  auth?: { _meta?: Readonly<Record<string, boolean>> }
}

/** 由调用者注入的进程、会话和实时通知。 */
export interface AcpConnectOptions {
  spawn: (spec: SubprocessSpawnSpec) => SubprocessHandle
  spawnSpec: SubprocessSpawnSpec
  /** 指定时通过 session/load 冷恢复；否则创建新会话。 */
  sessionId?: string
  /** 根据握手声明选择认证请求；返回 undefined 时不主动认证。 */
  selectAuthentication?: (initialize: InitializeResponse, signal: AbortSignal) => Promise<AuthenticateRequest | undefined>
  /** 可信调用方提供的布尔认证扩展声明，不包含凭据。 */
  clientCapabilities?: AcpClientCapabilities
  /** 必须同步消费事件，调用者负责持久化与展示。 */
  onUpdate?: (notification: SessionNotification) => void
  /** 必须同步消费连接级认证状态；只包含能力与四态，不包含账户资料。 */
  onAuthStatus?: (status: AcpAuthStatus) => void
  /** 返回选项 ID；未提供、失败、取消或非法选项均拒绝。 */
  requestPermission?: (request: RequestPermissionRequest, signal: AbortSignal) => Promise<string | undefined>
  /** 每条 JSON 消息的最大 UTF-8 字节数，不含换行。 */
  maxMessageBytes?: number
  /** 关闭 stdin 后等待子进程自行退出的毫秒数。 */
  eofGraceMs?: number
}

/** 连接就绪时的协商结果和已校验的远端会话。 */
export interface AcpSessionInfo {
  readonly sessionId: AcpSessionId
  readonly initialize: InitializeResponse
  readonly configOptions: readonly SessionConfigOption[]
}
