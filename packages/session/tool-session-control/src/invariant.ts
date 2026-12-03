/**
 * `coding-tool-session-control` 的不变量伴随插件。
 * @module coding-tool-session-control/invariant
 */

/* jscpd:ignore-start */
import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from 'coding-invariants'

const PACKAGE_NAME = 'coding-tool-session-control'

/** Cordis 伴随插件名。 */
export const name = 'tool-session-control-invariant'
/** 登记包所有权前需要的不变量服务。 */
export const inject = ['invariants']

// No runtime invariant: the three model-facing tools own no state machine of
// their own — session listing, history paging, and delivery lifecycles all
// belong to `ctx.apiProxy` and the session/Agent services behind it.
const install: InvariantInstaller = () => {}

/**
 * 注册本包的不变量伴随插件。
 * @param ctx - 携带不变量服务的 Cordis 上下文。
 * @returns 安装完成后该登记的 disposer。
 */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
/* jscpd:ignore-end */
