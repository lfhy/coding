/** 会话级执行目标的校验、持久选择与恢复。 */
import type { SessionEvent } from 'coding-session'
import type { Agent } from './runtime-types.ts'
import type { AcpConnectionId, AgentExecutionTarget } from './types.ts'
import { assertExecutionHistoryCompatible } from './execution-history-guard.ts'

export { assertExecutionHistoryCompatible } from './execution-history-guard.ts'

const NATIVE_TARGET: AgentExecutionTarget = Object.freeze({ kind: 'native' })
const CONNECTION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u
const CONTROL = /[\u0000-\u001f\u007f]/u
const MAX_MODEL_BYTES = 1024

/**
 * 从已校验的字符串构造 ACP 渠道身份。
 * @param value - 渠道配置拥有的稳定标识。
 * @returns 可跨会话与 RPC 传递的渠道身份。
 * @throws 标识为空、过长或包含非标识字符。
 */
export function createAcpConnectionId(value: string): AcpConnectionId {
  if (!CONNECTION_ID.test(value)) throw new TypeError('invalid ACP connection id')
  return value as AcpConnectionId
}

/**
 * 验证跨持久化和 RPC 边界的执行目标；拒绝多余字段，避免把凭据带进日志。
 * @param value - 待校验的 JSON 值。
 * @returns 与输入分离的不可变目标。
 * @throws 目标类型、标识或模型字段不合法。
 */
export function parseAgentExecutionTarget(value: unknown): AgentExecutionTarget {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('invalid agent execution target')
  }
  const target = value as Record<string, unknown>
  if (target.kind === 'native') {
    if (Object.keys(target).length !== 1) throw new TypeError('invalid native execution target')
    return NATIVE_TARGET
  }
  if (target.kind !== 'acp' || Object.keys(target).some(key =>
    key !== 'kind' && key !== 'connectionId' && key !== 'modelId' && key !== 'reasoningEffort')) {
    throw new TypeError('invalid ACP execution target')
  }
  if (typeof target.connectionId !== 'string') throw new TypeError('invalid ACP connection id')
  if (!validModelValue(target.modelId)) throw new TypeError('invalid ACP model id')
  if (target.reasoningEffort !== undefined && !validModelValue(target.reasoningEffort)) {
    throw new TypeError('invalid ACP reasoning effort')
  }
  return Object.freeze({
    kind: 'acp',
    connectionId: createAcpConnectionId(target.connectionId),
    modelId: target.modelId,
    ...(target.reasoningEffort === undefined ? {} : { reasoningEffort: target.reasoningEffort }),
  })
}

function validModelValue(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value
    && !CONTROL.test(value) && Buffer.byteLength(value, 'utf8') <= MAX_MODEL_BYTES
}

/**
 * 从持久日志恢复当前目标；所有目标事件都必须有效，不能用后续事件掩盖损坏。
 * @param events - 按序排列的会话事件。
 * @returns 最新目标；没有目标事件时沿用原生模型。
 * @throws 任何已记录目标无效时拒绝恢复。
 */
export function foldAgentExecutionTarget(events: readonly SessionEvent[]): AgentExecutionTarget {
  let target: AgentExecutionTarget = NATIVE_TARGET
  for (const event of events) {
    if (event.type !== 'agent/execution-target') continue
    const data: unknown = event.data
    if (typeof data !== 'object' || data === null || Array.isArray(data)
      || Object.keys(data).length !== 1 || !Object.hasOwn(data, 'target')) {
      throw new TypeError(`invalid execution target event at seq ${event.seq}`)
    }
    try {
      target = parseAgentExecutionTarget((data as { target: unknown }).target)
    } catch (error) {
      throw new TypeError(`invalid execution target event at seq ${event.seq}`, { cause: error })
    }
  }
  return target
}

function assertNoPending(agent: Agent): void {
  if (agent.inbox.hasPending) throw new Error('cannot switch execution target while messages are queued')
}

/**
 * 在独占维护边界校验并提交下一轮的执行目标。
 * @param agent - 持有会话及待处理消息队列的 Agent。
 * @param value - 调用方选择的目标。
 * @param prepare - 校验目标可用性；申请的资源由调用方在失败时释放。
 * @returns 目标发生变化时为 true。
 * @throws Agent 正忙、历史不能安全交接、准备失败、操作取消或准备期间进入了待处理消息。
 */
export async function selectAgentExecutionTarget(
  agent: Agent,
  value: AgentExecutionTarget,
  prepare: (target: AgentExecutionTarget, signal: AbortSignal) => Promise<void>,
): Promise<boolean> {
  const target = parseAgentExecutionTarget(value)
  return agent.runMaintenance(async (signal) => {
    assertNoPending(agent)
    assertExecutionHistoryCompatible(agent.session, target)
    const current = foldAgentExecutionTarget(agent.session.events)
    if (JSON.stringify(current) === JSON.stringify(target)) return false
    await prepare(target, signal)
    signal.throwIfAborted()
    assertNoPending(agent)
    assertExecutionHistoryCompatible(agent.session, target)
    agent.session.append('agent/execution-target', { target })
    return true
  })
}
