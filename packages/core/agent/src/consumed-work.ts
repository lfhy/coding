/**
 * 从 Agent 日志区分已处理、失败和被取消的待处理工作。
 *
 * 空轮次与进入首个步骤前被停止的轮次可能形状相同，必须结合 Inbox 的领取和取消记录。
 * ACP 不产生本地步骤，只有匹配的外部提示词完成事件才能证明请求已处理。
 *
 * @module coding-agent/consumed-work
 */

import type { SessionEvent, TurnEndReason } from 'coding-session'
import { parseAcpEvent } from './acp-events.ts'

/** 一个 Agent 日志对已消费工作的结算。 */
export interface ConsumedWork {
  /**
   * 最近一个结算了已领取工作或外部请求意图的结束轮次；没有时不存在。
   * 若 `unconfirmedExternal` 为 true，不能把该轮记录的成功原因当作已完成。
   */
  readonly end?: SessionEvent<'turn/end'>
  /**
   * 上述轮次后是否有已接收工作在运行前被移出队列并取消。
   */
  readonly droppedUnrun: boolean
  /** 外部请求的完成事实缺失或不匹配，不能据此报告成功。 */
  readonly unconfirmedExternal?: true
}

/**
 * 已领取输入但没有执行凭据时，仅失败、拒绝或取消可以结算该输入。
 * @param reason - 轮次记录的结束原因。
 * @returns 是否可将该结束原因归属于领取的输入。
 */
function accountsForClaim(reason: TurnEndReason): boolean {
  switch (reason.kind) {
    case 'completed':
    case 'max-tokens':
      return false
    case 'blocked':
    case 'aborted':
    case 'interrupted':
    case 'error':
      return true
    /* v8 ignore next 2 -- 其他可扩展的结束原因不能当作成功。 */
    default:
      return true
  }
}

/**
 * 单次遍历日志，确定归属范围内最后结算的工作及其后的取消。
 * @param events - 完整日志或调用方拥有的后缀。
 * @param ownedFrom - 归属范围在 events 中的起始下标；之前的事件只用于匹配正在进行的请求。
 * @returns 最后结算的轮次及其后是否存在未运行即取消的工作。
 */
export function foldConsumedWork(events: readonly SessionEvent[], ownedFrom = 0): ConsumedWork {
  if (!Number.isSafeInteger(ownedFrom) || ownedFrom < 0 || ownedFrom > events.length) {
    throw new RangeError('工作归属边界无效')
  }
  const stepped = new Set<number>()
  const completedAcp = new Set<number>()
  const claimed = new Set<number>()
  let open: number | undefined
  let acpPrompt: { turn: number; promptIndex: number } | undefined
  let pendingAcpTurn: number | undefined
  let end: SessionEvent<'turn/end'> | undefined
  let droppedUnrun = false
  let unconfirmedExternal = false
  for (const [index, event] of events.entries()) {
    const owned = index >= ownedFrom
    switch (event.type) {
      case 'turn/start':
        open = event.data.turn
        acpPrompt = undefined
        pendingAcpTurn = undefined
        break
      case 'step/start':
        if (owned) stepped.add(event.data.turn)
        break
      case 'acp/prompt': {
        const parsed = parseAcpEvent(event)
        // 后缀可从轮次内部开始，但仍必须包含请求和完成事件。
        acpPrompt = parsed.type === 'acp/prompt' && (open === undefined || parsed.data.turn === open)
          ? parsed.data
          : undefined
        pendingAcpTurn = acpPrompt?.turn
        break
      }
      case 'acp/prompt-completed': {
        const parsed = parseAcpEvent(event)
        // 单独的发送意图不是执行凭据，必须在同一轮次匹配完成响应。
        if (parsed.type === 'acp/prompt-completed' && acpPrompt
          && (open === undefined || parsed.data.turn === open) && parsed.data.turn === acpPrompt.turn
          && parsed.data.promptIndex === acpPrompt.promptIndex) {
          if (owned) completedAcp.add(parsed.data.turn)
          pendingAcpTurn = undefined
        }
        acpPrompt = undefined
        break
      }
      case 'agent/inbox/spliced': {
        if (!owned) break
        const { removedCount, outcome, inserted } = event.data
        if (removedCount === undefined) break
        // 替换后的消息仍待处理，只有没有替代项的取消才丢弃工作。
        if (outcome === 'canceled') droppedUnrun ||= inserted.length === 0
        // 领取归属于当前打开的轮次。
        else if (open !== undefined) claimed.add(open)
        break
      }
      case 'turn/end': {
        const { turn, reason } = event.data
        const unresolvedExternal = pendingAcpTurn === turn
        open = undefined
        acpPrompt = undefined
        pendingAcpTurn = undefined
        const enteredStep = stepped.delete(turn)
        const completedExternal = completedAcp.delete(turn)
        const claimedInput = claimed.delete(turn)
        if (owned && (enteredStep || completedExternal || unresolvedExternal || (claimedInput && accountsForClaim(reason)))) {
          end = event
          unconfirmedExternal = unresolvedExternal && (reason.kind === 'completed' || reason.kind === 'max-tokens')
          // 此轮关闭前丢弃的工作由本轮结果结算，只保留之后发生的丢弃。
          droppedUnrun = false
        }
        break
      }
      default:
        break
    }
  }
  return {
    ...end === undefined ? {} : { end },
    droppedUnrun,
    ...unconfirmedExternal || pendingAcpTurn !== undefined ? { unconfirmedExternal: true as const } : {},
  }
}
