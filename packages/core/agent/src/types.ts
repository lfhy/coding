/**
 * Agent 的持久会话事件类型，可由纯类型消费方引用。
 *
 * @module coding-agent/types
 */

import type { Branded } from 'coding-brand'
import type { ContentBlock, UserMessage } from 'coding-llm/types'
import type { MessageId } from 'coding-llm/brand'

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * 外部渠道已保存、恢复或移除，目录消费者应重新查询，不广播连接细节。
     * @mode emit
     */
    'acp/channels-updated'(): void
  }
}

/** ACP 渠道的稳定身份，不包含登录数据或程序路径。 */
export type AcpConnectionId = Branded<'AcpConnectionId'>

/** 会话下一轮的执行目标；本地模型选择仍由现有模型路由持有。 */
export type AgentExecutionTarget =
  | { readonly kind: 'native' }
  | { readonly kind: 'acp'; readonly connectionId: AcpConnectionId; readonly modelId: string; readonly reasoningEffort?: string }

/** ACP 实际发送的文本或已准入图片引用，顺序与协议输入一致。 */
export type AcpPromptContent = Extract<ContentBlock, { type: 'text' | 'image' }>

/** 一次外部提示词发送意图；记录目标身份和完整输入，不保存凭据。 */
export interface AcpPromptEvent {
  readonly turn: number
  readonly promptIndex: number
  readonly connectionId: AcpConnectionId
  readonly modelId: string
  readonly remoteSessionId: string
  readonly content: readonly AcpPromptContent[]
}

/** 已收到并校验匹配本次提示词的成功或达到上限响应，证明远端实际处理过请求。 */
export interface AcpPromptCompleted {
  readonly turn: number
  readonly promptIndex: number
  readonly outcome: 'completed' | 'max-tokens'
}

/** 同一次外部提示词中一条本地消息的稳定关联坐标。 */
export interface AcpMessageIdentity {
  readonly turn: number
  readonly promptIndex: number
  readonly messageId: MessageId
}

/** 一条外部消息的有序文本增量，从 0 开始编号。 */
export interface AcpMessageDelta extends AcpMessageIdentity {
  readonly index: number
  readonly text: string
}

/** 一条外部消息的结算状态及已记录增量数量。 */
export interface AcpMessageEnd extends AcpMessageIdentity {
  readonly deltaCount: number
  readonly reason: 'completed' | 'interrupted'
}

/** Agent 拥有的两条有序待处理消息队列。 */
export type InboxTarget = 'next-turn' | 'next-step'

declare module 'coding-session/types' {
  interface SessionEventMap {
    /** 会话下一轮使用的执行目标；只记录身份，不承载认证信息。 */
    'agent/execution-target': { target: AgentExecutionTarget }
    /** 实际发送前记录的 ACP 提示词，仅属于日志而非本地模型请求。 */
    'acp/prompt': AcpPromptEvent
    /** 收到并校验本次提示词成功响应后的完成事实，不可由发送意图推断。 */
    'acp/prompt-completed': AcpPromptCompleted
    /** ACP 文本消息开始，身份由本地生成。 */
    'acp/message-start': AcpMessageIdentity
    /** ACP 文本消息的有序增量。 */
    'acp/message-delta': AcpMessageDelta
    /** ACP 文本消息结束；关闭前缀也可标记为中断。 */
    'acp/message-end': AcpMessageEnd
    /** 队列的一次归一化变更；实时通知先于投影更新，监听器可读取移除前的消息。 */
    'agent/inbox/spliced': {
      target: InboxTarget
      start: number
      removedCount?: number
      inserted: UserMessage[]
      outcome?: 'canceled'
    }
  }
}
