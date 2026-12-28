/** Host 侧的 MCP 设置与动态连接管理器。 */

import { aborted, isDeepStrictEqual } from 'node:util'
import { Service } from '@deepseek-ai/cordis'
import type { Context, Fiber } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { credentialRef } from 'coding-credentials'
import * as McpClient from 'coding-mcp-client'
import {
  credentialRefFor, parseMcpJson, validateMcpServer,
} from 'coding-mcp-config'
import type {
  McpConnectionStatus, McpImportResult, McpServerConfig, McpServerStatus, McpSettings, McpTestResult, McpToolInfo, McpTransport,
} from 'coding-mcp-config'
import { settingsNamespace } from 'coding-settings'
import type { SettingsScope } from 'coding-settings'
import type {} from 'coding-settings/types'
import { registerMcpRpc } from './rpc.ts'

export { credentialRefFor, parseMcpJson, validateMcpServer }
export type { McpImportResult, McpServerConfig, McpSettings, McpTransport }

/** 设置文档中的命名空间。 */
export const MCP_SETTINGS_NAMESPACE = settingsNamespace('mcp')

const DEFAULT_TIMEOUT_MS = 60_000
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
  toolCallTimeoutMs: z.number().min(1).max(900_000).default(DEFAULT_TIMEOUT_MS),
  failOnStartupError: z.boolean().default(false),
})

/**
 * Host 的 MCP 插件配置，复用设置页和导入器保存的服务列表。
 */
export interface Config {
  /** 当前 Host 需要管理的连接。 */
  servers: McpSettings['servers']
}

/** 通过 settings.describe 提供给设置页的连接配置。 */
export const Config: z<Config> = z.object({
  servers: z.array(ServerSchema).default([]),
})

/** 配置工具使用的脱敏摘要，connected 指当前客户端已完成握手和工具发现。 */
export type McpConnectionSummary = {
  name: string
  enabled: boolean
  transport: McpTransport
  command?: string
  url?: string
  headerNames: string[]
  envNames: string[]
  connected: boolean
}

type McpClientConfig = McpClient.Config

interface LiveConnection {
  server: McpServerConfig
  resolved: McpClientConfig
  fiber: Fiber
  started: Promise<void>
  monitor: { handle?: McpClient.ConnectionHandle; failed?: boolean }
}

/** 即使服务端在工具说明中回显了请求头或环境变量，也不把已知密钥发送到设置页。 */
function visibleTools(config: McpClientConfig, tools: McpToolInfo[]): McpToolInfo[] {
  const values = Object.values(config.transport === 'stdio' ? config.env : config.headers)
    .filter(Boolean).sort((a, b) => b.length - a.length)
  const redact = (text: string): string => values.reduce((result, value) => result.replaceAll(value, '•••'), text)
  return tools.map(tool => ({ name: redact(tool.name), description: redact(tool.description) }))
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

  private readonly base: McpSettings
  private settingsScope: SettingsScope<McpSettings> | undefined
  private readonly live = new Map<string, LiveConnection>()
  private readonly setupFailures = new Map<string, 'credentials' | 'unavailable'>()
  private readonly tests = new Map<string, { abort: AbortController; done: Promise<McpTestResult> }>()
  private reconcileTail: Promise<void> = Promise.resolve()
  private disposed = false

  /**
   * @param ctx - 提供凭据和可选设置服务的 Host 上下文。
   * @param entry - 部署层提供的初始连接。
   */
  constructor(ctx: Context, entry: McpSettings = { servers: [] }) {
    super(ctx, 'mcpManager')
    this.base = normalizeSettings(entry)
    ctx.inject(['settings'], (sctx) => {
      const scope = sctx.settings.register(MCP_SETTINGS_NAMESPACE, Config, {
        base: this.base,
        validate: validateSettings,
      })
      this.settingsScope = scope
      this.scheduleReconcile()
      sctx.effect(() => scope.watch(() => { this.scheduleReconcile() }), 'mcp-manager: settings changes')
      sctx.effect(() => () => {
        this.settingsScope = undefined
        this.scheduleReconcile()
      }, 'mcp-manager: settings scope')
    })
    ctx.on('credentials/updated', (ref) => {
      if (this.current().servers.some(server =>
        [...Object.values(server.headers ?? {}), ...Object.values(server.env ?? {})].includes(ref))) this.scheduleReconcile()
    })
    registerMcpRpc(ctx, this)
    ctx.effect(() => () => {
      this.disposed = true
      for (const test of this.tests.values()) test.abort.abort()
      return this.disposeConnections()
    }, 'mcp-manager: connections')
  }

  private current(): McpSettings {
    return this.settingsScope?.get() ?? this.base
  }

  /**
   * 为配置工具读取脱敏连接目录，连接是否可用以实际握手和工具发现为准。
   * @returns 保留传输方式和字段名，不包含标头值或环境变量值。
   */
  list(): McpConnectionSummary[] {
    return this.current().servers.map(server => ({
      name: server.name,
      enabled: server.enabled,
      transport: server.transport,
      ...(server.command === undefined ? {} : { command: server.command }),
      ...(server.url === undefined ? {} : { url: server.url }),
      headerNames: Object.keys(server.headers ?? {}),
      envNames: Object.keys(server.env ?? {}),
      connected: this.statusOf(server).state === 'connected',
    }))
  }

  /**
   * 读取当前常驻连接，配置刚切换时不能使用同名旧实例的工具。
   * @returns 每台已保存服务器的状态及已发现工具。
   */
  status(): McpServerStatus[] {
    return this.current().servers.map(server => ({ name: server.name, ...this.statusOf(server) }))
  }

  private statusOf(server: McpServerConfig): McpConnectionStatus {
    if (!server.enabled) return { state: 'disabled' }
    const issue = this.setupFailures.get(server.name)
    if (issue) return { state: 'failed', issue }
    const live = this.live.get(server.name)
    if (!live || !isDeepStrictEqual(server, live.server)) return { state: 'connecting' }
    if (live.monitor.failed) return { state: 'failed', issue: 'connect' }
    const state = live.monitor.handle?.snapshot() ?? { state: 'connecting' }
    return state.state === 'connected' ? { ...state, tools: visibleTools(live.resolved, state.tools) } : state
  }

  /**
   * 只测试已保存的配置。同一名称的检测合并，临时连接不注册工具或写回设置。
   * @param name - 设置中的连接名称。
   * @param signal - 请求取消时停止本次工具发现。
   * @returns 工具清单或可安全展示的错误类别。
   */
  async testConnection(name: string, signal: AbortSignal): Promise<McpTestResult> {
    const server = this.current().servers.find(row => row.name === name)
    if (!server || this.disposed || signal.aborted) return { ok: false, issue: 'unavailable' }
    const running = this.tests.get(name)
    if (running) return running.done

    const abort = new AbortController()
    const deadline = AbortSignal.timeout(Math.ceil(server.toolCallTimeoutMs ?? DEFAULT_TIMEOUT_MS))
    const combined = AbortSignal.any([signal, abort.signal, deadline])
    const done = this.check(server, combined)
    this.tests.set(name, { abort, done })
    try {
      return await done
    } finally {
      this.tests.delete(name)
    }
  }

  private async check(server: McpServerConfig, signal: AbortSignal): Promise<McpTestResult> {
    try {
      await this.reconcileTail
      if (signal.aborted) return { ok: false, issue: 'unavailable' }
      const live = this.live.get(server.name)
      if (server.enabled) {
        const issue = this.setupFailures.get(server.name)
        if (issue) return { ok: false, issue }
        if (!live || !isDeepStrictEqual(server, live.server)) return { ok: false, issue: 'unavailable' }
        if (live.monitor.failed) return await this.restart(live, signal)
        if (!live.monitor.handle) return { ok: false, issue: 'unavailable' }
        const result = await live.monitor.handle.test(signal)
        return result.ok ? { ok: true, tools: visibleTools(live.resolved, result.tools) } : result
      }
      const config = await this.resolveClientConfig(server)
      const result = await McpClient.probeConnection(config, signal)
      return result.ok ? { ok: true, tools: visibleTools(config, result.tools) } : result
    } catch {
      return { ok: false, issue: server.enabled ? 'connect' : 'credentials' }
    }
  }

  /** 严格启动失败后 Cordis 已回滚客户端，显式测试应恢复常驻工具，不能只返回临时探测成功。 */
  private async restart(live: LiveConnection, signal: AbortSignal): Promise<McpTestResult> {
    const { server, resolved } = live
    await live.fiber.dispose()
    if (signal.aborted) return { ok: false, issue: 'unavailable' }
    this.live.delete(server.name)
    const retry = this.startClient(server, resolved)
    this.changed()
    await Promise.race([retry.started, aborted(signal, retry)])
    const state = this.statusOf(server)
    return state.state === 'connected' ? { ok: true, tools: state.tools }
      : { ok: false, issue: 'issue' in state ? state.issue : 'timeout' }
  }

  /**
   * 添加或替换一条连接，将标头和环境变量值写入凭据存储。
   * @param input - 连接配置和只写凭据。
   * @returns 保存后的脱敏配置，连接可能尚在启动。
   */
  async upsert(
    input: McpServerConfig & { headerValues?: Record<string, string>; envValues?: Record<string, string> },
  ): Promise<McpConnectionSummary> {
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

  /**
   * 删除连接配置并清理其托管凭据。
   * @param name - 连接名称。
   * @returns 设置提交后完成。
   */
  async remove(name: string): Promise<void> {
    const current = this.current().servers.find(server => server.name === name)
    if (current !== undefined) {
      for (const ref of [...Object.values(current.headers ?? {}), ...Object.values(current.env ?? {})]) {
        await this.ctx.credentials.unset(credentialRef(ref)).catch(() => undefined)
      }
    }
    await this.replaceSettings(this.current().servers.filter(server => server.name !== name))
  }

  /**
   * 导入标准 mcpServers JSON，按名称合并连接。
   * @param source - 配置对象或 JSON 字符串。
   * @returns 合并后的脱敏连接目录。
   */
  async importJson(source: unknown): Promise<McpConnectionSummary[]> {
    const parsed = parseMcpJson(source)
    const byRef = new Map(parsed.secrets.map(secret => [secret.ref, secret.value]))
    const values = (refs: Record<string, string> = {}): Record<string, string> =>
      Object.fromEntries(Object.entries(refs)
        .map(([key, ref]) => [key, byRef.get(ref)])
        .filter((entry): entry is [string, string] => !!entry[1]))
    for (const server of parsed.servers) {
      await this.upsert({ ...server, headerValues: values(server.headers), envValues: values(server.env) })
    }
    return this.list()
  }

  /**
   * 等待当前连接首次同步结束，后续重试由各自的客户端独立管理。
   * @returns 所有已装配实例完成启动尝试后结束。
   */
  async ready(): Promise<void> {
    await this.reconcileTail
    await Promise.all([...this.live.values()].map(live => live.started))
  }

  private async replaceSettings(servers: McpServerConfig[]): Promise<void> {
    if (this.settingsScope === undefined) throw new Error('MCP settings are not writable in this deployment')
    await this.settingsScope.replace({ servers })
  }

  private changed(source?: Pick<LiveConnection, 'server' | 'monitor'>): void {
    // 已被移除或替换的客户端可能在关闭时才完成握手，不能通知页面重读旧实例。
    if (this.disposed || (source && this.live.get(source.server.name)?.monitor !== source.monitor)) return
    this.ctx.emit('mcp/connections-updated')
  }

  private scheduleReconcile(): void {
    const pending = [...this.tests.values()]
    for (const test of pending) test.abort.abort()
    this.reconcileTail = this.reconcileTail.then(async () => {
      // 临时 STDIO 进程必须先退出，再按新配置启动常驻进程。
      await Promise.all(pending.map(test => test.done))
      if (!this.disposed) await this.reconcile()
    }).catch((error: unknown) => {
      this.ctx.logger.error(`mcp-manager: failed to reconcile connections: ${String(error)}`)
    })
  }

  private async reconcile(): Promise<void> {
    const desired = new Map<string, { server: McpServerConfig; resolved: McpClientConfig }>()
    this.setupFailures.clear()
    for (const server of this.current().servers) {
      if (!server.enabled) continue
      try {
        desired.set(server.name, { server, resolved: await this.resolveClientConfig(server) })
      } catch {
        this.setupFailures.set(server.name, 'credentials')
      }
    }
    for (const [name, live] of this.live) {
      const want = desired.get(name)
      if (want && isDeepStrictEqual(want.server, live.server) && isDeepStrictEqual(want.resolved, live.resolved)) continue
      this.live.delete(name)
      await live.fiber.dispose()
    }
    if (this.disposed) return
    for (const { server, resolved } of desired.values()) {
      if (this.live.has(server.name)) continue
      try {
        this.startClient(server, resolved)
      } catch (error) {
        this.setupFailures.set(server.name, 'unavailable')
        this.ctx.logger.error(`mcp-manager: failed to start ${server.name}: ${String(error)}`)
      }
    }
    this.changed()
  }

  // 显式重试可能由其他插件经服务代理调用，子插件始终挂在管理器的上下文下。
  private readonly startClient = (server: McpServerConfig, resolved: McpClientConfig): LiveConnection => {
    const { name } = server
    const monitor: LiveConnection['monitor'] = {}
    const changed = (): void => { this.changed({ server, monitor }) }
    const plugin = McpClient.managedClient((handle) => { monitor.handle = handle }, changed)
    const fiber = this.ctx.plugin(plugin, resolved)
    // 避免一台服务器的握手阻塞其他连接或停用请求。
    const started = Promise.resolve(fiber).then(() => {}, () => {
      monitor.failed = true
      changed()
    })
    const live = { server, resolved, fiber, started, monitor }
    this.live.set(name, live)
    return live
  }

  private async resolveClientConfig(server: McpServerConfig): Promise<McpClientConfig> {
    const resolveMap = async (refs: Record<string, string> | undefined): Promise<Record<string, string>> => {
      const result: Record<string, string> = {}
      for (const [key, ref] of Object.entries(refs ?? {})) {
        const resolved = await this.ctx.credentials.resolve(credentialRef(ref))
        if (resolved?.value === undefined) throw new Error('MCP 凭据不可用')
        result[key] = resolved.value
      }
      return result
    }
    const base = {
      serverName: server.name,
      toolCallTimeoutMs: server.toolCallTimeoutMs ?? DEFAULT_TIMEOUT_MS,
      failOnStartupError: server.failOnStartupError ?? false,
    }
    if (server.transport === 'stdio') {
      return { ...base, transport: 'stdio', command: server.command as string, args: server.args ?? [], cwd: server.cwd ?? '', env: await resolveMap(server.env) }
    }
    return { ...base, transport: 'streamable-http', url: server.url as string, headers: await resolveMap(server.headers) }
  }

  private async disposeConnections(): Promise<void> {
    await Promise.all([...this.tests.values()].map(test => test.done))
    await this.reconcileTail
    for (const [name, live] of [...this.live]) {
      this.live.delete(name)
      await live.fiber.dispose().catch((error: unknown) => {
        this.ctx.logger.warn(`mcp-manager: failed to stop ${name}: ${String(error)}`)
      })
    }
  }
}

function normalizeServerInput(input: McpServerConfig): McpServerConfig {
  const server: McpServerConfig = {
    name: input.name,
    enabled: input.enabled,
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
  const servers = value.servers.map(normalizeServerInput)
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

/**
 * 在宿主提供 MCP 连接管理器。
 * @param ctx - 服务所属上下文。
 * @param config - 部署提供的连接配置。
 * @returns 与本插件生命周期绑定的管理器。
 */
export function apply(ctx: Context, config: Config = { servers: [] }): McpManager {
  return new McpManager(ctx, config)
}
