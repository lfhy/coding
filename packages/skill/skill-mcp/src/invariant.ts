/** `coding-skill-mcp` 只登记技能提供方，没有独立运行时不变量。 */

import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from 'coding-invariants'

const install: InvariantInstaller = () => {
  // No runtime invariant: this package only contributes a skill provider.
}
export const name = 'skill-mcp-invariant'
export const inject = ['invariants']
export const apply = (ctx: Context): Promise<() => void> => Promise.resolve(ctx.invariants.register('coding-skill-mcp', install))
