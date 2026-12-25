/** `coding-mcp-config` 只提供纯配置解析，没有运行时不变量。 */

import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from 'coding-invariants'

const install: InvariantInstaller = () => {
  // No runtime invariant: this package only parses detached JSON.
}
export const name = 'mcp-config-invariant'
export const inject = ['invariants']
export const apply = (ctx: Context): Promise<() => void> => Promise.resolve(ctx.invariants.register('coding-mcp-config', install))
