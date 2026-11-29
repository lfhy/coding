/**
 * Package-owned invariant companion for `coding-tool-remote-host`.
 * @module coding-tool-remote-host/invariant
 */

/* jscpd:ignore-start */
import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from 'coding-invariants'

const PACKAGE_NAME = 'coding-tool-remote-host'

/** Cordis companion plugin name. */
export const name = 'tool-remote-host-invariant'
/** Service required before the companion can reserve package ownership. */
export const inject = ['invariants']

/**
 * No runtime invariant: 本包只把工作区台账与 `ctx.shell` 暴露成两个模型工具，
 * 主机解析、执行世界与超时都由所属服务维护。
 */
const install: InvariantInstaller = () => {}

/**
 * Register this package's invariant companion.
 * @param ctx - Cordis context carrying the invariant service.
 * @returns the installed registration's disposer after setup succeeds.
 */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
/* jscpd:ignore-end */
