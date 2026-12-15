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
  RELEASES: {
    opencode: { version: '1.19.6' },
  },
  detectSystemCli: mocks.detect,
  createManagedInstaller: mocks.create,
}))
vi.mock('../src/platform.ts', () => ({ isSupportedPlatform: mocks.supported }))

import AcpManager from '../src/index.ts'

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
  await ctx.plugin(AcpManager, { root, nodePath: process.execPath, installTimeoutMs: 10_000 }).await()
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
      operation: 'idle', progress: null, connection: { state: 'blocked', reason: 'opencode-runtime-unverified' },
    })
    expect(JSON.stringify(response.body)).not.toContain('/private/bin/opencode')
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

  it('installs only a fixed release and never returns the executable path', async () => {
    await boot()
    const response = await post({ program: 'opencode', version: '1.19.6' })
    expect(response.status).toBe(200)
    expect(response.body).toEqual({
      ok: true,
      value: { program: 'opencode', managed: { state: 'ready', version: '1.19.6' } },
    })
    expect(mocks.install).toHaveBeenCalledWith('opencode', expect.any(AbortSignal), expect.any(Function))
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
    expect(mocks.install).toHaveBeenCalledWith('codex', expect.any(AbortSignal), expect.any(Function))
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
    expect(mocks.install).toHaveBeenCalledWith('codex', expect.any(AbortSignal), expect.any(Function))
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
