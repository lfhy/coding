/** 通过真实 Loader 与 WebServer 组合覆盖认证路由、缓存、远端分流和 HMR 释放。 */

import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import FsLocal from 'coding-fs-local'
import WebServer from 'coding-host-webserver'
import type { NativeCommandRunner } from 'coding-native-command'
import { REMOTE_WORKSPACE_MARKER } from 'coding-subprocess'
import {
  createLaunchEnvironmentSnapshot, DSH_LAUNCH_ENVIRONMENT_KEY, type LaunchEnvironmentLayerInput,
} from 'coding-launch-environment'
import * as OpenInApp from '../src/index.ts'
import { internals } from '../src/internals.ts'
import type { OpenInAppLauncher } from '../src/resolver.ts'
import { OPEN_IN_APP_ATTACH_ROUTE } from '../src/shared.ts'

let root: string | undefined
let context: Context | undefined

interface FakeSession {
  readonly header: { readonly id: string; readonly cwd?: string }
}

const sessions = new Map<string, FakeSession>()
const agents = new Map<string, object>()

const trust: { rejection: 401 | 403 | undefined } = { rejection: undefined }

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
  internals.catalog = {}
  trust.rejection = undefined
  sessions.clear()
  agents.clear()
  vi.unstubAllEnvs()
})

function setSession(cwd: string | undefined, id = 'session'): FakeSession {
  const session: FakeSession = { header: { id, ...cwd === undefined ? {} : { cwd } } }
  sessions.set(id, session)
  return session
}

function pathTable(entries: Record<string, string> = {}): (name: string) => Promise<string | null> {
  return name => Promise.resolve(entries[name] ?? null)
}

function websocketStatus(url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url)
    socket.once('unexpected-response', (_request, response) => {
      const status = response.statusCode ?? 0
      response.resume()
      resolve(status)
    })
    socket.once('open', () => {
      socket.terminate()
      reject(new Error('upgrade unexpectedly succeeded'))
    })
    socket.once('error', () => { /* unexpected-response owns the status result. */ })
  })
}

async function attach(base: string, fileName: string, body: BodyInit, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${base}${OPEN_IN_APP_ATTACH_ROUTE}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/octet-stream',
      'x-session-id': 'session',
      'x-file-name': encodeURIComponent(fileName),
      ...headers,
    },
    body,
  })
}

async function boot(layers: readonly LaunchEnvironmentLayerInput[] = [], filesystem?: object): Promise<string> {
  internals.catalog = { env: {}, ...internals.catalog }
  root = await mkdtemp(join(tmpdir(), 'dsh-open-in-app-loader-'))
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, [
    ...filesystem === undefined ? [
      "- name: 'coding-fs-local'",
      '  config:',
      `    cwd: ${JSON.stringify(root)}`,
    ] : [],
    "- name: 'coding-host-webserver'",
    '  config:',
    "    host: '127.0.0.1'",
    '    port: 0',
    "- name: 'coding-host-open-in-app'",
    '  config:',
    '    probeTimeoutMs: 5000',
    '    iconTimeoutMs: 5000',
    '    launchWatchMs: 1000',
    '',
  ].join('\n'))

  context = new Context()
  setSession(root)
  if (filesystem !== undefined) context.provide('fs', filesystem as never)
  context.provide(DSH_LAUNCH_ENVIRONMENT_KEY, createLaunchEnvironmentSnapshot(layers))
  context.baseUrl = pathToFileURL(root).href + '/'
  context.provide('connection', { requestRejection: () => trust.rejection } as never)
  context.provide('sessions', { get: (id: string) => sessions.get(id) } as never)
  context.provide('agents', { get: (id: string) => agents.get(id) } as never)
  context.provide('fileLibrary', { saveUpload: () => Promise.reject(new Error('unexpected upload')) } as never)
  context.provide('subprocess', {
    resolveExecutable: () => Promise.reject(new Error('spec host resolves nothing')),
  } as never)
  await context.plugin(Loader)
  context.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['coding-fs-local', FsLocal],
    ['coding-host-webserver', WebServer],
    ['coding-host-open-in-app', OpenInApp],
  ])
  context.loader.internal = {
    version: 'v2',
    async import(specifier: string) {
      if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
      return modules.get(specifier)
    },
  } as unknown as NonNullable<typeof context.loader.internal>
  await context.loader.create({
    name: 'cordis:include',
    config: { path: pathToFileURL(configPath).href },
  })
  await context.loader.await()
  expect([...context.loader.entries()].filter(entry => entry.fiber === undefined && !entry.disabled)).toEqual([])
  return `http://127.0.0.1:${String(context.webServer.port)}`
}

function darwinFixture(home: string, launches: string[][]): void {
  const run: NativeCommandRunner = async (command, args) => {
    if (command === 'plutil') return { stdout: JSON.stringify({ CFBundleIconFile: 'AppIcon' }), stderr: '' }
    if (command === 'sips') {
      const out = args[args.length - 1]
      if (typeof out !== 'string') throw new Error('missing sips --out')
      await writeFile(out, 'png-bytes')
      return { stdout: '', stderr: '' }
    }
    throw new Error(`fixture rejects: ${command} ${args.join(' ')}`)
  }
  const launch: OpenInAppLauncher = (command, args) => {
    launches.push([command, ...args])
    return Promise.resolve()
  }
  internals.catalog = {
    platform: 'darwin',
    applicationRoots: [join(home, 'Applications')],
    run,
    launch,
    resolveExecutable: pathTable(),
  }
}

async function cursorBundle(home: string): Promise<void> {
  await mkdir(join(home, 'Applications', 'Cursor.app', 'Contents', 'Resources'), { recursive: true })
  await writeFile(join(home, 'Applications', 'Cursor.app', 'Contents', 'Resources', 'AppIcon.icns'), 'icns')
}

describe('open-in-app host routes (real Loader composition)', () => {
  it.each(['project-env', 'user-env'] as const)('ignores materialized SSH markers from %s', async (source) => {
    vi.stubEnv('SSH_CONNECTION', 'stale-connection')
    vi.stubEnv('SSH_TTY', '/dev/pts/stale')
    internals.catalog = {
      platform: 'darwin', applicationRoots: [], env: process.env,
      run: () => Promise.reject(new Error('fixture rejects')), resolveExecutable: pathTable(),
    }
    const base = await boot([{ source, values: { SSH_CONNECTION: 'stale-connection', SSH_TTY: '/dev/pts/stale' } }])

    expect(await (await fetch(`${base}/open-in-app/apps`)).json()).toEqual({ apps: ['finder', 'terminal'] })
  })

  it.each([
    { SSH_CONNECTION: '10.0.0.2 55000 10.0.0.9 22' },
    { SSH_TTY: '/dev/pts/3' },
  ])('returns an empty catalog and refuses icons and launches over SSH: %j', async (env) => {
    const run = vi.fn<NativeCommandRunner>()
    const launch = vi.fn<OpenInAppLauncher>()
    const resolveExecutable = vi.fn(pathTable())
    internals.catalog = { platform: 'darwin', env, run, launch, resolveExecutable }
    const base = await boot([{ source: 'process', values: env }])

    const apps = await fetch(`${base}/open-in-app/apps`)
    expect(apps.status).toBe(200)
    expect(await apps.json()).toEqual({ apps: [] })
    expect((await fetch(`${base}/open-in-app/icon/finder`)).status).toBe(404)
    const open = await fetch(`${base}/open-in-app/open`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ app: 'finder', path: root }),
    })
    expect(open.status).toBe(200)
    expect(await open.json()).toEqual({ ok: true, action: 'files' })
    expect(run).not.toHaveBeenCalled()
    expect(resolveExecutable).not.toHaveBeenCalled()
    expect(launch).not.toHaveBeenCalled()
  })

  it('keeps the function-plugin runtime surface to Loader exports', () => {
    expect(Object.keys(OpenInApp).sort()).toEqual(['Config', 'apply', 'inject', 'name'])
  })

  it('answers the connection rejection on every route, before any resolution runs', async () => {
    const run = vi.fn<NativeCommandRunner>()
    internals.catalog = { platform: 'darwin', run, resolveExecutable: pathTable() }
    const base = await boot()
    trust.rejection = 403
    expect((await fetch(`${base}/open-in-app/apps`)).status).toBe(403)
    expect((await fetch(`${base}/open-in-app/icon/finder`)).status).toBe(403)
    expect((await fetch(`${base}/open-in-app/open`, { method: 'POST' })).status).toBe(403)
    expect((await fetch(`${base}/open-in-app/target`, { method: 'POST' })).status).toBe(403)
    expect((await fetch(`${base}/open-in-app/files`, { method: 'POST' })).status).toBe(403)
    expect((await fetch(`${base}/open-in-app/search`, { method: 'POST' })).status).toBe(403)
    expect((await fetch(`${base}/open-in-app/locate`, { method: 'POST' })).status).toBe(403)
    expect((await fetch(`${base}/open-in-app/read`, { method: 'POST' })).status).toBe(403)
    expect((await fetch(`${base}/open-in-app/media`, { method: 'POST' })).status).toBe(403)
    expect((await fetch(`${base}/open-in-app/entry-action`, { method: 'POST' })).status).toBe(403)
    expect((await attach(base, 'denied.pptx', 'payload')).status).toBe(403)
    expect(run).not.toHaveBeenCalled()
    trust.rejection = 401
    expect((await fetch(`${base}/open-in-app/apps`)).status).toBe(401)
    trust.rejection = undefined
    expect((await fetch(`${base}/open-in-app/apps`)).status).toBe(200)
  })

  it('serves the resolved catalog, one cached icon, and launches from the same resolution', async () => {
    const launches: string[][] = []
    const home = await mkdtemp(join(tmpdir(), 'dsh-open-in-app-home-'))
    const workspace = join(home, 'workspace')
    await cursorBundle(home)
    await mkdir(workspace, { recursive: true })
    darwinFixture(home, launches)
    const base = await boot()
    try {
      const apps = await fetch(`${base}/open-in-app/apps`)
      expect(apps.status).toBe(200)
      expect(apps.headers.get('cache-control')).toBe('no-store')
      expect(await apps.json()).toEqual({ apps: ['finder', 'cursor', 'terminal'] })

      const icon = await fetch(`${base}/open-in-app/icon/cursor`)
      expect(icon.status).toBe(200)
      expect(icon.headers.get('content-type')).toBe('image/png')
      expect(await icon.text()).toBe('png-bytes')
      expect(await (await fetch(`${base}/open-in-app/icon/cursor`)).text()).toBe('png-bytes')

      expect((await fetch(`${base}/open-in-app/icon/nonesuch`)).status).toBe(404)

      const open = await fetch(`${base}/open-in-app/open`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ app: 'cursor', path: workspace }),
      })
      expect(open.status).toBe(200)
      expect(await open.json()).toEqual({ ok: true, action: 'launched' })
      expect(launches).toEqual([['open', '-a', join(home, 'Applications', 'Cursor.app'), workspace]])
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it('routes a Remote-SSH marker to the built-in file page without probing or launching apps', async () => {
    const run = vi.fn<NativeCommandRunner>()
    const launch = vi.fn<OpenInAppLauncher>()
    internals.catalog = { platform: 'win32', env: {}, run, launch, resolveExecutable: pathTable() }
    const base = await boot()
    const workspace = root as string
    await writeFile(join(workspace, REMOTE_WORKSPACE_MARKER), '{invalid-json')
    const invalidMarker = await fetch(`${base}/open-in-app/target`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: workspace }),
    })
    expect(invalidMarker.status).toBe(200)
    expect(await invalidMarker.json()).toEqual({ kind: 'files', apps: [] })

    await writeFile(join(workspace, REMOTE_WORKSPACE_MARKER), JSON.stringify({
      version: 2,
      remoteRoot: String.raw`C:\repo`,
      connectionId: 'connection-1',
      generation: 1,
    }))

    const target = await fetch(`${base}/open-in-app/target`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: workspace }),
    })
    expect(target.status).toBe(200)
    expect(await target.json()).toEqual({ kind: 'files', apps: [] })

    const open = await fetch(`${base}/open-in-app/open`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ app: 'explorer', path: workspace }),
    })
    expect(open.status).toBe(200)
    expect(await open.json()).toEqual({ ok: true, action: 'files' })
    expect(run).not.toHaveBeenCalled()
    expect(launch).not.toHaveBeenCalled()
  })

  it('lists local workspace files by provider-returned name segments and contains traversal', async () => {
    internals.catalog = { platform: 'aix', resolveExecutable: pathTable() }
    const base = await boot()
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-open-in-app-files-'))
    try {
      await mkdir(join(workspace, 'src'))
      await writeFile(join(workspace, 'README.md'), 'readme')
      await writeFile(join(workspace, 'src', 'index.ts'), 'source')
      setSession(workspace)
      const post = (segments: readonly string[]) => fetch(`${base}/open-in-app/files`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'session', segments }),
      })

      const top = await post([])
      const search = (query: string) => fetch(`${base}/open-in-app/search`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'session', query, includeHidden: false, respectGitignore: true, excludedPaths: [] }),
      })
      expect((await search('')).status).toBe(400)
      expect(await (await search('INDEX')).json()).toEqual({
        matches: [{ name: 'index.ts', type: 'file', segments: ['src', 'index.ts'], size: 6 }],
        truncated: false, incomplete: false,
      })
      expect(top.status).toBe(200)
      expect(await top.json()).toMatchObject({
        displayPath: workspace,
        entries: [
          { name: 'README.md', type: 'file', size: 6 },
          { name: 'src', type: 'directory' },
        ],
        truncated: false,
      })
      expect(await (await post(['src'])).json()).toMatchObject({
        displayPath: join(workspace, 'src'),
        entries: [{ name: 'index.ts', type: 'file', size: 6 }],
      })
      const preview = await fetch(`${base}/open-in-app/read`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'session', segments: ['README.md'] }),
      })
      expect(preview.status).toBe(200)
      const previewBody = await preview.json() as { version: string }
      expect(previewBody).toMatchObject({
        kind: 'text', format: 'markdown', text: 'readme', name: 'README.md', truncated: false,
      })
      expect(typeof previewBody.version).toBe('string')
      const save = (baseVersion: string, content: string) => fetch(`${base}/open-in-app/save`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'session', segments: ['README.md'], baseVersion, content }),
      })
      const saved = await save(previewBody.version, 'updated')
      expect(saved.status).toBe(200)
      const savedBody = await saved.json() as { version: string; operation: string }
      expect(savedBody.operation).toBe('update')
      expect(typeof savedBody.version).toBe('string')
      expect((await save(previewBody.version, 'stale')).status).toBe(409)
      const reread = await fetch(`${base}/open-in-app/read`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'session', segments: ['README.md'] }),
      })
      expect(await reread.json()).toMatchObject({ kind: 'text', text: 'updated', version: savedBody.version })
      await writeFile(join(workspace, 'index.html'), '<h1>hello</h1>')
      await writeFile(join(workspace, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
      const readByPath = async (path: string) => {
        const located = await fetch(`${base}/open-in-app/locate`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId: 'session', path }),
        })
        const locatedBody = await located.json() as { segments: readonly string[] }
        return fetch(`${base}/open-in-app/read`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId: 'session', segments: locatedBody.segments }),
        })
      }
      expect(await (await readByPath(join(workspace, 'index.html'))).json())
        .toMatchObject({ kind: 'text', format: 'html' })
      expect(await (await readByPath(join(workspace, 'icon.svg'))).json())
        .toMatchObject({ kind: 'text', format: 'svg' })
      const missingPreview = await fetch(`${base}/open-in-app/read`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'session', segments: ['missing.txt'] }),
      })
      expect(missingPreview.status).toBe(404)
      expect((await post(['..'])).status).toBe(404)
      expect((await post(['README.md'])).status).toBe(404)

      const locate = (sessionId: string, path: string): Promise<Response> => fetch(`${base}/open-in-app/locate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId, path }),
      })
      const relative = await locate('session', 'src/index.ts')
      expect(relative.status).toBe(200)
      expect(await relative.json()).toEqual({ segments: ['src', 'index.ts'] })
      const absolute = await locate('session', join(workspace, 'README.md'))
      expect(await absolute.json()).toEqual({ segments: ['README.md'] })
      // 工作区外、缺失、目录和越级路径都不给段链：预览只接受工作区根内的普通文件。
      expect((await locate('session', join(workspace, '..'))).status).toBe(404)
      expect((await locate('session', join(workspace, 'missing.txt'))).status).toBe(404)
      expect((await locate('session', 'src')).status).toBe(404)
      expect((await locate('session', '../outside.txt')).status).toBe(404)
      expect((await locate('missing', 'README.md')).status).toBe(404)
      setSession(undefined, 'no-cwd')
      expect((await locate('no-cwd', 'README.md')).status).toBe(409)
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  it('renames, moves and deletes workspace entries inside the bound workspace', async () => {
    internals.catalog = { platform: 'aix', resolveExecutable: pathTable() }
    const base = await boot()
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-open-in-app-mutate-'))
    try {
      await mkdir(join(workspace, 'src'))
      await writeFile(join(workspace, 'README.md'), 'readme')
      await writeFile(join(workspace, 'src', 'index.ts'), 'source')
      setSession(workspace)
      const post = (route: string, body: unknown): Promise<Response> => fetch(`${base}${route}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })

      const renamed = await post('/open-in-app/rename', { sessionId: 'session', segments: ['README.md'], name: 'NOTES.md' })
      expect(renamed.status).toBe(200)
      expect(await renamed.json()).toEqual({ segments: ['NOTES.md'], name: 'NOTES.md', type: 'file' })
      expect(await readFile(join(workspace, 'NOTES.md'), 'utf8')).toBe('readme')
      expect((await post('/open-in-app/rename', { sessionId: 'session', segments: ['NOTES.md'], name: 'src' })).status).toBe(409)
      expect((await post('/open-in-app/rename', { sessionId: 'session', segments: ['NOTES.md'], name: 'a/b' })).status).toBe(400)

      const moved = await post('/open-in-app/move', { sessionId: 'session', segments: ['NOTES.md'], directory: ['src'] })
      expect(moved.status).toBe(200)
      expect(await moved.json()).toEqual({ segments: ['src', 'NOTES.md'], name: 'NOTES.md', type: 'file' })
      expect(await readFile(join(workspace, 'src', 'NOTES.md'), 'utf8')).toBe('readme')
      expect((await post('/open-in-app/move', { sessionId: 'session', segments: ['src'], directory: ['src'] })).status).toBe(400)
      expect((await post('/open-in-app/move', { sessionId: 'session', segments: ['src', 'NOTES.md'], directory: ['missing'] })).status).toBe(404)

      // 目录未声明递归时拒绝，声明后整棵删除。
      expect((await post('/open-in-app/delete', { sessionId: 'session', segments: ['src'] })).status).toBe(400)
      const deletedFile = await post('/open-in-app/delete', { sessionId: 'session', segments: ['src', 'NOTES.md'] })
      expect(deletedFile.status).toBe(200)
      expect(await deletedFile.json()).toEqual({ type: 'file' })
      const deletedTree = await post('/open-in-app/delete', { sessionId: 'session', segments: ['src'], recursive: true })
      expect(deletedTree.status).toBe(200)
      expect(await deletedTree.json()).toEqual({ type: 'directory' })
      expect(await readdir(workspace)).toEqual([])
      expect((await post('/open-in-app/delete', { sessionId: 'session', segments: ['src'], recursive: true })).status).toBe(404)
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  it('streams video bytes and runs entry system actions on local workspaces', async () => {
    const run = vi.fn<NativeCommandRunner>(async () => ({ stdout: '', stderr: '' }))
    internals.catalog = { platform: 'darwin', run, resolveExecutable: pathTable() }
    const base = await boot()
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-open-in-app-media-'))
    try {
      await writeFile(join(workspace, 'intro.mp4'), Buffer.from([0, 1, 2, 3]))
      await writeFile(join(workspace, 'notes.txt'), 'plain')
      await mkdir(join(workspace, 'clips'))
      setSession(workspace)
      const json = { 'content-type': 'application/json' }
      const post = async (route: string, body: unknown): Promise<Response> =>
        await fetch(`${base}${route}`, { method: 'POST', headers: json, body: JSON.stringify(body) })

      const preview = await post('/open-in-app/read', { sessionId: 'session', segments: ['intro.mp4'] })
      expect(preview.status).toBe(200)
      expect(await preview.json()).toMatchObject({ kind: 'video', mime: 'video/mp4', truncated: false })

      const media = await post('/open-in-app/media', { sessionId: 'session', segments: ['intro.mp4'] })
      expect(media.status).toBe(200)
      expect(media.headers.get('content-type')).toBe('video/mp4')
      expect(media.headers.get('cache-control')).toBe('no-store')
      expect([...new Uint8Array(await media.arrayBuffer())]).toEqual([0, 1, 2, 3])
      // 非视频条目与越界请求都按协议错误回答，绝不回传文本内容。
      expect((await post('/open-in-app/media', { sessionId: 'session', segments: ['notes.txt'] })).status).toBe(400)
      expect((await post('/open-in-app/media', { sessionId: 'session', segments: ['clips'] })).status).toBe(400)

      // 系统动作交给本机打开器：reveal 走 Finder 定位，open 走默认应用。
      const revealed = await post('/open-in-app/entry-action', {
        sessionId: 'session', segments: ['intro.mp4'], action: 'reveal',
      })
      expect(revealed.status).toBe(200)
      expect(await revealed.json()).toEqual({ ok: true, action: 'launched' })
      expect(run.mock.calls.some(call => call[0] === 'open' && (call[1] as string[]).includes('-R'))).toBe(true)

      const opened = await post('/open-in-app/entry-action', {
        sessionId: 'session', segments: ['clips'], action: 'open',
      })
      expect(opened.status).toBe(200)
      expect(run.mock.calls.some(call => call[0] === 'open' && (call[1] as string[]).length === 1)).toBe(true)

      expect((await post('/open-in-app/entry-action', {
        sessionId: 'session', segments: ['intro.mp4'], action: 'delete',
      })).status).toBe(400)
      expect((await post('/open-in-app/entry-action', {
        sessionId: 'session', segments: ['missing.mp4'], action: 'open',
      })).status).toBe(404)
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  it('validates target and file-list wire payloads before touching platform capabilities', async () => {
    internals.catalog = { platform: 'aix', resolveExecutable: pathTable() }
    const base = await boot()
    const post = (route: string, value: unknown): Promise<Response> => fetch(`${base}${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(value),
    })
    expect((await fetch(`${base}/open-in-app/target`)).status).toBe(405)
    expect((await fetch(`${base}/open-in-app/files`)).status).toBe(405)
    expect((await fetch(`${base}/open-in-app/locate`)).status).toBe(405)
    expect((await fetch(`${base}/open-in-app/read`)).status).toBe(405)
    expect((await fetch(`${base}/open-in-app/save`)).status).toBe(405)
    expect((await fetch(`${base}/open-in-app/target`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: 'not-json',
    })).status).toBe(400)
    expect((await fetch(`${base}/open-in-app/files`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: 'not-json',
    })).status).toBe(400)
    expect((await fetch(`${base}/open-in-app/locate`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: 'not-json',
    })).status).toBe(400)
    expect((await fetch(`${base}/open-in-app/read`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: 'not-json',
    })).status).toBe(400)
    expect((await fetch(`${base}/open-in-app/save`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: 'not-json',
    })).status).toBe(400)

    for (const value of [null, [], { path: 7 }, { path: root, extra: true }]) {
      expect((await post('/open-in-app/target', value)).status).toBe(400)
    }
    for (const path of ['', 'relative', '/x\0y']) {
      expect((await post('/open-in-app/target', { path })).status).toBe(400)
    }
    expect((await post('/open-in-app/target', { path: join(root as string, 'missing') })).status).toBe(404)
    const local = await post('/open-in-app/target', { path: root })
    expect(local.status).toBe(200)
    expect(await local.json()).toEqual({ kind: 'local', apps: [] })

    const invalidFiles: unknown[] = [
      null,
      [],
      { sessionId: 7, segments: [] },
      { sessionId: 'session', segments: 'nope' },
      { sessionId: 'session', segments: [], root },
      { sessionId: 'session', segments: [], extra: true },
      { sessionId: 'session', segments: Array.from({ length: 65 }, () => 'x') },
      { sessionId: 'session', segments: [7] },
      { sessionId: 'session', segments: [''] },
      { sessionId: 'session', segments: ['x\0y'] },
      { sessionId: 'session', segments: ['x'.repeat(8_193)] },
      { sessionId: '', segments: [] },
      { sessionId: 'x\0y', segments: [] },
    ]
    for (const value of invalidFiles) {
      expect((await post('/open-in-app/files', value)).status).toBe(400)
    }
    expect((await post('/open-in-app/files', { sessionId: 'missing', segments: [] })).status).toBe(404)
    expect((await post('/open-in-app/read', { sessionId: 'session', segments: [] })).status).toBe(400)
    const invalidSaves: unknown[] = [
      null,
      [],
      { sessionId: 'session', segments: [], baseVersion: 'v1', content: 'x' },
      { sessionId: 'session', segments: ['a.txt'], baseVersion: '', content: 'x' },
      { sessionId: 'session', segments: ['a.txt'], baseVersion: 'v1', content: 1 },
      { sessionId: 'session', segments: ['a.txt'], baseVersion: 'v1', content: 'x\0y' },
      { sessionId: 'session', segments: ['a.txt'], baseVersion: 'v1', content: 'x', extra: true },
    ]
    for (const value of invalidSaves) {
      expect((await post('/open-in-app/save', value)).status).toBe(400)
    }

    const invalidPaths: unknown[] = [
      null,
      [],
      { sessionId: 7, path: root },
      { sessionId: 'session' },
      { sessionId: 'session', path: 7 },
      { sessionId: 'session', path: '' },
      { sessionId: 'session', path: '   ' },
      { sessionId: 'session', path: `x${String.fromCharCode(0)}y` },
      { sessionId: 'session', path: root, segments: [] },
      { sessionId: '', path: root },
      { sessionId: 'x\0y', path: root },
      { sessionId: 'session', path: 'x'.repeat(8_193) },
    ]
    for (const value of invalidPaths) {
      expect((await post('/open-in-app/locate', value)).status).toBe(400)
    }
    expect((await post('/open-in-app/locate', { sessionId: 'missing', path: root })).status).toBe(404)
  })

  it('traverses opaque provider targets without interpreting a Windows display path', async () => {
    const rootTarget = { targetKey: 'root', displayPath: String.raw`C:\repo` }
    const nestedTarget = { targetKey: 'nested', displayPath: String.raw`C:\repo\src` }
    const outsideTarget = { targetKey: 'outside', displayPath: String.raw`D:\outside` }
    const rootEntries = [
      { name: 'src', type: 'directory', target: nestedTarget },
      { name: 'outside', type: 'directory', target: outsideTarget },
      { name: 'plain.txt', type: 'file', target: { targetKey: 'plain', displayPath: String.raw`C:\repo\plain.txt` } },
      ...Array.from({ length: 1_998 }, (_, index) => ({
        name: `file-${String(index)}.txt`,
        type: 'file',
        target: { targetKey: `file-${String(index)}`, displayPath: String.raw`C:\repo\file-${String(index)}.txt` },
        size: index,
      })),
    ]
    const filesystem = {
      resolve: vi.fn(async (path: string) => {
        if (path.endsWith('throw')) throw new Error('provider offline')
        return rootTarget
      }),
      listDir: vi.fn(async (target: { targetKey: string }) => target.targetKey === 'nested'
        ? [{ name: 'index.ts', type: 'file', target: { targetKey: 'index', displayPath: String.raw`C:\repo\src\index.ts` }, size: 5 }]
        : rootEntries),
      contains: vi.fn((_root: unknown, target: { targetKey: string }) => target.targetKey !== 'outside'),
    }
    internals.catalog = { platform: 'aix', resolveExecutable: pathTable() }
    const base = await boot([], filesystem)
    setSession('/marker')
    setSession('/throw', 'throw-session')
    const post = (sessionId: string, segments: readonly string[]): Promise<Response> =>
      fetch(`${base}/open-in-app/files`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId, segments }),
      })

    const top = await post('session', [])
    expect(top.status).toBe(200)
    const topPayload = await top.json() as { displayPath: string; entries: unknown[]; truncated: boolean }
    expect(topPayload.displayPath).toBe(String.raw`C:\repo`)
    expect(topPayload.entries).toHaveLength(2_000)
    expect(topPayload.truncated).toBe(true)
    expect(await (await post('session', ['src'])).json()).toMatchObject({
      displayPath: String.raw`C:\repo\src`,
      entries: [{ name: 'index.ts', type: 'file', size: 5 }],
    })
    expect((await post('session', ['outside'])).status).toBe(404)
    expect((await post('session', ['missing'])).status).toBe(404)
    expect((await post('session', ['plain.txt'])).status).toBe(404)
    expect((await post('throw-session', [])).status).toBe(502)
  })

  it('locates a model path in the session execution world instead of reading it as a display path', async () => {
    const rootTarget = { targetKey: 'root', displayPath: '/remote/repo' }
    const nestedTarget = { targetKey: 'nested', displayPath: '/remote/repo/src' }
    const fileTarget = { targetKey: 'file', displayPath: '/remote/repo/src/index.ts' }
    const outsideTarget = { targetKey: 'outside', displayPath: '/remote/other/x.ts' }
    const filesystem = {
      resolve: vi.fn(async (path: string) => {
        if (path === '/marker') return rootTarget
        if (path === '/remote/repo/src/index.ts') return fileTarget
        if (path === '/remote/other/x.ts') return outsideTarget
        throw new Error('provider cannot resolve')
      }),
      listDir: vi.fn(async (target: { targetKey: string }) => target.targetKey === 'root'
        ? [{ name: 'src', type: 'directory', target: nestedTarget }]
        : [{ name: 'index.ts', type: 'file', target: fileTarget }]),
      contains: vi.fn((_root: unknown, target: { targetKey: string }) => target.targetKey !== 'outside'),
    }
    internals.catalog = { platform: 'aix', resolveExecutable: pathTable() }
    const base = await boot([], filesystem)
    setSession('/marker')
    const locate = (path: string): Promise<Response> => fetch(`${base}/open-in-app/locate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'session', path }),
    })
    const located = await locate('/remote/repo/src/index.ts')
    expect(located.status).toBe(200)
    expect(await located.json()).toEqual({ segments: ['src', 'index.ts'] })
    // 工作区外的远端路径、无法解析的路径都不给段链，也不回传 provider 诊断。
    expect((await locate('/remote/other/x.ts')).status).toBe(404)
    expect((await locate('/unresolvable')).status).toBe(404)
  })

  it('resolves the catalog once: list reads, menu opens, and launches share the pass', async () => {
    const launches: string[][] = []
    const home = await mkdtemp(join(tmpdir(), 'dsh-open-in-app-home-'))
    const workspace = join(home, 'workspace')
    await cursorBundle(home)
    await mkdir(workspace, { recursive: true })
    darwinFixture(home, launches)
    const resolveExecutable = vi.fn(pathTable())
    internals.catalog = { ...internals.catalog, resolveExecutable }
    const base = await boot()
    try {
      await fetch(`${base}/open-in-app/apps`)
      await fetch(`${base}/open-in-app/apps`)
      const open = await fetch(`${base}/open-in-app/open`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ app: 'cursor', path: workspace }),
      })
      expect(open.status).toBe(200)
      expect(launches).toHaveLength(1)
      expect(resolveExecutable).not.toHaveBeenCalled()
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it('refreshes one entry after a missing launcher and drops it when it no longer resolves', async () => {
    const home = await mkdtemp(join(tmpdir(), 'dsh-open-in-app-home-'))
    const workspace = join(home, 'workspace')
    await cursorBundle(home)
    await mkdir(workspace, { recursive: true })
    const attempts: string[][] = []
    const enoent = (): Promise<void> => Promise.reject(Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }))
    let launchOutcomes = [enoent, (): Promise<void> => Promise.resolve()]
    const launch: OpenInAppLauncher = (command, args) => {
      attempts.push([command, ...args])
      const next = launchOutcomes.shift()
      if (next === undefined) throw new Error('unexpected launch attempt')
      return next()
    }
    internals.catalog = {
      platform: 'darwin',
      applicationRoots: [join(home, 'Applications')],
      run: () => Promise.reject(new Error('fixture rejects')),
      launch,
      resolveExecutable: pathTable(),
    }
    const base = await boot()
    const openCursor = (): Promise<Response> => fetch(`${base}/open-in-app/open`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ app: 'cursor', path: workspace }),
    })
    try {
      expect((await openCursor()).status).toBe(200)
      expect(attempts).toHaveLength(2)

      await rm(join(home, 'Applications', 'Cursor.app'), { recursive: true, force: true })
      launchOutcomes = [enoent]
      expect((await openCursor()).status).toBe(502)
      expect(await (await fetch(`${base}/open-in-app/apps`)).json())
        .toEqual({ apps: ['finder', 'terminal'] })
      expect((await fetch(`${base}/open-in-app/icon/cursor`)).status).toBe(404)
      expect((await openCursor()).status).toBe(400)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it('rejects wrong methods, non-JSON content, malformed bodies, unknown apps, and bad paths', async () => {
    const launches: string[][] = []
    const home = await mkdtemp(join(tmpdir(), 'dsh-open-in-app-home-'))
    await cursorBundle(home)
    darwinFixture(home, launches)
    const base = await boot()
    try {
      const wrongMethodApps = await fetch(`${base}/open-in-app/apps`, { method: 'POST' })
      expect(wrongMethodApps.status).toBe(405)
      expect(wrongMethodApps.headers.get('allow')).toBe('GET')
      expect((await fetch(`${base}/open-in-app/icon/cursor`, { method: 'POST' })).status).toBe(405)
      const wrongMethodOpen = await fetch(`${base}/open-in-app/open`)
      expect(wrongMethodOpen.status).toBe(405)
      expect(wrongMethodOpen.headers.get('allow')).toBe('POST')

      const form = await fetch(`${base}/open-in-app/open`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: 'app=cursor',
      })
      expect(form.status).toBe(415)
      const smuggled = await fetch(`${base}/open-in-app/open`, {
        method: 'POST',
        headers: { 'content-type': 'text/plain;x=application/json' },
        body: JSON.stringify({ app: 'cursor', path: home }),
      })
      expect(smuggled.status).toBe(415)

      const post = (body: string): Promise<Response> => fetch(`${base}/open-in-app/open`, {
        method: 'POST',
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body,
      })
      expect((await post('not json')).status).toBe(400)
      expect((await post('7')).status).toBe(400)
      expect((await post('null')).status).toBe(400)
      expect((await post(JSON.stringify(['array'])) ).status).toBe(400)
      expect((await post(JSON.stringify({ app: 7, path: '/tmp' }))).status).toBe(400)
      expect((await post(JSON.stringify({ app: 'vscode', path: home }))).status).toBe(400)
      expect((await post(JSON.stringify({ app: 'nonesuch', path: home }))).status).toBe(400)
      expect((await post(JSON.stringify({ app: 'cursor', path: 'relative/dir' }))).status).toBe(400)
      expect((await post(JSON.stringify({ app: 'cursor', path: '' }))).status).toBe(400)
      expect((await post(JSON.stringify({ app: 'cursor', path: join(home, 'missing') }))).status).toBe(404)
      const oversize = await post(JSON.stringify({ app: 'cursor', path: '/'.padEnd(70_000, 'x') }))
      expect(oversize.status).toBe(413)
      expect(launches).toEqual([])
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it('reports a failed launcher as 502 and an empty catalog on a platform without entries', async () => {
    const home = await mkdtemp(join(tmpdir(), 'dsh-open-in-app-home-'))
    const workspace = join(home, 'workspace')
    await mkdir(workspace, { recursive: true })
    internals.catalog = {
      platform: 'darwin',
      applicationRoots: [join(home, 'Applications')],
      run: () => Promise.reject(new Error('down')),
      launch: () => Promise.reject(new Error('down')),
      resolveExecutable: pathTable(),
    }
    const base = await boot()
    try {
      const open = await fetch(`${base}/open-in-app/open`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ app: 'finder', path: workspace }),
      })
      expect(open.status).toBe(502)
      expect((await fetch(`${base}/open-in-app/icon/cursor`)).status).toBe(404)
    } finally {
      await rm(home, { recursive: true, force: true })
    }

    await context?.fiber.dispose()
    context = undefined
    internals.catalog = { platform: 'aix', resolveExecutable: pathTable() }
    const emptyBase = await boot()
    expect(await (await fetch(`${emptyBase}/open-in-app/apps`)).json()).toEqual({ apps: [] })
  })

  it('serves a Linux catalog resolved in-process and its desktop-entry SVG icon', async () => {
    const home = await mkdtemp(join(tmpdir(), 'dsh-open-in-app-home-'))
    const workspace = join(home, 'workspace')
    await mkdir(workspace, { recursive: true })
    const applications = join(home, '.local', 'share', 'applications')
    await mkdir(applications, { recursive: true })
    const svg = join(home, 'code.svg')
    await writeFile(svg, '<svg/>')
    await writeFile(join(applications, 'code.desktop'), `[Desktop Entry]\nExec=code\nIcon=${svg}\n`)
    const launches: string[][] = []
    const launch: OpenInAppLauncher = (command, args) => {
      launches.push([command, ...args])
      return Promise.resolve()
    }
    internals.catalog = {
      platform: 'linux',
      home,
      env: { XDG_DATA_DIRS: join(home, 'xdg-empty'), DISPLAY: ':0' },
      run: () => Promise.reject(new Error('fixture rejects')),
      launch,
      resolveExecutable: pathTable({ 'xdg-open': '/usr/bin/xdg-open', code: '/usr/bin/code' }),
    }
    const base = await boot()
    try {
      expect(await (await fetch(`${base}/open-in-app/apps`)).json())
        .toEqual({ apps: ['filemanager', 'vscode'] })
      const icon = await fetch(`${base}/open-in-app/icon/vscode`)
      expect(icon.status).toBe(200)
      expect(icon.headers.get('content-type')).toBe('image/svg+xml')
      expect(await icon.text()).toBe('<svg/>')
      expect((await fetch(`${base}/open-in-app/icon/filemanager`)).status).toBe(404)

      const open = await fetch(`${base}/open-in-app/open`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ app: 'vscode', path: workspace }),
      })
      expect(open.status).toBe(200)
      expect(launches).toEqual([['/usr/bin/code', workspace]])
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it('answers 400 when the connection dies mid-body', async () => {
    internals.catalog = { platform: 'aix', resolveExecutable: pathTable() }
    const base = await boot()
    const port = Number(new URL(base).port)
    const status = await new Promise<string>((resolve, reject) => {
      const socket = connect(port, '127.0.0.1', () => {
        socket.write([
          'POST /open-in-app/open HTTP/1.1',
          'host: 127.0.0.1',
          'content-type: application/json',
          'content-length: 100',
          '',
          '{"app":',
        ].join('\r\n'))
        setTimeout(() => { socket.destroy() }, 50)
      })
      let answer = ''
      socket.on('data', (chunk) => { answer += String(chunk) })
      socket.on('close', () => { resolve(answer) })
      socket.on('error', reject)
    })
    expect(status === '' || status.startsWith('HTTP/1.1 400')).toBe(true)
    expect((await fetch(`${base}/open-in-app/apps`)).status).toBe(200)
  })

  it('resolves PATH names through the composition subprocess capability when the seam does not override it', async () => {
    internals.catalog = {
      platform: 'linux',
      env: { XDG_DATA_DIRS: '/nonexistent-xdg' },
      home: '/nonexistent-home',
      run: () => Promise.reject(new Error('fixture rejects')),
    }
    const base = await boot()
    expect(await (await fetch(`${base}/open-in-app/apps`)).json()).toEqual({ apps: [] })
  })

  it('removes every route when the plugin row is disposed (HMR safety)', async () => {
    internals.catalog = { platform: 'aix', resolveExecutable: pathTable() }
    const base = await boot()
    expect((await fetch(`${base}/open-in-app/apps`)).status).toBe(200)
    const entry = [...(context as Context).loader.entries()]
      .find(candidate => candidate.options.name === 'coding-host-open-in-app')
    await entry?.fiber?.dispose()
    expect((await fetch(`${base}/open-in-app/apps`)).status).toBe(404)
    expect((await fetch(`${base}/open-in-app/icon/cursor`)).status).toBe(404)
    expect((await fetch(`${base}/open-in-app/open`, { method: 'POST' })).status).toBe(404)
    expect((await fetch(`${base}/open-in-app/target`, { method: 'POST' })).status).toBe(404)
    expect((await fetch(`${base}/open-in-app/files`, { method: 'POST' })).status).toBe(404)
    expect((await fetch(`${base}/open-in-app/locate`, { method: 'POST' })).status).toBe(404)
    expect((await fetch(`${base}/open-in-app/read`, { method: 'POST' })).status).toBe(404)
    expect((await attach(base, 'released.pptx', 'payload')).status).toBe(404)
  })

  it('dispatches the registered no-server terminal upgrade route', async () => {
    internals.catalog = { platform: 'aix', resolveExecutable: pathTable() }
    const base = await boot()
    const url = `${base.replace('http://', 'ws://')}/open-in-app/terminal?sessionId=missing&cols=80&rows=24`
    await expect(websocketStatus(url)).resolves.toBe(404)
  })
})
