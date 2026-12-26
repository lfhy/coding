/** 设置页使用的 MCP 诊断通道，浏览器只能指定已经保存的连接名称。 */
import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionRpcHandler } from 'coding-client-connection'
import { MCP_CONNECTION_CHANNEL, MCP_SERVER_NAME_PATTERN } from 'coding-mcp-config'
import type { McpManager } from './index.ts'

function createHandler(manager: McpManager): ConnectionRpcHandler {
  return async (endpoint, payload, signal) => {
    if (typeof payload === 'object' && payload !== null && !Array.isArray(payload)) {
      const keys = Object.keys(payload)
      if (endpoint === 'status' && keys.length === 0) return { ok: true, value: manager.status() }
      if (endpoint === 'test' && keys.length === 1 && 'name' in payload && typeof payload.name === 'string'
        && MCP_SERVER_NAME_PATTERN.test(payload.name)) {
        return { ok: true, value: await manager.testConnection(payload.name, signal) }
      }
    }
    return {
      ok: false,
      error: { code: 'bad-request', message: 'MCP status 接受空对象，test 只接受已保存的连接名称 name。', details: { issues: [] } },
    }
  }
}

/**
 * 只在具备传输服务时装配回环同源通道。注册归注入回调所在的插件生命周期。
 * @param ctx - MCP 管理器的宿主上下文。
 * @param manager - 只读状态与测试入口。
 * @returns 无返回值，传输服务消失时自动撤销通道。
 */
export function registerMcpRpc(ctx: Context, manager: McpManager): void {
  ctx.inject(['connection', 'webServer'], (web) => {
    web.connection.rpc.handle(MCP_CONNECTION_CHANNEL, createHandler(manager), { authority: 'loopback' })
  })
}
