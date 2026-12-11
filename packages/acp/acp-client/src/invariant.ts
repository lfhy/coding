/**
 * ACP 通信包的运行时不变量注册入口。
 * @module coding-acp-client/invariant
 */

import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from 'coding-invariants'

/** 不变量插件名称。 */
export const name = 'acp-client-invariant'
/** 不变量注册所需的服务。 */
export const inject = ['invariants']

/** No runtime invariant: 连接与权限状态由客户端自身校验，不产生独立事件序列。 */
const install: InvariantInstaller = () => {}

/**
 * 注册本包的不变量所有权。
 * @param ctx - 带有不变量服务的上下文。
 * @returns 注册成功后的释放函数。
 */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register('coding-acp-client', install))
