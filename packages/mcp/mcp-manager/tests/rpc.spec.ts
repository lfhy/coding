import { Context } from '@deepseek-ai/cordis'
import type { ConnectionRpcHandler } from 'coding-client-connection'
import { describe, expect, it, vi } from 'vitest'
import type { McpManager } from '../src/index.ts'
import { registerMcpRpc } from '../src/rpc.ts'

describe('MCP 连接诊断通道', () => {
  it('仅在传输可用后安装，只传名称与请求信号，拒绝额外配置和无效输入', async () => {
    const ctx = new Context()
    const manager = {
      status: vi.fn(() => [{ name: 'demo', state: 'disabled' }]),
      testConnection: vi.fn().mockResolvedValue({ ok: true, tools: [] }),
    }
    const register = vi.fn()
    registerMcpRpc(ctx, manager as unknown as McpManager)
    ctx.provide('webServer', {} as never)
    expect(register).not.toHaveBeenCalled()
    ctx.provide('connection', { rpc: { handle: register } } as never)
    await vi.waitFor(() => {
      expect(register).toHaveBeenCalledExactlyOnceWith('/mcp-connections', expect.any(Function), { authority: 'loopback' })
    })
    const call = register.mock.calls[0]![1] as ConnectionRpcHandler
    const signal = new AbortController().signal
    expect(await call('status', {}, signal)).toEqual({ ok: true, value: [{ name: 'demo', state: 'disabled' }] })
    expect(await call('test', { name: 'demo' }, signal)).toEqual({ ok: true, value: { ok: true, tools: [] } })
    expect(manager.testConnection).toHaveBeenCalledExactlyOnceWith('demo', signal)
    for (const input of [null, 0, [], {}, { server: 'demo' }, { name: 5 }, { name: '../' }, { name: 'demo', url: 'test' }]) {
      expect(await call('test', input, signal)).toMatchObject({ ok: false, error: { code: 'bad-request' } })
    }
    expect(await call('status', { extra: true }, signal)).toMatchObject({ ok: false })
    expect(await call('unknown', {}, signal)).toMatchObject({ ok: false })
    expect(manager.testConnection).toHaveBeenCalledTimes(1)
    expect(manager.status).toHaveBeenCalledTimes(1)
    await ctx.fiber.dispose()
  })
})
