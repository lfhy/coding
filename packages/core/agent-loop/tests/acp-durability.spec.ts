import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { createAcpConnectionId, selectAgentExecutionTarget } from 'coding-agent'
import AgentLoop from 'coding-agent-loop'
import LlmRuntime, { MessageId, createUserMessage } from 'coding-llm'
import SessionStore, { SessionId } from 'coding-session'
import type { SessionEvent } from 'coding-session'
import SystemPrompt from 'coding-system-prompt'
import ToolRuntime from 'coding-tools'
import { lstat, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import JsonlSessionPersistence from '../../../session/session-persistence-jsonl/src/index.ts'
import { foldAcpEvents } from '../../agent/src/acp-events.ts'
import type { AcpPromptInput } from '../../agent/src/acp-execution.ts'

const target = { kind: 'acp', connectionId: createAcpConnectionId('test-channel'), modelId: 'vendor/model' } as const

/** 测试文件和临时工作区必须属于同一实际工作区。 */
async function createWorkspaceTemp(): Promise<string> {
  const workspace = await realpath(process.cwd())
  const parent = await realpath(join(workspace, 'node_modules'))
  const path = relative(workspace, parent)
  if (path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path)) {
    throw new Error('测试临时目录必须位于工作区内')
  }
  return mkdtemp(join(parent, '.acp-durability-'))
}

/** 只移除本测试创建的真实目录，不跟随被替换的符号链接。 */
async function removeWorkspaceTemp(root: string): Promise<void> {
  const info = await lstat(root)
  if (!info.isDirectory() || info.isSymbolicLink() || await realpath(root) !== root
    || !root.startsWith(join(dirname(root), '.acp-durability-'))) {
    throw new Error('拒绝清理不属于本测试的临时目录')
  }
  await rm(root, { recursive: true })
}

/** 通过真实服务组合创建主会话驱动，不注册本地模型适配器。 */
async function mount(ctx: Context, root: string): Promise<void> {
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(JsonlSessionPersistence, { root, compression: 'none' })
  await ctx.plugin(SystemPrompt, { persona: '不发送本地模型提示词' })
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] })
}

/** 即便断言或挂载失败，也先停稳两个 Context，再清理专属目录。 */
async function cleanup(writer: Context, reader: Context, root: string): Promise<void> {
  try {
    await reader.fiber.dispose()
  } finally {
    try {
      await writer.fiber.dispose()
    } finally {
      await removeWorkspaceTemp(root)
    }
  }
}

describe('ACP 主会话耐久性检查点', () => {
  it('从真实 JSONL 核验输入及完成事件，关闭后冷加载回放', async () => {
    const root = await createWorkspaceTemp()
    const writer = new Context()
    const reader = new Context()
    try {
      await mount(writer, root)
      const id = SessionId('acp-durable-success')
      const agent = writer.agentLoop.create(id)
      const persistence = writer.sessionPersistence
      const physicalRead = persistence.readFrom.bind(persistence)
      const reads: { seq: number; event: SessionEvent | undefined }[] = []
      const readSpy = vi.spyOn(persistence, 'readFrom').mockImplementation(async (sessionId, seq, signal) => {
        const result = await physicalRead(sessionId, seq, signal)
        reads.push({ seq, event: result.events[0] })
        return result
      })
      const sent: SessionEvent<'acp/prompt'>[] = []
      const completed: SessionEvent<'acp/prompt-completed'>[] = []
      const simulateRemote = vi.fn()
      const runPrompt = vi.fn(async (input: AcpPromptInput) => {
        input.signal.throwIfAborted()
        const prompt = input.agent.session.append('acp/prompt', {
          turn: input.turn, promptIndex: input.promptIndex,
          connectionId: input.target.connectionId, modelId: input.target.modelId,
          remoteSessionId: 'mock-remote-session',
          content: input.messages.flatMap(message => message.content.filter(block => block.type === 'text' || block.type === 'image')),
        })
        sent.push(prompt)
        expect(await writer.sessions.flush(input.agent.session)).toBe(true)
        expect((await physicalRead(id, prompt.seq)).events[0]).toEqual(prompt)
        input.signal.throwIfAborted()
        simulateRemote()
        const identity = { turn: input.turn, promptIndex: input.promptIndex, messageId: MessageId('mock-response') }
        input.agent.session.append('acp/message-start', identity)
        input.agent.session.append('acp/message-delta', { ...identity, index: 0, text: '外部答复' })
        input.agent.session.append('acp/message-end', { ...identity, deltaCount: 1, reason: 'completed' })
        completed.push(input.agent.session.append('acp/prompt-completed', {
          turn: input.turn, promptIndex: input.promptIndex, outcome: 'completed',
        }))
        return { kind: 'completed' as const }
      })
      writer.provide('acpExecution', { runPrompt })
      await selectAgentExecutionTarget(agent, target, async () => {})
      const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '检查持久化' }] })
      agent.followup(message)
      await agent.whenIdle()

      expect(runPrompt).toHaveBeenCalledOnce()
      expect(simulateRemote).toHaveBeenCalledOnce()
      expect(sent).toHaveLength(1)
      expect(completed).toHaveLength(1)
      const events = agent.session.events
      const input = events.find(event => event.type === 'user/message' && event.data.id === message.id)
      const final = events.findLast(event => event.type === 'turn/end')
      expect(input?.type).toBe('user/message')
      expect(final?.data.reason.kind).toBe('completed')
      expect(reads).toEqual([
        { seq: input?.seq, event: input },
        { seq: completed[0]?.seq, event: completed[0] },
      ])
      expect(events.some(event => [
        'assistant/chunk', 'assistant/message', 'tool/call', 'tool/result', 'step/start', 'step/end', 'request/header',
      ].includes(event.type))).toBe(false)
      expect(await writer.sessions.flush(agent.session)).toBe(true)
      expect((await physicalRead(id, 0)).events).toEqual(events)
      readSpy.mockRestore()

      await writer.fiber.dispose()
      await mount(reader, root)
      expect(reader.sessions.get(id)).toBeUndefined()
      const loaded = await reader.sessionPersistence.load(id)
      expect(loaded.meta.version).toBe(0)
      expect(loaded.events).toEqual(events)
      expect(foldAcpEvents(loaded.events)).toEqual([{
        seq: sent[0]?.seq,
        prompt: sent[0]?.data,
        completion: { seq: completed[0]?.seq, outcome: 'completed' },
        messages: [{
          turn: 1, promptIndex: 1, messageId: MessageId('mock-response'),
          startSeq: sent[0]!.seq + 1, endSeq: completed[0]!.seq - 1,
          text: '外部答复', status: 'completed',
        }],
      }])
    } finally {
      await cleanup(writer, reader, root)
    }
  })

  it('真实 JSONL 写入失败时不调用外部执行方或报告成功', async () => {
    const root = await createWorkspaceTemp()
    const writer = new Context()
    const reader = new Context()
    try {
      await mount(writer, root)
      const agent = writer.agentLoop.create(SessionId('acp-durable-failure'))
      // 先完成新会话登记，再让后续真实写入失败，便于清除故障后排空缓冲。
      expect(await writer.sessions.flush(agent.session)).toBe(true)
      const location = writer.sessionPersistence.locate(agent.session.header)
      if (!location) throw new Error('JSONL 持久化未提供日志位置')
      const relativePath = relative(root, location.path)
      if (relativePath === '..' || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
        throw new Error('日志位置超出测试目录')
      }
      await mkdir(location.path, { recursive: true })
      try {
        const runPrompt = vi.fn(async () => ({ kind: 'completed' as const }))
        writer.provide('acpExecution', { runPrompt })
        await selectAgentExecutionTarget(agent, target, async () => {})
        agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '写入必须失败' }] }))
        await agent.whenIdle()
        expect(runPrompt).not.toHaveBeenCalled()
        expect(agent.session.events.findLast(event => event.type === 'turn/end')?.data.reason.kind).toBe('error')
        expect(agent.session.events.some(event => event.type === 'acp/prompt-completed')).toBe(false)
      } finally {
        const info = await lstat(location.path)
        if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('拒绝清理异常的测试阻塞目录')
        await rm(location.path, { recursive: true })
        await writer.sessions.flush(agent.session)
      }
    } finally {
      await cleanup(writer, reader, root)
    }
  })
})
