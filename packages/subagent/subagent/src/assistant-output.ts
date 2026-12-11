/**
 * 选择子会话最终输出：原生完整消息与 ACP 外部文本按实际顺序竞争，
 * 没有完整结果时沿用原生文本流回退；归属边界之前的正文不会交付。
 *
 * @module coding-subagent/assistant-output
 */

import { createAcpValidationState, prepareAcpEvent } from 'coding-agent'
import type { ContentBlock } from 'coding-llm'
import type { SessionEvent } from 'coding-session'

/**
 * Incremental fold of the selection rule, for backends that observe a child's
 * output as it streams: session-event backends {@link push} each event, and
 * transports without session events (ACP content chunks) {@link pushText} raw
 * text into the same streamed fallback.
 */
export class AssistantOutputFold {
  private message: ContentBlock[] | undefined
  private partial: string[] = []

  /**
   * Fold one session event: a non-empty assistant message becomes the
   * candidate final answer, and a `text-delta` chunk extends the streamed
   * fallback; every other event contributes nothing.
   * @param event - the next observed session event.
   */
  push(event: SessionEvent): void {
    if (event.type === 'assistant/message') {
      const content = event.data.message.content
      if (content.length > 0) this.message = content
    } else if (event.type === 'assistant/chunk' && event.data.chunk.type === 'text-delta') {
      this.pushText(event.data.chunk.text)
    }
  }

  /**
   * Extend the streamed fallback with text observed outside session events.
   * @param text - the next streamed text piece (an empty piece is a no-op).
   */
  pushText(text: string): void {
    if (text.length > 0) this.partial.push(text)
  }

  /**
   * Select the final output folded so far.
   * @returns the last non-empty assistant message, else the accumulated
   *   streamed text, or `undefined` when the child produced neither.
   */
  collect(): ContentBlock[] | undefined {
    if (this.message !== undefined) return this.message
    const text = this.partial.join('')
    return text.length > 0 ? [{ type: 'text', text }] : undefined
  }
}

/**
 * 从子会话中选择归属范围内的最终输出；含 ACP 事件时须提供从头开始的完整日志。
 * @param events - 完整日志，或仅含原生事件的兼容后缀。
 * @param ownedFrom - 归属范围的起始下标；此前内容只参与 ACP 状态校验。
 * @returns 最新的非空外部文本或原生完整消息；两者皆无时回退原生流式文本。
 * @throws 归属边界或 ACP 事件序列无效。
 */
export function finalAssistantOutput(events: readonly SessionEvent[], ownedFrom = 0): ContentBlock[] | undefined {
  if (!Number.isSafeInteger(ownedFrom) || ownedFrom < 0 || ownedFrom > events.length) {
    throw new RangeError('输出归属边界无效')
  }
  const hasAcp = events.some(event => event.type.startsWith('acp/'))
  let state = hasAcp ? createAcpValidationState() : undefined
  const native = new AssistantOutputFold()
  let winner: { kind: 'native'; content: ContentBlock[] } | { kind: 'acp'; parts: string[] } | undefined
  let parts: string[] = []
  for (const [index, event] of events.entries()) {
    const transition = state === undefined ? undefined : prepareAcpEvent(state, event)
    if (transition !== undefined) state = transition.next
    if (index < ownedFrom) continue
    const current = transition === undefined ? event : transition.acp ?? transition.candidate as unknown as SessionEvent
    native.push(current)
    if (current.type === 'assistant/message' && current.data.message.content.length > 0) {
      winner = { kind: 'native', content: current.data.message.content }
    } else if (current.type === 'acp/message-start') {
      parts = []
    } else if (current.type === 'acp/message-delta' && current.data.text.length > 0) {
      parts.push(current.data.text)
      winner = { kind: 'acp', parts }
    } else if (current.type === 'acp/message-end' || current.type === 'turn/end') {
      parts = []
    }
  }
  if (winner?.kind === 'native') return winner.content
  if (winner?.kind === 'acp') return [{ type: 'text', text: winner.parts.join('') }]
  return native.collect()
}
