import { Context } from '@deepseek-ai/cordis'
import { createAssistantMessage, createUserMessage, MessageId } from 'coding-llm'
import SessionStore, { Session, SessionId } from 'coding-session'
import { describe, expect, it, vi } from 'vitest'
import {
  assertExecutionHistoryCompatible,
  createAcpConnectionId,
  selectAgentExecutionTarget,
} from '../src/index.ts'
import { Inbox } from '../src/inbox.ts'
import type { Agent } from '../src/runtime-types.ts'
import type { AgentExecutionTarget } from '../src/types.ts'

const native = { kind: 'native' } as const
const acp = { kind: 'acp', connectionId: createAcpConnectionId('external-a'), modelId: 'model-a' } as const
const otherChannel = { ...acp, connectionId: createAcpConnectionId('external-b') }
const otherModel = { ...acp, modelId: 'model-b' }
const message = '当前会话的历史暂不能用于所选渠道，请新建会话后继续。'

/** 模拟目标选择使用的维护互斥及可被持久化记录绕过的会话。 */
function agentFor(session = Session.create(SessionId(crypto.randomUUID()))): Agent {
  const inbox = new Inbox(session, { inserted: () => {}, discarded: () => {}, claimed: () => {} })
  let maintenance: AbortController | undefined
  return {
    id: session.id, session, inbox, options: {}, ctx: new Context(), status: 'idle',
    send: () => {}, followup: () => {}, steer: () => {}, inject: () => {},
    cancel: () => { maintenance?.abort() },
    whenIdle: () => Promise.resolve(),
    runMaintenance: async (operation) => {
      if (maintenance !== undefined) throw new Error('busy')
      maintenance = new AbortController()
      try { return await operation(maintenance.signal) } finally { maintenance = undefined }
    },
  }
}

function selection(session: Session, target: AgentExecutionTarget): void {
  session.append('agent/execution-target', { target })
}

function userMessage(session: Session, text = '用户输入'): void {
  session.append('user/message', createUserMessage({
    content: [{ type: 'text', text }], source: { kind: 'user' },
  }), { surfaceOp: 'append' })
}

function nativeTurn(session: Session): void {
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  userMessage(session)
  session.append('assistant/message', {
    turn: 1, step: 1,
    message: createAssistantMessage({
      content: [{ type: 'text', text: '本地回答' }], source: { provider: 'local', model: 'local-model' },
    }),
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn: 1, step: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
}

/** 外部失败也可能已收到前缀或产生副作用，不能据此忽略历史。 */
function acpTurn(session: Session, failed = false, turn = 1): void {
  selection(session, acp)
  session.append('turn/start', { turn })
  userMessage(session)
  session.append('acp/prompt', {
    turn, promptIndex: 1, connectionId: acp.connectionId, modelId: acp.modelId,
    remoteSessionId: 'remote-a', content: [{ type: 'text', text: '用户输入' }],
  })
  const identity = { turn, promptIndex: 1, messageId: MessageId('answer-a') }
  session.append('acp/message-start', identity)
  session.append('acp/message-delta', { ...identity, index: 0, text: '外部回答' })
  if (!failed) {
    session.append('acp/message-end', { ...identity, deltaCount: 1, reason: 'completed' })
    session.append('acp/prompt-completed', { turn, promptIndex: 1, outcome: 'completed' })
  }
  session.append('turn/end', {
    turn,
    reason: failed ? { kind: 'error', error: { message: '远端失败', code: 'UNKNOWN' } } : { kind: 'completed' },
  })
}

describe('执行渠道历史保护', () => {
  it('临时会话即使存在 flush 监听器也不能选择外部渠道', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    ctx.on('session/flush', () => {})
    const session = ctx.sessions.create(SessionId('transient'), { transient: true })
    expect(await ctx.sessions.flush(session)).toBe(true)
    const agent = agentFor(session)
    const prepare = vi.fn(async () => {})
    const reason = '临时会话无法使用所选渠道，请新建普通会话后继续。'
    await expect(selectAgentExecutionTarget(agent, acp, prepare)).rejects.toThrow(reason)
    expect(prepare).not.toHaveBeenCalled()
    expect(() => { assertExecutionHistoryCompatible(session, native) }).not.toThrow()
    selection(session, acp)
    expect(() => { assertExecutionHistoryCompatible(session, acp) }).toThrow(reason)
    await expect(selectAgentExecutionTarget(agent, acp, prepare)).rejects.toThrow(reason)
    await ctx.fiber.dispose()
  })

  it('空白会话可切换；只有空轮次或用量记录时仍不视为对话历史', async () => {
    const agent = agentFor()
    const prepare = vi.fn(async () => {})
    await expect(selectAgentExecutionTarget(agent, acp, prepare)).resolves.toBe(true)
    await expect(selectAgentExecutionTarget(agent, native, prepare)).resolves.toBe(true)
    agent.session.append('turn/start', { turn: 1 })
    agent.session.append('step/start', { turn: 1, step: 1 })
    agent.session.append('assistant/chunk', { turn: 1, step: 1, chunk: { type: 'usage', usage: { inputTokens: 1, outputTokens: 0 } } })
    agent.session.append('assistant/message', {
      turn: 1, step: 1,
      message: createAssistantMessage({ content: [], source: { provider: 'local', model: 'local-model' } }),
    }, { surfaceOp: 'append' })
    agent.session.append('step/end', { turn: 1, step: 1 })
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await expect(selectAgentExecutionTarget(agent, acp, prepare)).resolves.toBe(true)
  })

  it('原生历史不交接给 ACP；拒绝发生在准备资源之前', async () => {
    const agent = agentFor()
    nativeTurn(agent.session)
    const before = agent.session.events
    const prepare = vi.fn(async () => {})
    await expect(selectAgentExecutionTarget(agent, acp, prepare)).rejects.toThrow(message)
    expect(prepare).not.toHaveBeenCalled()
    expect(agent.session.events).toEqual(before)
    expect(() => { assertExecutionHistoryCompatible(agent.session, native) }).not.toThrow()
  })

  it.each([false, true])('外部已完成或失败的历史不能交给原生、其他渠道或其他模型（失败=%s）', async (failed) => {
    const agent = agentFor()
    acpTurn(agent.session, failed)
    for (const target of [native, otherChannel, otherModel]) {
      const prepare = vi.fn(async () => {})
      await expect(selectAgentExecutionTarget(agent, target, prepare)).rejects.toThrow(message)
      expect(prepare).not.toHaveBeenCalled()
    }
    expect(() => { assertExecutionHistoryCompatible(agent.session, acp) }).not.toThrow()
    await expect(selectAgentExecutionTarget(agent, acp, async () => {})).resolves.toBe(false)
  })

  it('相同 ACP 渠道和模型允许改变推理档位', async () => {
    const agent = agentFor()
    acpTurn(agent.session)
    await expect(selectAgentExecutionTarget(agent, { ...acp, reasoningEffort: 'high' }, async () => {})).resolves.toBe(true)
  })

  it('原生失败轮次的输入和已显示的流式前缀也属于历史', () => {
    const withInput = Session.create(SessionId('native-failed-input'))
    withInput.append('turn/start', { turn: 1 })
    userMessage(withInput)
    withInput.append('turn/end', { turn: 1, reason: { kind: 'error', error: { message: '失败', code: 'UNKNOWN' } } })
    expect(() => { assertExecutionHistoryCompatible(withInput, acp) }).toThrow(message)

    const withPartial = Session.create(SessionId('native-failed-partial'))
    withPartial.append('turn/start', { turn: 1 })
    withPartial.append('step/start', { turn: 1, step: 1 })
    withPartial.append('assistant/chunk', { turn: 1, step: 1, chunk: { type: 'text-delta', index: 0, text: '部分回答' } })
    withPartial.append('step/end', { turn: 1, step: 1 })
    withPartial.append('turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } })
    expect(() => { assertExecutionHistoryCompatible(withPartial, acp) }).toThrow(message)
  })

  it('提问已显示但外部请求尚未发送时，失败轮次仍不能切换', () => {
    const session = Session.create(SessionId('failed-before-prompt'))
    selection(session, acp)
    session.append('turn/start', { turn: 1 })
    userMessage(session)
    session.append('turn/end', { turn: 1, reason: { kind: 'error', error: { message: '未发送', code: 'UNKNOWN' } } })
    expect(() => { assertExecutionHistoryCompatible(session, native) }).toThrow(message)
    expect(() => { assertExecutionHistoryCompatible(session, acp) }).not.toThrow()
  })

  it('不能只看最新目标；绕过选择接口后调用同一检查仍拒绝', async () => {
    const agent = agentFor()
    nativeTurn(agent.session)
    selection(agent.session, acp)
    expect(() => { assertExecutionHistoryCompatible(agent.session, acp) }).toThrow(message)
    await expect(selectAgentExecutionTarget(agent, acp, async () => {})).rejects.toThrow(message)
  })

  it('跨渠道已有内容时，即使后续目标被改回也不能隐藏任一段历史', () => {
    const session = Session.create(SessionId('mixed-history'))
    nativeTurn(session)
    selection(session, acp)
    session.append('turn/start', { turn: 2 })
    userMessage(session, '外部问题')
    session.append('turn/end', { turn: 2, reason: { kind: 'error', error: { message: '失败', code: 'UNKNOWN' } } })
    selection(session, native)
    expect(() => { assertExecutionHistoryCompatible(session, native) }).toThrow(message)
    expect(() => { assertExecutionHistoryCompatible(session, acp) }).toThrow(message)
  })

  it('模型历史替换不会抹掉用户已经见过的原始消息', () => {
    const session = Session.create(SessionId('replaced-history'))
    session.append('turn/start', { turn: 1 })
    const original = session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: '先前的问题' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('turn/end', { turn: 1, reason: { kind: 'error', error: { message: '失败', code: 'UNKNOWN' } } })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: '模型摘要' }], source: { kind: 'plugin', plugin: 'compact' },
    }), { surfaceOp: { op: 'replace', start: original.seq, end: original.seq }, sourceEventSeqs: [original.seq] })
    expect(() => { assertExecutionHistoryCompatible(session, native) }).not.toThrow()
    expect(() => { assertExecutionHistoryCompatible(session, acp) }).toThrow(message)
  })

  it.each(['compact', 'session-reference'])('替换消息的自身内容也按记录时渠道归属（%s）', (plugin) => {
    const session = Session.create(SessionId(`replaced-${plugin}`))
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    const original = session.append('assistant/message', {
      turn: 1, step: 1,
      message: createAssistantMessage({ content: [], source: { provider: 'local', model: 'local-model' } }),
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn: 1, step: 1 })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    selection(session, acp)
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: '替换后的内容' }], source: { kind: 'plugin', plugin },
    }), { surfaceOp: { op: 'replace', start: original.seq, end: original.seq }, sourceEventSeqs: [original.seq] })
    expect(() => { assertExecutionHistoryCompatible(session, acp) }).not.toThrow()
    expect(() => { assertExecutionHistoryCompatible(session, native) }).toThrow(message)
    const reopened = Session.create(session.id, session.events, session.header)
    expect(() => { assertExecutionHistoryCompatible(reopened, acp) }).not.toThrow()
    expect(() => { assertExecutionHistoryCompatible(reopened, native) }).toThrow(message)
  })

  it('同渠道重试替换不会阻止后续继续执行', () => {
    const session = Session.create(SessionId('retry-replacement'))
    selection(session, acp)
    session.append('turn/start', { turn: 1 })
    const original = session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: '重试的问题' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('turn/end', { turn: 1, reason: { kind: 'error', error: { message: '失败', code: 'UNKNOWN' } } })
    session.append('turn/start', { turn: 2 })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: '重试的问题' }],
      source: { kind: 'user', retry: { turn: 1, replaceSeq: original.seq } },
    }), { surfaceOp: { op: 'replace', start: original.seq, end: original.seq }, sourceEventSeqs: [original.seq] })
    session.append('turn/end', { turn: 2, reason: { kind: 'error', error: { message: '失败', code: 'UNKNOWN' } } })
    expect(() => { assertExecutionHistoryCompatible(session, acp) }).not.toThrow()
    expect(() => { assertExecutionHistoryCompatible(session, native) }).toThrow(message)
  })

  it('已经显示的非人类上下文同样不能遗漏', () => {
    const session = Session.create(SessionId('visible-context'))
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: '引用的历史' }], source: { kind: 'plugin', plugin: 'session-reference' },
    }), { surfaceOp: 'append' })
    expect(() => { assertExecutionHistoryCompatible(session, acp) }).toThrow(message)
    expect(() => { assertExecutionHistoryCompatible(session, native) }).not.toThrow()
  })

  it('空选择不改变旧历史归属；切回有历史的渠道仍可继续', async () => {
    const agent = agentFor()
    nativeTurn(agent.session)
    selection(agent.session, acp)
    selection(agent.session, native)
    expect(() => { assertExecutionHistoryCompatible(agent.session, native) }).not.toThrow()
    await expect(selectAgentExecutionTarget(agent, native, async () => {})).resolves.toBe(false)
    expect(() => { assertExecutionHistoryCompatible(agent.session, acp) }).toThrow(message)
  })

  it('普通冷恢复使用完整历史，但不把重载边界误认为分叉种子', () => {
    const parent = Session.create(SessionId('parent'))
    acpTurn(parent)
    const resumed = Session.create(parent.id, parent.events, parent.header)
    expect(resumed.firstLiveSeq).toBeGreaterThan(0)
    expect(resumed.header.seedLength).toBeUndefined()
    expect(() => { assertExecutionHistoryCompatible(resumed, native) }).toThrow(message)
    expect(() => { assertExecutionHistoryCompatible(resumed, acp) }).not.toThrow()
  })

  it.each([false, true])('真实 fork 继承 ACP 记录时不能复用父远端会话（失败=%s）', async (failed) => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    const parent = ctx.sessions.create(SessionId('fork-parent'))
    acpTurn(parent, failed)
    const child = ctx.sessions.fork(parent, undefined, SessionId('fork-child'))
    expect(child.header.seedLength).toBe(parent.events.length)
    const reason = '此分支暂不能使用所选渠道，请新建会话后继续。'
    expect(() => { assertExecutionHistoryCompatible(child, acp) }).toThrow(reason)
    await expect(selectAgentExecutionTarget(agentFor(child), acp, async () => {})).rejects.toThrow(reason)
    const resumed = Session.create(child.id, child.events, child.header)
    expect(resumed.header.seedLength).toBe(child.header.seedLength)
    expect(() => { assertExecutionHistoryCompatible(resumed, acp) }).toThrow(reason)
    expect(() => { assertExecutionHistoryCompatible(resumed, native) }).toThrow(message)
    await ctx.fiber.dispose()
  })

  it('非 ACP 种子的分支可自行使用外部渠道，冷恢复后仍可继续', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    const parent = ctx.sessions.create(SessionId('blank-parent'))
    parent.append('turn/start', { turn: 1 })
    parent.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const child = ctx.sessions.fork(parent, undefined, SessionId('blank-child'))
    expect(child.header.seedLength).toBeGreaterThan(0)
    await expect(selectAgentExecutionTarget(agentFor(child), acp, async () => {})).resolves.toBe(true)
    acpTurn(child, false, 2)
    expect(() => { assertExecutionHistoryCompatible(child, acp) }).not.toThrow()
    const resumed = Session.create(child.id, child.events, child.header)
    expect(() => { assertExecutionHistoryCompatible(resumed, acp) }).not.toThrow()
    await ctx.fiber.dispose()
  })

  it('种子边界超过实际日志时不能假定历史完整', () => {
    const initial = Session.create(SessionId('invalid-seed'))
    const corrupt = Session.create(initial.id, [], { ...initial.header, seedLength: 10 })
    expect(corrupt.header.seedLength).toBeGreaterThan(corrupt.events.length)
    expect(() => { assertExecutionHistoryCompatible(corrupt, acp) }).toThrow(message)
    expect(() => { assertExecutionHistoryCompatible(corrupt, native) }).toThrow(message)
  })

  it('准备期间出现新的可见历史时重新检查，不能提交过期选择', async () => {
    const agent = agentFor()
    const ready = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const switching = selectAgentExecutionTarget(agent, acp, async () => {
      ready.resolve(undefined)
      await release.promise
    })
    await ready.promise
    nativeTurn(agent.session)
    release.resolve(undefined)
    await expect(switching).rejects.toThrow(message)
    expect(agent.session.events.some(event => event.type === 'agent/execution-target')).toBe(false)
  })

  it('已持久化的目标无效时失败关闭，错误不暴露内部标识或历史', async () => {
    const agent = agentFor()
    agent.session.append('agent/execution-target', { target: { kind: 'acp', connectionId: '../secret', modelId: 'private-model' } } as never)
    const prepare = vi.fn(async () => {})
    await expect(selectAgentExecutionTarget(agent, native, prepare)).rejects.toThrow(message)
    expect(prepare).not.toHaveBeenCalled()
  })

  it('原生流中的未知或损坏分片不能当成没有历史', () => {
    for (const chunk of [
      { type: 'unknown' },
      { type: 'text-delta', index: 0, text: 42 },
      { type: 'tool-call-delta', index: 0, id: 'call', argumentsDelta: 42 },
      { type: 'block-end', index: 0, block: { type: 'text', text: 42 } },
    ]) {
      const session = Session.create(SessionId(crypto.randomUUID()))
      session.append('turn/start', { turn: 1 })
      session.append('assistant/chunk', { turn: 1, step: 1, chunk } as never)
      expect(() => { assertExecutionHistoryCompatible(session, native) }).toThrow(message)
      expect(() => { assertExecutionHistoryCompatible(session, acp) }).toThrow(message)
    }
  })

  it('外部事件损坏、顺序错误或实际渠道与选择不一致时失败关闭', () => {
    const missingPrompt = Session.create(SessionId('missing-prompt'))
    selection(missingPrompt, acp)
    missingPrompt.append('turn/start', { turn: 1 })
    missingPrompt.append('acp/message-delta', { turn: 1, promptIndex: 1, messageId: MessageId('x'), index: 0, text: '内容' })
    expect(() => { assertExecutionHistoryCompatible(missingPrompt, acp) }).toThrow(message)

    const inconsistent = Session.create(SessionId('inconsistent'))
    selection(inconsistent, acp)
    inconsistent.append('turn/start', { turn: 1 })
    inconsistent.append('acp/prompt', {
      turn: 1, promptIndex: 1, connectionId: otherChannel.connectionId, modelId: acp.modelId,
      remoteSessionId: 'remote-b', content: [{ type: 'text', text: '输入' }],
    })
    expect(() => { assertExecutionHistoryCompatible(inconsistent, otherChannel) }).toThrow(message)

    const midTurn = Session.create(SessionId('mid-turn'))
    midTurn.append('turn/start', { turn: 1 })
    selection(midTurn, acp)
    expect(() => { assertExecutionHistoryCompatible(midTurn, acp) }).toThrow(message)
  })
})
