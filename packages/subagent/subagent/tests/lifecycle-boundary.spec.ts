import type { Agent } from 'coding-agent'
import { Inbox, createAcpConnectionId } from 'coding-agent'
import { createAssistantMessage, createUserMessage } from 'coding-llm'
import { Session, SessionId } from 'coding-session'
import { describe, expect, it } from 'vitest'
import { createActivationObserver, type LifecycleEmitter } from '../src/lifecycle.ts'
import type { SubagentRunEndInfo, SubagentRunInfo } from '../src/types.ts'

/** 观察器只使用 Agent 的身份与 Session；实际日志和 inbox 使用真实实现。 */
function makeAgent(id: string): Agent {
  const session = Session.create(SessionId(id))
  return { id: session.id, session } as Agent
}

/** 写入旧时段中一个有文本且失败的原生轮次。 */
function previousEpoch(child: Agent): void {
  const session = child.session
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('assistant/message', {
    turn: 1,
    step: 1,
    message: createAssistantMessage({
      source: { provider: 'mock', model: 'mock' },
      content: [{ type: 'text', text: '旧时段的回答' }],
    }),
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn: 1, step: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'error', error: { message: '旧失败', code: 'UNKNOWN' } } })
}

/** 在观察器启动之前记录已经发送的外部请求。 */
function beginExternalPrompt(child: Agent): void {
  child.session.append('turn/start', { turn: 2 })
  child.session.append('acp/prompt', {
    turn: 2,
    promptIndex: 1,
    connectionId: createAcpConnectionId('external'),
    modelId: 'model',
    remoteSessionId: 'remote-session',
    content: [{ type: 'text', text: '本次请求' }],
  })
}

/** 记录生命周期边，供断言真实观察器的配对与结果。 */
function observerFor(child: Agent) {
  const parent = makeAgent('parent')
  const starts: SubagentRunInfo[] = []
  const ends: SubagentRunEndInfo[] = []
  const emit = ((name: string, info: SubagentRunInfo | SubagentRunEndInfo | string) => {
    if (name === 'subagent/start') starts.push(info as SubagentRunInfo)
    if (name === 'subagent/end') ends.push(info as SubagentRunEndInfo)
  }) as LifecycleEmitter
  return { observer: createActivationObserver(emit, 'spawn', child.id, parent), starts, ends }
}

/** 在正在进行的轮次内，真实接收并取消一条尚未运行的排队消息。 */
function cancelQueuedMessage(child: Agent): void {
  const inbox = new Inbox(child.session, { inserted: () => {}, discarded: () => {}, claimed: () => {} })
  inbox.append('next-turn', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '排队消息' }] }))
  inbox.clear()
}

describe('Activation 观察器跨日志边界结算', () => {
  it.each(['completed', 'max-tokens'] as const)(
    '边界前的请求与边界后的 %s 完成响应归属当前时段',
    (outcome) => {
      const child = makeAgent(`matching-${outcome}`)
      previousEpoch(child)
      beginExternalPrompt(child)
      const { observer, starts, ends } = observerFor(child)
      observer.start(child)
      cancelQueuedMessage(child)
      child.session.append('acp/prompt-completed', { turn: 2, promptIndex: 1, outcome })
      child.session.append('turn/end', { turn: 2, reason: { kind: outcome } })

      observer.capture(child)
      expect(observer.terminal(undefined)).toEqual({ stopReason: outcome })
      observer.settle(undefined)
      expect(starts).toHaveLength(1)
      expect(ends).toHaveLength(1)
      expect(ends[0]).toMatchObject({ id: child.id, runId: starts[0]?.runId, stopReason: outcome })
      expect(ends[0]).not.toHaveProperty('lastAssistantMessage')
    },
  )

  it('完成响应在边界之前时，边界后的旧轮次结束不属于新时段', () => {
    const child = makeAgent('completed-before-boundary')
    previousEpoch(child)
    beginExternalPrompt(child)
    child.session.append('acp/prompt-completed', { turn: 2, promptIndex: 1, outcome: 'max-tokens' })
    const { observer, ends } = observerFor(child)
    observer.start(child)
    child.session.append('turn/end', { turn: 2, reason: { kind: 'max-tokens' } })

    observer.capture(child)
    expect(observer.terminal(undefined)).toEqual({ stopReason: 'completed' })
    observer.settle(undefined)
    expect(ends[0]).toMatchObject({ stopReason: 'completed' })
    expect(ends[0]).not.toHaveProperty('lastAssistantMessage')
  })

  it('边界后的不匹配响应不能借用旧请求结算', () => {
    const child = makeAgent('mismatched-response')
    previousEpoch(child)
    beginExternalPrompt(child)
    const { observer, ends } = observerFor(child)
    observer.start(child)
    child.session.append('acp/prompt-completed', { turn: 2, promptIndex: 2, outcome: 'max-tokens' })
    child.session.append('turn/end', { turn: 2, reason: { kind: 'max-tokens' } })

    observer.capture(child)
    expect(observer.terminal(undefined)).toEqual({ stopReason: 'error' })
    observer.settle(undefined)
    expect(ends[0]).toMatchObject({ stopReason: 'error' })
    expect(ends[0]).not.toHaveProperty('lastAssistantMessage')
  })

  it.each(['completed', 'max-tokens'] as const)(
    '请求没有完成响应却以 %s 结束时报告错误',
    (reason) => {
      const child = makeAgent(`unconfirmed-${reason}`)
      previousEpoch(child)
      beginExternalPrompt(child)
      const { observer, ends } = observerFor(child)
      observer.start(child)
      child.session.append('turn/end', { turn: 2, reason: { kind: reason } })

      observer.capture(child)
      expect(observer.terminal(undefined)).toEqual({ stopReason: 'error' })
      observer.settle(undefined)
      expect(ends[0]).toMatchObject({ stopReason: 'error' })
      expect(ends[0]).not.toHaveProperty('lastAssistantMessage')
    },
  )

  it('新时段只有流式输出时不借用旧时段的完整回答或失败', () => {
    const child = makeAgent('new-streamed-output')
    previousEpoch(child)
    const { observer, ends } = observerFor(child)
    observer.start(child)
    child.session.append('turn/start', { turn: 2 })
    child.session.append('step/start', { turn: 2, step: 1 })
    child.session.append('assistant/chunk', { turn: 2, step: 1, chunk: { type: 'text-delta', index: 0, text: '新时段的输出' } })
    child.session.append('step/end', { turn: 2, step: 1 })
    child.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })

    observer.capture(child)
    expect(observer.terminal(undefined)).toEqual({ stopReason: 'completed', output: [{ type: 'text', text: '新时段的输出' }] })
    observer.settle(undefined)
    expect(ends[0]).toMatchObject({ stopReason: 'completed', lastAssistantMessage: [{ type: 'text', text: '新时段的输出' }] })
  })
})
