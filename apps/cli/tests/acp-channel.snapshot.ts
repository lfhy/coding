/** 验证已装配的会话目录、真实 ACP 子进程协议、磁盘重启与远端续聊。 */
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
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
  resolveSystemCliExecutable: async (program: string) => '/fake/' + program,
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
    const opencode = spec.argv[0] === '/fake/opencode'
    if (opencode) {
      expect(spec.argv.slice(1)).toEqual(['acp', '--hostname', '127.0.0.1', '--port', '0', '--mdns=false', '--pure'])
      expect(spec.env?.OPENCODE_SERVER_PASSWORD).toBeTruthy()
      expect(spec.env?.CODEX_PATH).toBeUndefined()
    } else if (spec.env?.CODEX_PATH !== '/fake/codex') throw new Error('测试不会执行其他程序')
    starts.push(spec.cwd)
    return spawnSubprocess({ ...spec, argv: [process.execPath, fixture],
      env: { MOCK_NEW_THREAD: prefix + String(starts.length), MOCK_PROGRAM: opencode ? 'opencode' : 'codex' } })
  })
  await ctx.plugin(AcpManager, { root: join(root, 'acp'), nodePath: process.execPath, installTimeoutMs: 10000, connectTimeoutMs: 10000,
    loginTimeoutMs: 10000, metadataTimeoutMs: 10000 }).await()
  const control = async (action: 'connect' | 'disconnect', program = 'codex', profile?: object, expected = 200) => {
    const response = await fetch(`http://127.0.0.1:${ctx.webServer.port}/api/acp/${action}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ program, ...action === 'connect' ? { source: 'system', profile } : {} }),
    })
    expect(response.status).toBe(expected)
    return response.json() as Promise<unknown>
  }
  const api = ctx.apiProxy.sessions
  const models = async (id = sessionId) => {
    const { result } = await api.models(rpc({ sessionId: id }))
    if (!result.ok) throw new Error(result.error.message)
    return result.value
  }
  const send = async (text: string, id = sessionId) => {
    const reply = await api.prompt(rpc({ sessionId: id, mode: 'queue' as const, content: [{ type: 'text' as const, text }] }))
    expect(reply.result).toMatchObject({ ok: true })
    await ctx.agents.get(id)!.whenIdle()
    const events = ctx.sessions.get(id)!.events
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
    await vi.waitFor(() => { expect(host?.ctx.get('acpExecution')?.channels).toHaveLength(1) })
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

it('两个 ACP 程序独立连接和恢复，切换配置或断开不会误投另一个渠道', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'coding-acp-multi-')))
  const other = SessionId('opencode-session')
  const open = { sessionId: other, provider: 'acp:opencode-system', model: 'local/second' }
  let host: Awaited<ReturnType<typeof start>> | undefined
  try {
    host = await start(root, 'original-')
    await host.api.create(rpc({ sessionId, cwd: root }))
    const native = (await host.models()).current
    await host.control('connect')
    await host.control('connect', 'opencode')
    const groups = (await host.models()).groups.filter(row => row.kind === 'acp')
    expect(groups).toMatchSnapshot('按程序分组的 ACP 目录')
    await host.api.create(rpc({ sessionId: other, cwd: root }))
    expect((await host.models(other)).current).toEqual(native)
    expect((await host.api.selectModel(rpc({ ...open, model: 'second' }))).result.ok).toBe(false)
    expect((await host.api.selectModel(rpc(target))).result.ok).toBe(true)
    expect((await host.api.selectModel(rpc(open))).result.ok).toBe(true)
    expect(await host.send('Codex')).toEqual(['original-3 / second / 1 / Codex'])
    expect(await host.send('OpenCode', other)).toEqual(['original-4 / local/second / 1 / OpenCode'])
    await host.dispose()
    host = await start(root, 'restart-')
    await vi.waitFor(() => { expect(host?.ctx.get('acpExecution')?.channels).toHaveLength(2) })
    expect(host.starts).toEqual([])
    expect((await host.models(other)).current).toEqual({ provider: open.provider, model: open.model })
    expect((await host.send('继续', other)).at(-1)).toBe('original-4 / local/second / 1 / 继续')
    expect((await host.send('恢复')).at(-1)).toBe('original-3 / second / 1 / 恢复')
    await host.control('disconnect')
    expect((await host.models()).routable).toBe(false)
    expect((await host.models(other)).routable).toBe(true)
    expect((await host.send('下一轮', other)).at(-1)).toBe('original-4 / local/second / 2 / 下一轮')
    expect(host.starts).toHaveLength(2)
    const directory = join(root, 'private-profile')
    await host.control('connect', 'opencode', { kind: 'directory', directory }, 500)
    expect((await host.models(other)).routable).toBe(true)
    await mkdir(directory, { mode: 0o700 })
    await writeFile(join(directory, 'opencode.json'), '{"provider":{"local":{"key":"private-value"}}}')
    await host.control('connect', 'opencode', { kind: 'directory', directory })
    expect((await host.models(other)).routable).toBe(false)
    const changed = (await host.models(other)).groups.find(row => row.kind === 'acp')
    expect(changed?.id).toMatch(/^acp:opencode-system-dir-/)
    expect(JSON.stringify(changed)).not.toContain(directory)
    expect(await readFile(join(root, 'acp/opencode-channel.json'), 'utf8')).not.toContain('private-value')
    await host.dispose()
    host = await start(root, 'profile-')
    await vi.waitFor(() => { expect(host?.ctx.get('acpExecution')?.channels).toHaveLength(1) })
    expect((await host.models(other)).groups.find(row => row.kind === 'acp')?.id).toBe(changed?.id)
    await host.control('connect', 'opencode', { kind: 'default' })
    expect((await host.send('切回', other)).at(-1)).toBe('original-4 / local/second / 1 / 切回')
    const asked: string[] = []
    const stop = host.ctx.on('approval/request', async (request) => {
      asked.push(request.toolName)
      return 'allowed-once' as const
    }, { prepend: true })
    try {
      expect((await host.send('审批', other)).at(-1)).toBe('once')
      expect(asked).toEqual(['opencode_acp'])
    } finally { stop() }
  } finally {
    await host?.dispose()
    await rm(root, { recursive: true, force: true })
  }
}, 60_000)
