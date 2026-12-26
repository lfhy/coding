/** MCP 连接设置页与宿主共享的只读状态，服务端诊断只传固定类别。 */
import type {} from '@deepseek-ai/cordis'

/** 连接状态和显式测试共用的回环 RPC 通道。 */
export const MCP_CONNECTION_CHANNEL = '/mcp-connections'

/** 服务器公布的原始名称和说明，不包含调用参数或返回值。 */
export interface McpToolInfo {
  name: string
  description: string
}

/** 错误可能来自带凭据的远程服务，原文不得发给浏览器。 */
export type McpConnectionIssue = 'connect' | 'closed' | 'tools' | 'conflict' | 'timeout' | 'credentials' | 'unavailable'

/** 只有当前客户端完成握手和工具同步后才展示已连接。 */
export type McpConnectionStatus =
  | { state: 'disabled' | 'connecting' }
  | { state: 'connected'; tools: McpToolInfo[] }
  | { state: 'reconnecting' | 'failed'; issue: McpConnectionIssue }

/** 设置中的名称用于关联状态和配置，不暴露地址、命令或凭据。 */
export type McpServerStatus = McpConnectionStatus & { name: string }

/** 单次检测的结果与常驻客户端的生命周期相互独立。 */
export type McpTestResult = { ok: true; tools: McpToolInfo[] } | { ok: false; issue: McpConnectionIssue }

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * MCP 连接状态或工具目录发生变化，回环客户端可按需重读。
     * @mode emit
     */
    'mcp/connections-updated'(): void
  }
}
