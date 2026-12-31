import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { boot, healProfilesModuleFallback, loadOverlayPatches } from 'coding-app-boot'
import { provideCmdline } from 'coding-cmdline'
import * as McpClient from 'coding-mcp-client/src/index.ts'
import EgoBrowserHost from '../../../../packages/browser/browser-ego-host/src/index.ts'
import type { ToolDefinition, ToolRunContext } from 'coding-tools'
import { expect, vi } from 'vitest'

const ROOT = fileURLToPath(new URL('../../../..', import.meta.url))
const CONFIG = join(ROOT, 'apps/cli/config')

/** 保留真实 Host 的固定定义，仅将会启动本机浏览器的执行端替换为按会话记录的模拟结果。 */
export class FixtureBrowser extends EgoBrowserHost {
  private readonly urls = new Map<string, string>()
  readonly commands = vi.fn(async (name: string, args: Record<string, unknown>, exec: ToolRunContext) => {
    const session = exec.agent?.session
    if (!session || this.ctx.sessions.get(session.id) !== session) throw new Error('browser session is unavailable')
    exec.signal.throwIfAborted()
    if (name === 'ego_navigate') this.urls.set(session.id, args.url as string)
    return { ok: true, page: { url: this.urls.get(session.id) ?? null, title: 'Fixture' },
      text: '[button-1] button Continue' }
  })

  override toolDefinitions(): readonly ToolDefinition[] {
    return super.toolDefinitions().map(source => ({ ...source,
      execute: (args, exec) => this.commands(source.name, args as Record<string, unknown>, exec),
    }))
  }
}

/** 挂载实际的标准模式浏览器和技能，只替代浏览器输入与外部服务。 */
export async function bootBrowserPresets(root: string): Promise<Context> {
  const profile = join(root, 'profiles', 'test')
  await mkdir(profile, { recursive: true })
  const config = join(profile, 'cordis.yml')
  await writeFile(config, '[]\n')
  await writeFile(join(root, 'settings.yaml'), '{}\n')
  healProfilesModuleFallback(join(ROOT, 'apps/cli/package.json'), root)
  const ctx = await boot('dsh-browser-presets', config, [
    ...loadOverlayPatches('dsh-browser-presets', join(ROOT, 'packages/bundle/base/cordis.patch.yml')),
    ...loadOverlayPatches('dsh-browser-presets', join(ROOT, 'packages/bundle/web-app/cordis.patch.yml')),
    { id: 'browser-ego-host', disabled: true },
    { id: 'webserver', disabled: true },
    // 渠道控制台登录与 ACP 管理依赖 webServer／connection，两个服务禁用后必须一并停用。
    { id: 'channel-login', disabled: true },
    { id: 'acp-manager', disabled: true },
    { id: 'ppt-workbench', disabled: true },
    { id: 'web-runtime', disabled: true },
    { id: 'session-telemetry-otel', disabled: true },
    { id: 'session-title-llm', disabled: true },
    { id: 'modules', disabled: true },
    { id: 'connection', disabled: true },
    { id: 'open-in-app', disabled: true },
    { id: 'client-hmr', disabled: true },
    { id: 'settings', config: { path: join(root, 'settings.yaml'), watch: false } },
    { id: 'storage-json', config: { root: join(root, 'storages') } },
    { id: 'session-persistence-jsonl', config: { root: join(root, 'sessions') } },
    { id: 'attachment-local', config: { dshHome: root } },
    { id: 'agent-presets', config: {
      default: 'standard', roots: [{ path: join(CONFIG, 'agent-presets'), trust: 'system' }], includeUserRoot: false,
    } },
  ], async (bootCtx) => {
    provideCmdline(bootCtx, { args: [], exit: () => {} })
    // 工具组、搜索入口和技能钩子从当前检出加载，旧的 lib 不能改变预设测试结果。
    const internal = bootCtx.loader.internal
    if (!internal) throw new Error('Loader module resolver is unavailable')
    bootCtx.loader.internal = { ...internal,
      import: (specifier: string, base: string, attributes: ImportAttributes) => {
        // 保留真实预设与 MCP 握手，仅把外部服务器换成本地只读的算术夹具。
        if (specifier === 'coding-mcp-client') return Promise.resolve({
          ...McpClient,
          apply: (ctx: Context, config: McpClient.StdioConfig) => McpClient.apply(ctx, {
            ...config, transport: 'stdio', command: process.execPath, cwd: root, failOnStartupError: true,
            args: [join(ROOT, 'packages/mcp/mcp-client/tests/fixture-server.ts'), '--large-catalog'],
          }),
        })
        // 作用域的身份和调度器的 symbol 必须与 agent loop 来自同一份模块。
        if (specifier.startsWith('coding-') && !specifier.startsWith('coding-client-')) return import(/* @vite-ignore */ specifier)
        return internal.import(specifier, base, attributes)
      },
    }
    await bootCtx.plugin(FixtureBrowser)
  })
  expect(ctx.egoBrowser).toBeInstanceOf(FixtureBrowser)
  expect(ctx.settings.describe().map(section => String(section.ns))).toContain('ego-browser')
  expect(ctx.get('browserUse')).toBeUndefined()
  return ctx
}
