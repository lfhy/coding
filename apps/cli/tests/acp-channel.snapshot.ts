/** 验证已装配的会话目录、真实 ACP 子进程协议、磁盘重启与远端续聊。 */
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { expect, it, vi } from 'vitest'
import { SessionId } from 'coding-session'
import { RpcId } from 'coding-host-apiproxy'
import WebServer from 'coding-host-webserver'
import AcpManager from '../../../packages/acp/acp-manager/src/index.ts'
import { spawnSubprocess } from '../../../packages/subprocess/subprocess-local/src/spawn.ts'
import { bootBrowserPresets } from './fixtures/browser-presets.ts'

vi.mock('coding-acp-managed-install', () => ({
  createManagedInstaller: () => ({
    async status() { return { state: 'not-installed' } },
    async availableVersions() { return [] },
  }),
  detectSystemCli: async () => ({ state: 'installed', version: '1.0.0' }),
  resolveSystemCliExecutable: async () => '/fake/codex',
}))

let sequence = 0
const rpc = <T>(payload: T) => ({ rpcId: RpcId(`acp-${++sequence}`), payload })
const fixture = fileURLToPath(new URL('./fixtures/acp-codex.mjs', import.meta.url))
const sessionId = SessionId('acp-session')
const provider = 'acp:codex-system'
const target = { sessionId, provider, model: 'second' }

async function start(root: string, prefix: string) {
  const ctx = await bootBrowserPresets(root)
  ctx.provide('connection', { requestRejection: () => undefined } as never)
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 }).await()
  const starts: string[] = []
  const spawn = vi.spyOn(ctx.subprocess, 'spawn').mockImplementation((spec) => {
    if (spec.env?.CODEX_PATH !== '/fake/codex') throw new Error('测试不会执行其他程序')
    starts.push(spec.cwd)
    return spawnSubprocess({ ...spec, argv: [process.execPath, fixture],
      env: { MOCK_NEW_THREAD: prefix + String(starts.length) } })
  })
  await ctx.plugin(AcpManager, { root: join(root, 'acp'), nodePath: process.execPath, installTimeoutMs: 10000 }).await()
  const control = async (action: 'connect' | 'disconnect') => {
    const response = await fetch(`http://127.0.0.1:${ctx.webServer.port}/api/acp/${action}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ program: 'codex', ...action === 'connect' ? { source: 'system' } : {} }),
    })
    expect(response.status).toBe(200)
    return response.json() as Promise<unknown>
  }
  const api = ctx.apiProxy.sessions
  const models = async (id = sessionId) => {
    const { result } = await api.models(rpc({ sessionId: id }))
    if (!result.ok) throw new Error(result.error.message)
    return result.value
  }
  const send = async (text: string) => {
    const reply = await api.prompt(rpc({ sessionId, mode: 'queue' as const, content: [{ type: 'text' as const, text }] }))
    expect(reply.result).toMatchObject({ ok: true })
    await ctx.agents.get(sessionId)!.whenIdle()
    const events = ctx.sessions.get(sessionId)!.events
    expect(events.at(-1)?.type, JSON.stringify(events.slice(-4))).toBe('turn/end')
    expect(events.some(event => event.type === 'assistant/message' || event.type === 'request/header')).toBe(false)
    return events.filter(event => event.type === 'acp/message-delta').map(event => event.data.text)
  }
  return { ctx, api, starts, control, models, send, async dispose() {
    spawn.mockRestore()
    await ctx.fiber.dispose()
  } }
}

it('连接 Codex 产生独立持久渠道，选择只影响当前会话，重启恢复线程，断开后不回退', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'coding-acp-channel-')))
  let host: Awaited<ReturnType<typeof start>> | undefined
  try {
    host = await start(root, 'first-')
    const cwd = root
    expect((await host.api.create(rpc({ sessionId, cwd }))).result).toMatchObject({ ok: true })
    const original = (await host.models()).current
    expect(await host.control('connect')).toMatchObject({ ok: true, value: { program: 'codex' } })
    const group = (await host.models()).groups.find(row => row.kind === 'acp')
    expect(group).toMatchSnapshot('已连接的独立渠道')
    expect((await host.api.selectModel(rpc({ ...target, model: 'not-listed' }))).result.ok).toBe(false)
    expect((await host.models()).current).toEqual(original)
    expect((await host.api.selectModel(rpc(target))).result).toEqual({ ok: true, value: { selected: { provider, model: 'second' } } })
    const other = SessionId('ordinary-session')
    await host.api.create(rpc({ sessionId: other, cwd }))
    expect((await host.models(other)).current).toEqual(original)
    expect((await host.api.selectModel(rpc({ ...target, sessionId: other }))).result.ok).toBe(true)
    expect(await host.send('一')).toEqual(['first-2 / second / 1 / 一'])
    expect(await host.send('二')).toEqual(['first-2 / second / 1 / 一', 'first-2 / second / 2 / 二'])
    expect(host.starts).toEqual([join(root, 'acp'), cwd])
    const saved = await readFile(join(root, 'acp/channel.json'), 'utf8')
    expect(saved).not.toMatch(/fake|first-2|CODEX_PATH|token|password/)
    await host.dispose()
    host = await start(root, 'restart-')
    await vi.waitFor(() => { expect(host?.ctx.get('acpExecution')?.channel).toBeDefined() })
    expect(await host.models()).toMatchObject({ current: { provider, model: 'second' }, routable: true })
    // 还没发送首条消息的会话也要记得选择，且仍可切回原生。
    expect((await host.models(other)).current).toEqual({ provider, model: 'second' })
    expect((await host.api.selectModel(rpc({ sessionId: other, ...original }))).result.ok).toBe(true)
    expect(host.starts).toEqual([])
    expect(await host.send('三')).toEqual(['first-2 / second / 1 / 一', 'first-2 / second / 2 / 二', 'first-2 / second / 1 / 三'])
    expect(host.starts).toEqual([cwd])
    expect((await host.api.selectModel(rpc({ sessionId, ...original }))).result.ok).toBe(false)
    await host.control('disconnect')
    expect(await host.models()).toMatchObject({ current: { provider, model: 'second' }, routable: false })
    expect((await host.models()).groups.some(row => row.kind === 'acp')).toBe(false)
    expect((await host.api.prompt(rpc({ sessionId, mode: 'queue' as const,
      content: [{ type: 'text' as const, text: '不要投给默认模型' }] }))).result).toMatchObject({
      ok: false, error: { code: 'model-unavailable' },
    })
    await expect(readFile(join(root, 'acp/channel.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    await host.control('connect')
    expect((await host.models()).routable).toBe(true)
    expect((await host.send('四')).at(-1)).toBe('first-2 / second / 1 / 四')
    const asked: string[] = []
    const unsubscribe = host.ctx.on('approval/request', async (request) => {
      asked.push(`${request.agent.session.id}/${request.toolName}`)
      return 'allowed-once' as const
    }, { prepend: true })
    try {
      expect((await host.send('审批')).at(-1)).toBe('once')
      expect(asked).toEqual([`${sessionId}/codex_acp`])
    } finally { unsubscribe() }
  } finally {
    await host?.dispose()
    await rm(root, { recursive: true, force: true })
  }
}, 60_000)
