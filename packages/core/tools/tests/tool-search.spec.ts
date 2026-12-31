import { Context } from '@deepseek-ai/cordis'
import type { Agent } from 'coding-agent'
import { CallId } from 'coding-llm'
import { createScope, type Scope } from 'coding-scope'
import SystemPrompt, { renderContextSnapshot, renderPrompt } from 'coding-system-prompt'
import ToolRuntime, { defineTool, type ToolDefinition } from 'coding-tools'
import { describe, expect, it, onTestFinished, vi } from 'vitest'

async function setup(toolSearch = true) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime, { toolSearch })
  const agent = { id: 'child' } as Agent
  let scope!: Scope
  await ctx.plugin(Object.assign((parent: Context) => { scope = createScope(parent, agent) }, { inject: ['tools'] }))
  const call = (name: string, args: unknown, acting?: Agent) => ctx.tools.execute({
    name, arguments: args, callId: CallId('one'), ...acting ? { agent: acting } : {}, signal: new AbortController().signal,
  })
  const search = (query: string, args = {}, acting?: Agent) => call('tool_search', { query, ...args }, acting)
  const invoke = (name: string, args: unknown, acting?: Agent) => call('tool_call', { name, arguments: args }, acting)
  const prefix = async () => {
    const assembly = await ctx.systemPrompt.assemble()
    return JSON.stringify([renderPrompt(assembly), assembly.tools])
  }
  return { ctx, call, search, invoke, prefix, agent, scope }
}

function entry(name: string, description = 'Find a document', searchGroup = 'docs') {
  return defineTool({
    name, description, searchGroup,
    parameters: { id: { type: 'string', required: true } },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    isConcurrencySafe: () => true,
    execute: args => Promise.resolve(args.id),
  })
}

describe('按需工具', () => {
  it('从空目录到大目录再到卸载，基础工具和固定入口的请求前缀逐字相同', async () => {
    const { ctx, search, invoke, prefix } = await setup()
    const { searchGroup: _, ...base } = entry('read')
    ctx.tools.register(base)
    const before = await prefix()
    expect((await ctx.systemPrompt.assemble()).tools.map(tool => tool.name)).toEqual(['read', 'tool_call', 'tool_search'])
    expect(await search('*')).toMatchObject({ value: { matches: [], total: 0 } })
    const fiber = ctx.plugin(Object.assign((inner: Context) => {
      for (let i = 0; i < 500; ++i) inner.tools.register(entry(`docs_${i}`, '文档'.repeat(500)))
    }, { inject: ['tools'] }))
    await fiber
    expect(Buffer.byteLength(JSON.stringify(ctx.tools.schemas()))).toBeGreaterThan(1024 * 1024)
    expect(await prefix()).toBe(before)
    expect(renderContextSnapshot(await ctx.systemPrompt.assemble())).toContain('On-demand tool groups: docs.')
    const first = await search('docs')
    expect(first.value).toMatchObject({ total: 500, next_offset: 5 })
    expect(Buffer.byteLength(JSON.stringify(first.value))).toBeLessThanOrEqual(16 * 1024)
    expect(await invoke('docs_42', { id: 'test' })).toMatchObject({ value: 'test' })
    expect(await prefix()).toBe(before)
    await fiber.dispose()
    expect(await prefix()).toBe(before)
    expect(renderContextSnapshot(await ctx.systemPrompt.assemble())).toBe('')
    expect(await invoke('docs_42', {})).toMatchObject({ isError: true })
  })

  it('精确名称优先，关键词可跨组名、名称和描述，翻页不重叠', async () => {
    const { ctx, search } = await setup()
    for (const name of ['b', 'a', 'a1', 'f', 'd', 'e', 'c']) ctx.tools.register(entry(name, '项目 calendar tasks'))
    expect((await search('a')).value).toMatchObject({ matches: [{ name: 'a' }], total: 1 })
    expect((await search('A')).value).toMatchObject({ matches: [ { name: 'a' }, { name: 'a1' }, { name: 'b' }, { name: 'c' }, { name: 'd' } ] })
    const first = await search('DOCS 项目 tasks')
    expect(first.value).toMatchObject({ total: 7, next_offset: 5 })
    expect((await search('DOCS 项目 tasks', { offset: 5 })).value).toMatchObject({ matches: [{ name: 'e' }, { name: 'f' }] })
    expect((await search('none')).value).toEqual({ matches: [], total: 0 })
    expect((await search('   ')).error?.info?.code).toBe('INVALID_ARGS')
    expect((await search('*', { offset: -1 })).error?.info?.code).toBe('INVALID_ARGS')
    expect((await search('*', { schema_offset: 2 })).error?.info?.code).toBe('INVALID_ARGS')
  })

  it('按完整 UTF-8 结果限长，含引号和多字节码点的超大参数可逐段无损取回', async () => {
    const { ctx, search } = await setup()
    const tool = entry('huge')
    tool.parameters.example = '复杂🎨"\\'.repeat(24_000)
    ctx.tools.register(tool)
    let cursor: number | undefined
    let text = ''
    do {
      const result = await search('huge', cursor === undefined ? {} : { schema_offset: cursor })
      expect(result.isError).toBe(false)
      const block = result.content[0]
      if (block?.type !== 'text') throw new Error('expected a JSON search result')
      expect(Buffer.byteLength(block.text)).toBeLessThanOrEqual(16 * 1024)
      const { matches: [match] } = JSON.parse(block.text) as {
        matches: [{ parameters_json: string; next_schema_offset?: number }]
      }
      expect(match.parameters_json.isWellFormed()).toBe(true)
      expect(match.parameters_json.length).toBeGreaterThan(0)
      text += match.parameters_json
      cursor = match.next_schema_offset
      if (cursor !== undefined) expect(cursor).toBe(text.length)
    } while (cursor !== undefined)
    expect(JSON.parse(text)).toEqual(tool.parameters)
  })

  it('只查询本作用域可见且未被同名基础工具遮蔽的目标，入口不能递归或调用基础工具', async () => {
    const { ctx, call, search, invoke, agent, scope } = await setup()
    ctx.tools.register(entry('hidden', 'private', 'secret'))
    ctx.tools.register(entry('shadow'))
    const { searchGroup: _, ...shadow } = entry('shadow')
    scope.ctx.tools.register(shadow)
    scope.ctx.tools.restrict({ deny: ['hidden'] })
    scope.ctx.tools.register(entry('local', 'Hello', 'team'))
    expect((await search('*', {}, agent)).value).toMatchObject({ total: 1, matches: [{ name: 'local' }] })
    expect([...ctx.tools.searchGroups(agent).keys()]).toEqual(['team'])
    expect(await invoke('local', { id: 'a' }, agent)).toMatchObject({ value: 'a' })
    expect((await invoke('local', { id: 'a' })).isError).toBe(true)
    for (const name of ['hidden', 'shadow', 'tool_call', 'tool_search', 'run_code', '__proto__']) {
      expect((await invoke(name, { id: 'a' }, agent)).isError).toBe(true)
    }
    expect((await call('local', { id: 'a' }, agent)).error?.info?.code).toBe('UNKNOWN_TOOL')
    expect((await invoke('local', [], agent)).error?.info?.code).toBe('INVALID_ARGS')
    expect((await invoke('local', { id: 1 }, agent)).error?.info?.code).toBe('INVALID_ARGS')
    expect(() => ctx.tools.register(entry('tool_call'))).toThrow('reserved')
    expect(() => ctx.tools.register(entry('tool_search'))).toThrow('reserved')
    expect(() => ctx.tools.register(entry('unsafe', '', '{{prompt}}'))).toThrow('searchGroup')
  })

  it('只读白名单排除搜索入口和运行时分组提示', async () => {
    const { ctx, scope, agent, search, invoke } = await setup()
    const { searchGroup: _, ...base } = entry('read')
    ctx.tools.register(base)
    ctx.tools.register(entry('external'))
    scope.ctx.tools.restrict({ allow: ['read'] })
    const assembly = await ctx.systemPrompt.assemble({ scope: agent })
    expect(assembly.tools.map(tool => tool.name)).toEqual(['read'])
    expect(renderContextSnapshot(assembly)).toBe('')
    expect((await search('*', {}, agent)).error?.info?.code).toBe('UNKNOWN_TOOL')
    expect((await invoke('external', {}, agent)).error?.info?.code).toBe('UNKNOWN_TOOL')
  })

  it('按真实目标和业务参数调度，策略只执行一次并保留规范值、终结器和拒绝', async () => {
    const { ctx, invoke } = await setup()
    const observed: string[] = []
    const tool: ToolDefinition = { ...entry('external'), finalizeContent: (_exec, result) => result.isError
      ? undefined : [{ type: 'text', text: 'rich result' }] }
    ctx.tools.register(tool)
    expect(ctx.tools.executionMode({ name: 'tool_call', arguments: { name: 'external', arguments: { id: '1' } },
      signal: new AbortController().signal, callId: CallId('one') })).toEqual({ kind: 'parallel' })
    ctx.on('tools/pre-execute', (exec, next) => {
      observed.push(exec.name)
      expect(exec.arguments).toEqual({ id: '1' })
      expect(Object.isFrozen(exec.arguments)).toBe(true)
      return next()
    })
    const guard = vi.fn(() => undefined)
    ctx.tools.guard(guard)
    const result = await invoke('external', { id: '1', summary: 'lookup' })
    expect(result).toMatchObject({ value: '1', content: [{ type: 'text', text: 'rich result' }] })
    expect(observed).toEqual(['external'])
    expect(guard).toHaveBeenCalledOnce()
    ctx.tools.guard(exec => exec.name === 'external' ? 'no access' : undefined)
    expect((await invoke('external', { id: '1' })).error?.message).toBe('no access')
  })

  it('审批期间替换的同名工具不能接管已开始的调用', async () => {
    const { ctx, invoke } = await setup()
    const dispose = ctx.tools.register(entry('lookup'))
    const replacement = vi.fn(async () => 'other')
    ctx.on('tools/pre-execute', (exec, next) => {
      if (exec.name === 'lookup') {
        dispose()
        ctx.tools.register({ ...entry('lookup'), execute: replacement })
      }
      return next()
    })
    expect((await invoke('lookup', { id: 'x' })).error?.info?.code).toBe('UNKNOWN_TOOL')
    expect(replacement).not.toHaveBeenCalled()
  })

  it('关闭搜索保留原生工具和完整 schema', async () => {
    const { ctx, call } = await setup(false)
    ctx.tools.register(entry('lookup'))
    expect((await ctx.systemPrompt.assemble()).tools.map(tool => tool.name)).toEqual(['lookup'])
    expect(await call('lookup', { id: 'x' })).toMatchObject({ value: 'x' })
    expect(ctx.tools.searchGroups().size).toBe(0)
  })
})
