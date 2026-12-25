/** 面向模型的 MCP 连接配置工具。 */

import type { Context } from '@deepseek-ai/cordis'
import type { JsonValue } from 'coding-session'
import type { McpServerConfig } from 'coding-mcp-config'
import { parseMcpJson } from 'coding-mcp-manager'
import type { McpManager } from 'coding-mcp-manager'
import { defineTool } from 'coding-tools'

export const name = 'tool-mcp-config'
export const inject = ['tools', 'mcpManager']

function managerOf(ctx: Context): McpManager {
  const manager = ctx.get('mcpManager')
  if (manager === undefined) throw new Error('MCP 配置服务不可用')
  return manager
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError('server must be an object')
  return value as Record<string, unknown>
}

function serverFromArgs(value: unknown): McpServerConfig & { headerValues?: Record<string, string>; envValues?: Record<string, string> } {
  const raw = asRecord(value)
  if (typeof raw.name !== 'string' || typeof raw.transport !== 'string') throw new TypeError('server.name and server.transport are required')
  return {
    name: raw.name,
    transport: raw.transport as McpServerConfig['transport'],
    enabled: raw.enabled !== false,
    ...(typeof raw.command === 'string' ? { command: raw.command } : {}),
    ...(Array.isArray(raw.args) ? { args: raw.args.filter((item): item is string => typeof item === 'string') } : {}),
    ...(typeof raw.cwd === 'string' ? { cwd: raw.cwd } : {}),
    ...(typeof raw.url === 'string' ? { url: raw.url } : {}),
    ...(typeof raw.headers === 'object' && raw.headers !== null ? { headers: Object.fromEntries(Object.entries(raw.headers).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) } : {}),
    ...(typeof raw.env === 'object' && raw.env !== null ? { env: Object.fromEntries(Object.entries(raw.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) } : {}),
    ...(typeof raw.headerValues === 'object' && raw.headerValues !== null ? { headerValues: Object.fromEntries(Object.entries(raw.headerValues).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) } : {}),
    ...(typeof raw.envValues === 'object' && raw.envValues !== null ? { envValues: Object.fromEntries(Object.entries(raw.envValues).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) } : {}),
    ...(typeof raw.toolCallTimeoutMs === 'number' ? { toolCallTimeoutMs: raw.toolCallTimeoutMs } : {}),
    ...(raw.failOnStartupError === true ? { failOnStartupError: true } : {}),
  }
}

/** Register `mcp_configure`, which edits the same persistent MCP directory as Settings. */
export function apply(ctx: Context): void {
  ctx.tools.register(defineTool({
    name: 'mcp_configure',
    description:
      'Manage user MCP connections in Harness. Use action "list" to inspect configured servers. '
      + 'Use "upsert" with a server object to add or replace one connection. Use transport "stdio" with command/args '
      + 'or "streamable-http" with url. Put plain header and environment values in headerValues/envValues so they are '
      + 'stored write-only in the credentials vault, and use headers/env for existing credential references. '
      + 'Use "import_json" with the standard {"mcpServers": {...}} document for several servers. '
      + 'Use "remove" with name to disconnect and delete its saved references. Only add servers the user requested.',
    parameters: {
      action: { type: 'string', required: true, enum: ['list', 'upsert', 'remove', 'import_json'] },
      server: { type: 'json', description: 'Server object for upsert.' },
      name: { type: 'string', description: 'Server namespace for remove.' },
      json: { type: 'string', description: 'Standard mcpServers JSON document for import_json.' },
    },
    output: {
      schema: { type: 'json' },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    async execute(args): Promise<JsonValue> {
      const manager = managerOf(ctx)
      const action = args.action
      switch (action) {
        case 'list': return { servers: manager.list() }
        case 'upsert': return { server: await manager.upsert(serverFromArgs(args.server)) }
        case 'remove':
          if (typeof args.name !== 'string' || args.name.trim() === '') throw new TypeError('name is required for remove')
          await manager.remove(args.name)
          return { removed: args.name, servers: manager.list() }
        case 'import_json': {
          if (typeof args.json !== 'string') throw new TypeError('json is required for import_json')
          // Parse here for a useful validation error before the manager starts writes.
          parseMcpJson(args.json)
          return { servers: await manager.importJson(args.json) }
        }
        default: throw new TypeError(`unsupported mcp_configure action: ${String(action)}`)
      }
    },
  }))
}
