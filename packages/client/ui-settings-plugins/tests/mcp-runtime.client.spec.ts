import { describe, expect, it, vi } from 'vitest'
import { createSnapshotStore } from 'coding-client-runtime/client'
import { stubSettingsScope } from 'coding-client-test-runtime'
import type { McpSettings } from 'coding-mcp-config'
import { McpRuntime } from '../src/client/mcp-runtime.ts'

const online = { name: 'docs', state: 'connected', tools: [{ name: 'query', description: 'Search' }] }

function setup(isLoopback = true) {
  const host = stubSettingsScope<McpSettings>()
  host.publish({
    status: 'ready', revision: 1,
    value: { servers: [{ name: 'docs', enabled: true, transport: 'streamable-http', url: 'https://example.test/mcp' }] },
  })
  const call = vi.fn().mockResolvedValue({ ok: true, value: [online] })
  const state = createSnapshotStore<'connected' | 'reconnecting'>('connected')
  const runtime = new McpRuntime(host.scope, { rpc: { call }, state, isLoopback })
  return { host, call, runtime, state, read: () => runtime.view.getSnapshot() }
}

describe('MCP 状态与测试请求', () => {
  it('只在页面可见期间读取，重连后重新确认状态，订阅之间共用一次读取', async () => {
    const { call, runtime, read, host, state } = setup()
    runtime.refresh()
    expect(call).not.toHaveBeenCalled()
    const off = runtime.view.subscribe(vi.fn())
    const other = runtime.view.subscribe(vi.fn())
    expect(call).toHaveBeenCalledExactlyOnceWith('/mcp-connections', 'status', {}, expect.any(AbortSignal))
    await vi.waitFor(() => { expect(read().servers.get('docs')).toEqual(online) })
    off()
    state.set('reconnecting')
    expect(read().unavailable).toBe(true)
    expect(read().servers.size).toBe(0)
    await runtime.test('docs')
    expect(read().tests.get('docs')).toEqual({ ok: false, issue: 'unavailable' })
    expect(call).toHaveBeenCalledTimes(1)
    state.set('connected')
    await vi.waitFor(() => { expect(read().servers.get('docs')).toEqual(online) })
    expect(read().tests.size).toBe(0)
    other()
    expect(host.listenerCount()).toBe(0)
    runtime.refresh()
    expect(call).toHaveBeenCalledTimes(2)
  })

  it('非回环客户端不能触发 MCP 状态读取或测试', async () => {
    const { runtime, call } = setup(false)
    const off = runtime.view.subscribe(vi.fn())
    await runtime.test('docs')
    expect(call).not.toHaveBeenCalled()
    runtime.dispose()
    off()
  })

  it('只展示最后一次有效读取，过期成功和过期错误都会丢弃', async () => {
    const { runtime, call, read } = setup()
    const first = Promise.withResolvers<unknown>()
    const second = Promise.withResolvers<unknown>()
    call.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const off = runtime.view.subscribe(vi.fn())
    runtime.refresh()
    runtime.refresh()
    await vi.waitFor(() => { expect(read().servers.get('docs')).toEqual(online) })
    first.resolve({ ok: true, value: [] })
    second.reject(new Error('old failure'))
    await Promise.allSettled([first.promise, second.promise])
    expect(read().servers.get('docs')).toEqual(online)
    expect(read().unavailable).toBe(false)
    off()
  })

  it.each([
    { ok: false }, { ok: true, value: {} }, { ok: true, value: [null] },
    { ok: true, value: [online, online] }, { ok: true, value: [{ ...online, state: 'bogus' }] },
    { ok: true, value: [{ ...online, name: 'bad/name' }] }, { ok: true, value: [{ ...online, name: null }] },
    { ok: true, value: [{ ...online, tools: {} }] }, { ok: true, value: [{ ...online, tools: [{}] }] },
    { ok: true, value: [{ ...online, state: 'failed', issue: 'raw-error' }] },
  ])('拒绝无效的状态响应 %#', async (response) => {
    const { runtime, call, read } = setup()
    call.mockResolvedValueOnce(response)
    const off = runtime.view.subscribe(vi.fn())
    await vi.waitFor(() => { expect(read().unavailable).toBe(true) })
    expect(read().servers.size).toBe(0)
    off()
  })

  it('测试结果限制为固定错误类型，取消后到达的网络异常不再展示', async () => {
    const { call, runtime, read } = setup()
    const off = runtime.view.subscribe(vi.fn())
    for (const response of [{ ok: false }, { ok: true, value: { ok: 'bogus' } }]) {
      call.mockResolvedValueOnce(response)
      await runtime.test('docs')
      expect(read().tests.get('docs')).toEqual({ ok: false, issue: 'unavailable' })
    }
    call.mockResolvedValueOnce({ ok: true, value: { ok: false, issue: 'connect' } })
    await runtime.test('docs')
    expect(read().tests.get('docs')).toEqual({ ok: false, issue: 'connect' })
    const pending = Promise.withResolvers<unknown>()
    call.mockReturnValueOnce(pending.promise)
    const running = runtime.test('docs')
    await runtime.test('docs')
    pending.reject(new Error('late'))
    await running
    expect(read().tests.size).toBe(0)
    off()
  })
})
