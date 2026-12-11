/** 检查会话中尚未交接的可见历史是否属于拟使用的执行渠道。 */
import { isSurfaceEvent } from 'coding-session'
import type { Session, SessionEvent } from 'coding-session'
import { createAcpValidationState, prepareAcpEvent } from './acp-events.ts'
import { foldAgentExecutionTarget, parseAgentExecutionTarget } from './execution-target.ts'
import type { AgentExecutionTarget } from './types.ts'

const HISTORY_UNAVAILABLE = '当前会话的历史暂不能用于所选渠道，请新建会话后继续。'
const TRANSIENT_UNAVAILABLE = '临时会话无法使用所选渠道，请新建普通会话后继续。'
const FORK_UNAVAILABLE = '此分支暂不能使用所选渠道，请新建会话后继续。'

/** 推理档位不改变会话身份；ACP 渠道和模型共同确定外部历史的归属。 */
function sameHistoryOwner(left: AgentExecutionTarget, right: AgentExecutionTarget): boolean {
  if (left.kind === 'native') return right.kind === 'native'
  return right.kind === 'acp' && left.connectionId === right.connectionId && left.modelId === right.modelId
}

/** 原生模型输出和工具记录只能属于原生执行渠道。 */
function hasNativeOutput(event: SessionEvent): boolean {
  if (event.type === 'assistant/message') return event.data.message.content.length > 0
  if (event.type === 'tool/call' || event.type === 'tool/result') return true
  if (event.type !== 'assistant/chunk') return false
  const chunk = event.data.chunk
  switch (chunk.type) {
    case 'text-delta':
    case 'reasoning-delta':
      if (typeof chunk.text !== 'string') throw new Error()
      return chunk.text.length > 0
    case 'tool-call-delta':
      if (typeof chunk.argumentsDelta !== 'string') throw new Error()
      return chunk.argumentsDelta.length > 0 || chunk.name !== undefined
    case 'block-end': {
      const block = chunk.block
      if (typeof block !== 'object' || typeof block.type !== 'string') throw new Error()
      if (block.type !== 'text' && block.type !== 'reasoning') return true
      if (typeof block.text !== 'string') throw new Error()
      return block.text.length > 0
    }
    case 'block-start':
    case 'usage':
    case 'finish':
      return false
    default:
      throw new Error()
  }
}

/**
 * 拒绝将尚未交接的会话历史交给不同执行渠道。
 * @param session - 包含完整连续日志的会话，种子与实时后缀都参与检查。
 * @param requested - 下一次准备使用的执行目标。
 * @returns 无返回值；可安全使用所选渠道时通过。
 * @throws 临时会话或继承了外部记录的分支选择外部渠道，或历史无法安全交接时拒绝。
 */
export function assertExecutionHistoryCompatible(session: Session, requested: AgentExecutionTarget): void {
  let target: AgentExecutionTarget
  try {
    target = parseAgentExecutionTarget(requested)
  } catch {
    throw new Error(HISTORY_UNAVAILABLE)
  }
  // 临时会话不会落盘；flush 有监听器也不能证明外部提示词已经保存。
  if (session.transient && target.kind === 'acp') throw new Error(TRANSIENT_UNAVAILABLE)
  // 分支的父级远端会话身份不能作为子级身份复用；冷恢复不能用 firstLiveSeq 区分。
  const seedLength = session.header.seedLength ?? 0
  const events = session.events
  if (seedLength > events.length) throw new Error(HISTORY_UNAVAILABLE)
  if (target.kind === 'acp' && seedLength > 0
    && events.slice(0, seedLength).some(event => event.type.startsWith('acp/'))) {
    throw new Error(FORK_UNAVAILABLE)
  }
  try {
    const native: AgentExecutionTarget = { kind: 'native' }
    let selected: AgentExecutionTarget = native
    let state = createAcpValidationState()
    for (const event of events) {
      const type: string = event.type
      // 普通日志已经由 Session 校验；ACP 和轮次事件仍由其所属校验器检查顺序。
      const candidate = type.startsWith('acp/') || type === 'turn/start' || type === 'turn/end'
        ? event
        : { type, seq: event.seq, time: event.time, data: {} }
      const transition = prepareAcpEvent(state, candidate)
      if (event.type === 'agent/execution-target') {
        if (state.openTurn !== null) throw new Error()
        selected = foldAgentExecutionTarget([event])
      } else if (event.type === 'user/message' && isSurfaceEvent(event)) {
        if (!sameHistoryOwner(selected, target)) throw new Error()
      } else if (hasNativeOutput(event)) {
        if (!sameHistoryOwner(selected, native) || !sameHistoryOwner(native, target)) throw new Error()
      }
      if (transition.acp?.type === 'acp/prompt') {
        const { connectionId, modelId } = transition.acp.data
        const owner: AgentExecutionTarget = { kind: 'acp', connectionId, modelId }
        if (!sameHistoryOwner(selected, owner) || !sameHistoryOwner(owner, target)) throw new Error()
      }
      state = transition.next
    }
  } catch {
    throw new Error(HISTORY_UNAVAILABLE)
  }
}
