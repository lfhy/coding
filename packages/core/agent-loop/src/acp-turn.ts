/** 将同一 Agent 的消息队列交给 ACP，避免伪造本地模型步骤或工具调用。 */
import type { Context } from '@deepseek-ai/cordis'
import { isDeepStrictEqual } from 'node:util'
import { createAcpValidationState, parseAcpEvent, prepareAcpEvent } from 'coding-agent'
import type { Agent, AgentEventDispatch, AgentExecutionTarget, InboxTarget } from 'coding-agent'
import type { SessionEvent, TurnEndReason, UserMessage } from 'coding-session'
import type {} from 'coding-session-persistence'
import { claimedSurfaceIntent } from './claimed-surface.ts'

type ExternalTarget = Extract<AgentExecutionTarget, { kind: 'acp' }>
type PromptEnd = Extract<TurnEndReason, { kind: 'completed' | 'max-tokens' }>

/** 刷新并从持久化后端确认最新事件，不能把普通监听器参与当作已落盘。 */
async function durableCheckpoint(ctx: Context, agent: Agent, signal: AbortSignal): Promise<void> {
  const persistence = ctx.get('sessionPersistence')
  const session = agent.session
  const expected = session.events.at(-1)
  if (!persistence || session.transient || !expected) throw new Error('无法保存会话，请检查存储设置')
  try {
    if (!await ctx.sessions.flush(session)) throw new Error()
    signal.throwIfAborted()
    const stored = await persistence.readFrom(session.id, expected.seq, signal)
    if (!isDeepStrictEqual(stored.events[0], expected)) throw new Error()
  } catch {
    signal.throwIfAborted()
    throw new Error('无法保存会话，请检查存储设置')
  }
}

/** 损坏历史不得在发送前暴露内部事件或原始内容。 */
function validateHistory(events: readonly SessionEvent[]): ReturnType<typeof createAcpValidationState> {
  try { return createAcpValidationState(events) } catch {
    throw new Error('会话记录有误，无法继续，请新建会话后重试')
  }
}

/** 校验执行方记录了匹配目标的发送意图和唯一完成响应，不能只凭返回值宣称成功。 */
function verifyCompletion(
  events: readonly SessionEvent[], target: ExternalTarget, turn: number, promptIndex: number, result: PromptEnd,
): void {
  let sent = false
  let completed = false
  const fail = () => { throw new Error('外部渠道未能确认本次请求，请检查连接后再决定是否重试') }
  for (const event of events) {
    if (event.type !== 'acp/prompt' && event.type !== 'acp/prompt-completed') continue
    const parsed = parseAcpEvent(event)
    if (parsed.type === 'acp/prompt') {
      if (sent || completed || parsed.data.turn !== turn || parsed.data.promptIndex !== promptIndex
        || parsed.data.connectionId !== target.connectionId || parsed.data.modelId !== target.modelId) fail()
      sent = true
    } else if (parsed.type === 'acp/prompt-completed') {
      if (!sent || completed || parsed.data.turn !== turn || parsed.data.promptIndex !== promptIndex
        || parsed.data.outcome !== result.kind) fail()
      completed = true
    }
  }
  if (!sent || !completed) fail()
}

/**
 * 在当前轮次中处理 ACP 输入及期间排队的引导消息。
 * @param ctx - 持有会话及可选 ACP 执行方的上下文。
 * @param agent - 轮次的唯一 Agent。
 * @param dispatch - 按 Agent 作用域分发结束检查。
 * @param target - 本轮固定的 ACP 渠道和模型。
 * @param turn - 已打开的轮次编号。
 * @param signal - 轮次取消信号。
 * @returns 远端执行的结束原因；无输入时不发请求。
 */
export async function runAcpTurn(
  ctx: Context,
  agent: Agent,
  dispatch: AgentEventDispatch,
  target: ExternalTarget,
  turn: number,
  signal: AbortSignal,
): Promise<PromptEnd> {
  let inboxTarget: InboxTarget = 'next-turn'
  let promptIndex = 0
  let reason: PromptEnd | undefined
  while (true) {
    signal.throwIfAborted()
    const claimed = agent.inbox.claim(inboxTarget, turn)
    if (claimed.length === 0) return reason ?? { kind: 'completed' }
    const messages: UserMessage[] = []
    const messageEventSeqs: number[] = []
    for (const message of claimed) {
      const event = agent.session.append('user/message', message, claimedSurfaceIntent(message))
      messages.push(event.data)
      messageEventSeqs.push(event.seq)
    }
    const execution = ctx.get('acpExecution')
    if (!execution) throw new Error('外部渠道暂不可用，请先完成配置')
    await durableCheckpoint(ctx, agent, signal)
    signal.throwIfAborted()
    // 先拒绝已损坏的历史，再增量核对执行方产生的事件。
    let validation = validateHistory(agent.session.events)
    const start = agent.session.events.length
    let result: PromptEnd
    try {
      result = await execution.runPrompt({
        agent, target, messages, messageEventSeqs, turn, promptIndex: ++promptIndex, signal,
      })
    } catch {
      signal.throwIfAborted()
      throw new Error('外部渠道运行失败，请检查连接或登录状态')
    }
    signal.throwIfAborted()
    const newEvents = agent.session.events.slice(start)
    try {
      for (const event of newEvents) validation = prepareAcpEvent(validation, event).next
      verifyCompletion(newEvents, target, turn, promptIndex, result)
    } catch {
      throw new Error('外部渠道未能确认本次请求，请检查连接后再决定是否重试')
    }
    // 外部响应及其输出也须持久化后，轮次才能报告成功。
    await durableCheckpoint(ctx, agent, signal)
    signal.throwIfAborted()
    if (reason === undefined || reason.kind !== 'max-tokens') reason = result
    if (agent.inbox.nextStep.length === 0) {
      await dispatch.serial('agent/turn-stopping', { turn, signal })
      signal.throwIfAborted()
    }
    if (agent.inbox.nextStep.length === 0) return reason
    inboxTarget = 'next-step'
  }
}
