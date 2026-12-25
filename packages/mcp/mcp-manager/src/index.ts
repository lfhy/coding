/** Host 侧的 MCP 设置与动态连接管理器。 */

import { Service } from '@deepseek-ai/cordis'
import type { Context, Fiber } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { credentialRef } from 'coding-credentials'
import * as McpClient from 'coding-mcp-client'
import {
  credentialRefFor, parseMcpJson, validateMcpServer,
} from 'coding-mcp-config'
import type {
  McpImportResult, McpServerConfig, McpTransport,
} from 'coding-mcp-config'
import { settingsNamespace } from 'coding-settings'
import type { SettingsScope } from 'coding-settings'
import type {} from 'coding-settings/types'

export { credentialRefFor, parseMcpJson, validateMcpServer }
export type { McpImportResult, McpServerConfig, McpTransport }

/** `mcp` settings namespace 的值，配置拥有者定义在本包内。 */
export interface McpSettings {
  /** 用户保存的 MCP 服务器列表。 */
  servers: McpServerConfig[]
}

/** 设置文档中的命名空间。 */
export const MCP_SETTINGS_NAMESPACE = settingsNamespace('mcp')

const HeaderRefs = z.dict(z.string().role('credential-ref')).default({})
const ServerSchema = z.object({
  name: z.string().required(),
  enabled: z.boolean().default(true),
  transport: z.union([z.const('stdio'), z.const('streamable-http')]),
  command: z.string(),
  args: z.array(String).default([]),
  cwd: z.string(),
  url: z.string(),
  headers: HeaderRefs,
  env: HeaderRefs,
  toolCallTimeoutMs: z.number().min(1).max(900_000).default(60_000),
  failOnStartupError: z.boolean().default(false),
})

/** MCP settings schema, exposed to the settings UI through settings.describe. */
export const Config: z<McpSettings> = z.object({
  servers: z.array(ServerSchema).default([]),
})

type McpClientConfig = McpClient.Config

interface LiveConnection {
  configKey: string
  fiber: Fiber
  resolved: McpClientConfig
}

/** 返回设置值的稳定比较键，不包含凭据明文。 */
function configKey(server: McpServerConfig, resolved: McpClientConfig): string {
  return JSON.stringify({ server, resolved })
}

function recordOf(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
}

/**
 * Host 运行时的 MCP 连接目录。设置提交或凭据更新后，连接会以新的
 * transport 配置重建，旧工具世代由 mcp-client 自己清理。
 */
export class McpManager extends Service {
  static inject = ['credentials']

  private current: () => McpSettings = () => ({ servers: [] })
  private settingsScope: SettingsScope<McpSettings> | undefined
  private readonly live = new Map<string, LiveConnection>()
  private reconcileTail: Promise<void> = Promise.resolve()
  private disposed = false

  /** @param ctx - 提供凭据和可选设置服务的 Host 上下文。 */
  constructor(ctx: Context, entry: McpSettings = { servers: [] }) {
    super(ctx, 'mcpManager')
    const normalized = normalizeSettings(entry)
    this.current = () => normalized
    ctx.inject(['settings'], (sctx) => {
      const scope = sctx.settings.register(MCP_SETTINGS_NAMESPACE, Config, {
        base: normalized,
        validate: validateSettings,
      })
      this.settingsScope = scope
      this.current = () => scope.get()
      this.scheduleReconcile()
      sctx.effect(() => scope.watch(() => { this.scheduleReconcile() }), 'mcp-manager: settings changes')
      sctx.effect(() => () => {
        if (this.settingsScope === scope) this.settingsScope = undefined
      }, 'mcp-manager: settings scope')
    })
    ctx.on('credentials/updated', () => { this.scheduleReconcile() })
    ctx.effect(() => () => {
      this.disposed = true
      void this.disposeConnections()
    }, 'mcp-manager: connections')
  }

  /** @returns 当前设置的脱敏快照，供配置工具使用。 */
  list(): Array<{
    name: string
    enabled: boolean
    transport: McpTransport
    command?: string
    url?: string
    headerNames: string[]
    envNames: string[]
    connected: boolean
  }> {
    return this.current().servers.map(server => ({
      name: server.name,
      enabled: server.enabled,
      transport: server.transport,
      ...(server.command === undefined ? {} : { command: server.command }),
      ...(server.url === undefined ? {} : { url: server.url }),
      headerNames: Object.keys(server.headers ?? {}),
      envNames: Object.keys(server.env ?? {}),
      connected: this.live.has(server.name),
    }))
  }

  /** 添加或替换一条 MCP 配置，并把明文 header/env 写入凭据存储。 */
  async upsert(input: McpServerConfig & { headerValues?: Record<string, string>; envValues?: Record<string, string> }): Promise<ReturnType<McpManager['list']>[number]> {
    const server = normalizeServerInput(input)
    const headerValues = recordOf(input.headerValues)
    const envValues = recordOf(input.envValues)
    const headers = { ...(server.headers ?? {}) }
    const env = { ...(server.env ?? {}) }
    for (const [key, value] of Object.entries(headerValues)) {
      const ref = headers[key] ?? credentialRefFor(server.name, 'header', key)
      await this.ctx.credentials.set(credentialRef(ref), value)
      headers[key] = ref
    }
    for (const [key, value] of Object.entries(envValues)) {
      const ref = env[key] ?? credentialRefFor(server.name, 'env', key)
      await this.ctx.credentials.set(credentialRef(ref), value)
      env[key] = ref
    }
    const next: McpServerConfig = {
      ...server,
      ...(Object.keys(headers).length === 0 ? {} : { headers }),
      ...(Object.keys(env).length === 0 ? {} : { env }),
    }
    const servers = this.current().servers.filter(candidate => candidate.name !== next.name)
    servers.push(next)
    await this.replaceSettings(servers)
    const result = this.list().find(candidate => candidate.name === next.name)
    if (result === undefined) throw new Error(`MCP server ${next.name} was not saved`)
    return result
  }

  /** 删除连接配置并清理其托管凭据。 */
  async remove(name: string): Promise<void> {
    const current = this.current().servers.find(server => server.name === name)
    if (current !== undefined) {
      for (const ref of [...Object.values(current.headers ?? {}), ...Object.values(current.env ?? {})]) {
        await this.ctx.credentials.unset(credentialRef(ref)).catch(() => undefined)
      }
    }
    await this.replaceSettings(this.current().servers.filter(server => server.name !== name))
  }

  /** 导入标准 mcpServers JSON，返回新增连接的脱敏列表。 */
  async importJson(source: unknown): Promise<ReturnType<McpManager['list']>> {
    const parsed = parseMcpJson(source)
    const byRef = new Map(parsed.secrets.map(secret => [secret.ref, secret.value]))
    for (const server of parsed.servers) {
      const headerValues = Object.fromEntries(Object.values(server.headers ?? {}).map(ref => [
        Object.entries(server.headers ?? {}).find(entry => entry[1] === ref)?.[0] ?? ref, byRef.get(ref) ?? '',
      ]).filter((entry): entry is [string, string] => entry[1] !== ''))
      const envValues = Object.fromEntries(Object.values(server.env ?? {}).map(ref => [
        Object.entries(server.env ?? {}).find(entry => entry[1] === ref)?.[0] ?? ref, byRef.get(ref) ?? '',
      ]).filter((entry): entry is [string, string] => entry[1] !== ''))
      await this.upsert({ ...server, headerValues, envValues })
    }
    return this.list()
  }

  /** 等待当前所有连接的重建队列。 */
  ready(): Promise<void> { return this.reconcileTail }

  private async replaceSettings(servers: McpServerConfig[]): Promise<void> {
    if (this.settingsScope === undefined) throw new Error('MCP settings are not writable in this deployment')
    await this.settingsScope.replace({ servers })
  }

  private scheduleReconcile(): void {
    this.reconcileTail = this.reconcileTail.then(() => this.reconcile()).catch((error: unknown) => {
      this.ctx.logger.error(`mcp-manager: failed to reconcile connections: ${String(error)}`)
    })
  }

  private async reconcile(): Promise<void> {
    if (this.disposed) return
    const desired = new Map<string, { server: McpServerConfig; resolved: McpClientConfig; key: string }>()
    for (const server of this.current().servers) {
      validateMcpServer(server)
      if (!server.enabled) continue
      const resolved = await this.resolveClientConfig(server)
      desired.set(server.name, { server, resolved, key: configKey(server, resolved) })
    }
    for (const [name, live] of [...this.live]) {
      const want = desired.get(name)
      if (want !== undefined && want.key === live.configKey) continue
      this.live.delete(name)
      await live.fiber.dispose()
    }
    for (const [name, want] of desired) {
      if (this.live.has(name)) continue
      const fiber = ctxPlugin(this.ctx, want.resolved)
      this.live.set(name, { configKey: want.key, fiber, resolved: want.resolved })
      try {
        await fiber
      } catch (error) {
        this.ctx.logger.error(`mcp-manager: failed to start ${name}: ${String(error)}`)
      }
    }
  }

  private async resolveClientConfig(server: McpServerConfig): Promise<McpClientConfig> {
    const resolveMap = async (refs: Record<string, string> | undefined): Promise<Record<string, string>> => {
      const result: Record<string, string> = {}
      for (const [key, ref] of Object.entries(refs ?? {})) {
        const resolved = await this.ctx.credentials.resolve(credentialRef(ref))
        if (resolved?.value !== undefined) result[key] = resolved.value
      }
      return result
    }
    const base = {
      serverName: server.name,
      toolCallTimeoutMs: server.toolCallTimeoutMs ?? 60_000,
      failOnStartupError: server.failOnStartupError ?? false,
    }
    if (server.transport === 'stdio') {
      return { ...base, transport: 'stdio', command: server.command as string, args: server.args ?? [], cwd: server.cwd ?? '', env: await resolveMap(server.env) }
    }
    return { ...base, transport: 'streamable-http', url: server.url as string, headers: await resolveMap(server.headers) }
  }

  private async disposeConnections(): Promise<void> {
    for (const [name, live] of [...this.live]) {
      this.live.delete(name)
      await live.fiber.dispose().catch((error: unknown) => {
        this.ctx.logger.warn(`mcp-manager: failed to stop ${name}: ${String(error)}`)
      })
    }
  }
}

function ctxPlugin(ctx: Context, config: McpClientConfig): Fiber & PromiseLike<Fiber> {
  return ctx.plugin(McpClient, config)
}

function normalizeServerInput(input: McpServerConfig): McpServerConfig {
  const server: McpServerConfig = {
    name: input.name,
    enabled:  input.enabled,
    transport: input.transport,
    ...(input.command === undefined ? {} : { command: input.command }),
    ...(input.args === undefined ? {} : { args: input.args }),
    ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
    ...(input.url === undefined ? {} : { url: input.url }),
    ...(input.headers === undefined ? {} : { headers: input.headers }),
    ...(input.env === undefined ? {} : { env: input.env }),
    ...(input.toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs: input.toolCallTimeoutMs }),
    ...(input.failOnStartupError === undefined ? {} : { failOnStartupError: input.failOnStartupError }),
  }
  validateMcpServer(server)
  return server
}

function normalizeSettings(value: McpSettings): McpSettings {
  const servers = Array.isArray(value.servers) ? value.servers.map(normalizeServerInput) : []
  const seen = new Set<string>()
  for (const server of servers) {
    if (seen.has(server.name)) throw new TypeError(`MCP server "${server.name}" is configured more than once`)
    seen.add(server.name)
  }
  return { servers }
}

function validateSettings(value: McpSettings): void {
  normalizeSettings(value)
}

export const name = 'mcp-manager'
export const inject = ['credentials']

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 用户 MCP 连接目录与动态生命周期管理器。 */
    mcpManager: McpManager
  }
}

/** Cordis namespace plugin entry. */
export function apply(ctx: Context, config: McpSettings = { servers: [] }): McpManager {
  return new McpManager(ctx, config)
}
