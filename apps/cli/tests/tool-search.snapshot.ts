/** 真实预设、stdio MCP 与 Code Mode 跑完整技能、搜索、调用和历史回放，只替换模型和外部输入。 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUserMessage } from 'coding-llm'
import * as McpClient from 'coding-mcp-client/src/index.ts'
import { Session, SessionId } from 'coding-session'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MockAdapter, textResponse, toolCallResponse } from '../../../packages/core/agent-loop/tests/mock-adapter.ts'
import { bootBrowserPresets } from './fixtures/browser-presets.ts'

it('实际预设的首轮和后续请求只保留固定入口，技能与命中项可从日志恢复', async () => {
  const root = await mkdtemp(join(tmpdir(), 'coding-large-catalog-'))
  // 让首轮大小只取决于测试工作区和随包技能，避免读入开发机的工具、设置和私人技能。
  vi.stubEnv('DSH_HOME', root)
  vi.stubEnv('DSH_AGENTS_HOME', join(root, '.agents-home'))
  vi.stubEnv('DSH_BUNDLED_SKILL_DIR', join(root, '.bundled-skills'))
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })
  const ctx = await bootBrowserPresets(root)
  onTestFinished(async () => {
    await ctx.fiber.dispose()
  })
  const provider = 'tool-search-test'
  const handle = await ctx.agents.create({
    sessionId: SessionId('search-test'), meta: { cwd: root, agentPreset: 'reverse' }, agentOptions: { provider, model: 'mock' },
    setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'reverse').then(() => undefined),
  })
  const { agent } = handle
  const adapter = new MockAdapter([
    toolCallResponse('instructions', 'skill', { name: 'rea-tool-workflow' }),
    toolCallResponse('lookup', 'tool_search', { query: 'mcp__rea__add' }),
    toolCallResponse('invoke', 'run_code', {
      code: 'return (await tools["mcp__rea__add"]({a: 2, b: 3})).content[0].text',
      description: 'Add two fixture numbers',
    }),
    textResponse('5'),
    toolCallResponse('late', 'tool_search', { query: 'mcp__notes__greet' }),
    textResponse('已连接'),
    textResponse('已断开'),
  ])
  const release = ctx.llm.registerAdapter([provider], adapter)
  try {
    const catalog = ctx.tools.schemas(agent).filter(tool => tool.name.startsWith('mcp__rea__'))
    expect(catalog).toHaveLength(406)
    expect(Buffer.byteLength(JSON.stringify(catalog))).toBeGreaterThan(1024 * 1024)
    expect(ctx.tools.get('mcp__rea__add')).toBeUndefined()
    agent.followup(createUserMessage({ content: [{ type: 'text', text: '用 REA 夹具计算 2 加 3' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    expect(adapter.requests).toHaveLength(4)
    const [first, loaded, found, last] = adapter.requests
    const prefix = JSON.stringify({ system: first!.system, tools: first!.tools })
    // 同时计入首轮历史，防止仅把目录从 SDK 搬进技能提示。字节数只约束此离线夹具。
    const firstInput = JSON.stringify({ system: first!.system, tools: first!.tools, messages: first!.messages })
    expect(Buffer.byteLength(firstInput)).toBeLessThan(256 * 1024)
    expect(prefix).not.toContain('unused fixture description')
    expect(prefix).not.toContain('mcp__rea__add')
    expect(prefix).not.toContain('browser_navigate')
    expect(first!.tools?.map(tool => tool.name)).toEqual(expect.arrayContaining(['skill', 'read', 'tool_search', 'run_code']))
    expect(first!.tools?.map(tool => tool.name)).not.toContain('tool_call')
    expect(JSON.stringify(first!.messages)).toContain('On-demand tool groups: browser, mcp__rea.')
    const reminder = first!.messages.find(message => message.source.kind === 'skill-reminder')
    expect(JSON.stringify(reminder?.content)).toContain('rea-tool-workflow')
    expect(last!.messages.filter(message => message.source.kind === 'skill-reminder')).toHaveLength(1)
    expect(JSON.stringify(loaded!.messages)).toContain('Available on demand: mcp__rea__')
    expect(JSON.stringify(loaded!.messages)).not.toContain('Adds two numbers.')
    expect(JSON.stringify(found!.messages)).toContain('Adds two numbers.')
    expect(JSON.stringify(found!.messages)).not.toContain('unused fixture description')
    const events = agent.session.events
    expect(events.filter(event => event.type === 'request/header')).toHaveLength(1)
    expect(events.filter(event => event.type === 'tool/code-dispatch')).toMatchObject([{
      data: { name: 'mcp__rea__add', arguments: { a: 2, b: 3 }, isError: false },
    }])
    const end = events.find(event => event.type === 'assistant/chunk' && event.data.step === 4)!
    const replay = Session.create(SessionId('search-replay'), structuredClone(events.slice(0, end.seq)))
    expect(replay.deriveMessages()).toEqual(structuredClone(last!.messages))
    expect(replay.requestHeader()?.tools).toEqual(last!.tools)
    expect(last!.messages.at(-1)?.content[0]).toMatchObject({ type: 'tool-result', content: [{ type: 'text', text: '5' }] })
    const skillResult = loaded!.messages.at(-1)?.content[0]
    expect({
      guide: skillResult?.type === 'tool-result' ? skillResult.content.at(-1) : undefined,
      search: found!.messages.at(-1)?.content[0],
      result: last!.messages.at(-1)?.content[0],
    }).toMatchSnapshot()

    // 同一会话接入和移除另一台 MCP 服务，只能在尾部追加组名快照，不能改写此前请求。
    const followup = async (text: string) => {
      agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
      await agent.whenIdle()
    }
    const connection = ctx.plugin(McpClient, {
      serverName: 'notes', transport: 'stdio', command: process.execPath,
      args: [join(import.meta.dirname, '../../../packages/mcp/mcp-client/tests/fixture-server.ts')],
      cwd: root, env: {}, failOnStartupError: true, toolCallTimeoutMs: 5_000,
    })
    await connection
    await followup('查询新增工具')
    await connection.dispose()
    await followup('确认工具已断开')
    expect(adapter.requests).toHaveLength(7)
    expect(events.filter(event => event.type === 'request/header')).toHaveLength(1)
    const latestGroups = (index: number) => adapter.requests[index]!.messages.findLast(message =>
      message.source.kind === 'plugin' && message.source.plugin === 'coding-system-prompt')
    expect(JSON.stringify(latestGroups(4))).toContain('mcp__notes')
    expect(JSON.stringify(adapter.requests[5]!.messages.at(-1))).toContain('Greets a person')
    expect(JSON.stringify(latestGroups(6))).not.toContain('mcp__notes')
    for (const [i, request] of adapter.requests.entries()) {
      expect(JSON.stringify({ system: request.system, tools: request.tools })).toBe(prefix)
      if (!i) continue
      const previous = adapter.requests[i - 1]!.messages
      expect(request.messages.slice(0, previous.length)).toEqual(previous)
    }
  } finally {
    release()
    await handle.dispose()
  }
}, 90_000)
