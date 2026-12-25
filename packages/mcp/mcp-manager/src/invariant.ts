/** `coding-mcp-manager` 的不变量 companion。当前连接快照由 MCP 客户端和设置服务各自持有，无额外注册。 */

import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from 'coding-invariants'

const PACKAGE_NAME = 'coding-mcp-manager'

export const name = 'mcp-manager-invariant'
export const inject = ['invariants']

const install: InvariantInstaller = () => {
  // No runtime invariant: the live connection state is owned by MCP client fibers.
}

/** 注册包级不变量 companion。 */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
