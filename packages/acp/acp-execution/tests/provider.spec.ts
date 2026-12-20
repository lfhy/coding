import type { SessionNotification } from '@agentclientprotocol/sdk'
import { Context } from '@deepseek-ai/cordis'
import type { AcpSession } from 'coding-acp-client'
import { AttachmentId } from 'coding-attachment'
import {
  ACP_MESSAGE_MAX_DELTAS,
  ACP_PROMPT_OUTPUT_MAX_BYTES,
} from 'coding-agent/src/acp-events.ts'
import { createAcpConnectionId } from 'coding-agent/src/execution-target.ts'
import type { Agent } from 'coding-agent'
import type { SessionPersistence } from 'coding-session-persistence'
import SessionStore, { SessionId } from 'coding-session'
import { createUserMessage, MessageId } from 'coding-llm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import AcpExecutionProvider, {
  type AcpExecutionConfig,
  type AcpExecutionConnection,
  type AcpExecutionTarget,
} from '../src/index.ts'

const target: AcpExecutionTarget = {
  kind: 'acp',
  connectionId: createAcpConnectionId('test-agent'),
  modelId: 'test-model',
}

interface FakeWorld {
  readonly ctx: Context
  readonly agent: Agent
  readonly provider: AcpExecutionProvider
  readonly connect: ReturnType<typeof vi.fn>
  readonly prompts: ReturnType<typeof vi.fn>
  readonly closes: ReturnType<typeof vi.fn>
  readonly order: string[]
}

function fakeAgent(ctx: Context, id: string, transient = false): Agent {
  const session = ctx.sessions.create(SessionId(id), transient ? { transient: true } : undefined)
  return {
    id: session.id,
    options: {},
    session,
    inbox: {} as Agent['inbox'],
    status: 'idle',
    ctx,
    cancel: () => {},
    whenIdle: () => Promise.resolve(),
    runMaintenance: async task => task(new AbortController().signal),
    send: () => {},
    followup: () => {},
    steer: () => {},
    inject: () => {},
  }
}

function textMessage(text: string) {
  return createUserMessage({
    source: { kind: 'user' },
    content: [{ type: 'text', text }],
  })
}

function imageMessage() {
  return createUserMessage({
    source: { kind: 'user' },
    content: [{
      type: 'image',
      attachment: {
        attachmentId: AttachmentId('sha256:test-image'),
        mediaType: 'image/png',
        bytes: 3,
        width: 1,
        height: 1,
      },
    }],
  })
}

function update(sessionId: string, text: string, messageId?: string): SessionNotification {
  return {
    sessionId,
    update: {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text },
      ...(messageId === undefined ? {} : { messageId: MessageId(messageId) }),
    },
  }
}

function fakeAcpSession(
  remoteSessionId: string,
  prompt: (blocks: readonly unknown[], signal?: AbortSignal) => Promise<{ stopReason: 'end_turn' | 'max_tokens' | 'cancelled' }>,
  close: () => Promise<void>,
): AcpSession {
  return {
    info: { sessionId: remoteSessionId } as AcpSession['info'],
    prompt,
    close,
  } as unknown as AcpSession
}

async function makeWorld(
  prompt: (world: {
    readonly notify: (value: SessionNotification) => void
    readonly promptNumber: number
    readonly blocks: readonly unknown[]
    readonly signal?: AbortSignal
  }) => Promise<{ stopReason: 'end_turn' | 'max_tokens' | 'cancelled' }>,
  options: {
    readonly persistence?: boolean
    readonly transient?: boolean
    readonly connectUpdate?: SessionNotification
  } = {},
): Promise<FakeWorld> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  const order: string[] = []
  if (options.persistence !== false) {
    ctx.on('session/flush', () => { order.push('flush') })
    ctx.provide('sessionPersistence', {
      readFrom: async (id: SessionId, fromSeq: number) => {
        order.push('read')
        const session = ctx.sessions.get(id)
        if (session === undefined) throw new Error('missing session')
        return { meta: session.header, events: session.events.slice(fromSeq) }
      },
    } as SessionPersistence)
  }

  let notify: ((value: SessionNotification) => void) | undefined
  let promptNumber = 0
  const prompts = vi.fn(async (blocks: readonly unknown[], signal?: AbortSignal) => {
    promptNumber += 1
    return prompt({
      notify: (value) => { notify?.(value) },
      promptNumber,
      blocks,
      ...(signal === undefined ? {} : { signal }),
    })
  })
  const closes = vi.fn(async () => {})
  const connect = vi.fn(async (input: {
    readonly onUpdate: (value: SessionNotification) => void
    readonly target: AcpExecutionTarget
  }): Promise<AcpExecutionConnection> => {
    if (options.connectUpdate !== undefined) input.onUpdate(options.connectUpdate)
    notify = input.onUpdate
    const session = fakeAcpSession(String(input.target.connectionId) === 'test-agent' ? 'remote-test' : 'remote-other', prompts, closes)
    return { session }
  })
  const config: AcpExecutionConfig = {
    connector: { connect },
    resolveImage: async () => ({ type: 'image', data: 'AQID', mimeType: 'image/png' }),
  }
  await ctx.plugin(AcpExecutionProvider, config)
  const provider = ctx.get('acpExecution') as AcpExecutionProvider
  const agent = fakeAgent(ctx, `agent-${Math.random().toString(16).slice(2)}`, options.transient === true)
  const wrappedPrompts = prompts
  // 模拟会话刻意捕获 connector 回调；Provider 的稳定转发器负责替换后续提示词 handler。
  void notify
  return { ctx, agent, provider, connect, prompts: wrappedPrompts, closes, order }
}

async function dispose(world: FakeWorld): Promise<void> {
  await world.ctx.fiber.dispose()
}

describe('AcpExecutionProvider', () => {
  const worlds: FakeWorld[] = []

  afterEach(async () => {
    await Promise.all(worlds.splice(0).map(dispose))
  })

  it('先持久化并回读提示词，再发送文本和内联图片，最后记录有序完成事实', async () => {
    const world = await makeWorld(async ({ notify, blocks }) => {
      world.order.push('prompt')
      expect(blocks).toEqual([
        { type: 'text', text: '先说' },
        { type: 'image', data: 'AQID', mimeType: 'image/png' },
      ])
      notify(update('remote-test', '第一段', 'https://bad'))
      notify(update('remote-test', '第二段'))
      notify(update('remote-test', '第三段'))
      return { stopReason: 'end_turn' }
    })
    worlds.push(world)

    await world.provider.runPrompt({
      agent: world.agent,
      target,
      messages: [textMessage('先说'), imageMessage()],
      messageEventSeqs: [],
      turn: 1,
      promptIndex: 1,
      signal: new AbortController().signal,
    })

    expect(world.order).toEqual(['flush', 'read', 'prompt'])
    expect(world.connect).toHaveBeenCalledTimes(1)
    expect(world.prompts).toHaveBeenCalledTimes(1)
    expect(world.agent.session.events.map(event => event.type)).toEqual([
      'acp/prompt',
      'acp/message-start',
      'acp/message-delta',
      'acp/message-end',
      'acp/message-start',
      'acp/message-delta',
      'acp/message-delta',
      'acp/message-end',
      'acp/prompt-completed',
    ])
    const messageStarts = world.agent.session.events.filter(event => event.type === 'acp/message-start')
    expect(messageStarts.map(event => event.data.messageId)).toEqual(['acp-local:1:1:0', 'acp-local:1:1:1'])
    expect(JSON.stringify(world.agent.session.events)).not.toContain('https://bad')
    expect(world.agent.session.events[0]?.data).toMatchObject({
      turn: 1,
      promptIndex: 1,
      connectionId: target.connectionId,
      modelId: target.modelId,
      remoteSessionId: 'remote-test',
      content: [
        { type: 'text', text: '先说' },
        { type: 'image', attachment: expect.objectContaining({ attachmentId: 'sha256:test-image' }) as unknown },
      ],
    })
  })

  it('忽略连接建立阶段的生命周期更新', async () => {
    const world = await makeWorld(async () => ({ stopReason: 'end_turn' }), {
      connectUpdate: {
        sessionId: 'remote-test',
        update: { sessionUpdate: 'config_option_update', configOptions: [] },
      },
    })
    worlds.push(world)

    await world.provider.runPrompt({
      agent: world.agent,
      target,
      messages: [textMessage('连接更新')],
      messageEventSeqs: [],
      turn: 1,
      promptIndex: 1,
      signal: new AbortController().signal,
    })
    expect(world.prompts).toHaveBeenCalledTimes(1)
  })

  it('只合并连续的无身份更新，远端身份变化后开启新的本地消息', async () => {
    const world = await makeWorld(async ({ notify }) => {
      notify(update('remote-test', '未知前'))
      notify(update('remote-test', '已知中间', 'remote-message'))
      notify(update('remote-test', '未知后'))
      return { stopReason: 'end_turn' }
    })
    worlds.push(world)

    await world.provider.runPrompt({
      agent: world.agent,
      target,
      messages: [textMessage('连续边界')],
      messageEventSeqs: [],
      turn: 1,
      promptIndex: 1,
      signal: new AbortController().signal,
    })

    const starts = world.agent.session.events.filter(event => event.type === 'acp/message-start')
    expect(starts.map(event => event.data.messageId)).toEqual([
      'acp-local:1:1:0',
      'acp-local:1:1:1',
      'acp-local:1:1:2',
    ])
    const deltas = world.agent.session.events
      .filter(event => event.type === 'acp/message-delta')
      .map(event => event.data.text)
    expect(deltas).toEqual(['未知前', '已知中间', '未知后'])
  })

  it('复用同一连接但替换当前输出 handler，按 Agent 和目标隔离连接', async () => {
    const world = await makeWorld(async ({ notify, promptNumber }) => {
      notify(update('remote-test', `第${promptNumber}轮`, `message-${promptNumber}`))
      return { stopReason: 'end_turn' }
    })
    worlds.push(world)
    const signal = new AbortController().signal

    for (const [turn, promptIndex] of [[1, 1], [2, 1]] as const) {
      await world.provider.runPrompt({
        agent: world.agent,
        target,
        messages: [textMessage(`问题${turn}`)],
        messageEventSeqs: [],
        turn,
        promptIndex,
        signal,
      })
    }
    const secondAgent = fakeAgent(world.ctx, 'second-agent')
    await world.provider.runPrompt({
      agent: secondAgent,
      target,
      messages: [textMessage('另一个 Agent')],
      messageEventSeqs: [],
      turn: 1,
      promptIndex: 1,
      signal,
    })

    expect(world.connect).toHaveBeenCalledTimes(2)
    const starts = world.agent.session.events.filter(event => event.type === 'acp/message-start')
    expect(starts.map(event => [event.data.turn, event.data.messageId])).toEqual([
      [1, 'acp-local:1:1:0'],
      [2, 'acp-local:2:1:0'],
    ])
    expect(world.agent.session.events.some(event => JSON.stringify(event).includes('第3轮'))).toBe(false)
  })

  it('升级只让对应渠道的进程在回复完成后退出，下一轮建立新连接', async () => {
    const started = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const world = await makeWorld(async ({ notify }) => {
      started.resolve(undefined)
      await release.promise
      notify(update('remote-test', '完整回复'))
      return { stopReason: 'end_turn' }
    })
    worlds.push(world)
    const run = (turn: number) => world.provider.runPrompt({
      agent: world.agent, target, messages: [textMessage('继续')], messageEventSeqs: [],
      turn, promptIndex: 1, signal: new AbortController().signal,
    })
    const result = run(1)
    await started.promise
    await world.provider.closeChannel(createAcpConnectionId('other-channel'), false)
    await world.provider.closeChannel(target.connectionId, true)
    expect(world.closes).not.toHaveBeenCalled()
    release.resolve(undefined)
    await expect(result).resolves.toEqual({ kind: 'completed' })
    expect(world.closes).toHaveBeenCalledOnce()
    await run(2)
    expect(world.connect).toHaveBeenCalledTimes(2)
    expect(world.agent.session.events.filter(event => event.type === 'acp/message-delta')
      .map(event => event.data.text)).toEqual(['完整回复', '完整回复'])
  })

  it('在提示词进行期间拒绝同一 Agent 和目标的并发提示词', async () => {
    const started = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const world = await makeWorld(async () => {
      started.resolve(undefined)
      await release.promise
      return { stopReason: 'end_turn' }
    })
    worlds.push(world)
    const input = {
      agent: world.agent,
      target,
      messages: [textMessage('并发检查')],
      messageEventSeqs: [],
      turn: 1,
      promptIndex: 1,
      signal: new AbortController().signal,
    } as const

    const first = world.provider.runPrompt(input)
    await started.promise
    await expect(world.provider.runPrompt(input)).rejects.toThrow('已有提示词进行中')
    release.resolve(undefined)
    await first
  })

  it('远端失败时不写成功完成，排空已收到文本为 interrupted 并关闭连接', async () => {
    const world = await makeWorld(async ({ notify }) => {
      notify(update('remote-test', '已收到', 'remote-message'))
      throw new Error('private transport detail')
    })
    worlds.push(world)

    await expect(world.provider.runPrompt({
      agent: world.agent,
      target,
      messages: [textMessage('失败')],
      messageEventSeqs: [],
      turn: 1,
      promptIndex: 1,
      signal: new AbortController().signal,
    })).rejects.toThrow('ACP 外部请求失败')

    expect(world.agent.session.events.some(event => event.type === 'acp/prompt-completed')).toBe(false)
    expect(world.agent.session.events.find(event => event.type === 'acp/message-end')?.data.reason).toBe('interrupted')
    expect(world.closes).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(world.agent.session.events)).not.toContain('private transport detail')
  })

  it('缺少真实持久化后端或使用 transient 会话时 fail closed', async () => {
    const noPersistence = await makeWorld(async () => ({ stopReason: 'end_turn' }), { persistence: false })
    worlds.push(noPersistence)
    await expect(noPersistence.provider.runPrompt({
      agent: noPersistence.agent,
      target,
      messages: [textMessage('不应发送')],
      messageEventSeqs: [],
      turn: 1,
      promptIndex: 1,
      signal: new AbortController().signal,
    })).rejects.toThrow('真实持久化')
    expect(noPersistence.prompts).not.toHaveBeenCalled()
    expect(noPersistence.connect).not.toHaveBeenCalled()

    const transient = await makeWorld(async () => ({ stopReason: 'end_turn' }), { transient: true })
    worlds.push(transient)
    await expect(transient.provider.runPrompt({
      agent: transient.agent,
      target,
      messages: [textMessage('临时会话')],
      messageEventSeqs: [],
      turn: 1,
      promptIndex: 1,
      signal: new AbortController().signal,
    })).rejects.toThrow('临时会话')
    expect(transient.prompts).not.toHaveBeenCalled()
    expect(transient.connect).not.toHaveBeenCalled()
  })

  it('拒绝未知内容块和非文本远端更新，不静默丢弃', async () => {
    const world = await makeWorld(async ({ notify }) => {
      notify({
        sessionId: 'remote-test',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'image', data: 'AQID', mimeType: 'image/png' },
        },
      })
      return { stopReason: 'end_turn' }
    })
    worlds.push(world)

    await expect(world.provider.runPrompt({
      agent: world.agent,
      target,
      messages: [textMessage('非文本')],
      messageEventSeqs: [],
      turn: 1,
      promptIndex: 1,
      signal: new AbortController().signal,
    })).rejects.toThrow('ACP 外部请求失败')
    expect(world.agent.session.events.some(event => event.type === 'acp/prompt-completed')).toBe(false)

    const unknown = {
      ...textMessage('未知块'),
      content: [{ type: 'future-block', value: 'must reject' }],
    } as never
    await expect(world.provider.runPrompt({
      agent: world.agent,
      target,
      messages: [unknown],
      messageEventSeqs: [],
      turn: 2,
      promptIndex: 1,
      signal: new AbortController().signal,
    })).rejects.toThrow('内容无效')
  })

  it('在 connector.connect 前拒绝未知内容块', async () => {
    const world = await makeWorld(async () => ({ stopReason: 'end_turn' }))
    worlds.push(world)
    const unknown = {
      ...textMessage('未知块'),
      content: [{ type: 'future-block', value: 'must reject' }],
    } as never

    await expect(world.provider.runPrompt({
      agent: world.agent,
      target,
      messages: [unknown],
      messageEventSeqs: [],
      turn: 1,
      promptIndex: 1,
      signal: new AbortController().signal,
    })).rejects.toThrow('内容无效')
    expect(world.connect).not.toHaveBeenCalled()
  })

  it('输出事件追加失败时不写 prompt-completed，并关闭连接', async () => {
    const world = await makeWorld(async ({ notify }) => {
      notify(update('remote-test', '不能落盘', 'message'))
      return { stopReason: 'end_turn' }
    })
    worlds.push(world)
    const originalAppend = world.agent.session.append.bind(world.agent.session)
    vi.spyOn(world.agent.session, 'append').mockImplementation(((type: string, data: unknown, ...opts: unknown[]) => {
      if (type === 'acp/message-delta') throw new Error('synthetic append failure')
      return originalAppend(type as never, data as never, ...opts as never)
    }))

    await expect(world.provider.runPrompt({
      agent: world.agent,
      target,
      messages: [textMessage('输出失败')],
      messageEventSeqs: [],
      turn: 1,
      promptIndex: 1,
      signal: new AbortController().signal,
    })).rejects.toThrow('输出事件无法记录')
    expect(world.agent.session.events.some(event => event.type === 'acp/prompt-completed')).toBe(false)
    expect(world.closes).toHaveBeenCalledTimes(1)
  })

  it('在入队阶段限制空增量数量和单个大增量字节数', async () => {
    const manyEmpty = await makeWorld(async ({ notify }) => {
      for (let index = 0; index <= ACP_MESSAGE_MAX_DELTAS; index++) {
        notify(update('remote-test', '', 'same-message'))
      }
      return { stopReason: 'end_turn' }
    })
    worlds.push(manyEmpty)
    await expect(manyEmpty.provider.runPrompt({
      agent: manyEmpty.agent,
      target,
      messages: [textMessage('空增量上限')],
      messageEventSeqs: [],
      turn: 1,
      promptIndex: 1,
      signal: new AbortController().signal,
    })).rejects.toThrow('ACP 外部请求失败')
    expect(manyEmpty.agent.session.events.some(event => event.type === 'acp/prompt-completed')).toBe(false)

    const oversized = await makeWorld(async ({ notify }) => {
      notify(update('remote-test', 'x'.repeat(ACP_PROMPT_OUTPUT_MAX_BYTES + 1), 'large'))
      return { stopReason: 'end_turn' }
    })
    worlds.push(oversized)
    await expect(oversized.provider.runPrompt({
      agent: oversized.agent,
      target,
      messages: [textMessage('大增量上限')],
      messageEventSeqs: [],
      turn: 1,
      promptIndex: 1,
      signal: new AbortController().signal,
    })).rejects.toThrow('ACP 外部请求失败')
    expect(oversized.agent.session.events.some(event => event.type === 'acp/prompt-completed')).toBe(false)
  })

  it('Agent 销毁时关闭其复用连接', async () => {
    const world = await makeWorld(async () => ({ stopReason: 'end_turn' }))
    worlds.push(world)
    await world.provider.runPrompt({
      agent: world.agent,
      target,
      messages: [textMessage('释放连接')],
      messageEventSeqs: [],
      turn: 1,
      promptIndex: 1,
      signal: new AbortController().signal,
    })

    world.ctx.emit('agent/disposed', { agent: world.agent })
    await vi.waitFor(() => { expect(world.closes).toHaveBeenCalledTimes(1) })
  })

  it('卸载 Provider 所属 fiber 时移除 ACP 服务', async () => {
    const world = await makeWorld(async () => ({ stopReason: 'end_turn' }))
    expect(world.ctx.get('acpExecution')).toBeDefined()
    await world.ctx.fiber.dispose()
    expect(world.ctx.get('acpExecution')).toBeUndefined()
  })
})
