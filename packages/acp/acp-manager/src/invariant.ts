/** `coding-acp-manager` 的包级 invariant companion。 @module coding-acp-manager/invariant */

import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from 'coding-invariants'

const PACKAGE_NAME = 'coding-acp-manager'

/** Cordis 伴随插件名称。 */
export const name = 'acp-manager-invariant'
/** 伴随插件所需的不变量注册服务。 */
export const inject = ['invariants']

/** No runtime invariant: 状态投影和安装事务的不变量由各自的定向测试校验。 */
const install: InvariantInstaller = () => {}

/**
 * 注册本包的 invariant companion。
 * @param ctx - 提供 invariant registry 的上下文。
 * @returns 注册项的 disposer。
 */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
