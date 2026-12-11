import { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from 'coding-llm'
import { Session, SessionId, type SessionEvent } from 'coding-session'
import { describe, expect, it, vi } from 'vitest'
import { Inbox } from '../src/inbox.ts'
import {
  createAcpConnectionId,
  foldAgentExecutionTarget,
  parseAgentExecutionTarget,
  selectAgentExecutionTarget,
} from '../src/execution-target.ts'
import type { Agent } from '../src/runtime-types.ts'

/** 创建能模拟互斥维护、中止和排队竞态的最小 Agent。 */
function testAgent(): Agent {
  const id = SessionId('execution-target-test')
  const session = Session.create(id)
  const inbox = new Inbox(session, { inserted: () => {}, discarded: () => {}, claimed: () => {} })
  let maintenance: AbortController | undefined
  return {
    id, session, inbox, options: {}, ctx: new Context(), status: 'idle',
    send: () => {}, followup: () => {},
    steer: () => ({ outcome: Promise.resolve({ status: 'rejected' as const }) }),
    inject: () => {},
    cancel: () => { maintenance?.abort(new Error('cancelled')) },
    runMaintenance: async (operation) => {
      if (maintenance !== undefined) throw new Error('agent already has active work')
      const current = new AbortController()
      maintenance = current
      try { return await operation(current.signal) } finally { maintenance = undefined }
    },
    whenIdle: () => Promise.resolve(),
  }
}

const selected = {
  kind: 'acp', connectionId: createAcpConnectionId('opencode-1'), modelId: 'opencode/model',
} as const

function queue(agent: Agent): void {
  agent.inbox.append('next-turn', createUserMessage({
    content: [{ type: 'text', text: '下一条消息' }], source: { kind: 'user' },
  }))
}

describe('会话执行目标', () => {
  it('校验渠道、模型和推理档位并拒绝附加字段', () => {
    expect(parseAgentExecutionTarget(selected)).toEqual(selected)
    expect(Object.isFrozen(parseAgentExecutionTarget(selected))).toBe(true)
    expect(parseAgentExecutionTarget({ kind: 'native' })).toEqual({ kind: 'native' })
    expect(parseAgentExecutionTarget({ ...selected, reasoningEffort: 'high' }))
      .toEqual({ ...selected, reasoningEffort: 'high' })
    for (const value of [null, [], {}, { kind: 'native', key: 'secret' },
      { ...selected, credential: 'secret' }, { ...selected, connectionId: '../other' },
      { ...selected, modelId: '' }, { ...selected, modelId: ' model ' },
      { ...selected, modelId: 'a\u0000b' }, { ...selected, modelId: '模'.repeat(400) },
      { ...selected, reasoningEffort: '' }, { ...selected, reasoningEffort: 1 }]) {
      expect(() => parseAgentExecutionTarget(value)).toThrow()
    }
    expect(() => createAcpConnectionId('')).toThrow(/connection id/)
  })

  it('按日志顺序恢复目标，不因较新的事件掩盖损坏', () => {
    const agent = testAgent()
    expect(foldAgentExecutionTarget(agent.session.events)).toEqual({ kind: 'native' })
    agent.session.append('agent/execution-target', { target: selected })
    expect(foldAgentExecutionTarget(agent.session.events)).toEqual(selected)
    agent.session.append('agent/execution-target', { target: { kind: 'native' } })
    expect(foldAgentExecutionTarget(agent.session.events)).toEqual({ kind: 'native' })
    const corrupt = { type: 'agent/execution-target', seq: 0, data: { target: { kind: 'other' } } } as unknown as SessionEvent
    expect(() => foldAgentExecutionTarget([corrupt, ...agent.session.events])).toThrow(/seq 0/)
    const malformed = { type: 'agent/execution-target', seq: 3, data: { target: selected, secret: 'x' } } as unknown as SessionEvent
    expect(() => foldAgentExecutionTarget([malformed])).toThrow(/seq 3/)
  })

  it('准备成功后才提交选择，同一目标不重复准备或写入', async () => {
    const agent = testAgent()
    const prepare = vi.fn(async () => {})
    await expect(selectAgentExecutionTarget(agent, selected, prepare)).resolves.toBe(true)
    expect(prepare).toHaveBeenCalledOnce()
    expect(agent.session.events).toHaveLength(1)
    expect(foldAgentExecutionTarget(agent.session.events)).toEqual(selected)
    await expect(selectAgentExecutionTarget(agent, selected, prepare)).resolves.toBe(false)
    expect(prepare).toHaveBeenCalledOnce()
    await expect(selectAgentExecutionTarget(agent, { kind: 'native' }, prepare)).resolves.toBe(true)
    expect(foldAgentExecutionTarget(agent.session.events)).toEqual({ kind: 'native' })
  })

  it('准备失败、取消或已有排队消息时保留之前的目标', async () => {
    const agent = testAgent()
    await expect(selectAgentExecutionTarget(agent, selected, async () => { throw new Error('unavailable') }))
      .rejects.toThrow('unavailable')
    expect(agent.session.events).toHaveLength(0)
    await expect(selectAgentExecutionTarget(agent, selected, async () => { agent.cancel({ kind: 'user' }) }))
      .rejects.toThrow('cancelled')
    expect(agent.session.events).toHaveLength(0)
    queue(agent)
    await expect(selectAgentExecutionTarget(agent, selected, async () => {})).rejects.toThrow(/queued/)
    expect(foldAgentExecutionTarget(agent.session.events)).toEqual({ kind: 'native' })
  })

  it('准备期间有新输入或另一次切换时不会提交不一致的目标', async () => {
    const agent = testAgent()
    const ready = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const switchTarget = selectAgentExecutionTarget(agent, selected, async () => {
      ready.resolve(undefined)
      await release.promise
    })
    await ready.promise
    await expect(selectAgentExecutionTarget(agent, selected, async () => {})).rejects.toThrow(/active work/)
    queue(agent)
    release.resolve(undefined)
    await expect(switchTarget).rejects.toThrow(/queued/)
    expect(foldAgentExecutionTarget(agent.session.events)).toEqual({ kind: 'native' })
  })
})
