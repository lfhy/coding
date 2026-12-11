import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { createAcpConnectionId, selectAgentExecutionTarget, type AcpPromptInput, type Agent } from 'coding-agent'
import AgentLoop from 'coding-agent-loop'
import LlmRuntime, { createUserMessage, MessageId } from 'coding-llm'
import SessionStore, { SessionId } from 'coding-session'
import type { SessionPersistence } from 'coding-session-persistence'
import SystemPrompt from 'coding-system-prompt'
import ToolRuntime from 'coding-tools'
import { describe, expect, it, vi } from 'vitest'
import { MockAdapter, textResponse } from './mock-adapter.ts'

const external = { kind: 'acp', connectionId: createAcpConnectionId('opencode'), modelId: 'example/model' } as const

async function harness(withPersistence = true) {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  if (withPersistence) {
    ctx.on('session/flush', () => {})
    ctx.provide('sessionPersistence', {
      readFrom: async (id, fromSeq) => {
        const session = ctx.sessions.get(id)
        if (!session) throw new Error('会话不存在')
        return { meta: session.header, events: session.events.slice(fromSeq) }
      },
    } as SessionPersistence)
  }
  await ctx.plugin(SystemPrompt, { persona: '本地提示词不能发送给外部渠道' })
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] })
  const adapter = new MockAdapter([textResponse('native-1'), textResponse('native-2')])
  ctx.llm.registerAdapter(['mock'], adapter)
  const agent = ctx.agentLoop.create(SessionId(crypto.randomUUID()), { provider: 'mock', model: 'mock' })
  return { ctx, agent, adapter }
}

function message(text: string) {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

async function send(agent: Agent, text: string): Promise<void> {
  agent.followup(message(text))
  await agent.whenIdle()
}

/** 测试执行方记录发送和已收到的完成响应，不生成本地模型事件。 */
function finishPrompt(input: AcpPromptInput): void {
  const { agent, target, turn, promptIndex } = input
  agent.session.append('acp/prompt', {
    turn, promptIndex, connectionId: target.connectionId, modelId: target.modelId,
    remoteSessionId: 'remote-1',
    content: input.messages.flatMap(message => message.content.filter(block => block.type === 'text' || block.type === 'image')),
  })
  agent.session.append('acp/prompt-completed', { turn, promptIndex, outcome: 'completed' })
}

const prepare = async () => {}

describe('ACP 主会话执行分支', () => {
  it('复用会话队列且不产生虚构的本地请求、步骤和工具', async () => {
    const { ctx, agent, adapter } = await harness()
    const inputs: AcpPromptInput[] = []
    const order: string[] = []
    ctx.provide('acpExecution', {
      runPrompt: async (input) => {
        order.push('prompt')
        inputs.push(input)
        finishPrompt(input)
        return { kind: 'completed' }
      },
    })
    ctx.on('session/flush', (session) => {
      if (session === agent.session) order.push('flush')
    })
    const preStep = vi.fn()
    ctx.on('agent/pre-step', (_payload, next) => { preStep(); return next() })

    await selectAgentExecutionTarget(agent, external, prepare)
    const before = agent.session.events.length
    await send(agent, '外部一')
    const events = agent.session.events.slice(before)
    expect(events.map(event => event.type)).toContain('user/message')
    expect(events.map(event => event.type)).not.toContain('step/start')
    expect(events.map(event => event.type)).not.toContain('request/header')
    expect(events.map(event => event.type)).not.toContain('assistant/message')
    expect(events.map(event => event.type)).not.toContain('tool/call')
    expect(adapter.requests).toHaveLength(0)
    expect(preStep).not.toHaveBeenCalled()
    expect(order).toEqual(['flush', 'prompt', 'flush'])
    expect(inputs).toHaveLength(1)
    expect(inputs[0]?.target).toEqual(external)
    const seq = inputs[0]?.messageEventSeqs[0]
    const recorded = events.find(event => event.seq === seq)
    expect(recorded?.type).toBe('user/message')
    expect(inputs[0]?.messages[0]).toEqual(recorded?.data)
    expect(Object.isFrozen(inputs[0]?.messages[0])).toBe(true)

    await expect(selectAgentExecutionTarget(agent, { kind: 'native' }, prepare)).rejects.toThrow(/新建会话/)
    expect(adapter.requests).toHaveLength(0)
  })

  it('原生历史尚未交接时拒绝切换外部渠道', async () => {
    const { agent, adapter } = await harness()
    await send(agent, '原生一')
    expect(adapter.requests).toHaveLength(1)
    await expect(selectAgentExecutionTarget(agent, external, prepare)).rejects.toThrow(/新建会话/)
    await send(agent, '原生二')
    expect(adapter.requests).toHaveLength(2)
  })

  it('绕过选择入口写入目标时仍在认领输入前拒绝跨渠道执行', async () => {
    const { ctx, agent, adapter } = await harness()
    const runPrompt = vi.fn(async () => ({ kind: 'completed' as const }))
    ctx.provide('acpExecution', { runPrompt })
    await send(agent, '已有原生历史')
    agent.session.append('agent/execution-target', { target: external })
    await send(agent, '不应丢失的输入')

    expect(runPrompt).not.toHaveBeenCalled()
    expect(adapter.requests).toHaveLength(1)
    expect(agent.inbox.hasPending).toBe(true)
    expect(agent.session.events.findLast(event => event.type === 'turn/end')?.data.reason.kind).toBe('error')
  })

  it('绕过选择入口切回原生模型时不丢弃外部历史或认领输入', async () => {
    const { ctx, agent, adapter } = await harness()
    ctx.provide('acpExecution', { runPrompt: async (input) => {
      finishPrompt(input)
      return { kind: 'completed' }
    } })
    await selectAgentExecutionTarget(agent, external, prepare)
    await send(agent, '已有外部历史')
    agent.session.append('agent/execution-target', { target: { kind: 'native' } })
    await send(agent, '不应丢失的输入')

    expect(adapter.requests).toHaveLength(0)
    expect(agent.inbox.hasPending).toBe(true)
    expect(agent.session.events.findLast(event => event.type === 'turn/end')?.data.reason.kind).toBe('error')
  })

  it('外部请求期间排队的引导消息按同一轮次顺序继续发送', async () => {
    const { ctx, agent } = await harness()
    const started = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const inputs: AcpPromptInput[] = []
    ctx.provide('acpExecution', { runPrompt: async (input) => {
      inputs.push(input)
      if (input.promptIndex === 1) { started.resolve(undefined); await release.promise }
      finishPrompt(input)
      return { kind: 'completed' }
    } })
    await selectAgentExecutionTarget(agent, external, prepare)
    agent.followup(message('一'))
    await started.promise
    agent.steer(message('二'))
    release.resolve(undefined)
    await agent.whenIdle()
    expect(inputs.map(input => input.promptIndex)).toEqual([1, 2])
    expect(inputs[0]?.turn).toBe(inputs[1]?.turn)
    expect(inputs.flatMap(input => input.messages).map(item => item.content)).toEqual([
      [{ type: 'text', text: '一' }], [{ type: 'text', text: '二' }],
    ])
    expect(agent.session.events.filter(event => event.type === 'turn/start')).toHaveLength(1)
    expect(agent.session.events.some(event => event.type === 'step/start')).toBe(false)
  })

  it('执行方缺席或检查点失败时拒绝发送，不回退原生模型', async () => {
    const first = await harness()
    await selectAgentExecutionTarget(first.agent, external, prepare)
    await send(first.agent, '无渠道')
    expect(first.adapter.requests).toHaveLength(0)
    const firstEnd = first.agent.session.events.findLast(event => event.type === 'turn/end')
    expect(firstEnd?.data.reason.kind).toBe('error')
    if (firstEnd?.data.reason.kind !== 'error') throw new Error('缺少失败轮次')
    expect(firstEnd.data.reason.error.message).toContain('外部渠道暂不可用')

    const second = await harness()
    const runPrompt = vi.fn(async () => ({ kind: 'completed' as const }))
    second.ctx.provide('acpExecution', { runPrompt })
    second.ctx.on('session/flush', () => { throw new Error('存储不可用') })
    await selectAgentExecutionTarget(second.agent, external, prepare)
    await send(second.agent, '需要持久化')
    expect(runPrompt).not.toHaveBeenCalled()
    expect(second.adapter.requests).toHaveLength(0)
    const secondEnd = second.agent.session.events.findLast(event => event.type === 'turn/end')
    expect(secondEnd?.data.reason.kind).toBe('error')
    if (secondEnd?.data.reason.kind !== 'error') throw new Error('缺少失败轮次')
    expect(secondEnd.data.reason.error.message).toContain('无法保存会话')
  })

  it('只有普通刷新监听器而没有持久化后端时不发送外部请求', async () => {
    const { ctx, agent } = await harness(false)
    const runPrompt = vi.fn(async () => ({ kind: 'completed' as const }))
    ctx.on('session/flush', () => {})
    ctx.provide('acpExecution', { runPrompt })
    await selectAgentExecutionTarget(agent, external, prepare)
    await send(agent, '需要可靠保存')

    expect(runPrompt).not.toHaveBeenCalled()
    const end = agent.session.events.findLast(event => event.type === 'turn/end')
    expect(end?.data.reason.kind).toBe('error')
    if (end?.data.reason.kind !== 'error') throw new Error('缺少失败轮次')
    expect(end.data.reason.error.message).toContain('无法保存会话')
  })

  it('后端未能读回对应事件时不发送外部请求', async () => {
    const { ctx, agent } = await harness()
    const persistence = ctx.get('sessionPersistence')
    if (!persistence) throw new Error('测试缺少持久化后端')
    vi.spyOn(persistence, 'readFrom').mockResolvedValue({ meta: agent.session.header, events: [] })
    const runPrompt = vi.fn(async () => ({ kind: 'completed' as const }))
    ctx.provide('acpExecution', { runPrompt })
    await selectAgentExecutionTarget(agent, external, prepare)
    await send(agent, '必须确认已保存')

    expect(runPrompt).not.toHaveBeenCalled()
    expect(agent.session.events.findLast(event => event.type === 'turn/end')?.data.reason.kind).toBe('error')
  })

  it.each(['缺少记录', '目标不匹配', '结果不匹配', '重复完成', '内容乱序'] as const)(
    '执行方返回成功但%s时不报告成功',
    async (mode) => {
      const { ctx, agent, adapter } = await harness()
      ctx.provide('acpExecution', { runPrompt: async (input) => {
        if (mode !== '缺少记录') {
          finishPrompt(mode === '目标不匹配'
            ? { ...input, target: { ...input.target, modelId: 'other/model' } }
            : input)
        }
        if (mode === '重复完成') finishPrompt(input)
        if (mode === '内容乱序') {
          input.agent.session.append('acp/message-delta', {
            turn: input.turn, promptIndex: input.promptIndex, messageId: MessageId('message-1'), index: 1, text: '失序',
          })
        }
        return { kind: mode === '结果不匹配' ? 'max-tokens' : 'completed' }
      } })
      await selectAgentExecutionTarget(agent, external, prepare)
      await send(agent, '验证远端结果')

      expect(adapter.requests).toHaveLength(0)
      const end = agent.session.events.findLast(event => event.type === 'turn/end')
      expect(end?.data.reason.kind).toBe('error')
      if (end?.data.reason.kind !== 'error') throw new Error('缺少失败轮次')
      expect(end.data.reason.error.message).toContain('未能确认本次请求')
    },
  )

  it('外部执行方错误不把内部细节写入会话', async () => {
    const { ctx, agent } = await harness()
    const internalDetail = 'synthetic-private-detail'
    ctx.provide('acpExecution', { runPrompt: async () => { throw new Error(internalDetail) } })
    await selectAgentExecutionTarget(agent, external, prepare)
    await send(agent, '验证错误处理')

    const end = agent.session.events.findLast(event => event.type === 'turn/end')
    expect(end?.data.reason.kind).toBe('error')
    expect(JSON.stringify(end)).not.toContain(internalDetail)
  })

  it('远端响应记录无法刷新时不报告成功或自动重试', async () => {
    const { ctx, agent } = await harness()
    let flushes = 0
    const runPrompt = vi.fn(async (input: AcpPromptInput) => {
      finishPrompt(input)
      return { kind: 'completed' as const }
    })
    ctx.provide('acpExecution', { runPrompt })
    ctx.on('session/flush', () => {
      if (++flushes === 2) throw new Error('保存失败')
    })
    await selectAgentExecutionTarget(agent, external, prepare)
    await send(agent, '验证响应持久化')

    expect(runPrompt).toHaveBeenCalledTimes(1)
    expect(agent.session.events.findLast(event => event.type === 'turn/end')?.data.reason.kind).toBe('error')
  })

  it('运行中追加的损坏目标不能被后续有效目标掩盖', async () => {
    const { agent, adapter } = await harness()
    await send(agent, '建立原生投影')
    agent.session.append('agent/execution-target', {
      target: { ...external, connectionId: '../invalid' as typeof external.connectionId },
    })
    agent.session.append('agent/execution-target', { target: { kind: 'native' } })
    await send(agent, '拒绝继续')
    expect(adapter.requests).toHaveLength(1)
    const end = agent.session.events.findLast(event => event.type === 'turn/end')
    expect(end?.data.reason.kind).toBe('error')
  })

  it('停止会传递取消并等待外部执行方清理', async () => {
    const { ctx, agent } = await harness()
    const started = Promise.withResolvers<AbortSignal>()
    const release = Promise.withResolvers<undefined>()
    ctx.provide('acpExecution', { runPrompt: async ({ signal }) => {
      started.resolve(signal)
      await release.promise
      signal.throwIfAborted()
      return { kind: 'completed' }
    } })
    await selectAgentExecutionTarget(agent, external, prepare)
    agent.followup(message('等待'))
    const signal = await started.promise
    agent.cancel({ kind: 'user' })
    expect(signal.aborted).toBe(true)
    let idle = false
    void agent.whenIdle().then(() => { idle = true })
    await Promise.resolve()
    expect(idle).toBe(false)
    release.resolve(undefined)
    await agent.whenIdle()
    expect(agent.session.events.findLast(event => event.type === 'turn/end'))
      .toMatchObject({ data: { reason: { kind: 'aborted', reason: { kind: 'user' } } } })
  })
})
