/**
 * 真实 Loader 装配守卫：acp-manager 经 WebServer 与 connection 依赖启动后，
 * 状态路由必须注册；卸载装配后路由随 WebServer 一起撤销。
 *
 * 手写 `ctx.plugin(...)` 只能验证服务构造函数，无法捕获 Loader 对包导出
 * 形状、依赖注入和配置表达式的误接线，因此这里使用测试专用 cordis.yml。
 */

import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import WebServer from 'coding-host-webserver'
import WebSocket from 'ws'
import type { SubprocessTerminalSpawnSpec } from 'coding-subprocess'
import * as AcpManager from '../src/index.ts'

const mocks = vi.hoisted(() => ({
  detect: vi.fn(),
  create: vi.fn(),
  status: vi.fn(),
  availableVersions: vi.fn(),
  install: vi.fn(),
}))

vi.mock('coding-acp-managed-install', () => ({
  detectSystemCli: mocks.detect,
  createManagedInstaller: mocks.create,
}))

interface ConnectionContext { provide(name: string, value: unknown): void }

/** 只提供 ACP 信任栅栏所需的连接拒绝器。 */
function applyConnection(ctx: ConnectionContext): void {
  ctx.provide('connection', { requestRejection: () => undefined })
}

let root: string | undefined
let context: Context | undefined

beforeEach(() => {
  mocks.detect.mockResolvedValue({ state: 'not-found' })
  mocks.status.mockResolvedValue({ program: 'opencode', state: 'not-installed' })
  mocks.install.mockResolvedValue({ program: 'opencode', state: 'ready', version: '1.19.6' })
  mocks.availableVersions.mockResolvedValue(['1.19.6'])
  mocks.create.mockReturnValue({ status: mocks.status, availableVersions: mocks.availableVersions, install: mocks.install })
})

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
  vi.clearAllMocks()
})

async function loadComposition(): Promise<{ ctx: Context; origin: string }> {
  root = await realpath(await mkdtemp(join(tmpdir(), 'coding-acp-manager-loader-')))
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, [
    '- id: connection',
    "  name: 'test-connection'",
    '- id: webserver',
    "  name: 'coding-host-webserver'",
    '  config:',
    "    host: '127.0.0.1'",
    '    port: 0',
    '- id: acp-manager',
    "  name: 'coding-acp-manager'",
    '  config:',
    `    root: ${JSON.stringify(root)}`,
    `    nodePath: ${JSON.stringify(process.execPath)}`,
    '    installTimeoutMs: 10000',
    '',
  ].join('\n'))

  const ctx = new Context()
  context = ctx
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['test-connection', { name: 'test-connection', apply: applyConnection }],
    ['coding-host-webserver', WebServer],
    ['coding-acp-manager', AcpManager],
  ])
  ctx.loader.internal = {
    version: 'v2',
    async import(specifier: string) {
      if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
      return modules.get(specifier)
    },
  } as unknown as NonNullable<typeof ctx.loader.internal>
  await ctx.loader.create({
    name: 'cordis:include',
    config: { path: pathToFileURL(configPath).href },
  })
  await ctx.loader.await()
  return { ctx, origin: `http://127.0.0.1:${String(ctx.webServer.port)}` }
}

describe('acp-manager 真实装配', () => {
  it('经 Loader 启动后注册状态路由', async () => {
    const { ctx, origin } = await loadComposition()
    expect(ctx.get('acpManager')).toBeDefined()
    const response = await fetch(`${origin}/api/acp/status`)
    expect(response.status).toBe(200)
    const payload = await response.json() as { ok?: unknown; value?: { programs?: unknown } }
    expect(payload.ok).toBe(true)
    expect(Array.isArray(payload.value?.programs)).toBe(true)
  })

  it('卸载后状态路由随 WebServer 撤销', async () => {
    const { ctx, origin } = await loadComposition()
    await ctx.fiber.dispose()
    context = undefined
    await expect(fetch(`${origin}/api/acp/status`)).rejects.toThrow()
  })

  it('装配后的 ACP 登录路由使用选中的 CLI 并在退出后回收终端', async () => {
    const { ctx, origin } = await loadComposition()
    mocks.status.mockResolvedValue({ program: 'opencode', state: 'ready', version: '1.19.6', executable: '/trusted/opencode' })
    const output = new PassThrough()
    output.end('provider authorization finished')
    const terminate = vi.fn(async () => {})
    const spawnTerminal = vi.fn(async (_spec: SubprocessTerminalSpawnSpec) => ({
      output, done: Promise.resolve({ exitCode: 0, signal: null }), terminate,
    }))
    ctx.provide('subprocess', { spawnTerminal } as never)
    const url = new URL('/api/acp/login', origin)
    url.protocol = 'ws:'
    const selection = { program: 'opencode', source: 'managed', profile: { kind: 'isolated' } }
    url.search = new URLSearchParams({ selection: JSON.stringify(selection), cols: '80', rows: '24' }).toString()
    const socket = new WebSocket(url, { origin })
    const frames: unknown[] = []
    try {
      socket.on('message', (data) => {
        const bytes = Array.isArray(data) ? Buffer.concat(data) : data instanceof ArrayBuffer ? Buffer.from(data) : data
        frames.push(JSON.parse(bytes.toString('utf8')) as unknown)
      })
      await vi.waitFor(() => { expect(frames).toContainEqual({ type: 'result', state: 'completed' }) })
      expect(frames).toContainEqual({ type: 'output', data: 'provider authorization finished' })
      expect(spawnTerminal).toHaveBeenCalledTimes(1)
      const spec = spawnTerminal.mock.calls[0]![0]
      expect(spec.argv).toEqual(expect.arrayContaining(['/trusted/opencode', 'auth', 'login']))
      expect(spec.env).toMatchObject({ XDG_DATA_HOME: join(root!, 'profiles', 'opencode', 'data') })
      expect(terminate).toHaveBeenCalledTimes(1)
    } finally { socket.terminate() }
  })
})
