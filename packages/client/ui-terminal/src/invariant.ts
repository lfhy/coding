/** @module coding-client-ui-terminal/invariant */
/* jscpd:ignore-start */
import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from 'coding-invariants'

const PACKAGE_NAME = 'coding-client-ui-terminal'

/** Cordis companion 插件名。 */
export const name = 'client-ui-terminal-invariant'
/** 不变量注册服务。 */
export const inject = ['invariants']

/** No runtime invariant: 本包只组合既有终端与会话能力，终端进程与预设准入由所属能力负责。 */
const install: InvariantInstaller = () => {}

/**
 * 注册终端界面的空 companion。
 * @param ctx - 带不变量注册服务的 Context。
 * @returns 注销句柄。
 */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
/* jscpd:ignore-end */
