/**
 * ACP 执行提供方的可信注入面。
 *
 * 这些类型只描述进程内回调，不承载可序列化配置、程序路径或凭据。
 * @module coding-acp-execution/types
 */

import type { RequestPermissionRequest, SessionNotification } from '@agentclientprotocol/sdk'
import type { AcpSession, AcpPromptBlock } from 'coding-acp-client'
import type { ImageAttachmentRef } from 'coding-attachment'
import type { AcpExecutionChannel, Agent, AgentExecutionTarget } from 'coding-agent'

/** 适配器接受的 ACP 目标；目标本身不含程序路径、凭据或进程参数。 */
export type AcpExecutionTarget = Extract<AgentExecutionTarget, {
  /** ACP 目标判别字段。 */
  kind: 'acp'
}>

/** 解析已持久化图片引用后交给 ACP 的内联图片。 */
export type AcpInlineImage = Extract<AcpPromptBlock, {
  /** ACP 图片块判别字段。 */
  type: 'image'
}>

/**
 * 将会话里的不可变图片引用解析为 ACP 内联图片。
 *
 * 解析器由 Host owner 注入，适配器不会读取文件、拼接路径或解析凭据。
 */
export type ResolveAcpImage = (
  attachment: ImageAttachmentRef,
  signal: AbortSignal,
) => Promise<AcpInlineImage>

/** ACP 权限请求的可信转发器；适配器不在本包内选择允许或拒绝。 */
export type AcpPermissionHandler = (
  request: RequestPermissionRequest,
  signal: AbortSignal,
) => Promise<string | undefined>

/**
 * 一个可复用的远端连接。
 *
 * `close` 可由 connector 负责额外的宿主资源清理；适配器始终先关闭
 * `session`。连接一旦从适配器缓存移除，不能再次用于提示词。
 */
export interface AcpExecutionConnection {
  /** 已完成握手并绑定远端会话身份的 ACP 会话。 */
  readonly session: AcpSession
  /** 可选的连接所有者清理钩子；Provider 关闭会话后调用它释放宿主资源。 */
  readonly close?: () => Promise<void>
}

/**
 * Host owner 注入的连接工厂。
 *
 * `onUpdate` 与 `requestPermission` 是连接级稳定回调；适配器通过可变当前
 * handler 把它们路由到当前提示词，避免复用连接时捕获上一轮闭包。
 */
export interface AcpExecutionConnector {
  /** 仅向普通会话公布可由此连接工厂执行的模型。 */
  readonly channels?: () => readonly AcpExecutionChannel[]
  connect(input: {
    readonly target: AcpExecutionTarget
    readonly agent: Agent
    readonly onUpdate: (notification: SessionNotification) => void
    readonly requestPermission: AcpPermissionHandler
    readonly signal: AbortSignal
  }): Promise<AcpExecutionConnection>
}

/** 仅允许可信程序内回调的 Provider 配置。 */
export interface AcpExecutionConfig {
  /** 创建或恢复远端 ACP 会话，并持有连接级更新与权限转发器。 */
  readonly connector: AcpExecutionConnector
  /** 将会话日志中的图片引用解析为发送给远端的 ACP 内联图片。 */
  readonly resolveImage: ResolveAcpImage
  /** 可选的权限请求转发器；未提供时所有请求均保持未决定。 */
  readonly requestPermission?: (
    request: RequestPermissionRequest, signal: AbortSignal, agent: Agent, target: AcpExecutionTarget,
  ) => Promise<string | undefined>
}
