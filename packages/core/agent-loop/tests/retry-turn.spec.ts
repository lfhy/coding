/**
 * 重跑失败轮次：Host 投递的复制消息以单节点 surface replacement 落位，因此模型看到的
 * 历史与失败那次完全一致，会话日志也不会多出第二条追加来源的用户消息。
 */

import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { createUserMessage } from 'coding-llm'
import type { ContentBlock, Message, MessageSource, StreamChunk } from 'coding-llm'
import SessionStore, { SessionId, isAppendSurfaceEvent, isReplacementSurfaceEvent } from 'coding-session'
import SystemPrompt from 'coding-system-prompt'
import ToolRuntime from 'coding-tools'
import AgentRegistry, { type Agent } from 'coding-agent'

import AgentLoop from 'coding-agent-loop'
import { readKernelArtifact, restoreKernelHistory } from '../src/kernel-history.ts'
import { MockAdapter, textResponse } from './mock-adapter.ts'

async function harness(adapter: MockAdapter) {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SystemPrompt, { persona: 'stable base' })
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] })
  ctx.llm.registerAdapter(['mock'], adapter)
  return ctx
}

function waitForIdle(ctx: Context, agent: Agent): Promise<void> {
  return new Promise((resolve) => {
    const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
      if (subject === agent && status === 'idle') {
        dispose()
        resolve()
      }
    })
  })
}

/** 一次以提供方错误结束的模型流。 */
function failureResponse(message: string): StreamChunk[] {
  return [{ type: 'finish', reason: { kind: 'error', failure: { message, code: 'SERVER_ERROR' } } }]
}

/** 某一轮开头那条追加来源的用户消息。 */
function openingPrompt(agent: Agent, turn: number): { seq: number; content: ContentBlock[]; source: MessageSource } {
  const start = agent.session.events.findLast(event => event.type === 'turn/start' && event.data.turn === turn)?.seq
  const event = agent.session.events.find(candidate => candidate.type === 'user/message'
    && isAppendSurfaceEvent(candidate)
    && (start === undefined || candidate.seq > start))
  if (event?.type !== 'user/message') throw new Error(`turn ${turn} has no appended prompt`)
  return { seq: event.seq, content: event.data.content, source: event.data.source }
}

/** 模型真正拿到的部分：id 与来源不进入提供方请求，重跑只换这两个。 */
function modelFace(messages: readonly Message[]) {
  return messages.map(message => ({ role: message.role, content: message.content }))
}

describe('retrying a failed turn', () => {
  it('replaces the node the model already saw instead of appending a second prompt', async () => {
    const adapter = new MockAdapter([failureResponse('upstream boom'), textResponse('retried answer'), textResponse('continued')])
    const ctx = await harness(adapter)
    const agent = ctx.agentLoop.create(SessionId('r1'), { provider: 'mock', model: 'mock' })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: '看看这张图' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, agent)

    const prompt = openingPrompt(agent, 1)
    expect(agent.session.surface.nodes).toEqual([prompt.seq])
    const failedMessages = agent.session.deriveMessages()

    // Host 重跑：内容与来源都相同的复制副本，顶替模型已见过的那条用户消息。
    agent.followup(createUserMessage({
      content: prompt.content,
      source: { ...prompt.source, retry: { turn: 1, replaceSeq: prompt.seq } },
    }))
    await waitForIdle(ctx, agent)

    // 顶替而不是追加：重跑这一轮的请求与失败那次看到的模型面完全相同。
    expect(adapter.requests).toHaveLength(2)
    expect(modelFace(adapter.requests[1]!.messages)).toEqual(modelFace(adapter.requests[0]!.messages))
    const retried = agent.session.events.filter(event => event.type === 'user/message').at(-1)
    expect(retried !== undefined && isReplacementSurfaceEvent(retried)).toBe(true)
    expect(retried?.type === 'user/message' ? retried.surfaceOp : undefined)
      .toEqual({ op: 'replace', start: prompt.seq, end: prompt.seq })

    // 对话记录仍只有一条人类输入，模型 surface 只多了这次运行的回复。
    expect(agent.session.events.filter(event => event.type === 'user/message' && isAppendSurfaceEvent(event)))
      .toHaveLength(1)
    const messages = agent.session.deriveMessages()
    expect(messages).toHaveLength(failedMessages.length + 1)
    expect(modelFace(messages.slice(0, failedMessages.length))).toEqual(modelFace(failedMessages))

    // 重开同一条历史后，重试标记仍归 Coding 所有，内核只按替换关系恢复一份输入。
    const original = agent.session.events
    const artifact = restoreKernelHistory(agent.session.header, original)
    expect(readKernelArtifact(artifact)).toEqual(artifact)
    const { agent: resumed } = await ctx.agentLoop.createAgent(ctx, {
      sessionId: SessionId('resumed-retry'),
      seed: original,
      agentOptions: { provider: 'mock', model: 'mock' },
    })
    expect(resumed.session.events[retried!.seq]?.data).toMatchObject({
      source: { kind: 'user', retry: { turn: 1, replaceSeq: prompt.seq } },
    })
    resumed.followup(createUserMessage({ content: [{ type: 'text', text: '继续' }], source: { kind: 'user' } }))
    await resumed.whenIdle()
    expect(resumed.session.events.at(-1)).toMatchObject({ type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } })
    expect(modelFace(adapter.requests[2]!.messages.slice(0, messages.length))).toEqual(modelFace(messages))

    await ctx.fiber.dispose()
  })

  it('keeps ordinary sources on the append path', async () => {
    const adapter = new MockAdapter([textResponse('one'), textResponse('two')])
    const ctx = await harness(adapter)
    const agent = ctx.agentLoop.create(SessionId('r2'), { provider: 'mock', model: 'mock' })

    agent.followup(createUserMessage({ content: [{ type: 'text', text: '第一条' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, agent)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: '第二条' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, agent)

    expect(agent.session.events.filter(event => event.type === 'user/message' && isAppendSurfaceEvent(event)))
      .toHaveLength(2)
    expect(agent.session.surface.nodes).toHaveLength(4)
    await ctx.fiber.dispose()
  })
})
