/** 在实际 Coding 装配上验证官方循环、旧磁盘记录和新版内核回放。 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { ReactLoopAgent as NativeDriver } from '@deepseek-ai/dsh-agent-loop/host'
import AgentRegistry, { type RequestFinish } from 'coding-agent'
import AgentLoop from 'coding-agent-loop'
import LlmRuntime, { createUserMessage } from 'coding-llm'
import SessionStore, { SessionId } from 'coding-session'
import Jsonl from 'coding-session-persistence-jsonl'
import SystemPrompt from 'coding-system-prompt'
import ToolRuntime from 'coding-tools'
import { describe, expect, it } from 'vitest'
import { restoreKernelHistory, readKernelArtifact } from '../src/kernel-history.ts'
import { MockAdapter, textResponse } from './mock-adapter.ts'

const route = { provider: 'mock', model: 'global:kimi-k3.2-flash' }
const text = (value: string) => createUserMessage({ content: [{ type: 'text', text: value }], source: { kind: 'user' } })

async function harness(adapter: MockAdapter, root?: string) {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SystemPrompt, { persona: 'Coding' })
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] })
  if (root) await ctx.plugin(Jsonl, { root, compression: 'none' })
  ctx.llm.registerAdapter(['mock'], adapter)
  return ctx
}

describe('官方 dsh 驱动器与 Coding Host 装配', () => {
  it('请求由官方驱动，复用原步骤的重发不重复记录输入或交付第一次回复', async () => {
    const adapter = new MockAdapter([textResponse('暂缓'), textResponse('完成')])
    const ctx = await harness(adapter)
    try {
      const agent = ctx.agentLoop.create(SessionId('host-loop'), route)
      expect(agent).toBeInstanceOf(NativeDriver)
      const calls: RequestFinish[] = []
      const order: string[] = []
      ctx.on('agent/request-finish', async (payload, next) => {
        if (payload.agent !== agent) return next()
        calls.push(payload)
        order.push('finish')
        if (calls.length > 1) return next()
        return {
          kind: 'retry',
          beforeResend: async () => { await Promise.resolve(); order.push('before') },
        }
      })
      agent.followup(text('测试'))
      await agent.whenIdle()
      expect(calls.map(call => [call.turn, call.step, call.reason.kind])).toEqual([[1, 1, 'stop'], [1, 1, 'stop']])
      expect(new Set(calls.map(call => call.attemptId)).size).toBe(2)
      expect(calls.every(call => call.endTime >= call.startTime && call.config.model === route.model)).toBe(true)
      expect(order).toEqual(['finish', 'before', 'finish'])
      expect(adapter.requests).toHaveLength(2)
      expect(agent.session.events.filter(row => row.type === 'user/message')).toHaveLength(1)
      expect(agent.session.events.filter(row => row.type === 'assistant/message')).toHaveLength(1)
      expect(agent.session.deriveMessages().at(-1)?.content).toEqual([{ type: 'text', text: '完成' }])
      const kernel = restoreKernelHistory(agent.session.header, agent.session.events)
      expect(kernel.events.some(row => row.type === 'assistant/attempt')).toBe(true)
      expect(readKernelArtifact(kernel)).toEqual(kernel)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('启动中断且未进入步骤时找回已认领的输入，恢复本身不会再次调用模型', async () => {
    const root = await mkdtemp(join(tmpdir(), 'coding-kernel-interrupted-'))
    const id = SessionId('kernel-interrupted')
    const input = text('等待输入')
    const adapter = new MockAdapter([textResponse('原请求'), textResponse('唤醒请求')])
    const ctx = await harness(adapter, root)
    try {
      await ctx.sessionPersistence.create({ version: 0, createdAt: 1, id })
      await ctx.sessionPersistence.append(id, [
        { type: 'agent/inbox/spliced', seq: 0, time: 1, data: { target: 'next-turn', start: 0, inserted: [input] } },
        { type: 'turn/start', seq: 1, time: 2, data: { turn: 1 } },
        { type: 'agent/inbox/spliced', seq: 2, time: 3, data: { target: 'next-turn', start: 0, inserted: [], removedCount: 1 } },
      ])
      const handle = await ctx.agents.resume({ resumeSessionId: id, agentOptions: route })
      const { agent } = handle
      expect(agent.inbox.nextTurn.map(item => item.id)).toEqual([input.id])
      expect(adapter.requests).toHaveLength(0)
      const later = text('继续')
      agent.followup(later)
      await agent.whenIdle()
      const messages = agent.session.events.filter(row => row.type === 'user/message')
      expect(messages.map(row => row.data.id)).toEqual([input.id, later.id])
      expect(adapter.requests).toHaveLength(2)
      await handle.dispose()
    } finally {
      await ctx.fiber.dispose()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('真实冷恢复读取 v0 并继续原会话，保留模型 ID、历史问题和精确轮次', async () => {
    const root = await mkdtemp(join(tmpdir(), 'coding-kernel-restart-'))
    const id = SessionId('kernel-restart')
    let ctx = await harness(new MockAdapter([textResponse('原始回复')]), root)
    try {
      const original = ctx.agentLoop.create(id, route)
      original.followup(text('原始输入'))
      await original.whenIdle()
      await ctx.sessions.flush(original.session)
      const initial = original.session.events
      await ctx.fiber.dispose()
      const adapter = new MockAdapter([textResponse('二次回复')])
      ctx = await harness(adapter, root)
      const handle = await ctx.agents.resume({ resumeSessionId: id, agentOptions: route })
      const { agent } = handle
      expect(agent.session.events.slice(0, initial.length)).toEqual(initial)
      agent.followup(text('接着说'))
      await agent.whenIdle()
      expect(adapter.requests[0]?.model).toBe(route.model)
      expect(JSON.stringify(adapter.requests[0]?.messages)).toContain('原始回复')
      await ctx.sessions.flush(agent.session)
      const saved = await ctx.sessionPersistence.inspect(id)
      expect(saved.meta.version).toBe(0)
      expect(saved.events.filter(row => row.type === 'turn/start').map(row => row.data.turn)).toEqual([1, 2])
      const current = restoreKernelHistory(saved.meta, saved.events)
      expect(current.events.filter(row => row.type === 'assistant/message')).toHaveLength(2)
      expect(readKernelArtifact(current)).toEqual(current)
      await handle.dispose()
    } finally {
      await ctx.fiber.dispose()
      await rm(root, { recursive: true, force: true })
    }
  })
})
