/** Controller 的目标缓存、本地启动和工作台 wire 校验。 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionId } from 'coding-session/types'
import {
  OpenInAppController,
  WORKBENCH_CHOICE_ID,
  resolveOpenChoice,
} from '../src/client/controller.ts'
import type { OpenInAppRoutes } from '../src/client/wire.ts'

afterEach(() => {
  vi.unstubAllGlobals()
})

const SESSION = 'session-1' as SessionId
const ROUTES: OpenInAppRoutes = {
  files: '/open-in-app/files',
  search: '/open-in-app/search',
  locate: '/open-in-app/locate',
  readFile: '/open-in-app/files/read',
  media: '/open-in-app/media',
  entryAction: '/open-in-app/entry-action',
  saveFile: '/open-in-app/files/save',
  rename: '/open-in-app/rename',
  move: '/open-in-app/move',
  remove: '/open-in-app/delete',
  terminal: '/open-in-app/terminal',
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status })
}

describe('OpenInAppController targets', () => {
  it('starts without a platform-specific choice', () => {
    const controller = new OpenInAppController(async () => jsonResponse({ kind: 'files', apps: [] }), ROUTES)
    expect(controller.choice.getSnapshot()).toBe('')
    expect(controller.targets.getSnapshot()).toEqual({})
  })

  it('coalesces one path, caches settled targets, and loads another path independently', async () => {
    const fetcher = vi.fn(async (_input: string | URL, init?: RequestInit) => {
      const rawBody = init?.body
      if (typeof rawBody !== 'string') throw new Error('missing request body')
      const path = JSON.parse(rawBody) as { path: string }
      return path.path === '/remote'
        ? jsonResponse({ kind: 'files', apps: [] })
        : jsonResponse({ kind: 'local', apps: ['finder'] })
    })
    const controller = new OpenInAppController(fetcher, ROUTES)
    await Promise.all([controller.load('/local'), controller.load('/local')])
    await controller.load('/local')
    await controller.load('/remote')
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(controller.targets.getSnapshot()).toEqual({
      '/local': { kind: 'local', apps: ['finder'] },
      '/remote': { kind: 'files', apps: [] },
    })
  })

  it('publishes unavailable for HTTP, transport, and malformed target failures', async () => {
    const cases = [
      async () => jsonResponse({}, 500),
      async () => { throw new Error('down') },
      async () => jsonResponse([]),
      async () => jsonResponse({ kind: 'local', apps: ['finder', 7] }),
      async () => jsonResponse({ kind: 'files', apps: ['unexpected'] }),
    ]
    for (const [index, fetcher] of cases.entries()) {
      const path = `/w/${String(index)}`
      const controller = new OpenInAppController(fetcher, ROUTES)
      await controller.load(path)
      expect(controller.targets.getSnapshot()[path]).toEqual({ kind: 'unavailable' })
    }
  })

  it('uses the page origin, the default fetcher, and the internal Host under a null origin', async () => {
    vi.stubGlobal('location', { origin: 'http://dsh.example:8080' })
    const fetcher = vi.fn(async (_input: string | URL, _init?: RequestInit) => jsonResponse({ kind: 'files', apps: [] }))
    vi.stubGlobal('fetch', fetcher)
    await new OpenInAppController(undefined, ROUTES).load('/w')
    expect(String(fetcher.mock.calls[0]?.[0])).toBe('http://dsh.example:8080/open-in-app/target')

    vi.stubGlobal('location', { origin: 'null' })
    const fallbackFetch = vi.fn(async (_input: string | URL, _init?: RequestInit) => jsonResponse({ kind: 'files', apps: [] }))
    await new OpenInAppController(fallbackFetch, ROUTES).load('/w')
    expect(String(fallbackFetch.mock.calls[0]?.[0])).toBe('http://dsh.internal/open-in-app/target')
  })
})

describe('OpenInAppController local actions', () => {
  it('persists and restores the chosen application', () => {
    const values = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value) },
    })
    const controller = new OpenInAppController(async () => jsonResponse({}), ROUTES)
    controller.choose('cursor')
    expect(controller.choice.getSnapshot()).toBe('cursor')
    expect(values.get('dsh.open-in-app.choice')).toBe('"cursor"')
    expect(new OpenInAppController(async () => jsonResponse({}), ROUTES).choice.getSnapshot()).toBe('cursor')
  })

  it.each(['launched', 'files'] as const)('posts launch data and returns the %s action', async (action) => {
    const fetcher = vi.fn(async (_input: string | URL, _init?: RequestInit) => jsonResponse({ ok: true, action }))
    const controller = new OpenInAppController(fetcher, ROUTES)
    await expect(controller.launch('cursor', '/w/dir')).resolves.toBe(action)
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ app: 'cursor', path: '/w/dir' }),
    })
  })

  it('rejects failed, primitive, and malformed launch responses', async () => {
    await expect(new OpenInAppController(async () => jsonResponse({}, 404), ROUTES)
      .launch('cursor', '/w')).rejects.toThrow('open failed: HTTP 404')
    await expect(new OpenInAppController(async () => jsonResponse('bad'), ROUTES)
      .launch('cursor', '/w')).rejects.toThrow('invalid response')
    await expect(new OpenInAppController(async () => jsonResponse({ ok: true, action: 'other' }), ROUTES)
      .launch('cursor', '/w')).rejects.toThrow('invalid launch result')
  })
})

describe('OpenInAppController workspace files', () => {
  it('搜索校验命中项的名称和每一段路径，并传递取消信号', async () => {
    const signal = new AbortController().signal
    const options = { query: 'readme', excludedPaths: ['build'], includeHidden: false, respectGitignore: true }
    const match = { name: 'README', type: 'file', segments: ['src', 'README'] }
    const answer = { matches: [match], truncated: false, incomplete: true }
    const fetcher = vi.fn(async () => jsonResponse(answer))
    await expect(new OpenInAppController(fetcher, ROUTES).searchFiles(SESSION, options, signal)).resolves.toEqual(answer)
    expect(fetcher).toHaveBeenCalledWith(expect.any(URL), expect.objectContaining({
      method: 'POST', signal, body: JSON.stringify({ ...options, sessionId: SESSION }),
    }))
    for (const bad of [null, { ...answer, truncated: 2 }, { ...answer, matches: [null] },
      ...[[], ['src', 'other'], ['..', 'README'], ['a/b', 'README'], [2, 'README']].map(segments =>
        ({ ...answer, matches: [{ ...match, segments }] }))]) {
      await expect(new OpenInAppController(async () => jsonResponse(bad), ROUTES).searchFiles(SESSION, options, signal))
        .rejects.toThrow()
    }
    await expect(new OpenInAppController(async () => jsonResponse({}, 504), ROUTES).searchFiles(SESSION, options, signal))
      .rejects.toThrow('HTTP 504')
  })

  it('posts only sessionId plus provider segments and validates entries', async () => {
    const fetcher = vi.fn(async (_input: string | URL, _init?: RequestInit) => jsonResponse({
      displayPath: 'C:\\work\\src',
      entries: [
        { name: 'nested', type: 'directory' },
        { name: 'main.ts', type: 'file', size: 42 },
        { name: 'socket', type: 'other' },
      ],
      truncated: false,
    }))
    const controller = new OpenInAppController(fetcher, ROUTES)
    const abort = new AbortController()
    await expect(controller.listFiles(SESSION, ['src'], abort.signal)).resolves.toEqual({
      path: 'C:\\work\\src',
      entries: [
        { name: 'nested', type: 'directory', segments: ['src', 'nested'] },
        { name: 'main.ts', type: 'file', size: 42, segments: ['src', 'main.ts'] },
        { name: 'socket', type: 'other', segments: ['src', 'socket'] },
      ],
      truncated: false,
    })
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ sessionId: SESSION, segments: ['src'] }),
      signal: abort.signal,
    })
  })

  it('rejects failed and malformed directory responses', async () => {
    await expect(new OpenInAppController(async () => jsonResponse({}, 502), ROUTES)
      .listFiles(SESSION, [])).rejects.toThrow('workspace files failed: HTTP 502')
    for (const payload of [
      { displayPath: 7, entries: [], truncated: false },
      { displayPath: '/w', entries: [], truncated: 'no' },
      { displayPath: '/w', entries: null, truncated: false },
    ]) {
      await expect(new OpenInAppController(async () => jsonResponse(payload), ROUTES)
        .listFiles(SESSION, [])).rejects.toThrow('invalid directory listing')
    }
    for (const entry of [
      null,
      [],
      { name: 7, type: 'file' },
      { name: 'x', type: 'socket' },
      { name: 'x', type: 'file', size: '7' },
      { name: 'x', type: 'file', size: 1.5 },
      { name: 'x', type: 'file', size: -1 },
    ]) {
      await expect(new OpenInAppController(async () => jsonResponse({
        displayPath: '/w', entries: [entry], truncated: false,
      }), ROUTES).listFiles(SESSION, [])).rejects.toThrow('invalid directory entry')
    }
  })

  it('validates every file content variant and posts provider segments', async () => {
    const cases = [
      [{ kind: 'text', format: 'markdown', text: '# title' }, { kind: 'markdown', text: '# title' }],
      [{ kind: 'text', format: 'text', text: 'a\nb' }, { kind: 'text', text: 'a\nb' }],
      [{ kind: 'text', format: 'code', text: 'const a = 1' }, { kind: 'code', text: 'const a = 1' }],
      [{ kind: 'text', format: 'html', text: '<h1>hello</h1>' }, { kind: 'html', text: '<h1>hello</h1>' }],
      [{ kind: 'text', format: 'svg', text: '<svg/>' }, { kind: 'svg', text: '<svg/>' }],
      [{ kind: 'image', mime: 'image/png', dataBase64: 'AAAA' }, { kind: 'image', mimeType: 'image/png', data: 'AAAA' }],
      [{ kind: 'video', mime: 'video/mp4' }, { kind: 'video', mimeType: 'video/mp4' }],
      [{ kind: 'unsupported', reason: 'binary' }, { kind: 'unsupported', reason: 'binary' }],
      [{ kind: 'unsupported', reason: 'too-large' }, { kind: 'unsupported', reason: 'too-large' }],
    ] as const
    for (const [host, content] of cases) {
      const fetcher = vi.fn(async (_input: string | URL, _init?: RequestInit) => jsonResponse({
        displayPath: '/w/file', name: 'file', truncated: false, version: 'v1', ...host,
      }))
      const controller = new OpenInAppController(fetcher, ROUTES)
      const abort = new AbortController()
      await expect(controller.readFile(SESSION, ['file'], abort.signal)).resolves.toEqual({
        path: '/w/file', version: 'v1', content,
      })
      expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
        body: JSON.stringify({ sessionId: SESSION, segments: ['file'] }),
        signal: abort.signal,
      })
    }
  })

  it('derives a case-insensitive syntax hint from the Host filename without trusting its path', async () => {
    for (const [name, language] of [
      ['App.TSX', 'tsx'], ['Theme.CSS', 'css'], ['build.YML', 'yaml'],
      ['main.kt', 'kotlin'], ['header.hpp', 'cpp'], ['Makefile', undefined],
    ] as const) {
      const controller = new OpenInAppController(async () => jsonResponse({
        displayPath: '/w/unrelated', name, truncated: false, version: 'v1',
        kind: 'text', format: 'code', text: 'const a = 1\n',
      }), ROUTES)
      await expect(controller.readFile(SESSION, [name])).resolves.toEqual({
        path: '/w/unrelated', version: 'v1', content: {
          kind: 'code', text: 'const a = 1\n', ...(language === undefined ? {} : { language }),
        },
      })
    }
  })

  it('rejects failed and malformed file responses', async () => {
    await expect(new OpenInAppController(async () => jsonResponse({}, 500), ROUTES)
      .readFile(SESSION, [])).rejects.toThrow('workspace file failed: HTTP 500')
    const invalid = [
      { displayPath: 1, name: 'x', truncated: false, version: 'v1', kind: 'text', format: 'text', text: 'x' },
      { displayPath: '/w', name: 1, truncated: false, version: 'v1', kind: 'text', format: 'text', text: 'x' },
      { displayPath: '/w', name: 'x', truncated: 'no', version: 'v1', kind: 'text', format: 'text', text: 'x' },
      { displayPath: '/w', name: 'x', truncated: false, kind: 'text', format: 'text', text: 'x' },
      { displayPath: '/w', name: 'x', truncated: false, version: '', kind: 'text', format: 'text', text: 'x' },
      { displayPath: '/w', name: 'x', truncated: false, version: 'v1', kind: 'text', format: 'unknown', text: 'x' },
      { displayPath: '/w', name: 'x', truncated: false, version: 'v1', kind: 'text', format: 'code', text: 1 },
      { displayPath: '/w', name: 'x', truncated: false, version: 'v1', kind: 'image', mime: 'text/html', dataBase64: 'x' },
      { displayPath: '/w', name: 'x', truncated: false, version: 'v1', kind: 'image', mime: 'image/png', dataBase64: 1 },
      { displayPath: '/w', name: 'x', truncated: false, version: 'v1', kind: 'unsupported', reason: 'other' },
      { displayPath: '/w', name: 'x', truncated: false, version: 'v1', kind: 'unknown' },
    ]
    for (const payload of invalid) {
      await expect(new OpenInAppController(async () => jsonResponse(payload), ROUTES)
        .readFile(SESSION, [])).rejects.toThrow(/invalid (file|code)/)
    }
  })

  it('saves complete text with the observed version and validates the new version', async () => {
    const fetcher = vi.fn(async (_input: string | URL, _init?: RequestInit) => jsonResponse({
      displayPath: '/w/a.ts', name: 'a.ts', version: 'v2', operation: 'update',
    }))
    const controller = new OpenInAppController(fetcher, ROUTES)
    const abort = new AbortController()
    await expect(controller.saveFile(SESSION, ['a.ts'], 'v1', 'next', abort.signal)).resolves.toEqual({
      ok: true,
      value: { path: '/w/a.ts', version: 'v2', operation: 'update' },
    })
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ sessionId: SESSION, segments: ['a.ts'], baseVersion: 'v1', content: 'next' }),
      signal: abort.signal,
    })
  })

  it('returns structured save rejections and rejects malformed success payloads', async () => {
    const conflict = new OpenInAppController(async () => jsonResponse({ code: 'file-conflict' }, 409), ROUTES)
    await expect(conflict.saveFile(SESSION, ['a.ts'], 'v1', 'next')).resolves.toEqual({
      ok: false, error: { status: 409, code: 'file-conflict' },
    })
    await expect(new OpenInAppController(async () => new Response('unavailable', { status: 500 }), ROUTES)
      .saveFile(SESSION, ['a.ts'], 'v1', 'next')).resolves.toEqual({
      ok: false, error: { status: 500, code: 'workspace-save-failed' },
    })
    for (const payload of [
      {},
      { displayPath: '/w/a.ts', name: 'a.ts', version: '', operation: 'update' },
      { displayPath: '/w/a.ts', name: 'a.ts', version: 'v2', operation: 'other' },
    ]) {
      await expect(new OpenInAppController(async () => jsonResponse(payload), ROUTES)
        .saveFile(SESSION, ['a.ts'], 'v1', 'next')).rejects.toThrow('invalid save response')
    }
  })

  it('renames, moves and deletes entries through the workspace routes', async () => {
    const fetcher = vi.fn(async (_input: string | URL, _init?: RequestInit) => jsonResponse({
      segments: ['src', 'main.ts'], name: 'main.ts', type: 'file',
    }))
    const controller = new OpenInAppController(fetcher, ROUTES)
    await expect(controller.renameEntry(SESSION, ['src', 'index.ts'], 'main.ts')).resolves.toEqual({
      ok: true, value: { segments: ['src', 'main.ts'], name: 'main.ts', type: 'file' },
    })
    expect(String(fetcher.mock.calls[0]?.[0])).toBe('http://dsh.internal/open-in-app/rename')
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ sessionId: SESSION, segments: ['src', 'index.ts'], name: 'main.ts' }),
    })
    await expect(controller.moveEntry(SESSION, ['main.ts'], ['src'])).resolves.toEqual({
      ok: true, value: { segments: ['src', 'main.ts'], name: 'main.ts', type: 'file' },
    })
    expect(String(fetcher.mock.calls[1]?.[0])).toBe('http://dsh.internal/open-in-app/move')
    expect(fetcher.mock.calls[1]?.[1]).toMatchObject({
      body: JSON.stringify({ sessionId: SESSION, segments: ['main.ts'], directory: ['src'] }),
    })
    const deleted = new OpenInAppController(async () => jsonResponse({ type: 'directory' }), ROUTES)
    await expect(deleted.deleteEntry(SESSION, ['src'], true)).resolves.toEqual({
      ok: true, value: { type: 'directory' },
    })
  })

  it('keeps entry mutation rejections structured and validates malformed payloads', async () => {
    const conflict = new OpenInAppController(async () => jsonResponse({ code: 'file-conflict' }, 409), ROUTES)
    await expect(conflict.renameEntry(SESSION, ['a.ts'], 'b.ts')).resolves.toEqual({
      ok: false, error: { status: 409, code: 'file-conflict' },
    })
    await expect(conflict.moveEntry(SESSION, ['a.ts'], ['src'])).resolves.toEqual({
      ok: false, error: { status: 409, code: 'file-conflict' },
    })
    await expect(conflict.deleteEntry(SESSION, ['a.ts'], false)).resolves.toEqual({
      ok: false, error: { status: 409, code: 'file-conflict' },
    })
    for (const payload of [{}, { segments: [] }, { segments: ['a.ts'], name: '', type: 'file' },
      { segments: ['a.ts'], name: 'a.ts', type: 'nope' }]) {
      await expect(new OpenInAppController(async () => jsonResponse(payload), ROUTES)
        .renameEntry(SESSION, ['a.ts'], 'b.ts')).rejects.toThrow('invalid entry mutation response')
    }
    await expect(new OpenInAppController(async () => jsonResponse({ type: 'nope' }), ROUTES)
      .deleteEntry(SESSION, ['a.ts'], false)).rejects.toThrow('invalid delete response')
  })

  it('reads video bytes through the media route and runs entry system actions', async () => {
    const media = new Blob(['bytes'], { type: 'video/mp4' })
    const fetcher = vi.fn(async (_input: string | URL, _init?: RequestInit) => new Response(media, {
      status: 200, headers: { 'content-type': 'video/mp4' },
    }))
    const controller = new OpenInAppController(fetcher, ROUTES)
    const abort = new AbortController()
    const blob = await controller.readMedia(SESSION, ['clips', 'intro.mp4'], abort.signal)
    expect(await blob.text()).toBe('bytes')
    expect(blob.type).toBe('video/mp4')
    expect(String(fetcher.mock.calls[0]?.[0])).toBe('http://dsh.internal/open-in-app/media')
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ sessionId: SESSION, segments: ['clips', 'intro.mp4'] }),
      signal: abort.signal,
    })
    await expect(new OpenInAppController(async () => jsonResponse({}, 413), ROUTES)
      .readMedia(SESSION, ['intro.mp4'])).rejects.toThrow('workspace media failed: HTTP 413')

    const action = new OpenInAppController(async () => jsonResponse({ ok: true, action: 'launched' }), ROUTES)
    await expect(action.entryAction(SESSION, ['intro.mp4'], 'reveal')).resolves.toEqual({ ok: true })
    await expect(new OpenInAppController(async () => jsonResponse({
      code: 'workspace-unavailable',
    }, 409), ROUTES).entryAction(SESSION, ['intro.mp4'], 'open')).resolves.toEqual({
      ok: false, error: { status: 409, code: 'workspace-unavailable' },
    })
    await expect(new OpenInAppController(async () => jsonResponse({ ok: true }), ROUTES)
      .entryAction(SESSION, ['intro.mp4'], 'open')).rejects.toThrow('invalid entry action response')
  })

  it('locates a raw path through the Host and rejects empty or malformed segment chains', async () => {
    const fetcher = vi.fn(async (_input: string | URL, _init?: RequestInit) => jsonResponse({
      segments: ['src', 'index.ts'],
    }))
    const controller = new OpenInAppController(fetcher, ROUTES)
    const abort = new AbortController()
    await expect(controller.locateFile(SESSION, '/home/me/proj/src/index.ts', abort.signal))
      .resolves.toEqual({ segments: ['src', 'index.ts'] })
    expect(String(fetcher.mock.calls[0]?.[0])).toBe('http://dsh.internal/open-in-app/locate')
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ sessionId: SESSION, path: '/home/me/proj/src/index.ts' }),
      signal: abort.signal,
    })
    await expect(new OpenInAppController(async () => jsonResponse({}, 404), ROUTES)
      .locateFile(SESSION, '/absent')).rejects.toThrow('workspace locate failed: HTTP 404')
    for (const payload of [{}, { segments: [] }, { segments: 'nope' }, { segments: [7] }, { segments: [''] }]) {
      await expect(new OpenInAppController(async () => jsonResponse(payload), ROUTES)
        .locateFile(SESSION, '/w/a.ts')).rejects.toThrow('invalid workspace path')
    }
  })
})

describe('OpenInAppController terminal URL and shared routes', () => {
  it('maps HTTP and HTTPS origins to ws and wss URLs with the Session id', () => {
    vi.stubGlobal('location', { origin: 'https://dsh.example:9443' })
    expect(new OpenInAppController(async () => jsonResponse({}), ROUTES).terminalUrl(SESSION))
      .toBe('wss://dsh.example:9443/open-in-app/terminal?sessionId=session-1&cols=80&rows=24')
    vi.stubGlobal('location', { origin: 'null' })
    expect(new OpenInAppController(async () => jsonResponse({}), ROUTES).terminalUrl(SESSION, 68, 9))
      .toBe('ws://dsh.internal/open-in-app/terminal?sessionId=session-1&cols=68&rows=9')
  })

  it('fails loudly when Host shared omits a required route', async () => {
    const missing: OpenInAppRoutes = {
      files: '', search: '', locate: '', readFile: '', saveFile: '', rename: '', move: '', remove: '', terminal: '',
      media: '', entryAction: '',
    }
    const controller = new OpenInAppController(async () => jsonResponse({}), missing)
    await expect(controller.listFiles(SESSION, [])).rejects.toThrow('files route')
    await expect(controller.locateFile(SESSION, '/w/a.ts')).rejects.toThrow('locate route')
    await expect(controller.readFile(SESSION, [])).rejects.toThrow('file read route')
    await expect(controller.saveFile(SESSION, ['a.ts'], 'v1', 'x')).rejects.toThrow('file save route')
    expect(() => controller.terminalUrl(SESSION)).toThrow('terminal route')
  })
})

describe('open choice resolution', () => {
  it('keeps a live app and falls back to the built-in file page otherwise', () => {
    expect(resolveOpenChoice('cursor', ['finder', 'cursor'])).toBe('cursor')
    expect(resolveOpenChoice(WORKBENCH_CHOICE_ID, ['finder'])).toBe(WORKBENCH_CHOICE_ID)
    expect(resolveOpenChoice('', ['finder'])).toBe(WORKBENCH_CHOICE_ID)
    expect(resolveOpenChoice('vscode', ['finder'])).toBe(WORKBENCH_CHOICE_ID)
    expect(resolveOpenChoice('', [])).toBe(WORKBENCH_CHOICE_ID)
  })
})
