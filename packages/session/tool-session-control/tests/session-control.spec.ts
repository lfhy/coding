// 跨会话协调工具：列表过滤、详情分页与投递来源都经 ctx.apiProxy，因此这里用
// 一个记录调用的假网关覆盖三者的边界行为。
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from 'coding-agent'
import type { RpcRequest, RpcResponse } from 'coding-host-apiproxy'
import { CallId } from 'coding-llm'
import { SessionId } from 'coding-session'
import SystemPrompt from 'coding-system-prompt'
import ToolRuntime, { type ToolExecutionResult } from 'coding-tools'
import * as ToolSessionControl from 'coding-tool-session-control'

const activeContexts: Context[] = []

afterEach(async () => {
  for (const ctx of activeContexts.splice(0)) await ctx.fiber.dispose()
})

interface FakeSessionRow {
  sessionId: string
  updatedAt: number
  running: boolean
  blank: boolean
  origin?: 'subagent'
  cwd?: string
  projections?: { asOfSeq: number; values: Record<string, unknown> }
}

interface FakeGateway {
  rows: FakeSessionRow[]
  archived: string[]
  workspaces: { path: string; title: string }[]
  history: { events: unknown[]; hasMore: boolean }
  promptReply: { ok: true } | { ok: false; message: string }
  listCalls: number
  historyRequests: unknown[]
  promptRequests: unknown[]
}

function agent(id: string): Agent {
  return { id: SessionId(id), session: { id: SessionId(id) } } as unknown as Agent
}

async function mount(): Promise<{
  ctx: Context
  fake: FakeGateway
  call: (name: string, args: unknown, caller?: string) => Promise<ToolExecutionResult>
}> {
  const ctx = new Context()
  activeContexts.push(ctx)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  const fake: FakeGateway = {
    rows: [],
    archived: [],
    workspaces: [],
    history: { events: [], hasMore: false },
    promptReply: { ok: true },
    listCalls: 0,
    historyRequests: [],
    promptRequests: [],
  }
  ctx.provide('apiProxy', {
    sessions: {
      list: (request: RpcRequest<Record<string, never>>): Promise<RpcResponse<{ items: FakeSessionRow[] }>> => {
        fake.listCalls += 1
        return Promise.resolve({
          rpcId: request.rpcId,
          result: { ok: true, value: { items: fake.rows } },
        } as unknown as RpcResponse<{ items: FakeSessionRow[] }>)
      },
      history: (request: RpcRequest<unknown>): Promise<RpcResponse<unknown>> => {
        fake.historyRequests.push(request.payload)
        return Promise.resolve({
          rpcId: request.rpcId,
          result: { ok: true, value: fake.history },
        } as unknown as RpcResponse<unknown>)
      },
      prompt: (request: RpcRequest<unknown>): Promise<RpcResponse<unknown>> => {
        fake.promptRequests.push(request.payload)
        return Promise.resolve({
          rpcId: request.rpcId,
          result: fake.promptReply.ok
            ? { ok: true, value: { accepted: true } }
            : { ok: false, error: { code: 'agent-busy', message: fake.promptReply.message, details: {} } },
        } as unknown as RpcResponse<unknown>)
      },
    },
  } as never)
  ctx.provide('workspaceRegistry', {
    list: () => fake.workspaces.map(workspace => ({ ...workspace, id: workspace.path, sessionIds: [] })),
    get archivedSessionIds() { return fake.archived as never },
  } as never)
  await ctx.plugin(ToolSessionControl, {})
  let calls = 0
  return {
    ctx,
    fake,
    call: (toolName, args, caller = 'caller') => ctx.tools.execute({
      name: toolName,
      arguments: args,
      callId: CallId(`call-${++calls}`),
      signal: new AbortController().signal,
      agent: agent(caller),
    }),
  }
}

function text(result: ToolExecutionResult): string {
  return result.content.map(block => block.type === 'text' ? block.text : '').join('\n')
}

describe('coding_session_list', () => {
  it('marks the caller, drops subagent/blank/archived rows, and sorts by recency', async () => {
    const { ctx, fake, call } = await mount()
    fake.workspaces = [{ path: '/work/alpha', title: '演示项目' }]
    fake.archived = ['archived-1']
    fake.rows = [
      { sessionId: 'caller', updatedAt: 10, running: true, blank: false, cwd: '/work/alpha', projections: { asOfSeq: 1, values: { title: '当前会话' } } },
      { sessionId: 'older', updatedAt: 5, running: false, blank: false, cwd: '/work/alpha', projections: { asOfSeq: 1, values: { title: '旧会话' } } },
      { sessionId: 'newer', updatedAt: 20, running: false, blank: false, cwd: '/other/beta' },
      { sessionId: 'child', updatedAt: 30, running: true, blank: false, origin: 'subagent' },
      { sessionId: 'blank', updatedAt: 40, running: false, blank: true },
      { sessionId: 'archived-1', updatedAt: 50, running: false, blank: false, cwd: '/work/alpha' },
    ]
    const listed = await call('coding_session_list', {})
    expect(listed.isError).toBe(false)
    const rows = text(listed).split('\n').filter(line => line.includes(' · '))
    expect(rows.map(row => row.split(' · ')[0])).toEqual(['newer', 'caller', 'older'])
    expect(rows[1]).toContain('[this session]')
    expect(rows[1]).toContain('演示项目')
    expect(rows[0]).toContain('beta')
    expect(text(listed)).toContain('coding_session_detail')
    expect(ctx.tools.schemas().map(schema => schema.name)).toEqual([
      'coding_session_list',
      'coding_session_detail',
      'coding_session_send',
    ])
  })

  it('filters by query and workspace and applies the row limit', async () => {
    const { fake, call } = await mount()
    fake.workspaces = [{ path: '/work/alpha', title: 'Alpha 项目' }]
    fake.rows = [
      { sessionId: 'a', updatedAt: 3, running: false, blank: false, cwd: '/work/alpha', projections: { asOfSeq: 1, values: { title: '重构登录' } } },
      { sessionId: 'b', updatedAt: 2, running: false, blank: false, cwd: '/work/beta', projections: { asOfSeq: 1, values: { title: '部署脚本' } } },
      { sessionId: 'c', updatedAt: 1, running: false, blank: false, cwd: '/work/alpha', projections: { asOfSeq: 1, values: { title: '别的工作' } } },
    ]
    const byWorkspace = await call('coding_session_list', { workspace: 'alpha' })
    expect(text(byWorkspace)).toContain('重构登录')
    expect(text(byWorkspace)).not.toContain('部署脚本')
    const byQuery = await call('coding_session_list', { query: '部署' })
    expect(text(byQuery)).toContain('部署脚本')
    expect(text(byQuery)).not.toContain('重构登录')
    const limited = await call('coding_session_list', { limit: 1 })
    expect(text(limited).split('\n').filter(line => line.includes(' · '))).toHaveLength(1)
    expect(text(limited)).toContain('more match')
    const empty = await call('coding_session_list', { query: '没有这个' })
    expect(text(empty)).toBe('no session matches this filter')
  })
})

describe('coding_session_detail', () => {
  it('renders conversation rows and pages towards the start', async () => {
    const { fake, call } = await mount()
    const entry = (event: Record<string, unknown>) => ({ event })
    fake.history = {
      hasMore: true,
      events: [
        entry({
          type: 'user/message',
          seq: 4,
          time: 1,
          data: {
            content: [{ type: 'text', text: '请修好登录' }],
            source: { kind: 'session-relay', form: 'relay', senderSessionId: 'sender-1' },
          },
        }),
        entry({
          type: 'assistant/message',
          seq: 6,
          time: 1,
          data: { message: { content: [{ type: 'text', text: '已完成' }] } },
        }),
        entry({ type: 'tool/call', seq: 7, time: 1, data: { name: 'bash', arguments: '{"command":"ls"}' } }),
        entry({ type: 'turn/start', seq: 3, time: 1, data: { turn: 1 } }),
      ],
    }
    const detail = await call('coding_session_detail', { session_id: 'target', max_events: 10 })
    expect(detail.isError).toBe(false)
    expect(text(detail)).toContain('[4] session sender-1: 请修好登录')
    expect(text(detail)).toContain('[6] assistant: 已完成')
    expect(text(detail)).toContain('[7] tool call bash')
    expect(text(detail)).not.toContain('turn/start')
    expect(text(detail)).toContain('next_before_seq: 4')
    expect(fake.historyRequests[0]).toMatchObject({ sessionId: 'target', maxMessages: 10 })
  })

  it('reports an exhausted page and forwards the before_seq cursor', async () => {
    const { fake, call } = await mount()
    fake.history = { hasMore: false, events: [] }
    const empty = await call('coding_session_detail', { session_id: 'target', before_seq: 12 })
    expect(text(empty)).toBe('no events in this range')
    expect(fake.historyRequests[0]).toMatchObject({ sessionId: 'target', beforeSeq: 12 })
    fake.history = {
      hasMore: false,
      events: [{
        event: {
          type: 'user/message',
          seq: 0,
          time: 1,
          data: { content: [{ type: 'text', text: '最早一条' }], source: { kind: 'user' } },
        },
      }],
    }
    const first = await call('coding_session_detail', { session_id: 'target' })
    expect(text(first)).toContain('[0] human: 最早一条')
    expect(text(first)).toContain('next_before_seq: (none')
  })
})

describe('missing gateway', () => {
  it('registers everywhere and reports the absent host gateway at call time', async () => {
    const ctx = new Context()
    activeContexts.push(ctx)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(ToolSessionControl, {})
    expect(ctx.tools.schemas().map(schema => schema.name)).toContain('coding_session_list')
    const listed = await ctx.tools.execute({
      name: 'coding_session_list',
      arguments: {},
      callId: CallId('call-nogateway'),
      signal: new AbortController().signal,
      agent: agent('caller'),
    })
    expect(listed.isError).toBe(true)
    expect(text(listed)).toContain('mounts no host gateway')
  })
})

describe('coding_session_send', () => {
  it('delivers with the calling session as relay source in next-step mode by default', async () => {
    const { fake, call } = await mount()
    const sent = await call('coding_session_send', { session_id: 'target', message: '  看一下失败用例  ' })
    expect(sent.isError).toBe(false)
    expect(fake.promptRequests[0]).toMatchObject({
      sessionId: 'target',
      mode: 'steer',
      content: [{ type: 'text', text: '看一下失败用例' }],
      relayFrom: 'caller',
    })
    expect(text(sent)).toBe('message accepted for next-step delivery to session target')
    await call('coding_session_send', { session_id: 'target', message: '晚点处理', mode: 'next-turn' })
    expect(fake.promptRequests[1]).toMatchObject({ mode: 'queue' })
  })

  it('refuses self delivery, empty text, unknown modes, and reports gateway refusal', async () => {
    const { fake, call } = await mount()
    for (const [args, message] of [
      [{ session_id: 'caller', message: 'x' }, 'cannot target the calling session'],
      [{ session_id: 'target', message: '   ' }, 'non-empty message'],
      [{ session_id: 'target', message: 'x', mode: 'later' }, 'unknown delivery mode'],
    ] as const) {
      const refusedLocally = await call('coding_session_send', args)
      expect(refusedLocally.isError).toBe(true)
      expect(text(refusedLocally)).toContain(message)
    }
    expect(fake.promptRequests).toHaveLength(0)
    fake.promptReply = { ok: false, message: 'session "target" is owned by subagent routing' }
    const refused = await call('coding_session_send', { session_id: 'target', message: 'x' })
    expect(refused.isError).toBe(true)
    expect(text(refused)).toContain('delivery failed: session "target" is owned by subagent routing')
  })

  it('unregisters with its plugin fiber (HMR safety)', async () => {
    const { ctx } = await mount()
    const tools = ctx.tools
    expect(tools.schemas().some(schema => schema.name === 'coding_session_send')).toBe(true)
    await ctx.fiber.dispose()
    activeContexts.length = 0
    expect(tools.schemas().some(schema => schema.name === 'coding_session_send')).toBe(false)
  })
})

describe('package shape', () => {
  it('exports a namespace plugin without a default export', () => {
    expect('default' in ToolSessionControl).toBe(false)
    expect(ToolSessionControl.name).toBe('tool-session-control')
    expect(ToolSessionControl.inject).toEqual(['tools'])
  })
})
