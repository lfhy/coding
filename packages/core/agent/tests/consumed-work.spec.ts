import { describe, expect, it } from 'vitest'
import { createUserMessage } from 'coding-llm'
import { Session, SessionId } from 'coding-session'
import type { TurnEndReason } from 'coding-session'
import { createAcpConnectionId, foldConsumedWork } from 'coding-agent'

/** One pending message, as the inbox records it. */
function message(text: string) {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

/** Log an accepted message the way `Inbox.append()` does. */
function accept(session: Session, text: string): void {
  session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [message(text)] })
}

/** Log the step-boundary read of one pending message, as `Inbox.claim()` does. */
function claim(session: Session): void {
  session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] })
}

/** Log a cancellation of one pending message, as `Inbox.clear()` does. */
function cancelPending(session: Session): void {
  session.append('agent/inbox/spliced', {
    target: 'next-turn', start: 0, removedCount: 1, inserted: [], outcome: 'canceled',
  })
}

/** Run one whole turn that reached a model step. */
function steppedTurn(session: Session, turn: number, reason: TurnEndReason): void {
  session.append('turn/start', { turn })
  claim(session)
  session.append('step/start', { turn, step: 1 })
  session.append('step/end', { turn, step: 1 })
  session.append('turn/end', { turn, reason })
}

/** 记录外部请求的发送意图，不能单独证明远端已执行。 */
function externalPrompt(session: Session, turn: number, promptIndex: number): void {
  session.append('acp/prompt', {
    turn, promptIndex, connectionId: createAcpConnectionId('opencode'), modelId: 'example/model',
    remoteSessionId: 'remote-1', content: [{ type: 'text', text: '你好' }],
  })
}

describe('foldConsumedWork', () => {
  it('reports nothing for a log that consumed no work', () => {
    const session = Session.create(SessionId('empty'))
    accept(session, 'queued')

    expect(foldConsumedWork(session.events)).toEqual({ droppedUnrun: false })
  })

  it('reports the latest turn that entered a model step', () => {
    const session = Session.create(SessionId('stepped'))
    steppedTurn(session, 1, { kind: 'completed' })
    steppedTurn(session, 2, { kind: 'max-tokens' })

    expect(foldConsumedWork(session.events).end?.data)
      .toEqual({ turn: 2, reason: { kind: 'max-tokens' } })
  })

  it('将完成响应与本轮外部请求匹配后计入已消费工作', () => {
    const session = Session.create(SessionId('acp-completed'))
    session.append('turn/start', { turn: 1 })
    claim(session)
    externalPrompt(session, 1, 1)
    session.append('acp/prompt-completed', { turn: 1, promptIndex: 1, outcome: 'completed' })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    expect(foldConsumedWork(session.events).end?.data.turn).toBe(1)
  })

  it('归属后缀从轮次内部开始时仍可结算完整外部请求', () => {
    const session = Session.create(SessionId('acp-owned-suffix'))
    session.append('turn/start', { turn: 1 })
    const boundary = session.events.length
    externalPrompt(session, 1, 1)
    session.append('acp/prompt-completed', { turn: 1, promptIndex: 1, outcome: 'completed' })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    expect(foldConsumedWork(session.events.slice(boundary)).end?.data.turn).toBe(1)
    expect(foldConsumedWork(session.events.slice(boundary + 1)).end).toBeUndefined()
  })

  it('用边界前的请求匹配归属范围内的完成响应，但不计入旧结果', () => {
    const session = Session.create(SessionId('acp-cross-boundary'))
    steppedTurn(session, 1, { kind: 'completed' })
    session.append('turn/start', { turn: 2 })
    claim(session)
    externalPrompt(session, 2, 1)
    const boundary = session.events.length
    session.append('acp/prompt-completed', { turn: 2, promptIndex: 1, outcome: 'max-tokens' })
    session.append('turn/end', { turn: 2, reason: { kind: 'max-tokens' } })

    expect(foldConsumedWork(session.events, boundary).end?.data)
      .toEqual({ turn: 2, reason: { kind: 'max-tokens' } })
    expect(foldConsumedWork(session.events, boundary + 1).end).toBeUndefined()
    expect(foldConsumedWork(session.events, session.events.length).end).toBeUndefined()
    expect(() => foldConsumedWork(session.events, -1)).toThrow(/边界/)
    expect(() => foldConsumedWork(session.events, session.events.length + 1)).toThrow(/边界/)
  })

  it('边界前的请求不能与边界后不匹配的响应结算', () => {
    const session = Session.create(SessionId('acp-cross-boundary-mismatch'))
    session.append('turn/start', { turn: 1 })
    externalPrompt(session, 1, 1)
    const boundary = session.events.length
    session.append('acp/prompt-completed', { turn: 1, promptIndex: 2, outcome: 'completed' })
    session.append('acp/prompt-completed', { turn: 1, promptIndex: 1, outcome: 'completed' })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    expect(foldConsumedWork(session.events, boundary)).toMatchObject({ unconfirmedExternal: true })
  })

  it('不将缺失或不匹配的完成响应当作外部请求已完成', () => {
    const session = Session.create(SessionId('acp-unconfirmed'))
    steppedTurn(session, 1, { kind: 'completed' })
    session.append('turn/start', { turn: 2 })
    claim(session)
    externalPrompt(session, 2, 1)
    session.append('acp/prompt-completed', { turn: 2, promptIndex: 2, outcome: 'completed' })
    session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    session.append('turn/start', { turn: 3 })
    claim(session)
    externalPrompt(session, 3, 1)
    session.append('turn/end', { turn: 3, reason: { kind: 'completed' } })

    expect(foldConsumedWork(session.events)).toMatchObject({
      end: { data: { turn: 3 } }, unconfirmedExternal: true,
    })
  })

  it('未关闭的外部请求不能被旧结果掩盖，取消后保留实际取消原因', () => {
    const session = Session.create(SessionId('acp-open-intent'))
    steppedTurn(session, 1, { kind: 'completed' })
    session.append('turn/start', { turn: 2 })
    externalPrompt(session, 2, 1)
    const boundary = session.events.length
    expect(foldConsumedWork(session.events, boundary)).toMatchObject({ unconfirmedExternal: true })

    session.append('turn/end', { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } })
    expect(foldConsumedWork(session.events, boundary)).toMatchObject({
      end: { data: { turn: 2, reason: { kind: 'aborted' } } },
    })
    expect(foldConsumedWork(session.events, boundary).unconfirmedExternal).toBeUndefined()
  })

  it('外部请求完成后仍以轮次实际错误结算，并保留后续取消', () => {
    const session = Session.create(SessionId('acp-failed'))
    session.append('turn/start', { turn: 1 })
    claim(session)
    externalPrompt(session, 1, 1)
    session.append('acp/prompt-completed', { turn: 1, promptIndex: 1, outcome: 'max-tokens' })
    session.append('turn/end', { turn: 1, reason: { kind: 'error', error: { message: '失败', code: 'UNKNOWN' } } })
    cancelPending(session)

    expect(foldConsumedWork(session.events)).toEqual({
      end: session.events.findLast(event => event.type === 'turn/end'),
      droppedUnrun: true,
    })
  })

  it('reports a turn that claimed its input and then failed before any step', () => {
    const session = Session.create(SessionId('failed-claim'))
    steppedTurn(session, 1, { kind: 'completed' })
    // The step boundary runs the durability checkpoint and prompt assembly, so a
    // turn can take its input and then fail without entering a step.
    session.append('turn/start', { turn: 2 })
    claim(session)
    session.append('turn/end', { turn: 2, reason: { kind: 'error', error: { message: 'ENOSPC', code: 'UNKNOWN' } } })

    expect(foldConsumedWork(session.events).end?.data.turn).toBe(2)
  })

  it('reports a turn that claimed its input and was then stopped before any step', () => {
    const session = Session.create(SessionId('stopped-claim'))
    steppedTurn(session, 1, { kind: 'completed' })
    session.append('turn/start', { turn: 2 })
    claim(session)
    session.append('turn/end', { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } })

    expect(foldConsumedWork(session.events).end?.data.turn).toBe(2)
  })

  it('ignores a turn stopped, failed, or rejected without taking any input', () => {
    const session = Session.create(SessionId('no-claim'))
    steppedTurn(session, 1, { kind: 'completed' })
    session.append('turn/start', { turn: 2 })
    session.append('turn/end', { turn: 2, reason: { kind: 'aborted', reason: { kind: 'parent' } } })
    session.append('turn/start', { turn: 3 })
    session.append('turn/end', { turn: 3, reason: { kind: 'error', error: { message: 'x', code: 'UNKNOWN' } } })
    session.append('turn/start', { turn: 4 })
    session.append('turn/end', { turn: 4, reason: { kind: 'blocked' } })

    // None of these turns describes work: they opened, found nothing of their own, and closed.
    expect(foldConsumedWork(session.events).end?.data.turn).toBe(1)
  })

  it('reports a turn whose claimed input a pre-step rejection discarded', () => {
    const session = Session.create(SessionId('rejected-claim'))
    steppedTurn(session, 1, { kind: 'completed' })
    session.append('turn/start', { turn: 2 })
    claim(session)
    session.append('turn/end', { turn: 2, reason: { kind: 'blocked' } })

    // Rejection does not retain the claimed messages, so the `blocked` end is
    // the only account of input that will never run.
    expect(foldConsumedWork(session.events).end?.data.turn).toBe(2)
  })

  it('ignores a claim its own turn emptied', () => {
    const session = Session.create(SessionId('emptied-claim'))
    steppedTurn(session, 1, { kind: 'completed' })
    session.append('turn/start', { turn: 2 })
    claim(session)
    session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })

    // An emptied claim ran nothing and dropped nothing: a listener rewrote the
    // batch away, which is not this log's account of the work.
    expect(foldConsumedWork(session.events).end?.data.turn).toBe(1)
  })

  it('credits a claim with no open turn to no turn at all', () => {
    const session = Session.create(SessionId('mid-turn-suffix'))
    steppedTurn(session, 1, { kind: 'completed' })
    // An owned suffix can begin inside a turn whose start it does not contain,
    // so a claim may appear with no turn to attribute it to.
    claim(session)
    session.append('turn/end', { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } })

    expect(foldConsumedWork(session.events).end?.data.turn).toBe(1)
  })

  it('reports work cancelled out of the inbox after the last accounting turn', () => {
    const session = Session.create(SessionId('dropped'))
    steppedTurn(session, 1, { kind: 'completed' })
    accept(session, 'never runs')
    cancelPending(session)

    // No turn opened over it, so only the cancellation says the work was cut short.
    expect(foldConsumedWork(session.events)).toEqual({
      end: session.events.find(event => event.type === 'turn/end'),
      droppedUnrun: true,
    })
  })

  it('keeps a replacement pending rather than counting it as dropped', () => {
    const session = Session.create(SessionId('replaced'))
    steppedTurn(session, 1, { kind: 'completed' })
    session.append('agent/inbox/spliced', {
      target: 'next-turn', start: 0, removedCount: 1, inserted: [message('rewritten')], outcome: 'canceled',
    })

    expect(foldConsumedWork(session.events).droppedUnrun).toBe(false)
  })

  it('lets a later accounting turn absorb an earlier drop', () => {
    const session = Session.create(SessionId('absorbed'))
    steppedTurn(session, 1, { kind: 'completed' })
    cancelPending(session)
    steppedTurn(session, 2, { kind: 'completed' })

    expect(foldConsumedWork(session.events)).toEqual({
      end: session.events.findLast(event => event.type === 'turn/end'),
      droppedUnrun: false,
    })
  })
})
