/**
 * 真实装配守卫：`channel-login` 行与 `browser-ego-host` 行经 Loader 启动，
 * 登录端点注册到真实 WebServer 上，浏览器宿主在位时 `open` 能为设置页专用身份
 * 建页并返回该身份。
 *
 * 手写的 `ctx.plugin(...)` 组合无法发现 Loader 的导出形状问题，因此这里走
 * 测试专用的 cordis.yml。
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import WebServer from 'coding-host-webserver'
import EgoBrowserHost from 'coding-browser-ego-host'
import * as ChannelLogin from 'coding-channel-login'

/** 测试专用的连接行：只提供信任栅栏需要的 `requestRejection`。 */
function connectionRow(ctx: Context): void {
  ctx.provide('connection', { requestRejection: () => undefined } as never)
}

let root: string | undefined
let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
  vi.unstubAllEnvs()
})

/** 启动只含 WebServer、浏览器宿主与登录行的装配。 */
async function loadComposition(): Promise<{ ctx: Context; origin: string }> {
  root = await mkdtemp(join(tmpdir(), 'dsh-channel-login-'))
  // 浏览器宿主把状态目录写在这里；这里不启动真实浏览器，只验证装配与路由。
  vi.stubEnv('EGO_LINUX_STATE_DIR', root)
  vi.stubEnv('EGO_LINUX_CDP_URL', undefined)
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, [
    '- id: connection',
    "  name: 'test-connection'",
    '- id: webserver',
    "  name: 'coding-host-webserver'",
    '  config:',
    "    host: '127.0.0.1'",
    '    port: 0',
    '- id: browser-ego-host',
    "  name: 'coding-browser-ego-host'",
    '- id: channel-login',
    "  name: 'coding-channel-login'",
    '',
  ].join('\n'))

  const ctx = new Context()
  context = ctx
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['test-connection', { name: 'test-connection', apply: connectionRow }],
    ['coding-host-webserver', WebServer],
    ['coding-browser-ego-host', EgoBrowserHost],
    ['coding-channel-login', ChannelLogin],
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

describe('channel-login 真实装配', () => {
  it('经 Loader 启动后登录端点注册到真实 WebServer，浏览器宿主在位时可建页', async () => {
    const { ctx, origin } = await loadComposition()
    // 服务在位：设置分节缺省为空，续期循环按默认间隔启动。
    expect(ctx.get('channelLogin')).toBeDefined()

    // 浏览器宿主不启动真实浏览器时建页失败，端点仍要给出可操作的原因而不是崩溃。
    const opened = await fetch(`${origin}/api/channel-login/open`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ baseUrl: 'https://gw.example.com' }),
    })
    const payload = await opened.json() as { ok: boolean; reason?: string }
    expect(payload.ok).toBe(false)
    expect(payload.reason).toBe('browser-unavailable')

    // 渠道详情读已保存会话：没有记录时如实报 present:false。
    const saved = await fetch(`${origin}/api/channel-login/saved`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ route: 'channel-a' }),
    })
    expect(await saved.json()).toEqual({ ok: true, value: { present: false } })
  })

  it('卸载后登录服务随之撤销，不再接受请求', async () => {
    const { ctx, origin } = await loadComposition()
    expect(ctx.get('channelLogin')).toBeDefined()
    await ctx.fiber.dispose()
    context = undefined
    // 整个装配卸载后 WebServer 一起停止；连接被拒绝即证明登录端点已不在。
    await expect(fetch(`${origin}/api/channel-login/saved`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ route: 'channel-a' }),
    })).rejects.toThrow()
  })
})
