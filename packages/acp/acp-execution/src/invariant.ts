/**
 * `coding-acp-execution` 的包级 invariant companion。
 * @module coding-acp-execution/invariant
 */

import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from 'coding-invariants'

const PACKAGE_NAME = 'coding-acp-execution'

/** Cordis 伴随插件名称。 */
export const name = 'acp-execution-invariant'
/** 伴随插件所需的不变量注册服务。 */
export const inject = ['invariants']

/** No runtime invariant: 不注册运行时不变量；ACP 事件的顺序和持久化事实由 `coding-agent` 的
 * ACP 解析器与 `Session.append` 共同校验，Provider 只负责连接生命周期。 */
const install: InvariantInstaller = () => {}

/**
 * 注册本包的 invariant companion。
 * @param ctx - 提供 invariant registry 的上下文。
 * @returns 注册项的 disposer。
 */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
