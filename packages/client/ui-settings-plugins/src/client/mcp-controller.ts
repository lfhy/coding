/** MCP 设置标签页的状态与写入控制器。 */

import type { IApiClient } from 'coding-api-remotes/client'
import type { SettingsScope, SnapshotStore } from 'coding-client-runtime/client'
import { createSnapshotStore } from 'coding-client-runtime/client'

export interface McpServerConfig {
  name: string
  enabled: boolean
  transport: 'stdio' | 'streamable-http'
  command?: string
  args?: string[]
  cwd?: string
  url?: string
  headers?: Record<string, string>
  env?: Record<string, string>
  toolCallTimeoutMs?: number
  failOnStartupError?: boolean
}

interface McpSettings { servers: McpServerConfig[] }

interface ImportedSecret { ref: string; value: string }

function credentialPart(value: string): string {
  const part = value.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '')
  return (part === '' ? 'VALUE' : part).slice(0, 40)
}

function credentialRefFor(serverName: string, kind: 'header' | 'env', key: string): string {
  return `MCP_${credentialPart(serverName)}_${kind.toUpperCase()}_${credentialPart(key)}`
}

/** 浏览器导入器只做 JSON 结构解析和凭据拆分，Host 仍会再次校验。 */
function parseMcpJson(source: string): { servers: McpServerConfig[]; secrets: ImportedSecret[] } {
  const root = JSON.parse(source) as Record<string, unknown>
  const collection: unknown = root.mcpServers ?? root.servers ?? root
  if (typeof collection !== 'object' || collection === null) throw new Error('MCP JSON must contain an object of servers')
  if (Array.isArray(collection)) throw new Error('MCP JSON must contain an object of servers')
  const servers: McpServerConfig[] = []
  const secrets: ImportedSecret[] = []
  for (const [name, value] of Object.entries(collection)) {
    const normalizedName = name.trim().replace(/[^A-Za-z0-9_-]+/g, '_')
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(normalizedName)) throw new Error(`MCP server ${name} has an invalid name`)
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`MCP server ${name} must be an object`)
    const row = value as Record<string, unknown>
    const url = typeof row.url === 'string' ? row.url : typeof row.endpoint === 'string' ? row.endpoint : undefined
    const transport: McpServerConfig['transport'] = url !== undefined || row.transport === 'streamable-http' || row.type === 'http' || row.type === 'sse' ? 'streamable-http' : 'stdio'
    const command = typeof row.command === 'string' ? row.command : undefined
    if (transport === 'stdio' && command === undefined) throw new Error(`MCP server ${name} needs command`)
    if (transport === 'streamable-http' && url === undefined) throw new Error(`MCP server ${name} needs url`)
    const headers: Record<string, string> = {}
    const env: Record<string, string> = {}
    for (const [key, entry] of Object.entries((row.headers ?? {}) as Record<string, unknown>)) {
      if (typeof entry !== 'string') throw new Error(`MCP server ${name} header ${key} must be a string`)
      const ref = credentialRefFor(normalizedName, 'header', key)
      headers[key] = ref
      secrets.push({ ref, value: entry })
    }
    for (const [key, entry] of Object.entries((row.env ?? {}) as Record<string, unknown>)) {
      if (typeof entry !== 'string') throw new Error(`MCP server ${name} env ${key} must be a string`)
      const ref = credentialRefFor(normalizedName, 'env', key)
      env[key] = ref
      secrets.push({ ref, value: entry })
    }
    servers.push({
      name: normalizedName, enabled: row.disabled !== true && row.enabled !== false, transport,
      ...(command === undefined ? {} : { command }),
      args: Array.isArray(row.args) ? row.args.filter((entry): entry is string => typeof entry === 'string') : [],
      ...(typeof row.cwd === 'string' ? { cwd: row.cwd } : {}),
      ...(url === undefined ? {} : { url }),
      ...(Object.keys(headers).length === 0 ? {} : { headers }),
      ...(Object.keys(env).length === 0 ? {} : { env }),
    })
  }
  if (servers.length === 0) throw new Error('MCP JSON contains no servers')
  return { servers, secrets }
}

export interface McpSettingsState {
  status: 'loading' | 'ready' | 'unavailable'
  writable: boolean
  servers: readonly McpServerConfig[]
  busy: boolean
  error: string | null
}

export interface McpSettingsFace {
  hooks: { mcp: SnapshotStore<McpSettingsState> }
  save: (server: McpServerConfig, headerValues?: Record<string, string>, envValues?: Record<string, string>) => Promise<void>
  remove: (name: string) => Promise<void>
  importJson: (text: string) => Promise<void>
}

export function decodeMcpSettings(value: unknown): McpSettings | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const servers = (value as Record<string, unknown>).servers
  if (!Array.isArray(servers)) return { servers: [] }
  const decoded: McpServerConfig[] = []
  for (const item of servers) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue
    const row = item as Record<string, unknown>
    if (typeof row.name !== 'string' || (row.transport !== 'stdio' && row.transport !== 'streamable-http')) continue
    decoded.push({
      name: row.name, enabled: row.enabled !== false, transport: row.transport,
      ...(typeof row.command === 'string' ? { command: row.command } : {}),
      ...(Array.isArray(row.args) ? { args: row.args.filter((arg): arg is string => typeof arg === 'string') } : {}),
      ...(typeof row.cwd === 'string' ? { cwd: row.cwd } : {}),
      ...(typeof row.url === 'string' ? { url: row.url } : {}),
      ...(typeof row.headers === 'object' && row.headers !== null ? { headers: Object.fromEntries(Object.entries(row.headers).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) } : {}),
      ...(typeof row.env === 'object' && row.env !== null ? { env: Object.fromEntries(Object.entries(row.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) } : {}),
      ...(typeof row.toolCallTimeoutMs === 'number' ? { toolCallTimeoutMs: row.toolCallTimeoutMs } : {}),
      ...(row.failOnStartupError === true ? { failOnStartupError: true } : {}),
    })
  }
  return { servers: decoded }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 将 MCP 设置 scope 与只写凭据 API 绑定到一个响应式面。 */
export class McpSettingsController {
  private readonly store: SnapshotStore<McpSettingsState>
  private current: McpSettings = { servers: [] }
  private busy = false
  private error: string | null = null
  private disposed = false

  constructor(
    private readonly scope: SettingsScope<McpSettings>,
    private readonly api: IApiClient,
  ) {
    this.store = createSnapshotStore(this.snapshot())
    scope.subscribe(() => {
      const value = scope.getSnapshot().value
      if (value !== undefined) this.current = value
      this.publish()
    })
  }

  inject(): McpSettingsFace {
    return {
      hooks: { mcp: this.store },
      save: (server, headerValues, envValues) => this.save(server, headerValues, envValues),
      remove: name => this.remove(name),
      importJson: text => this.importJson(text),
    }
  }

  dispose(): void { this.disposed = true }

  private snapshot(): McpSettingsState {
    const scope = this.scope.getSnapshot()
    return {
      status: scope.status === 'ready' ? 'ready' : scope.status === 'unavailable' ? 'unavailable' : 'loading',
      writable: scope.writable,
      servers: this.current.servers,
      busy: this.busy,
      error: this.error,
    }
  }

  private publish(): void {
    if (!this.disposed) this.store.set(this.snapshot())
  }

  private async setCredential(ref: string, value: string): Promise<void> {
    const response = await this.api.credentials.set({ ref, value })
    if (!response.result.ok) throw new Error(response.result.error.message)
  }

  private async unsetCredential(ref: string): Promise<void> {
    const response = await this.api.credentials.unset({ ref })
    if (!response.result.ok) throw new Error(response.result.error.message)
  }

  private async writeServers(servers: McpServerConfig[]): Promise<void> {
    await this.scope.set('servers', servers)
    this.current = { servers }
  }

  private async save(
    server: McpServerConfig,
    headerValues: Record<string, string> = {},
    envValues: Record<string, string> = {},
  ): Promise<void> {
    if (this.busy) return
    this.busy = true
    this.error = null
    this.publish()
    try {
      const headers = { ...(server.headers ?? {}) }
      const env = { ...(server.env ?? {}) }
      for (const [key, value] of Object.entries(headerValues)) {
        if (value.trim() === '') continue
        const ref = headers[key] ?? credentialRefFor(server.name, 'header', key)
        await this.setCredential(ref, value)
        headers[key] = ref
      }
      for (const [key, value] of Object.entries(envValues)) {
        if (value.trim() === '') continue
        const ref = env[key] ?? credentialRefFor(server.name, 'env', key)
        await this.setCredential(ref, value)
        env[key] = ref
      }
      const next: McpServerConfig = {
        ...server,
        ...(Object.keys(headers).length === 0 ? {} : { headers }),
        ...(Object.keys(env).length === 0 ? {} : { env }),
      }
      await this.writeServers([...this.current.servers.filter(row => row.name !== next.name), next])
    } catch (error) {
      this.error = message(error)
      throw error
    } finally {
      this.busy = false
      this.publish()
    }
  }

  private async remove(name: string): Promise<void> {
    if (this.busy) return
    this.busy = true
    this.error = null
    this.publish()
    try {
      const current = this.current.servers.find(row => row.name === name)
      for (const ref of [...Object.values(current?.headers ?? {}), ...Object.values(current?.env ?? {})]) {
        await this.unsetCredential(ref).catch(() => undefined)
      }
      await this.writeServers(this.current.servers.filter(row => row.name !== name))
    } catch (error) {
      this.error = message(error)
      throw error
    } finally {
      this.busy = false
      this.publish()
    }
  }

  private async importJson(text: string): Promise<void> {
    const parsed = parseMcpJson(text)
    const byName = new Map(this.current.servers.map(row => [row.name, row]))
    this.busy = true
    this.error = null
    this.publish()
    try {
      for (const secret of parsed.secrets) await this.setCredential(secret.ref, secret.value)
      for (const server of parsed.servers) byName.set(server.name, server)
      await this.writeServers([...byName.values()])
    } catch (error) {
      this.error = message(error)
      throw error
    } finally {
      this.busy = false
      this.publish()
    }
  }
}
