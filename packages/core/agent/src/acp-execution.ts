/** ACP 外部执行与主会话循环之间的同进程契约。 */
import type { UserMessage } from 'coding-llm'
import type { TurnEndReason } from 'coding-session'
import type { Agent } from './runtime-types.ts'
import type { AcpConnectionId, AgentExecutionTarget } from './types.ts'

/** 完成握手并已保存的外部执行渠道。目录只包含面向用户的元数据。 */
export interface AcpExecutionChannel {
  readonly connectionId: AcpConnectionId
  readonly name: string
  readonly models: readonly { readonly id: string; readonly name: string; readonly description?: string }[]
  readonly images: boolean
}

/** ACP 单次提示词的会话、已记录输入与取消边界。 */
export interface AcpPromptInput {
  readonly agent: Agent
  readonly target: Extract<AgentExecutionTarget, { kind: 'acp' }>
  /** 已写入会话的冻结消息，顺序与 `messageEventSeqs` 一致。 */
  readonly messages: readonly UserMessage[]
  readonly messageEventSeqs: readonly number[]
  readonly turn: number
  /** 同一轮次中从 1 开始的远端提示词序号，不代表本地模型步骤。 */
  readonly promptIndex: number
  readonly signal: AbortSignal
}

/** 外部执行方负责真实 ACP 请求、回复事件及进程清理，不产生虚构的本地模型或工具事件。 */
export interface AcpExecution {
  /** 向模型选择器公布的渠道。未公布目录的自定义执行方只能由自己的调用方选用。 */
  readonly channels?: readonly AcpExecutionChannel[]
  /**
   * 仅回收指定渠道的进程。版本刷新允许在途请求先结束，断开则立即关闭。
   * @param connectionId 要回收的渠道身份。
   * @param drain 是否让已发送的当前轮次正常完成。
   * @returns 立即回收的进程都已关闭。
   */
  closeChannel?(connectionId: AcpConnectionId, drain: boolean): Promise<void>
  /**
   * 在已打开的会话轮次中发送提示词；实际发出的完整内容和外部会话身份须先记录并刷新。
   * 仅在匹配的远端响应校验成功后记录 `acp/prompt-completed` 并返回相同结果；
   * 轮次驱动会验证这两条事件并刷新响应记录。取消后须等待本次工作和所拥有资源收敛。
   * @param input - 已记录并请求持久化的消息及当前轮次坐标。
   * @returns 远端执行后的轮次结束原因。
   */
  runPrompt(input: AcpPromptInput): Promise<Extract<TurnEndReason, { kind: 'completed' | 'max-tokens' }>>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 可选的 ACP 执行提供方；缺席时 ACP 目标明确失败，不回退到原生模型。 */
    acpExecution: AcpExecution
  }
}
