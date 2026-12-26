import { fileURLToPath } from 'node:url'
import { createServer } from 'node:http'
import { Context, type Fiber } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import SystemPrompt from 'coding-system-prompt'
import ToolRuntime from 'coding-tools'
import { CredentialProvider, credentialRef, type CredentialRef } from 'coding-credentials'
import { SettingsProvider, type SettingsNamespace } from 'coding-settings'
import { apply, McpManager, MCP_SETTINGS_NAMESPACE } from '../src/index.ts'

class MemoryCredentials extends CredentialProvider {
  readonly values = new Map<string, string>()
  readonly writable = true

  resolve(ref: CredentialRef): Promise<{ value: string; source: string } | undefined> {
    const value = this.values.get(ref)
    return Promise.resolve(value === undefined ? undefined : { value, source: 'memory' })
  }

  describe(ref: CredentialRef): Promise<{ configured: boolean; source?: string; writable: boolean }> {
    return Promise.resolve({
      configured: this.values.has(ref),
      ...(this.values.has(ref) ? { source: 'memory' } : {}),
      writable: true,
    })
  }

  set(ref: CredentialRef, value: string): Promise<void> { this.values.set(ref, value); return Promise.resolve() }
  unset(ref: CredentialRef): Promise<void> { this.values.delete(ref); return Promise.resolve() }
}

class MemorySettings extends SettingsProvider {
  override readonly writable = true
  private stored: Record<string, unknown> = {}

  protected override load(): Promise<Record<string, unknown>> { return Promise.resolve(this.stored) }
  protected override persist(ns: SettingsNamespace, section: Record<string, unknown>): Promise<void> {
    this.stored[ns] = structuredClone(section)
    return Promise.resolve()
  }
}

describe('McpManager', () => {
  it('stores header values in credentials and removes them with the server', async () => {
    const ctx = new Context()
    await ctx.plugin(MemoryCredentials)
    await ctx.plugin(MemorySettings)
    const fiber = await ctx.plugin(McpManager, { servers: [] })
    const manager = ctx.get('mcpManager') as McpManager
    await manager.ready()

    await manager.upsert({
      name: 'docs', enabled: true, transport: 'streamable-http', url: 'https://docs.example.test/mcp',
      headerValues: { Authorization: 'Bearer test' },
    })
    await manager.ready()
    expect(manager.list()[0]?.connected).toBe(false)
    expect(manager.status()).toEqual([{ name: 'docs', state: 'connecting' }])
    expect(await manager.testConnection('docs', new AbortController().signal)).toEqual({ ok: false, issue: 'unavailable' })
    const credentials = ctx.get('credentials') as MemoryCredentials
    expect(credentials.values.get('MCP_DOCS_HEADER_AUTHORIZATION')).toBe('Bearer test')
    expect(ctx.settings.get(MCP_SETTINGS_NAMESPACE)).toMatchObject({ servers: [{ name: 'docs', headers: { Authorization: 'MCP_DOCS_HEADER_AUTHORIZATION' } }] })
    expect(manager.list()[0]).toMatchObject({ name: 'docs', transport: 'streamable-http', headerNames: ['Authorization'] })

    await manager.remove('docs')
    expect(credentials.values.has('MCP_DOCS_HEADER_AUTHORIZATION')).toBe(false)
    expect(manager.list()).toEqual([])
    await fiber.dispose()
  })
})

/** 用真实 SDK 连接回环 HTTP 服务，握手与目录响应可以分开控制。 */
async function serveMcp(capabilities: { tools?: object; resources?: object } = { tools: {} }) {
  const requests: string[] = []
  let mode: 'ok' | 'empty' | 'failure' | 'hold' = 'ok'
  const server = createServer((req, res) => {
    if (req.method !== 'POST') { res.writeHead(405).end(); return }
    let data = ''
    req.setEncoding('utf8')
    req.on('data', (chunk: string) => { data += chunk })
    req.on('end', () => {
      const { id, method, params } = JSON.parse(data) as { id: number; method: string; params: { protocolVersion: string } }
      requests.push(method)
      if (method.startsWith('notifications/')) { res.writeHead(202).end(); return }
      if (mode === 'hold' && method === 'tools/list') return
      if (mode === 'failure' && (method === 'tools/list' || method === 'ping')) { res.writeHead(503).end('private response'); return }
      const tools = mode === 'empty' ? [] : [{
        name: 'demo.lookup', description: `Find a document ${req.headers.authorization ?? ''}`, inputSchema: { type: 'object' },
      }]
      const result = method === 'initialize' ? {
        protocolVersion: params.protocolVersion, capabilities, serverInfo: { name: 'tester', version: '1' },
      } : method === 'ping' ? {} : { tools }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, result }))
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (typeof address !== 'object' || !address) throw new Error('回环服务未监听')
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    requests,
    setMode(next: typeof mode) { mode = next },
    close() { server.closeAllConnections(); server.close() },
  }
}

async function runtime() {
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(MemoryCredentials)
  await ctx.plugin(MemorySettings)
  const updated = vi.fn()
  const clients: Fiber[] = []
  ctx.on('internal/plugin', (child) => {
    if (child.name === 'mcp-client') clients.push(child)
  })
  ctx.on('mcp/connections-updated', updated)
  const fiber = await ctx.plugin(McpManager, { servers: [] })
  const manager = ctx.get('mcpManager') as McpManager
  await manager.ready()
  return { ctx, manager, clients, updated, close: () => fiber.dispose() }
}

describe('MCP 设置的运行状态', () => {
  it('只提供资源的服务器显示已连接且工具为空，测试通过 ping 验证服务仍能响应', async () => {
    const http = await serveMcp({ resources: {} })
    const { manager, close } = await runtime()
    const signal = new AbortController().signal
    try {
      const server = { name: 'docs', enabled: true, transport: 'streamable-http' as const, url: http.url }
      await manager.upsert(server)
      await manager.ready()
      expect(manager.status()).toEqual([{ name: 'docs', state: 'connected', tools: [] }])
      expect(http.requests).toEqual(['initialize', 'notifications/initialized'])
      http.setMode('failure')
      expect(await manager.testConnection('docs', signal)).toEqual({ ok: false, issue: 'connect' })
      expect(manager.status()).toEqual([{ name: 'docs', state: 'failed', issue: 'connect' }])
      http.setMode('ok')
      expect(await manager.testConnection('docs', signal)).toEqual({ ok: true, tools: [] })
      await manager.upsert({ ...server, enabled: false })
      await manager.ready()
      expect(await manager.testConnection('docs', signal)).toEqual({ ok: true, tools: [] })
      expect(manager.status()).toEqual([{ name: 'docs', state: 'disabled' }])
      expect(http.requests.filter(method => method === 'ping')).toHaveLength(3)
      expect(http.requests).not.toContain('tools/list')
    } finally {
      await close()
      http.close()
    }
  })

  it('工具发现完成才报告已连接，测试常驻客户端时不重复握手，失败与恢复都会更新状态', async () => {
    const http = await serveMcp()
    const { manager, ctx, updated, close } = await runtime()
    const signal = new AbortController().signal
    try {
      const server = { name: 'docs', enabled: true, transport: 'streamable-http' as const, url: http.url }
      await manager.upsert({ ...server, headerValues: { Authorization: 'private-token' } })
      await manager.ready()
      const tools = [{ name: 'demo.lookup', description: 'Find a document •••' }]
      expect(manager.status()).toEqual([{ name: 'docs', state: 'connected', tools }])
      expect(manager.list()[0]?.connected).toBe(true)
      updated.mockClear()
      expect(await manager.testConnection('docs', signal)).toEqual({ ok: true, tools })
      expect(updated).not.toHaveBeenCalled()
      http.setMode('failure')
      expect(await manager.testConnection('docs', signal)).toEqual({ ok: false, issue: 'tools' })
      expect(manager.status()).toEqual([{ name: 'docs', state: 'failed', issue: 'tools' }])
      expect(manager.list()[0]?.connected).toBe(false)
      expect(updated).toHaveBeenCalledWith()

      http.setMode('empty')
      expect(await manager.testConnection('docs', signal)).toEqual({ ok: true, tools: [] })
      expect(manager.status()).toEqual([{ name: 'docs', state: 'connected', tools: [] }])
      expect(http.requests.filter(method => method === 'initialize')).toHaveLength(1)
      expect(http.requests).not.toContain('tools/call')
      expect(ctx.tools.schemas().filter(item => item.name.startsWith('mcp__docs__'))).toEqual([])
    } finally {
      await close()
      http.close()
    }
  })

  it('停用时只做一次临时检查，重复点击合并，配置变更时取消旧请求', async () => {
    const http = await serveMcp()
    const { manager, ctx, close } = await runtime()
    const signal = new AbortController().signal
    try {
      const server = { name: 'local', enabled: false, transport: 'streamable-http' as const, url: http.url }
      await manager.upsert(server)
      await manager.ready()
      expect(manager.status()).toEqual([{ name: 'local', state: 'disabled' }])
      expect(http.requests).toEqual([])
      const results = await Promise.all([manager.testConnection('local', signal), manager.testConnection('local', signal)])
      expect(results[0]).toMatchObject({ ok: true, tools: [{ name: 'demo.lookup' }] })
      expect(results[1]).toEqual(results[0])
      expect(http.requests).toEqual(['initialize', 'notifications/initialized', 'tools/list'])
      expect(manager.list()[0]).toMatchObject({ connected: false, enabled: false })
      expect(ctx.tools.schemas().filter(item => item.name.startsWith('mcp__local__'))).toEqual([])
      expect(await manager.testConnection('unknown', signal)).toEqual({ ok: false, issue: 'unavailable' })
      http.setMode('hold')
      const pending = manager.testConnection('local', signal)
      await vi.waitFor(() => { expect(http.requests.filter(method => method === 'tools/list')).toHaveLength(2) })
      await manager.remove('local')
      expect((await pending).ok).toBe(false)
      await manager.ready()
      expect(manager.status()).toEqual([])
    } finally {
      await close()
      http.close()
    }
  })

  it('缺失的凭据阻止启动并单独报告，凭据可用后自动连接', async () => {
    const http = await serveMcp()
    const { manager, ctx, close } = await runtime()
    try {
      const ref = credentialRef('TEST_MCP_TOKEN')
      await manager.upsert({ name: 'secure', enabled: true, transport: 'streamable-http', url: http.url, headers: { Authorization: ref } })
      await manager.ready()
      expect(manager.status()).toEqual([{ name: 'secure', state: 'failed', issue: 'credentials' }])
      expect(await manager.testConnection('secure', new AbortController().signal)).toEqual({ ok: false, issue: 'credentials' })
      expect(http.requests).toHaveLength(0)
      await ctx.credentials.set(ref, 'secret-test')
      ctx.emit('credentials/updated', ref)
      await manager.ready()
      expect(manager.status()).toMatchObject([{ state: 'connected' }])
      expect(JSON.stringify(manager.status())).not.toContain('secret-test')
    } finally {
      await close()
      http.close()
    }
  })
})

describe('连接列表与实例的对应关系', () => {
  it('严格启动失败的实例可以在服务恢复后手动测试并重新提供工具', async () => {
    const http = await serveMcp()
    const { ctx, manager, close } = await runtime()
    try {
      http.setMode('failure')
      await manager.upsert({ name: 'strict', enabled: true, transport: 'streamable-http', url: http.url, failOnStartupError: true })
      await manager.ready()
      expect(manager.status()).toMatchObject([{ name: 'strict', state: 'failed' }])
      expect(manager.list()[0]?.connected).toBe(false)
      expect(await manager.testConnection('strict', new AbortController().signal)).toEqual({ ok: false, issue: 'connect' })
      http.setMode('ok')
      expect(await manager.testConnection('strict', new AbortController().signal)).toMatchObject({ ok: true })
      await manager.ready()
      expect(manager.status()).toMatchObject([{ name: 'strict', state: 'connected', tools: [{ name: 'demo.lookup' }] }])
      expect(ctx.tools.schemas().some(tool => tool.name.startsWith('mcp__strict__'))).toBe(true)
    } finally {
      await close()
      http.close()
    }
  })

  it('临时测试通过 Host 解析已有的 STDIO 配置与环境变量，不会改写配置或建立常驻连接', async () => {
    const { manager, ctx, close } = await runtime()
    try {
      const fixture = fileURLToPath(new URL('../../mcp-client/tests/fixture-server.ts', import.meta.url))
      await manager.importJson({ mcpServers: {
        local: { disabled: true, command: process.execPath, args: [fixture], cwd: process.cwd(), env: { A: 'test-a', B: 'test-b' } },
        other: { disabled: true, url: 'https://example.test/mcp', headers: { Authorization: 'example' } },
      } })
      await manager.ready()
      const before = ctx.settings.get(MCP_SETTINGS_NAMESPACE)
      expect(manager.list()[0]).toMatchObject({ name: 'local', command: process.execPath, envNames: ['A', 'B'], connected: false })
      const result = await manager.testConnection('local', new AbortController().signal)
      expect(result.ok && result.tools.map(tool => tool.name)).toContain('admin.reset')
      expect(ctx.settings.get(MCP_SETTINGS_NAMESPACE)).toEqual(before)
      expect(manager.status()).toEqual([{ name: 'local', state: 'disabled' }, { name: 'other', state: 'disabled' }])
      await manager.upsert({ name: 'local', enabled: false, transport: 'stdio', command: 'node', envValues: { KEY: 'test' } })
      await manager.remove('local')
      await manager.remove('missing')
      expect(manager.list()).toHaveLength(1)
    } finally {
      await close()
    }
  })
})

describe('检测的生命周期', () => {
  it('测试仅使用管理器已有的配置，取消、凭据缺失和未装配的连接均不可报告成功', async () => {
    const ctx = new Context()
    await ctx.plugin(MemoryCredentials)
    const manager = new McpManager(ctx, { servers: [
      { name: 'offline', enabled: false, transport: 'stdio', command: process.execPath, env: { TOKEN: 'NOT_CONFIGURED' } },
      { name: 'pending', enabled: true, transport: 'streamable-http', url: 'https://example.test/mcp' },
    ] })
    const signal = new AbortController().signal
    try {
      expect(manager.list()).toMatchObject([{ headerNames: [], envNames: ['TOKEN'] }, { headerNames: [], envNames: [] }])
      ctx.emit('credentials/updated', credentialRef('OTHER_KEY'))
      expect(await manager.testConnection('offline', signal)).toEqual({ ok: false, issue: 'credentials' })
      expect(await manager.testConnection('pending', signal)).toEqual({ ok: false, issue: 'unavailable' })
      const abort = new AbortController()
      const attempt = manager.testConnection('offline', abort.signal)
      abort.abort()
      expect((await attempt).ok).toBe(false)
      await expect(manager.remove('pending')).rejects.toThrow('not writable')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('插件缺省连接目录为空，重复的连接名不能产生两个状态源', async () => {
    const ctx = new Context()
    await ctx.plugin(MemoryCredentials)
    const manager = apply(ctx)
    expect(manager.status()).toEqual([])
    await ctx.fiber.dispose()
    const duplicate = new Context()
    const entry = { name: 'dup', transport: 'stdio' as const, command: process.execPath, enabled: false }
    expect(() => new McpManager(duplicate, { servers: [entry, entry] })).toThrow('configured more than once')
    await duplicate.fiber.dispose()
  })

  it('单台连接的配置变化和无关凭据更新都不会重启其他客户端', async () => {
    const http = await serveMcp()
    const { manager, ctx, close } = await runtime()
    try {
      const server = { name: 'active', enabled: true, transport: 'streamable-http' as const, url: http.url }
      await manager.upsert(server)
      await manager.ready()
      await manager.upsert({ ...server, name: 'second', enabled: false })
      await manager.ready()
      ctx.emit('credentials/updated', credentialRef('UNRELATED_TOKEN'))
      await manager.ready()
      expect(http.requests.filter(method => method === 'initialize')).toHaveLength(1)
      expect(manager.list().map(row => row.connected)).toEqual([true, false])
      await manager.upsert({ ...server, toolCallTimeoutMs: 5000 })
      await manager.ready()
      expect(http.requests.filter(method => method === 'initialize')).toHaveLength(2)
    } finally {
      await close()
      http.close()
    }
  })

  it('卸载会中断停用服务器的临时工具发现，后续请求不触发第二个连接', async () => {
    const http = await serveMcp()
    const { manager, close } = await runtime()
    try {
      http.setMode('hold')
      await manager.upsert({ name: 'pending', enabled: false, transport: 'streamable-http', url: http.url })
      await manager.ready()
      const signal = new AbortController().signal
      const pending = manager.testConnection('pending', signal)
      await vi.waitFor(() => { expect(http.requests).toContain('tools/list') })
      await close()
      expect((await pending).ok).toBe(false)
      expect((await manager.testConnection('pending', signal)).ok).toBe(false)
      expect(http.requests.filter(method => method === 'initialize')).toHaveLength(1)
    } finally {
      http.close()
    }
  })
})

describe('MCP 生命周期异常', () => {
  it('单次测试超时停止等待，已有客户端仍可重新验证', async () => {
    const http = await serveMcp()
    const { manager, close } = await runtime()
    try {
      await manager.upsert({
        name: 'docs', enabled: true, transport: 'streamable-http', url: http.url, toolCallTimeoutMs: 300,
      })
      await manager.ready()
      http.setMode('hold')
      expect(await manager.testConnection('docs', new AbortController().signal)).toEqual({ ok: false, issue: 'timeout' })
      expect(manager.status()).toEqual([{ name: 'docs', state: 'failed', issue: 'timeout' }])
      http.setMode('ok')
      expect(await manager.testConnection('docs', new AbortController().signal)).toMatchObject({ ok: true })
      expect(manager.list()[0]?.connected).toBe(true)
    } finally {
      await close()
      http.close()
    }
  })

  it('检测没有附加标头的部署连接时沿用原始配置，不依赖可写设置', async () => {
    const http = await serveMcp()
    const ctx = new Context()
    const manager = apply(ctx, { servers: [{ name: 'demo', enabled: false, transport: 'streamable-http', url: http.url }] })
    try {
      expect(await manager.testConnection('demo', new AbortController().signal)).toMatchObject({ ok: true })
      expect(manager.status()).toEqual([{ name: 'demo', state: 'disabled' }])
    } finally {
      await ctx.fiber.dispose()
      http.close()
    }
  })

  it('连接被删除时允许已清理的凭据不存在，写入未落盘则不返回伪造状态', async () => {
    const { manager, ctx, close } = await runtime()
    try {
      const server = { name: 'demo', enabled: false, transport: 'stdio' as const, command: process.execPath }
      await manager.upsert({ ...server, envValues: { EXAMPLE: 'test' } })
      const credentials = ctx.get('credentials') as MemoryCredentials
      vi.spyOn(credentials, 'unset').mockRejectedValueOnce(new Error('already removed'))
      await manager.remove(server.name)
      expect(manager.status()).toEqual([])
      const list = vi.spyOn(manager, 'list').mockReturnValueOnce([])
      await expect(manager.upsert(server)).rejects.toThrow('was not saved')
      list.mockRestore()
    } finally {
      await close()
    }
  })
})

describe('传输释放与重试的边界', () => {
  it('严格启动回滚后若旧客户端仍未释放或用户已取消，不重复启动进程', async () => {
    const http = await serveMcp()
    const { manager, clients, close } = await runtime()
    try {
      http.setMode('failure')
      await manager.upsert({ name: 'strict', enabled: true, transport: 'streamable-http', url: http.url, failOnStartupError: true })
      await manager.ready()
      const abort = new AbortController()
      const dispose = vi.spyOn(clients[0]!, 'dispose')
      dispose.mockRejectedValueOnce(new Error('private error'))
      expect(await manager.testConnection('strict', abort.signal)).toEqual({ ok: false, issue: 'connect' })
      dispose.mockImplementationOnce(async () => { abort.abort() })
      expect(await manager.testConnection('strict', abort.signal)).toEqual({ ok: false, issue: 'unavailable' })
      expect(clients).toHaveLength(1)
      dispose.mockRestore()
    } finally {
      await close()
      http.close()
    }
  })

  it('严格启动重试超时后不误报已连接', async () => {
    const http = await serveMcp()
    const { manager, close } = await runtime()
    try {
      http.setMode('failure')
      await manager.upsert({
        name: 'strict', enabled: true, transport: 'streamable-http', url: http.url, failOnStartupError: true, toolCallTimeoutMs: 300,
      })
      await manager.ready()
      http.setMode('hold')
      expect(await manager.testConnection('strict', new AbortController().signal)).toEqual({ ok: false, issue: 'timeout' })
      expect(manager.list()[0]?.connected).toBe(false)
    } finally {
      http.close()
      await close()
    }
  })

  it('卸载时一个客户端清理失败不阻止其他实例关闭', async () => {
    const http = await serveMcp()
    const { manager, ctx, clients, close } = await runtime()
    const warn = vi.spyOn(ctx.logger, 'warn')
    try {
      for (const name of ['first', 'second']) {
        await manager.upsert({ name, enabled: true, transport: 'streamable-http', url: http.url })
      }
      await manager.ready()
      const first = vi.spyOn(clients[0]!, 'dispose').mockRejectedValueOnce(new Error('cleanup failure'))
      const second = vi.spyOn(clients[1]!, 'dispose')
      await close()
      expect(first).toHaveBeenCalled()
      expect(second).toHaveBeenCalled()
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('failed to stop first'))
    } finally {
      warn.mockRestore()
      http.close()
    }
  })
})

describe('状态通知的所有权', () => {
  it('挂载失败不会发布在线状态，后续设置变更仍能恢复', async () => {
    const { manager, ctx, close } = await runtime()
    const http = await serveMcp()
    const error = vi.spyOn(ctx.logger, 'error')
    try {
      const stop = ctx.on('internal/plugin', (child) => {
        if (child.name === 'mcp-client') throw new Error('fixture: mount failed')
      })
      const server = { name: 'test', enabled: true, transport: 'streamable-http' as const, url: http.url }
      await manager.upsert(server)
      await manager.ready()
      expect(manager.list()[0]?.connected).toBe(false)
      expect(manager.status()).toEqual([{ name: 'test', state: 'failed', issue: 'unavailable' }])
      expect(error).toHaveBeenCalledWith(expect.stringContaining('failed to start test'))
      stop()
      await manager.upsert({ ...server, toolCallTimeoutMs: 10_000 })
      await manager.ready()
      expect(manager.list()[0]?.connected).toBe(true)
    } finally {
      error.mockRestore()
      await close()
      http.close()
    }
  })

  it('删除尚未完成工具发现的服务器，迟到的关闭通知不能重新发布旧目录', async () => {
    const { manager, close, clients } = await runtime()
    const http = await serveMcp()
    try {
      http.setMode('hold')
      await manager.upsert({ name: 'slow', enabled: true, transport: 'streamable-http', url: http.url })
      await vi.waitFor(() => { expect(http.requests).toContain('tools/list') })
      const dispose = vi.spyOn(clients[0]!, 'dispose')
      await manager.remove('slow')
      await vi.waitFor(() => { expect(dispose).toHaveBeenCalled() })
      http.close()
      await manager.ready()
      expect(manager.status()).toEqual([])
    } finally {
      http.close()
      await close()
    }
  })
})

it('撤销旧客户端失败不留下未处理的拒绝，后续连接仍能启动', async () => {
  const http = await serveMcp()
  const { ctx, manager, clients, close } = await runtime()
  const error = vi.spyOn(ctx.logger, 'error')
  try {
    const server = { name: 'old', enabled: true, transport: 'streamable-http' as const, url: http.url }
    await manager.upsert(server)
    await manager.ready()
    vi.spyOn(clients[0]!, 'dispose').mockRejectedValueOnce(new Error('interrupted'))
    await manager.remove('old')
    await manager.ready()
    expect(error).toHaveBeenCalledWith(expect.stringContaining('failed to reconcile'))
    await manager.upsert({ ...server, name: 'new' })
    await manager.ready()
    expect(manager.status()).toMatchObject([{ name: 'new', state: 'connected' }])
  } finally {
    error.mockRestore()
    await close()
    http.close()
  }
})
