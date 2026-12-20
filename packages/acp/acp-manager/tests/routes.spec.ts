// ACP 管理路由的真实 WebServer 安全边界与状态投影。

import { connect } from 'node:net'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import WebServer from 'coding-host-webserver'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  detect: vi.fn(),
  create: vi.fn(),
  status: vi.fn(),
  availableVersions: vi.fn(),
  install: vi.fn(),
  supported: vi.fn(() => true),
}))

vi.mock('coding-acp-managed-install', () => ({
  detectSystemCli: mocks.detect,
  createManagedInstaller: mocks.create,
}))
vi.mock('../src/platform.ts', () => ({ isSupportedPlatform: mocks.supported }))

import AcpManager from '../src/index.ts'
import { AcpChannels } from '../src/connections.ts'
import { channelId } from '../src/channel.ts'
import type { ManagedInstallOptions } from 'coding-acp-managed-install'

interface ResponseBody { readonly ok: boolean; readonly value?: unknown; readonly error?: string }

let ctx: Context | undefined
let root: string | undefined
let checks: ReturnType<typeof vi.fn>
let origin: string

async function boot(): Promise<void> {
  root = await realpath(await mkdtemp(join(tmpdir(), 'coding-acp-manager-route-')))
  ctx = new Context()
  checks = vi.fn((request: { readonly headers: Record<string, unknown> }) =>
    request.headers.origin === 'http://evil.example' ? 403 : undefined)
  ctx.provide('connection', { requestRejection: checks } as never)
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 }).await()
  await ctx.plugin(AcpManager, {
    root, nodePath: process.execPath, installTimeoutMs: 10_000, connectTimeoutMs: 10_000, metadataTimeoutMs: 10_000,
  }).await()
  origin = `http://127.0.0.1:${String(ctx.webServer.port)}`
}

async function request(path: string, init?: RequestInit): Promise<{ status: number; body: ResponseBody }> {
  const response = await fetch(origin + path, init)
  return { status: response.status, body: await response.json() as ResponseBody }
}

function post(body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: ResponseBody }> {
  return request('/api/acp/install', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}

async function rawHost(host: string): Promise<string> {
  const port = ctx?.webServer.port
  if (port === undefined) throw new Error('web server is not ready')
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => {
      socket.end([
        'GET /api/acp/status HTTP/1.1',
        `Host: ${host}`,
        'Connection: close',
        '',
        '',
      ].join('\r\n'))
    })
    let response = ''
    socket.on('data', (chunk) => { response += String(chunk) })
    socket.on('end', () => { resolve(response) })
    socket.on('error', reject)
  })
}

beforeEach(() => {
  mocks.detect.mockImplementation(async (program: string) => program === 'codex'
    ? { program, state: 'installed', version: '0.177.4' }
    : { program, state: 'not-found' })
  mocks.status.mockImplementation(async (program: string) => program === 'codex'
    ? { program, state: 'not-installed' }
    : { program: 'opencode', state: 'not-installed' })
  mocks.install.mockResolvedValue({ program: 'opencode', state: 'ready', version: '1.19.6', executable: '/private/bin/opencode' })
  mocks.availableVersions.mockImplementation(async (program: string) => program === 'codex' ? ['0.177.4'] : ['1.19.6'])
  mocks.create.mockReturnValue({ status: mocks.status, availableVersions: mocks.availableVersions, install: mocks.install })
  mocks.supported.mockReturnValue(true)
})

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
  vi.clearAllMocks()
})

describe('ACP manager routes', () => {
  it('projects system, managed and connection states without paths or raw errors', async () => {
    await boot()
    const response = await request('/api/acp/status')
    expect(response.status).toBe(200)
    expect(response.body.ok).toBe(true)
    expect(mocks.detect).toHaveBeenCalledWith('codex', expect.any(AbortSignal), process.execPath)
    expect(mocks.detect).toHaveBeenCalledWith('opencode', expect.any(AbortSignal), process.execPath)
    const value = response.body.value as { readonly programs: readonly unknown[] }
    const statusFor = (program: string): Record<string, unknown> | undefined =>
      value.programs.find((item): item is Record<string, unknown> =>
        item !== null && typeof item === 'object' && (item as Record<string, unknown>).program === program)
    expect(statusFor('codex')).toEqual({
      program: 'codex',
      system: { state: 'installed', version: '0.177.4' },
      managed: { state: 'not-installed' },
      availableVersions: ['0.177.4'], canInstall: true, canUpgrade: false,
      operation: 'idle', progress: null, connection: { state: 'available', source: 'system', version: '0.177.4' },
    })
    expect(statusFor('opencode')).toEqual({
      program: 'opencode',
      system: { state: 'not-found' },
      managed: { state: 'not-installed' },
      availableVersions: ['1.19.6'], canInstall: true, canUpgrade: false,
      operation: 'idle', progress: null, connection: { state: 'blocked', reason: 'cli-unavailable' },
    })
    expect(JSON.stringify(response.body)).not.toContain('/private/bin/opencode')
  })

  it('本机查询不等待网络，主动刷新只访问指定程序的官方版本', async () => {
    await boot()
    const local = await request('/api/acp/status?local=1')
    expect(local.body.ok).toBe(true)
    expect(mocks.availableVersions).not.toHaveBeenCalled()
    expect((await request('/api/acp/versions?program=other')).status).toBe(400)
    const result = await request('/api/acp/versions?program=opencode&refresh=1')
    expect(result.body).toEqual({ ok: true, value: { program: 'opencode', availableVersions: ['1.19.6'] } })
    expect(mocks.availableVersions).toHaveBeenCalledExactlyOnceWith('opencode', expect.any(AbortSignal), true)
    mocks.availableVersions.mockRejectedValueOnce(new Error('private-network-error'))
    const offline = await request('/api/acp/versions?program=codex')
    expect(offline.body).toEqual({ ok: true, value: { program: 'codex', availableVersions: [] } })
  })

  it('独立配置只由 Host 创建，拒绝其他来源、伪造路径与覆写命令', async () => {
    await boot()
    const change = (body: object) => request('/api/acp/profile', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const forbidden = await fetch(origin + '/api/acp/profile', {
      method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://evil.example' },
      body: JSON.stringify({ program: 'codex' }),
    })
    expect(forbidden.status).toBe(403)
    expect((await change({ program: 'codex', directory: '/tmp' })).status).toBe(400)
    expect((await change({ program: 'opencode', profile: { kind: 'isolated', command: 'other' } })).status).toBe(400)
    expect((await change({ program: 'codex', profile: { kind: 'default' } })).status).toBe(400)
    const path = join(root!, 'profiles', 'opencode')
    expect((await change({ program: 'opencode' })).body).toEqual({
      ok: true, value: { program: 'opencode', directory: path, dataHome: join(path, 'data') },
    })
    expect(mocks.detect).not.toHaveBeenCalled()
    expect(mocks.install).not.toHaveBeenCalled()
  })

  it('rejects methods, malformed bodies and unsupported programs before installation', async () => {
    await boot()
    expect((await request('/api/acp/install')).status).toBe(405)
    expect((await request('/api/acp/status', { method: 'POST', body: '{}' })).status).toBe(405)
    expect((await request('/api/acp/install', { method: 'POST', body: '{}' })).status).toBe(400)
    expect((await post({ program: 'opencode', version: '1.19.6', path: '/tmp/evil' })).status).toBe(400)
    expect((await post({ program: 'other', version: '1.19.6' })).status).toBe(400)
    expect((await post({ program: 'codex', version: '1.19.6' })).status).toBe(409)
    expect((await post({ program: 'opencode', version: '999.0.0' })).status).toBe(409)
    expect(mocks.install).not.toHaveBeenCalled()
  })

  it('requires JSON POST and enforces the loopback same-origin fence', async () => {
    await boot()
    expect((await request('/api/acp/install', { method: 'POST', body: '{}' })).status).toBe(400)
    const rejected = await fetch(origin + '/api/acp/install', {
      method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://evil.example' },
      body: JSON.stringify({ program: 'opencode', version: '1.19.6' }),
    })
    expect(rejected.status).toBe(403)
    expect(mocks.detect).not.toHaveBeenCalled()
    expect(mocks.install).not.toHaveBeenCalled()
    expect((await rawHost('evil.example')).match(/^HTTP\/1\.1 403/u)).not.toBeNull()
  })

  it('rejects oversized JSON bodies before parsing or installation', async () => {
    await boot()
    const response = await fetch(origin + '/api/acp/install', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ program: 'opencode', version: '1.19.6', padding: 'x'.repeat(20_000) }),
    })
    expect(response.status).toBe(413)
    expect(await response.json()).toEqual({ ok: false, error: 'invalid-request' })
    expect(mocks.install).not.toHaveBeenCalled()
  })

  it('仅安装已确认的官方发行版本，不返回可执行路径', async () => {
    await boot()
    const response = await post({ program: 'opencode', version: '1.19.6' })
    expect(response.status).toBe(200)
    expect(response.body).toEqual({
      ok: true,
      value: { program: 'opencode', managed: { state: 'ready', version: '1.19.6' } },
    })
    expect(mocks.install).toHaveBeenCalledWith('opencode', expect.any(AbortSignal), expect.any(Function), { version: '1.19.6', exact: false })
  })

  it('installs the managed Codex CLI while keeping its ACP connection state separate', async () => {
    mocks.install.mockResolvedValueOnce({ program: 'codex', state: 'ready', version: '0.177.4', executable: '/private/bin/codex' })
    await boot()
    const response = await post({ program: 'codex', version: '0.177.4' })
    expect(response.status).toBe(200)
    expect(response.body).toEqual({
      ok: true,
      value: { program: 'codex', managed: { state: 'ready', version: '0.177.4' } },
    })
    expect(mocks.install).toHaveBeenCalledWith('codex', expect.any(AbortSignal), expect.any(Function), { version: '0.177.4', exact: false })
    mocks.status.mockImplementation(async (program: string) => program === 'codex'
      ? { program, state: 'ready', version: '0.177.4', executable: '/private/bin/codex' }
      : { program: 'opencode', state: 'not-installed' })
    const status = await request('/api/acp/status')
    const codex = (status.body.value as { programs: readonly { program: string; managed: unknown; connection: unknown }[] }).programs
      .find(item => item.program === 'codex')
    expect(codex?.managed).toEqual({ state: 'ready', version: '0.177.4' })
    expect(codex?.connection).toEqual({ state: 'available', source: 'system', version: '0.177.4' })
  })

  it('uses the user-facing Codex version when installing the managed CLI', async () => {
    mocks.install.mockResolvedValueOnce({
      program: 'codex', state: 'ready', version: '0.177.4', executable: '/private/bin/codex',
    })
    await boot()
    const response = await post({ program: 'codex', version: '0.177.4' })
    expect(response.status).toBe(200)
    expect(response.body).toEqual({
      ok: true,
      value: { program: 'codex', managed: { state: 'ready', version: '0.177.4' } },
    })
    expect(mocks.install).toHaveBeenCalledWith('codex', expect.any(AbortSignal), expect.any(Function), { version: '0.177.4', exact: false })
  })

  it('projects a ready managed Codex CLI separately from its ACP connection state', async () => {
    mocks.status.mockImplementation(async (program: string) => program === 'codex'
      ? { program, state: 'ready', version: '0.177.4', executable: '/private/bin/codex' }
      : { program: 'opencode', state: 'not-installed' })
    await boot()
    const response = await request('/api/acp/status')
    expect(response.status).toBe(200)
    const value = response.body.value as { readonly programs: readonly Record<string, unknown>[] }
    expect(value.programs).toEqual(expect.arrayContaining([
      expect.objectContaining({
        program: 'codex',
        managed: { state: 'ready', version: '0.177.4' },
        connection: { state: 'available', source: 'system', version: '0.177.4' },
      }),
    ]))
    expect(JSON.stringify(response.body)).not.toContain('/private/bin/codex')
    expect(mocks.status).toHaveBeenCalledWith('codex', expect.any(AbortSignal))
  })

  it('指定版本在发布前用原配置握手，失败保留旧目录，成功原位刷新', async () => {
    await boot()
    const options = { program: 'opencode', source: 'managed', profile: { kind: 'isolated' } } as const
    const discovery = vi.spyOn(AcpChannels.prototype, 'discover').mockImplementation(async (input, _signal, candidate) => {
      expect(input).toEqual(options)
      if (candidate?.version === '1.20.0') throw new Error('模拟候选握手失败')
      const version = candidate?.version ?? '1.19.6'
      return {
        format: 1, profile: input.profile, images: true,
        info: { connectionId: channelId(input), program: input.program, source: input.source, version,
          models: [{ id: 'vendor/model', name: '目录 ' + version }] },
      }
    })
    try {
      const connected = await request('/api/acp/connect', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(options),
      })
      expect(connected.status).toBe(200)
      mocks.install.mockImplementation(async (program: string, _signal: AbortSignal, _progress: unknown, setup: ManagedInstallOptions) => {
        const candidate = { version: setup.version!, executable: '/private/new' }
        expect(setup.exact).toBe(true)
        await setup.verify!(candidate)
        return { program, state: 'ready', ...candidate }
      })
      const install = (version: string) => post({ program: 'opencode', version, exact: true })
      const modelName = () => ctx?.get('acpExecution')?.channels?.[0]?.models[0]?.name
      expect((await install('1.20.0')).status).toBe(500)
      expect(modelName()).toBe('目录 1.19.6')
      expect((await install('1.20.1')).status).toBe(200)
      expect(modelName()).toBe('目录 1.20.1')
      expect(ctx?.get('acpExecution')?.channels?.[0]?.connectionId).toBe('opencode-managed-isolated')
      expect(discovery).toHaveBeenCalledTimes(3)
      expect(mocks.availableVersions).not.toHaveBeenCalled()
    } finally {
      discovery.mockRestore()
      mocks.install.mockReset()
    }
  })

  it('serializes one install operation per program', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    mocks.install.mockImplementationOnce(async () => {
      await gate
      return { program: 'opencode', state: 'ready', version: '1.19.6', executable: '/private/bin/opencode' }
    })
    await boot()
    const first = post({ program: 'opencode', version: '1.19.6' })
    await vi.waitFor(() => { expect(mocks.install).toHaveBeenCalledTimes(1) })
    const second = await post({ program: 'opencode', version: '1.19.6' })
    expect(second.status).toBe(409)
    expect(second.body.error).toBe('busy')
    release()
    expect((await first).status).toBe(200)
  })

  it('在安装请求完成前投影阶段进度', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    mocks.install.mockImplementationOnce(async (
      _program: string,
      _signal: AbortSignal,
      onProgress: (progress: { phase: string; percent: number }) => void,
    ) => {
      onProgress({ phase: 'downloading', percent: 42 })
      await gate
      return { program: 'opencode', state: 'ready', version: '1.19.6', executable: '/private/bin/opencode' }
    })
    await boot()
    const first = post({ program: 'opencode', version: '1.19.6' })
    await vi.waitFor(() => { expect(mocks.install).toHaveBeenCalledTimes(1) })
    const status = await request('/api/acp/status')
    const opencode = (status.body.value as {
      programs: readonly { program: string; operation: string; progress: unknown }[]
    }).programs.find(item => item.program === 'opencode')
    expect(opencode).toMatchObject({
      program: 'opencode',
      operation: 'installing',
      progress: { phase: 'downloading', percent: 42 },
    })
    release()
    await expect(first).resolves.toMatchObject({ status: 200 })
  })
})
