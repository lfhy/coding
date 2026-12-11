/**
 * Agent 的持久会话事件类型，可由纯类型消费方引用。
 *
 * @module coding-agent/types
 */

import type { Branded } from 'coding-brand'
import type { UserMessage } from 'coding-llm/types'

/** ACP 渠道的稳定身份，不包含登录数据或程序路径。 */
export type AcpConnectionId = Branded<'AcpConnectionId'>

/** 会话下一轮的执行目标；本地模型选择仍由现有模型路由持有。 */
export type AgentExecutionTarget =
  | { readonly kind: 'native' }
  | { readonly kind: 'acp'; readonly connectionId: AcpConnectionId; readonly modelId: string; readonly reasoningEffort?: string }

/** Agent 拥有的两条有序待处理消息队列。 */
export type InboxTarget = 'next-turn' | 'next-step'

declare module 'coding-session/types' {
  interface SessionEventMap {
    /** 会话下一轮使用的执行目标；只记录身份，不承载认证信息。 */
    'agent/execution-target': { target: AgentExecutionTarget }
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
