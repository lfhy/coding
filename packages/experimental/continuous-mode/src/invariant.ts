/** Built-in continuous mode has no separate invariant beyond its goal and agent domains. */
import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from 'coding-invariants'
const install: InvariantInstaller = () => {
  // No runtime invariant: continuous mode validates its state at each host boundary.
}
export const name = 'continuous-mode-invariant'
export const inject = ['invariants']
export const apply = (ctx: Context): Promise<() => void> => Promise.resolve(ctx.invariants.register('coding-continuous-mode', install))
