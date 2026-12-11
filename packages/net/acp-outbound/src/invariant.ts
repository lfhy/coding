/** ACP 出站解析包的不变量注册。 */
/* jscpd:ignore-start */
import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from 'coding-invariants'

/** 包的伴随插件名。 */
export const name = 'acp-outbound-invariant'
/** 注册时需要不变量服务。 */
export const inject = ['invariants']

/** No runtime invariant: ACP 出站解析是无状态函数，不拥有跨事件关系。 */
const install: InvariantInstaller = () => {}

/**
 * 注册包的不变量归属。
 * @param ctx - 持有不变量服务的上下文。
 * @returns 注册完成后的释放函数。
 */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register('coding-acp-outbound', install))
/* jscpd:ignore-end */
