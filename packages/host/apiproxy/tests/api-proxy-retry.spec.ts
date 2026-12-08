/**
 * sessions.retryTurn：重跑最后结束的失败轮次——投递一条内容与来源都相同的替换副本，
 * 由 Agent 循环以单节点 surface replacement 落库，因此不新增用户消息。
 */

import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from 'coding-agent'
import AgentLoop from 'coding-agent-loop'
import type { Agent, AgentStatus } from 'coding-agent'
import LlmRuntime, { LlmAdapter, createUserMessage } from 'coding-llm'
import type { GenerateOptions, LlmResolvedModelInfo, StreamChunk, UserMessage } from 'coding-llm'
import SessionStore from 'coding-session'
import type { SessionId } from 'coding-session'
import SystemPrompt from 'coding-system-prompt'
import ToolRuntime from 'coding-tools'
import UserQuestionService from 'coding-user-questions'
import { RpcId } from 'coding-host-apiproxy/api/rpc'
import type { RpcRequest } from 'coding-host-apiproxy/api/rpc'
import { createApiProxy } from '../src/api-proxy.ts'

let nextRpc = 1
function request<P>(payload: P): RpcRequest<P> {
  return { rpcId: RpcId(`retry-${String(nextRpc++)}`), payload }
}

class QuietAdapter extends LlmAdapter {
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model })
  }

  // 重跑只走到受理边界，测试不进入提供方流。
  override async *stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    /* no chunks */
  }
}

type Tail = { kind: 'error' } | { kind: 'completed' }

interface Harness {
  ctx: Context
  sessionId: SessionId
  surfaceSeq: number
  followup: ReturnType<typeof vi.fn<(message: UserMessage) => void>>
}

async function harness(options: {
  tail?: Tail
  status?: AgentStatus
  pending?: boolean
  promptSource?: UserMessage['source']
  omitPrompt?: boolean
} = {}): Promise<Harness> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(SystemPrompt, { persona: '' })
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(UserQuestionService)
  await ctx.plugin(AgentRegistry)
  ctx.llm.registerAdapter(['mock'], new QuietAdapter())
  const session = ctx.sessions.create()
  session.append('turn/start', { turn: 1 })
  let surfaceSeq = 0
  if (options.omitPrompt !== true) {
    const message = createUserMessage({
      content: [{ type: 'text', text: '这一轮失败了' }],
      source: options.promptSource ?? { kind: 'user' },
    })
    surfaceSeq = session.append('user/message', message, { surfaceOp: 'append' }).seq
  }
  const tail = options.tail ?? { kind: 'error' }
  session.append('turn/end', {
    turn: 1,
    reason: tail.kind === 'error'
      ? { kind: 'error', error: { message: 'upstream boom', code: 'SERVER_ERROR' } }
      : { kind: 'completed' },
  })
  const followup = vi.fn<(message: UserMessage) => void>()
  const agent = {
    id: session.id,
    session,
    status: options.status ?? 'idle',
    ctx,
    inbox: { hasPending: options.pending ?? false, nextTurn: [], nextStep: [] },
    followup,
  } as unknown as Agent
  ctx.agents.register(agent)
  return { ctx, sessionId: session.id, surfaceSeq, followup }
}

const api = (ctx: Context) => createApiProxy(ctx, {
  defaultModelSelection: () => ({ provider: 'mock', model: 'mock' }),
  cwd: '/tmp',
})

describe('sessions.retryTurn', () => {
  it('投递内容与来源都相同的替换副本，指向被顶替的 surface 节点', async () => {
    const { ctx, sessionId, surfaceSeq, followup } = await harness()

    const response = await api(ctx).sessions.retryTurn(request({ sessionId, turn: 1 }))

    expect(response.result).toEqual({ ok: true, value: { accepted: true } })
    expect(followup).toHaveBeenCalledTimes(1)
    const message = followup.mock.calls[0]![0]
    expect(message.content).toEqual([{ type: 'text', text: '这一轮失败了' }])
    expect(message.source).toMatchObject({ kind: 'user', retry: { turn: 1, replaceSeq: surfaceSeq } })
    await ctx.fiber.dispose()
  })

  it('拒绝不是最后结束的失败轮次', async () => {
    const { ctx, sessionId } = await harness({ tail: { kind: 'completed' } })

    const response = await api(ctx).sessions.retryTurn(request({ sessionId, turn: 1 }))

    expect(response.result).toMatchObject({
      ok: false,
      error: { code: 'retry-unavailable', details: { sessionId, turn: 1 } },
    })
    await ctx.fiber.dispose()
  })

  it('拒绝客户端看错的轮次编号', async () => {
    const { ctx, sessionId, followup } = await harness()

    const response = await api(ctx).sessions.retryTurn(request({ sessionId, turn: 2 }))

    expect(response.result).toMatchObject({ ok: false, error: { code: 'retry-unavailable' } })
    expect(followup).not.toHaveBeenCalled()
    await ctx.fiber.dispose()
  })

  it('Agent 忙碌或仍有排队输入时拒绝', async () => {
    const running = await harness({ status: 'running' })
    expect((await api(running.ctx).sessions.retryTurn(request({ sessionId: running.sessionId, turn: 1 }))).result)
      .toMatchObject({ ok: false, error: { code: 'agent-busy', details: { reason: 'retry-not-idle' } } })
    await running.ctx.fiber.dispose()

    const queued = await harness({ pending: true })
    expect((await api(queued.ctx).sessions.retryTurn(request({ sessionId: queued.sessionId, turn: 1 }))).result)
      .toMatchObject({ ok: false, error: { code: 'agent-busy' } })
    expect(queued.followup).not.toHaveBeenCalled()
    await queued.ctx.fiber.dispose()
  })

  it('模型可见历史里没有人类输入时拒绝', async () => {
    const injected = await harness({ promptSource: { kind: 'plugin', plugin: 'test-context' } })
    expect((await api(injected.ctx).sessions.retryTurn(request({ sessionId: injected.sessionId, turn: 1 }))).result)
      .toMatchObject({ ok: false, error: { code: 'retry-unavailable' } })
    expect(injected.followup).not.toHaveBeenCalled()
    await injected.ctx.fiber.dispose()

    const empty = await harness({ omitPrompt: true })
    expect((await api(empty.ctx).sessions.retryTurn(request({ sessionId: empty.sessionId, turn: 1 }))).result)
      .toMatchObject({ ok: false, error: { code: 'retry-unavailable' } })
    await empty.ctx.fiber.dispose()
  })
})

describe('sessions.retryTurn over a real agent loop', () => {
  async function loopHarness(script: StreamChunk[][]) {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(SystemPrompt, { persona: '' })
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(UserQuestionService)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(AgentLoop, { agents: [] })
    const requests: GenerateOptions[] = []
    ctx.llm.registerAdapter(['mock'], new class extends LlmAdapter {
      override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
        return Promise.resolve({ provider, id: model, name: model })
      }

      override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
        requests.push(options)
        const chunks = script.shift()
        if (chunks === undefined) throw new Error('retry spec: script exhausted')
        for (const chunk of chunks) yield chunk
      }
    }())
    const agent = ctx.agentLoop.create('retry-session' as SessionId, { provider: 'mock', model: 'mock' })
    const idle = (): Promise<void> => new Promise((resolve) => {
      const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
        if (subject !== agent || status !== 'idle') return
        dispose()
        resolve()
      })
    })
    return { ctx, agent, requests, idle }
  }

  it('同一个请求：重跑这一轮拿到与失败那次相同的模型面，且只留一条用户消息', async () => {
    const { ctx, agent, requests, idle } = await loopHarness([
      [{ type: 'finish', reason: { kind: 'error', failure: { message: 'upstream boom', code: 'SERVER_ERROR' } } }],
      [
        { type: 'block-start', index: 0, blockType: 'text' },
        { type: 'block-end', index: 0, block: { type: 'text', text: '重跑后的回答' } },
        { type: 'finish', reason: { kind: 'stop' } },
      ],
    ])
    const sessionId = agent.session.id
    // 一个上下文只装配一次网关：它的 provider 注册是 effect，重复创建会冲突。
    const gateway = api(ctx)
    expect((await gateway.sessions.prompt(request({
      sessionId, mode: 'queue', content: [{ type: 'text', text: '看看这张图' }],
    }))).result).toMatchObject({ ok: true })
    await idle()

    const failed = requests[0]!
    expect((await gateway.sessions.retryTurn(request({ sessionId, turn: 1 }))).result)
      .toEqual({ ok: true, value: { accepted: true } })
    await idle()

    const modelFace = (messages: GenerateOptions['messages']) =>
      messages.map(message => ({ role: message.role, content: message.content }))
    expect(requests).toHaveLength(2)
    expect(modelFace(requests[1]!.messages)).toEqual(modelFace(failed.messages))
    expect(agent.session.events.filter(event => event.type === 'user/message'
      && event.surfaceOp === 'append')).toHaveLength(1)
    expect(agent.session.events.at(-1)).toMatchObject({
      type: 'turn/end',
      data: { turn: 2, reason: { kind: 'completed' } },
    })
    await ctx.fiber.dispose()
  })
})
