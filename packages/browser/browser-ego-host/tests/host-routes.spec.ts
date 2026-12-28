/** 真 WebServer + Host 信任栅栏：任何拒绝都不读取载荷也不启动浏览器。 */
import { Context } from '@deepseek-ai/cordis'
import { createServer } from 'node:http'
import WebServer from 'coding-host-webserver'
import { SessionId } from 'coding-session/types'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { markToolStart } from '../src/activity.ts'
import EgoBrowserHost from '../src/index.ts'
import { frameInterval, framePath } from '../src/routes.ts'
import { SETTINGS_BROWSER_SESSION, spaceNameForSession } from '../src/session-space.ts'

let ctx: Context | undefined
let stateDir: string | undefined
let session: { id: ReturnType<typeof SessionId>; header: { cwd: string } }
let checks: ReturnType<typeof vi.fn>
let spawns: ReturnType<typeof vi.fn>
let settingsRegister: ReturnType<typeof vi.fn>

async function boot(rejection?: 403): Promise<string> {
  stateDir = await mkdtemp(join(tmpdir(), 'coding-ego-host-route-'))
  vi.stubEnv('EGO_LINUX_STATE_DIR', stateDir)
  vi.stubEnv('EGO_LINUX_CDP_URL', undefined)
  session = { id: SessionId('session-abcdefgh-first'), header: { cwd: stateDir } }
  ctx = new Context()
  checks = vi.fn(() => rejection)
  spawns = vi.fn(() => { throw new Error('a rejected route must never spawn a worker') })
  ctx.provide('connection', { requestRejection: checks } as never)
  ctx.provide('sessions', { get: (id: string) => id === session.id ? session : undefined } as never)
  ctx.provide('subprocess', { spawn: spawns } as never)
  settingsRegister = vi.fn(() => ({ get: () => ({}), watch: () => () => {} }))
  ctx.provide('settings', { register: settingsRegister } as never)
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 }).await()
  await ctx.plugin(EgoBrowserHost).await()
  return `http://127.0.0.1:${String(ctx.webServer.port)}`
}

afterEach(async () => {
  await ctx?.fiber.dispose()
  if (stateDir) await rm(stateDir, { recursive: true, force: true })
  vi.unstubAllEnvs()
  ctx = undefined
  stateDir = undefined
})

describe('会话浏览器 Host 路由', () => {
  it('所有 API 端点和不存在的危险路由均执行可信连接检查', async () => {
    const origin = await boot(403)
    for (const path of [
      '/api/ego/spaces?sessionId=session-abcdefgh-first',
      '/api/ego/stream?sessionId=session-abcdefgh-first',
      '/api/ego/frame?sessionId=session-abcdefgh-first&targetId=x',
      '/api/ego/activity',
      '/api/ego/input',
      '/api/ego/navigation',
      '/api/ego/pages',
      '/api/ego/hover',
      '/api/ego/viewport',
      '/api/ego/pointer',
    ]) {
      const response = await fetch(origin + path, ['/api/ego/input', '/api/ego/navigation', '/api/ego/pages', '/api/ego/hover', '/api/ego/viewport', '/api/ego/pointer'].includes(path)
        ? { method: 'POST', body: '{bad' } : {})
      expect(response.status, path).toBe(403)
    }
    expect(checks.mock.calls.length).toBeGreaterThanOrEqual(5)
    expect(spawns).not.toHaveBeenCalled()
    for (const path of ['/api/ego/login-import', '/api/ego/close', '/api/ego/status', '/ego/api/set', '/api/ego/watch/start']) {
      expect([403, 401, 405, 404]).toContain((await fetch(origin + path)).status)
    }
  })

  it('拒绝不存在的 Session、跨 Session 帧和输入；不启动 worker', async () => {
    const origin = await boot()
    await writeFile(join(stateDir!, 'task-spaces.json'), JSON.stringify({ spaces: [
      { name: spaceNameForSession(SessionId('another-session')), targetIds: ['foreign'] },
      { name: spaceNameForSession(session.id), targetIds: ['owned'] },
    ] }))
    expect((await fetch(`${origin}/api/ego/spaces?sessionId=unknown`)).status).toBe(404)
    expect((await fetch(`${origin}/api/ego/frame?sessionId=${session.id}&targetId=foreign`)).status).toBe(404)
    expect((await fetch(`${origin}/api/ego/input`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, targetId: 'foreign', type: 'mousePressed', x: 1, y: 2 }),
    })).status).toBe(403)
    const postNavigation = (body: unknown): Promise<Response> => fetch(`${origin}/api/ego/navigation`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    expect((await postNavigation({ sessionId: 'unknown', targetId: 'owned', action: 'reload' })).status).toBe(400)
    expect((await postNavigation({ sessionId: session.id, targetId: 'foreign', action: 'reload' })).status).toBe(403)
    expect((await postNavigation({ sessionId: session.id, targetId: 'owned', action: 'navigate', url: 'javascript:alert(1)' })).status).toBe(400)
    expect((await postNavigation({ sessionId: session.id, targetId: 'owned', action: 'reload', cdp: 'Page.navigate' })).status).toBe(400)
    expect(spawns).not.toHaveBeenCalled()
  })

  it('设置页专用身份不进入会话存储也能驱动浏览器，且只能看到自己的页面', async () => {
    const origin = await boot()
    await writeFile(join(stateDir!, 'task-spaces.json'), JSON.stringify({ spaces: [
      { name: spaceNameForSession(SessionId('another-session')), targetIds: ['foreign'] },
      { name: spaceNameForSession(session.id), targetIds: ['owned'] },
      { name: spaceNameForSession(SETTINGS_BROWSER_SESSION), targetIds: ['login'] },
    ] }))
    // 它不是会话：sessions.get 返回 undefined，路由仍然准入。
    const spaces = await (await fetch(`${origin}/api/ego/spaces?sessionId=${SETTINGS_BROWSER_SESSION}`)).json() as {
      ok: boolean
      spaces: { targetId: string }[]
    }
    expect(spaces.ok).toBe(true)
    // 目录只列自己空间登记的页面；worker 未启动时为空，看不到任何会话的页面。
    expect(spaces.spaces).toEqual([])
    // 跨空间的目标仍然按归属拒绝。
    expect((await fetch(`${origin}/api/ego/frame?sessionId=${SETTINGS_BROWSER_SESSION}&targetId=owned`)).status).toBe(404)
    expect((await fetch(`${origin}/api/ego/frame?sessionId=${SETTINGS_BROWSER_SESSION}&targetId=login`)).status).toBe(404)
    // 真实会话的准入不受影响，未知身份仍然拒绝。
    expect((await fetch(`${origin}/api/ego/spaces?sessionId=unknown`)).status).toBe(404)
  })

  it('单帧画质只转发设置里的合法值，缺失或越界时由 worker 用自身配置兜底', () => {
    expect(framePath({ cdpQuality: 90, cdpMaxWidth: 1200 }, 'owned'))
      .toBe('/api/frame?targetId=owned&quality=90&maxWidth=1200')
    expect(framePath({}, 'owned')).toBe('/api/frame?targetId=owned')
    expect(framePath(undefined, 'owned')).toBe('/api/frame?targetId=owned')
    expect(framePath({ cdpQuality: 0, cdpMaxWidth: 9999 }, 'owned')).toBe('/api/frame?targetId=owned')
    expect(framePath({ cdpQuality: 80.5, cdpMaxWidth: 'wide' }, 'owned')).toBe('/api/frame?targetId=owned')
    expect(framePath({}, 'owned', 'lossy')).toBe('/api/frame?targetId=owned&format=lossy')
    expect(framePath({ cdpQuality: 90, cdpMaxWidth: 1200 }, 'owned', 'lossy'))
      .toBe('/api/frame?targetId=owned&quality=90&maxWidth=1200&format=lossy')
  })

  it('实时取帧间隔来自帧率设置，越界时退到 15fps 且不低于 33ms', () => {
    expect(frameInterval({ cdpFps: 20 })).toBe(50)
    expect(frameInterval({ cdpFps: 5 })).toBe(200)
    expect(frameInterval({ cdpFps: 30 })).toBe(33)
    expect(frameInterval({ cdpFps: 120 })).toBe(67)
    expect(frameInterval(undefined)).toBe(67)
  })

  it('Web 预览与复位只通过持久采集连接操作指定页面，且回传实测像素比', async () => {
    const origin = await boot()
    const requests: unknown[] = []
    let ratio = 1.5
    const worker = createServer((req, res) => {
      res.setHeader('content-type', 'application/json')
      if (req.url === '/api/health') { res.end(JSON.stringify({ workerOk: true })); return }
      if (req.url === '/api/spaces') {
        res.end(JSON.stringify({ spaces: [{ targetId: 'owned', url: 'about:blank', title: '预览', active: false }] }))
        return
      }
      if (req.url !== '/api/window-size') { res.writeHead(404); res.end(); return }
      let body = ''
      req.setEncoding('utf8')
      req.on('data', (chunk: string) => { body += chunk })
      req.on('end', () => {
        const input = JSON.parse(body) as { width: number; height: number }
        requests.push(input)
        res.end(JSON.stringify({ ok: true, viewport: { width: input.width, height: input.height, pixelRatio: ratio } }))
      })
    })
    await new Promise<void>((resolve) => { worker.listen(0, '127.0.0.1', resolve) })
    try {
      const address = worker.address()
      if (!address || typeof address === 'string') throw new Error('缺少 worker 端口')
      await writeFile(join(stateDir!, 'task-spaces.json'), JSON.stringify({ spaces: [
        { name: spaceNameForSession(session.id), targetIds: ['owned'] },
      ] }))
      await writeFile(join(stateDir!, 'ego-cast.json'), JSON.stringify({ port: address.port, pid: process.pid }))
      const post = (body: object) => fetch(`${origin}/api/ego/viewport`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: session.id, targetId: 'owned', ...body }),
      })
      const preview = { width: 220, height: 844, mobile: false }
      const restore = { width: 580, height: 436, pixelRatio: 2, reset: true }
      expect(await (await post(preview)).json()).toEqual({ ok: true, viewport: { width: 220, height: 844, devicePixelRatio: 1.5 } })
      ratio = 2
      expect(await (await post(restore)).json()).toEqual({ ok: true, viewport: { width: 580, height: 436, devicePixelRatio: 2 } })
      expect(requests).toEqual([{ ...preview, targetId: 'owned', pixelRatio: 1 }, { ...restore, targetId: 'owned', mobile: false }])
      ratio = 9
      expect((await post(preview)).status).toBe(503)
      expect(spawns).not.toHaveBeenCalled()
    } finally {
      worker.closeAllConnections()
      await new Promise<void>((resolve) => { worker.close(() => { resolve() }) })
    }
  })

  it('只转发已归属目标的合法面板尺寸，越界、额外字段与跨会话目标被拒绝', async () => {
    const origin = await boot()
    await writeFile(join(stateDir!, 'task-spaces.json'), JSON.stringify({ spaces: [
      { name: spaceNameForSession(SessionId('another-session')), targetIds: ['foreign'] },
      { name: spaceNameForSession(session.id), targetIds: ['owned'] },
    ] }))
    const post = (body: unknown): Promise<Response> => fetch(`${origin}/api/ego/viewport`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    const valid = { sessionId: session.id, targetId: 'owned', width: 900, height: 640 }
    expect((await post({ ...valid, sessionId: 'unknown' })).status).toBe(400)
    expect((await post({ ...valid, targetId: 'foreign' })).status).toBe(403)
    expect((await post({ ...valid, width: 100 })).status).toBe(400)
    expect((await post({ ...valid, width: 280 })).status).toBe(400)
    expect((await post({ ...valid, width: 280, reset: true })).status).toBe(400)
    expect((await post({ ...valid, height: 5000 })).status).toBe(400)
    expect((await post({ ...valid, width: 900.5 })).status).toBe(400)
    expect((await post({ ...valid, extra: 1 })).status).toBe(400)
    // 像素比只接受 1–3：越界与非法值都不该走到启动 worker。
    expect((await post({ ...valid, pixelRatio: 0.5 })).status).toBe(400)
    expect((await post({ ...valid, pixelRatio: 4 })).status).toBe(400)
    expect((await post({ ...valid, pixelRatio: 'x' })).status).toBe(400)
    expect((await post({ ...valid, reset: false })).status).toBe(400)
    expect((await post({ ...valid, mobile: 'yes' })).status).toBe(400)
    expect((await post({ ...valid, targetId: 'foreign', mobile: true })).status).toBe(403)
    expect(spawns).not.toHaveBeenCalled()
  })

  /** 以伪造的 CLI 预置形参执行空会话建页脚本，并按脚本结果登记会话空间。 */
  async function runCreateScript(
    origin: string,
    space: string,
    address: string,
    browser: { listTabs: () => Promise<{ targetId: string; url: string }[]>; switchTab: (targetId: string) => Promise<void> },
    createTab: (url: string) => Promise<{ targetId: string }>,
    goto: (url: string) => Promise<void> = async () => {},
  ): Promise<number> {
    const AsyncFunction = (async () => {}).constructor as
      new (...args: string[]) => (...args: unknown[]) => Promise<void>
    spawns.mockImplementation((raw: unknown) => {
      const spec = raw as { stdio: { stdin: { data: string } } }
      const run = new AsyncFunction('taskSpaces', 'ego', 'browser', 'page', 'console', spec.stdio.stdin.data)
      let stdout = ''
      return {
        done: run({ useOrCreate: async (name: string) => { expect(name).toBe(space) } },
          { createTab: async (url: string) => {
            expect(url).toBe(address)
            const created = await createTab(url)
            await writeFile(join(stateDir!, 'task-spaces.json'), JSON.stringify({ spaces: [
              { name: space, targetIds: [created.targetId] },
            ] }))
            return created
          } }, browser, { goto }, { log: (line: string) => { stdout += `${line}\n` } }).then(() => ({ exitCode: 0 })),
        collected: { stdout: { readFrom: () => ({ text: stdout }) } },
      }
    })
    await writeFile(join(stateDir!, 'task-spaces.json'), JSON.stringify({ spaces: [] }))
    const response = await fetch(`${origin}/api/ego/navigation`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, action: 'navigate', url: address }),
    })
    return response.status
  }

  it('空会话的 navigate 在派生空间中创建页面，并在确实有活页面时要求指定目标', async () => {
    const origin = await boot()
    const action = { sessionId: session.id, action: 'navigate', url: 'https://example.com/' }
    const post = async (body: unknown): Promise<number> => (await fetch(`${origin}/api/ego/navigation`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })).status
    expect(await post({ ...action, action: 'reload' })).toBe(400)
    expect(await post({ ...action, url: 'javascript:alert(1)' })).toBe(400)
    // 状态文件里只剩上一个进程的 id：活页面上没有它，不能因此挡住开页，
    // 于是这里会真的去创建；模拟进程失败，不能误报页面已创建。
    await writeFile(join(stateDir!, 'task-spaces.json'), JSON.stringify({ spaces: [
      { name: spaceNameForSession(session.id), targetIds: ['stale'] },
    ] }))
    expect(await post(action)).toBe(503)
    const spec = spawns.mock.calls.find(call => (call[0] as { argv?: string[] }).argv?.includes('nodejs'))?.[0] as {
      env?: NodeJS.ProcessEnv
      stdio?: { stdin?: { data?: string } }
    }
    expect(spec.stdio?.stdin?.data).toContain(`taskSpaces.useOrCreate(${JSON.stringify(spaceNameForSession(session.id))})`)
    expect(spec.stdio?.stdin?.data).toContain(`ego.createTab(${JSON.stringify(action.url)})`)
    expect(spec.env?.EGO_ISOLATE_SPACES).toBe('1')
    // 会话确实还有活页面时，无目标的 navigate 必须指名目标。
    const worker = createServer((req, res) => {
      res.setHeader('content-type', 'application/json')
      res.end(req.url === '/api/health' ? JSON.stringify({ workerOk: true })
        : JSON.stringify({ spaces: [{ targetId: 'live', url: 'https://example.com/', title: 'Page', active: true }] }))
    })
    await new Promise<void>(resolve => worker.listen(0, '127.0.0.1', resolve))
    try {
      const address = worker.address()
      if (address === null || typeof address === 'string') throw new Error('worker has no port')
      await writeFile(join(stateDir!, 'ego-cast.json'), JSON.stringify({ port: address.port, pid: process.pid }))
      await writeFile(join(stateDir!, 'task-spaces.json'), JSON.stringify({ spaces: [
        { name: spaceNameForSession(session.id), targetIds: ['live'] },
      ] }))
      expect(await post(action)).toBe(409)
    } finally {
      await new Promise<void>((resolve, reject) => worker.close((error) => {
        if (error) reject(error)
        else resolve()
      }))
    }
  })

  it('空会话建页脚本能在 CLI 预置 page 形参下执行并登记目标', async () => {
    const origin = await boot()
    const space = spaceNameForSession(session.id)
    const address = 'https://example.org/'
    // 空间没有空白锚页时才新建页面。
    const emptySpace = { listTabs: async () => [], switchTab: async () => {} }
    expect(await runCreateScript(origin, space, address, emptySpace, async () => ({ targetId: 'created' }))).toBe(200)
    expect(spawns).toHaveBeenCalledTimes(1)
  })

  it('空会话建页复用空间自带的空白锚页，不再多开一张标签', async () => {
    const origin = await boot()
    const space = spaceNameForSession(session.id)
    const address = 'https://example.org/'
    const switched: string[] = []
    const navigated: string[] = []
    let created = 0
    const status = await runCreateScript(origin, space, address, {
      listTabs: async () => [{ targetId: 'anchor', url: 'about:blank' }],
      switchTab: async (targetId: string) => { switched.push(targetId) },
    }, async () => { created += 1; return { targetId: 'unused' } }, async (url: string) => {
      navigated.push(url)
      // 锚页本就登记在会话空间里，导航后归属不变。
      await writeFile(join(stateDir!, 'task-spaces.json'), JSON.stringify({ spaces: [
        { name: space, targetIds: ['anchor'] },
      ] }))
    })
    expect(status).toBe(200)
    expect(switched).toEqual(['anchor'])
    expect(navigated).toEqual([address])
    expect(created).toBe(0)
  })

  it('新建入口拒绝未知会话及额外字段，保留 Host 的单会话归属', async () => {
    const origin = await boot()
    const post = (body: unknown): Promise<Response> => fetch(`${origin}/api/ego/pages`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    expect((await post({ sessionId: 'unknown' })).status).toBe(400)
    expect((await post({ sessionId: session.id, targetId: 'foreign' })).status).toBe(400)
    expect((await post({ sessionId: session.id, url: 'https://example.com/' })).status).toBe(400)
    const badHover = await fetch(`${origin}/api/ego/hover`, { method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, targetId: 'foreign', x: 5, y: 5 }) })
    expect(badHover.status).toBe(403)
    expect(spawns).not.toHaveBeenCalled()
  })

  it('指针开关写进运行时状态文件，只重画活动页并在失败时回滚', async () => {
    const origin = await boot()
    const space = spaceNameForSession(session.id)
    await writeFile(join(stateDir!, 'task-spaces.json'), JSON.stringify({ spaces: [
      { name: space, targetIds: ['first', 'second'] },
    ] }))
    const switched: string[] = []
    const refreshed: string[] = []
    const applied: number[] = []
    /** 旧运行时没有 setAgentCursorVisible：隐藏规则必须照样生效。 */
    let withCursorApi = true
    const AsyncFunction = (async () => {}).constructor as
      new (...args: string[]) => (...args: unknown[]) => Promise<void>
    spawns.mockImplementation((raw: unknown) => {
      const spec = raw as { stdio: { stdin: { data: string } } }
      let stdout = ''
      const execute = new AsyncFunction('taskSpaces', 'ego', 'browser', 'page', 'console', spec.stdio.stdin.data)
      return {
        done: execute({ useOrCreate: async () => {} },
          { ...withCursorApi ? { setAgentCursorVisible: () => { refreshed.push('refresh'); return { done: true } } } : {} },
          { listTabs: async () => [{ targetId: 'first', active: true, url: 'https://example.com/' },
            { targetId: 'second', active: false, url: 'https://example.com/two' }],
          switchTab: async (targetId: string) => { switched.push(targetId) } },
          { evaluate: async (_fn: unknown, hidden: number) => { applied.push(hidden); return true } },
          { log: (line: string) => { stdout += `${line}\n` } }).then(() => ({ exitCode: 0 })),
        collected: { stdout: { readFrom: () => ({ text: stdout }) } },
      }
    })
    const post = (body: unknown): Promise<Response> => fetch(`${origin}/api/ego/pointer`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    expect((await post({ sessionId: 'unknown', visible: false })).status).toBe(400)
    expect((await post({ sessionId: session.id, visible: 'no' })).status).toBe(400)
    expect((await post({ sessionId: session.id, visible: false, extra: 1 })).status).toBe(400)
    expect(spawns).not.toHaveBeenCalled()
    const hidden = await post({ sessionId: session.id, visible: false })
    expect(hidden.status).toBe(200)
    expect(await hidden.json()).toEqual({ ok: true, visible: false })
    // 状态写进运行时目录：之后无论哪个进程重画指针（默认是常驻 --serve），都按它决定可见性。
    expect(JSON.parse(await readFile(join(stateDir!, 'agent-cursor.json'), 'utf8'))).toEqual({ visible: false })
    // 只处理当前活动页：开关不该顺手把前台页换成另一张标签。
    expect(switched).toEqual(['first'])
    // 页面里先落下隐藏规则（对任何运行时版本都立刻生效），再让新运行时按状态重画。
    expect(applied).toEqual([1])
    expect(refreshed).toHaveLength(1)
    // 常驻进程可能还是改动前的代码：没有重画接口时，隐藏规则仍然算成功。
    withCursorApi = false
    expect((await post({ sessionId: session.id, visible: true })).status).toBe(200)
    expect(applied).toEqual([1, 0])
    withCursorApi = true
    const shown = await post({ sessionId: session.id, visible: true })
    expect(shown.status).toBe(200)
    expect(await shown.json()).toEqual({ ok: true, visible: true })
    expect(JSON.parse(await readFile(join(stateDir!, 'agent-cursor.json'), 'utf8'))).toEqual({ visible: true })
    // 脚本本身失败时回滚，开关不能显示一个页面里并没有生效的值。
    spawns.mockImplementation(() => ({
      done: Promise.resolve({ exitCode: 1 }),
      collected: { stdout: { readFrom: () => ({ text: '' }) } },
    }))
    expect((await post({ sessionId: session.id, visible: false })).status).toBe(503)
    expect(JSON.parse(await readFile(join(stateDir!, 'agent-cursor.json'), 'utf8'))).toEqual({ visible: true })
  })

  it('空间里没有页面时指针开关照样生效', async () => {
    const origin = await boot()
    await writeFile(join(stateDir!, 'task-spaces.json'), JSON.stringify({ spaces: [] }))
    const AsyncFunction = (async () => {}).constructor as
      new (...args: string[]) => (...args: unknown[]) => Promise<void>
    spawns.mockImplementation((raw: unknown) => {
      const spec = raw as { stdio: { stdin: { data: string } } }
      let stdout = ''
      const execute = new AsyncFunction('taskSpaces', 'ego', 'browser', 'page', 'console', spec.stdio.stdin.data)
      return {
        done: execute({ useOrCreate: async () => {} },
          { setAgentCursorVisible: () => ({ done: true }) },
          { listTabs: async () => [], switchTab: async () => {} },
          {}, { log: (line: string) => { stdout += `${line}\n` } }).then(() => ({ exitCode: 0 })),
        collected: { stdout: { readFrom: () => ({ text: stdout }) } },
      }
    })
    const response = await fetch(`${origin}/api/ego/pointer`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, visible: false }),
    })
    // 没有页面可重画时状态已经写好，下一个打开的页面同样不显示指针。
    expect(response.status).toBe(200)
    expect(JSON.parse(await readFile(join(stateDir!, 'agent-cursor.json'), 'utf8'))).toEqual({ visible: false })
  })

  it('状态文件里只剩上个进程的 target 时，地址栏仍能为会话开第一张页', async () => {
    const origin = await boot()
    const space = spaceNameForSession(session.id)
    // 浏览器重启后活页面上没有这些 id：只认状态文件会让该会话再也打不开页面。
    await writeFile(join(stateDir!, 'task-spaces.json'), JSON.stringify({ spaces: [
      { name: space, targetIds: ['gone'] },
    ] }))
    let snapshots = 0
    const worker = createServer((req, res) => {
      res.setHeader('content-type', 'application/json')
      if (req.url === '/api/health') { res.end(JSON.stringify({ workerOk: true })); return }
      snapshots++
      res.end(JSON.stringify({ spaces: [] }))
    })
    await new Promise<void>(resolve => worker.listen(0, '127.0.0.1', resolve))
    try {
      const address = worker.address()
      if (address === null || typeof address === 'string') throw new Error('worker has no port')
      await writeFile(join(stateDir!, 'ego-cast.json'), JSON.stringify({ port: address.port, pid: process.pid }))
      const AsyncFunction = (async () => {}).constructor as
        new (...args: string[]) => (...args: unknown[]) => Promise<void>
      spawns.mockImplementation((raw: unknown) => {
        const spec = raw as { stdio: { stdin: { data: string } } }
        const run = new AsyncFunction('taskSpaces', 'browser', 'ego', 'page', 'console', spec.stdio.stdin.data)
        let stdout = ''
        return {
          done: run({ useOrCreate: async () => {} }, { listTabs: async () => [] }, { createTab: async () => {
            await writeFile(join(stateDir!, 'task-spaces.json'), JSON.stringify({ spaces: [
              { name: space, targetIds: ['fresh'] },
            ] }))
            return { targetId: 'fresh' }
          } }, {}, { log: (line: string) => { stdout += `${line}\n` } }).then(() => ({ exitCode: 0 })),
          collected: { stdout: { readFrom: () => ({ text: stdout }) } },
        }
      })
      const response = await fetch(`${origin}/api/ego/navigation`, { method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: session.id, action: 'navigate', url: 'https://example.com/' }) })
      expect(response.status).toBe(200)
      expect(snapshots).toBeGreaterThan(0)
    } finally {
      await new Promise<void>((resolve, reject) => worker.close((error) => {
        if (error) reject(error)
        else resolve()
      }))
    }
  })

  it('没写协议的地址由 Host 补全协议后再转发给 worker', async () => {
    const origin = await boot()
    const space = spaceNameForSession(session.id)
    await writeFile(join(stateDir!, 'task-spaces.json'), JSON.stringify({ spaces: [
      { name: space, targetIds: ['owned'] },
    ] }))
    const forwarded: unknown[] = []
    const worker = createServer((req, res) => {
      res.setHeader('content-type', 'application/json')
      if (req.url === '/api/health') { res.end(JSON.stringify({ workerOk: true })); return }
      if (req.url === '/api/spaces') {
        res.end(JSON.stringify({ spaces: [{ targetId: 'owned', url: 'https://example.com/', title: 'Page', active: true }] }))
        return
      }
      let body = ''
      req.on('data', (chunk: Buffer) => { body += chunk.toString() })
      req.on('end', () => {
        forwarded.push(JSON.parse(body) as unknown)
        res.end(JSON.stringify({ ok: true }))
      })
    })
    await new Promise<void>(resolve => worker.listen(0, '127.0.0.1', resolve))
    try {
      const address = worker.address()
      if (address === null || typeof address === 'string') throw new Error('worker has no port')
      await writeFile(join(stateDir!, 'ego-cast.json'), JSON.stringify({ port: address.port, pid: process.pid }))
      // 1 号端口不会有人监听：两个协议都探测失败，按约定仍以 https 交给浏览器。
      const response = await fetch(`${origin}/api/ego/navigation`, { method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: session.id, targetId: 'owned', action: 'navigate', url: '127.0.0.1:1/app' }) })
      expect(response.status).toBe(200)
      expect(forwarded).toEqual([{ targetId: 'owned', action: 'navigate', url: 'https://127.0.0.1:1/app' }])
    } finally {
      await new Promise<void>((resolve, reject) => worker.close((error) => {
        if (error) reject(error)
        else resolve()
      }))
    }
  })

  it('冷启动建页等待 worker 收录目标后才返回，且不转发未归属页面', async () => {
    const origin = await boot()
    const space = spaceNameForSession(session.id)
    let snapshots = 0
    const worker = createServer((_req, res) => {
      if (_req.url === '/api/health') {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ workerOk: true }))
        return
      }
      snapshots++
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ spaces: snapshots < 3 ? [] : [
        { targetId: 'created', url: 'about:blank', title: 'New tab' },
        { targetId: 'foreign', url: 'about:blank', title: 'Other tab' },
      ] }))
    })
    await new Promise<void>(resolve => worker.listen(0, '127.0.0.1', resolve))
    try {
      const address = worker.address()
      if (address === null || typeof address === 'string') throw new Error('worker has no port')
      await writeFile(join(stateDir!, 'ego-cast.json'), JSON.stringify({ port: address.port, pid: process.pid }))
      const AsyncFunction = (async () => {}).constructor as
        new (...args: string[]) => (...args: unknown[]) => Promise<void>
      spawns.mockImplementation((raw: unknown) => {
        const spec = raw as { stdio: { stdin: { data: string } } }
        const run = new AsyncFunction('taskSpaces', 'browser', 'ego', 'page', 'console', spec.stdio.stdin.data)
        let stdout = ''
        return {
          done: run({ useOrCreate: async (name: string) => { expect(name).toBe(space) } },
            { listTabs: async () => [] }, { createTab: async () => {
              await writeFile(join(stateDir!, 'task-spaces.json'), JSON.stringify({ spaces: [
                { name: space, targetIds: ['created'] },
              ] }))
              return { targetId: 'created' }
            } }, {}, { log: (line: string) => { stdout += `${line}\n` } }).then(() => ({ exitCode: 0 })),
          collected: { stdout: { readFrom: () => ({ text: stdout }) } },
        }
      })
      const response = await fetch(`${origin}/api/ego/pages`, { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: session.id }) })
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ ok: true, targetId: 'created' })
      expect(snapshots).toBeGreaterThanOrEqual(3)
      const listed = await fetch(`${origin}/api/ego/spaces?sessionId=${session.id}`)
      expect((await listed.json() as { spaces: { targetId: string }[] }).spaces.map(page => page.targetId)).toEqual(['created'])
    } finally {
      await new Promise<void>((resolve, reject) => worker.close((error) => {
        if (error) reject(error)
        else resolve()
      }))
    }
  })

  it('浏览器重启后只对带待恢复标记的会话发起一次页面恢复', async () => {
    const origin = await boot()
    const space = spaceNameForSession(session.id)
    const restoreScripts = (): number => spawns.mock.calls
      .filter(call => ((call[0] as { stdio?: { stdin?: { data?: string } } }).stdio?.stdin?.data ?? '')
        .includes('ego.restoreTaskSpace')).length
    await writeFile(join(stateDir!, 'task-spaces.json'), JSON.stringify({ spaces: [
      { name: space, targetIds: [] },
    ] }))
    expect((await fetch(`${origin}/api/ego/spaces?sessionId=${session.id}`)).status).toBe(200)
    expect(restoreScripts()).toBe(0)
    await writeFile(join(stateDir!, 'task-spaces.json'), JSON.stringify({ spaces: [
      { name: space, targetIds: [], pendingRestore: ['https://example.com/a'] },
    ] }))
    expect((await fetch(`${origin}/api/ego/spaces?sessionId=${session.id}`)).status).toBe(200)
    expect(restoreScripts()).toBe(1)
    const spec = spawns.mock.calls
      .find(call => ((call[0] as { stdio?: { stdin?: { data?: string } } }).stdio?.stdin?.data ?? '')
        .includes('ego.restoreTaskSpace'))?.[0] as { stdio?: { stdin?: { data?: string } }; env?: NodeJS.ProcessEnv }
    expect(spec.stdio?.stdin?.data).toContain(JSON.stringify(space))
    expect(spec.env?.EGO_ISOLATE_SPACES).toBe('1')
    // 冷却窗口内重复轮询不再启动新的恢复进程。
    expect((await fetch(`${origin}/api/ego/spaces?sessionId=${session.id}`)).status).toBe(200)
    expect(restoreScripts()).toBe(1)
  })

  it('仅目录流不采集画面，默认流仍推送目录与画面', async () => {
    const origin = await boot()
    await writeFile(join(stateDir!, 'task-spaces.json'), JSON.stringify({ spaces: [
      { name: spaceNameForSession(session.id), targetIds: ['owned'] },
    ] }))
    let reads = 0
    let captures = 0
    const worker = createServer((req, res) => {
      if (req.url === '/api/health') { res.end(JSON.stringify({ workerOk: true })); return }
      if (req.url === '/api/spaces') {
        reads++
        res.end(JSON.stringify({ spaces: [
          { targetId: 'owned', url: 'https://example.com/', title: `Page ${reads}`, active: true },
          { targetId: 'foreign', url: 'about:blank', title: 'Other page', active: false },
        ] }))
        return
      }
      if (req.url?.startsWith('/api/frame?')) {
        captures++
        res.end(JSON.stringify({ targetId: 'owned', data: 'YWJj', vw: 500, vh: 600, ts: Date.now() }))
        return
      }
      res.writeHead(404).end()
    })
    await new Promise<void>(resolve => worker.listen(0, '127.0.0.1', resolve))
    const signal = new AbortController()
    try {
      const address = worker.address()
      if (address === null || typeof address === 'string') throw new Error('worker has no port')
      await writeFile(join(stateDir!, 'ego-cast.json'), JSON.stringify({ port: address.port, pid: process.pid }))
      const stream = `${origin}/api/ego/stream?sessionId=${session.id}`
      for (const query of ['&frames=on', '&other=off']) {
        expect((await fetch(stream + query)).status).toBe(400)
      }
      expect((await fetch(`${stream}&frames=off&frames=off`)).ok).toBe(false)
      const readStream = async (url: string, marker: string): Promise<string> => {
        const response = await fetch(url, { signal: AbortSignal.any([signal.signal, AbortSignal.timeout(4000)]) })
        expect(response.status).toBe(200)
        const reader = response.body!.getReader()
        const decoder = new TextDecoder()
        let text = ''
        try {
          while (!text.includes(marker)) {
            const chunk = await reader.read()
            if (chunk.done) throw new Error('browser stream ended early')
            text += decoder.decode(chunk.value, { stream: true })
          }
          return text
        } finally {
          await reader.cancel()
        }
      }
      const text = await readStream(`${stream}&frames=off`, '"title":"Page 2"')
      expect(text).toContain('"title":"Page 1"')
      expect(text).toContain('event: spaces')
      expect(text).not.toContain('foreign')
      expect(text).not.toContain('event: frame')
      expect(captures).toBe(0)
      const web = await readStream(stream, '"data":"YWJj"')
      expect(web).toContain('event: spaces')
      expect(web).toContain('event: frame')
      expect(web).not.toContain('foreign')
      expect(captures).toBeGreaterThan(0)
    } finally {
      signal.abort()
      worker.closeAllConnections()
      await new Promise<void>(resolve => worker.close(() => { resolve() }))
    }
  })

  it('活动流重连时只回放存活会话的最近一次工具调用', async () => {
    const origin = await boot()
    const missing = SessionId('not-loaded-session')
    markToolStart(missing, 'ego_navigate')
    markToolStart(session.id, 'ego_navigate')
    markToolStart(session.id, 'ego_snapshot')
    const controller = new AbortController()
    const response = await fetch(`${origin}/api/ego/activity`, { signal: controller.signal })
    const reader = response.body!.getReader()
    const chunk = await reader.read()
    controller.abort()
    const text = new TextDecoder().decode(chunk.value)
    expect(text).toContain(`"sessionId":"${session.id}"`)
    expect(text).toContain('browser_snapshot')
    expect(text).not.toContain('not-loaded-session')
  })

  it('把上游浏览器设置注册为可编辑的插件命名空间', async () => {
    await boot()
    expect(settingsRegister).toHaveBeenCalled()
    expect(settingsRegister.mock.calls[0]?.[0]).toBe('ego-browser')
  })

  it('暴露上游完整工具集，浏览器前缀由消费方统一映射', async () => {
    await boot()
    const tools = ctx!.egoBrowser.toolDefinitions()
    const names = tools.map(tool => tool.name).sort()
    expect(names).toHaveLength(35)
    expect(names).toContain('ego_cli')
    expect(names).toContain('ego_script')
    expect(names).toContain('ego_space_open')
    expect(names).toContain('ego_download')
    expect(names).toContain('ego_upload')
    expect(names).toContain('ego_login_import')
    for (const tool of tools) {
      expect(tool.parameters).toMatchObject({ type: 'object' })
      expect(tool.name.startsWith('browser_')).toBe(false)
    }
    expect(spawns).not.toHaveBeenCalled()
  })

  it('只为已存在的会话打开浏览器窗口，并拒绝无效会话', async () => {
    const origin = await boot()
    const post = (body: unknown): Promise<Response> => fetch(`${origin}/api/ego/window`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    expect((await post({ sessionId: 'unknown' })).status).toBe(400)
    expect((await post({})).status).toBe(400)
    expect(spawns).not.toHaveBeenCalled()
    // 会话有效时向浏览器进程发出 --open；fixture 的 spawn 会抛错，因此以失败告知。
    expect((await post({ sessionId: session.id })).status).toBe(503)
    expect(spawns).toHaveBeenCalledTimes(1)
    // 这个进程也必须继承配置：否则打开的窗口里会重新出现厂商光标标签。
    const spec = spawns.mock.calls[0]?.[0] as { env?: NodeJS.ProcessEnv }
    expect(spec.env?.EGO_LINUX_CURSOR_NAME).toBe('Agent')
    expect(spec.env?.EGO_LINUX_HEADLESS).toBe('1')
  })

  it('把无窗口与光标标签配置传给浏览器进程', async () => {
    await boot()
    const tool = ctx!.egoBrowser.toolDefinitions().find(item => item.name === 'ego_status')
    try {
      await tool!.execute({}, {
        name: 'ego_status', agent: { session }, signal: new AbortController().signal,
      } as never)
    } catch { /* fixture 的 spawn 故意失败，捕获到的环境已足够断言。 */ }
    const spec = spawns.mock.calls.at(-1)?.[0] as { env?: NodeJS.ProcessEnv }
    // 缺少运行时配置字段时 resolveEgoEnv 读不到这两项，浏览器会照默认值弹出窗口
    // 并显示厂商标签，因此这里直接锁住注入结果。
    expect(spec.env?.EGO_LINUX_HEADLESS).toBe('1')
    expect(spec.env?.EGO_LINUX_CURSOR_NAME).toBe('Agent')
  })
})
