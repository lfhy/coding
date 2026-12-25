/** `coding-tool-mcp-config` 的不变量 companion。工具注册表负责其运行时一致性。 */

import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from 'coding-invariants'

const install: InvariantInstaller = () => {
  // No runtime invariant: tool registration is the registry's responsibility.
}
export const name = 'tool-mcp-config-invariant'
export const inject = ['invariants']
export const apply = (ctx: Context): Promise<() => void> => Promise.resolve(ctx.invariants.register('coding-tool-mcp-config', install))
