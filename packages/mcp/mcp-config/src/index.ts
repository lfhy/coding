/** MCP 配置的 Host／Client 共享契约，以及标准 mcpServers JSON 导入器。 */

export { MCP_CONNECTION_CHANNEL } from './runtime.ts'
export type { McpConnectionIssue, McpConnectionStatus, McpServerStatus, McpTestResult, McpToolInfo } from './runtime.ts'

/** 已保存的连接支持本地标准输入输出或 Streamable HTTP。 */
export type McpTransport = 'stdio' | 'streamable-http'

/** 设置文档中持久化的一条 MCP 连接。密钥字段只保存凭据引用。 */
export interface McpServerConfig {
  /** 模型工具名称使用的稳定命名空间。 */
  name: string
  /** 是否启动连接并暴露工具。 */
  enabled: boolean
  /** MCP 传输类型。 */
  transport: McpTransport
  /** stdio 可执行文件。 */
  command?: string
  /** stdio 参数。 */
  args?: string[]
  /** stdio 工作目录。 */
  cwd?: string
  /** Streamable HTTP 端点。 */
  url?: string
  /** 自定义标头到凭据引用的映射。 */
  headers?: Record<string, string>
  /** stdio 环境变量到凭据引用的映射。 */
  env?: Record<string, string>
  /** 每次工具调用的超时。 */
  toolCallTimeoutMs?: number
  /** 初次连接失败时是否阻止 Host 启动。 */
  failOnStartupError?: boolean
}

/** `mcp` settings namespace 的值。 */
export interface McpSettings {
  servers: McpServerConfig[]
}

/** 导入结果中需要通过 credentials.set 写入的明文值。 */
export interface McpImportedSecret {
  ref: string
  value: string
}

/** 一次 JSON 导入的规范化结果。 */
export interface McpImportResult {
  servers: McpServerConfig[]
  secrets: McpImportedSecret[]
}

/** 连接名称也是工具命名空间，表单、RPC 和插件配置共用相同的字符与长度限制。 */
export const MCP_SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/

/**
 * 将配置键转换为凭据引用片段。
 * @param value - 连接名称或字段名。
 * @returns 归一化后的大写片段，截断到 40 个字符，空片段使用 VALUE。
 */
export function credentialPart(value: string): string {
  const part = value.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '')
  return part === '' ? 'VALUE' : part.slice(0, 40)
}

/**
 * 为一个 MCP 服务器的环境变量或标头生成凭据引用。
 * @param serverName - 已保存的连接名称。
 * @param kind - 字段所属的凭据类别。
 * @param key - 标头名称或环境变量名称。
 * @returns 凭据存储键。大小写或标点不同的名称可能对应相同的键。
 */
export function credentialRefFor(serverName: string, kind: 'header' | 'env', key: string): string {
  return `MCP_${credentialPart(serverName)}_${kind.toUpperCase()}_${credentialPart(key)}`
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError(`${label} must be an object`)
  return value as Record<string, unknown>
}

function stringValue(value: unknown, label: string, required = false): string | undefined {
  if (value === undefined || value === null) {
    if (required) throw new TypeError(`${label} is required`)
    return undefined
  }
  if (typeof value !== 'string' || value.length > 4096) throw new TypeError(`${label} must be a string`)
  return value
}

function stringMap(value: unknown, label: string): Record<string, string> {
  if (value === undefined) return {}
  const record = asRecord(value, label)
  const result: Record<string, string> = {}
  for (const [key, entry] of Object.entries(record)) {
    if (key.length === 0 || key.length > 256) throw new TypeError(`${label} contains an invalid key`)
    result[key] = stringValue(entry, `${label}.${key}`, true) as string
  }
  return result
}

function normalizeName(raw: string): string {
  const name = raw.trim().replace(/[^A-Za-z0-9_-]+/g, '_')
  if (!MCP_SERVER_NAME_PATTERN.test(name)) throw new TypeError(`MCP server name "${raw}" must match ${String(MCP_SERVER_NAME_PATTERN)}`)
  return name
}

function normalizeServer(name: string, raw: unknown): { server: McpServerConfig; secrets: McpImportedSecret[] } {
  const record = asRecord(raw, `mcpServers.${name}`)
  const command = stringValue(record.command, `mcpServers.${name}.command`)
  const url = stringValue(record.url ?? record.endpoint, `mcpServers.${name}.url`)
  const transportValue = stringValue(record.transport ?? record.type, `mcpServers.${name}.transport`)
  const transport: McpTransport = url !== undefined || transportValue === 'streamable-http' || transportValue === 'http' || transportValue === 'sse'
    ? 'streamable-http' : 'stdio'
  if (transport === 'stdio' && command === undefined) throw new TypeError(`mcpServers.${name}.command is required for stdio`)
  if (transport === 'streamable-http' && url === undefined) throw new TypeError(`mcpServers.${name}.url is required for Streamable HTTP`)
  const argsValue = record.args
  const args = argsValue === undefined ? [] : Array.isArray(argsValue)
    ? argsValue.map((item, index) => stringValue(item, `mcpServers.${name}.args[${index}]`, true) as string)
    : (() => { throw new TypeError(`mcpServers.${name}.args must be an array`) })()
  const headers = stringMap(record.headers, `mcpServers.${name}.headers`)
  const env = stringMap(record.env, `mcpServers.${name}.env`)
  const secrets: McpImportedSecret[] = []
  const headerRefs: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers)) {
    const ref = credentialRefFor(name, 'header', key)
    headerRefs[key] = ref
    secrets.push({ ref, value })
  }
  const envRefs: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    const ref = credentialRefFor(name, 'env', key)
    envRefs[key] = ref
    secrets.push({ ref, value })
  }
  const timeout = record.toolCallTimeoutMs
  if (timeout !== undefined && (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout < 1 || timeout > 900_000)) {
    throw new TypeError(`mcpServers.${name}.toolCallTimeoutMs must be between 1 and 900000`)
  }
  const cwd = stringValue(record.cwd, `mcpServers.${name}.cwd`)
  return {
    server: {
      name: normalizeName(name), enabled: record.disabled !== true && record.enabled !== false, transport,
      ...(command === undefined ? {} : { command }), args,
      ...(cwd === undefined ? {} : { cwd }),
      ...(url === undefined ? {} : { url }),
      ...(Object.keys(headerRefs).length === 0 ? {} : { headers: headerRefs }),
      ...(Object.keys(envRefs).length === 0 ? {} : { env: envRefs }),
      ...(timeout === undefined ? {} : { toolCallTimeoutMs: timeout }),
      ...(record.failOnStartupError === true ? { failOnStartupError: true } : {}),
    },
    secrets,
  }
}

/**
 * 解析 Claude／Codex 风格的 `mcpServers` JSON，并把明文密钥拆成凭据写入项。
 * @param source - JSON 字符串或已解析的对象。
 * @returns 规范化的 MCP 连接和待写入凭据。
 */
export function parseMcpJson(source: unknown): McpImportResult {
  let value: unknown = source
  if (typeof source === 'string') {
    try { value = JSON.parse(source) as unknown } catch (error) {
      throw new TypeError(`MCP JSON 无法解析: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const root = asRecord(value, 'MCP JSON')
  const collection = root.mcpServers ?? root.servers ?? root
  const records = asRecord(collection, 'mcpServers')
  const servers: McpServerConfig[] = []
  const secrets: McpImportedSecret[] = []
  for (const [rawName, rawConfig] of Object.entries(records)) {
    const normalized = normalizeServer(rawName, rawConfig)
    servers.push(normalized.server)
    secrets.push(...normalized.secrets)
  }
  if (servers.length === 0) throw new TypeError('MCP JSON 没有可导入的服务器')
  return { servers, secrets }
}

/**
 * 校验连接名称、传输配置和凭据引用，非法记录抛出 TypeError。
 * @param server - 已归一化、仅保存凭据引用的配置。
 * @returns 校验通过时无返回值。
 */
export function validateMcpServer(server: McpServerConfig): void {
  if (!MCP_SERVER_NAME_PATTERN.test(server.name)) throw new TypeError(`MCP server name "${server.name}" is invalid`)
  const transport = server.transport as string
  if (transport === 'stdio') {
    if (typeof server.command !== 'string' || server.command.trim() === '') throw new TypeError(`MCP server ${server.name} needs command`)
  } else if (transport === 'streamable-http') {
    if (typeof server.url !== 'string' || server.url.trim() === '') throw new TypeError(`MCP server ${server.name} needs url`)
    const parsed = new URL(server.url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new TypeError(`MCP server ${server.name} url must use HTTP(S)`)
    if (parsed.username || parsed.password || parsed.search || parsed.hash) throw new TypeError(`MCP server ${server.name} url cannot contain credentials, query, or fragment`)
  } else throw new TypeError(`MCP server ${server.name} transport is invalid`)
  for (const map of [server.headers ?? {}, server.env ?? {}]) {
    for (const [key, ref] of Object.entries(map)) {
      if (key.length === 0 || typeof ref !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(ref)) throw new TypeError(`MCP server ${server.name} has an invalid credential reference`)
    }
  }
}
