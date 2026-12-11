/** 受管配置生成是纯函数，不拥有运行时事件。 */
import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from 'coding-invariants'

/** 不变量伴随插件名称。 */
export const name = 'acp-profile-invariant'
/** 登记不变量所需的服务。 */
export const inject = ['invariants']

/** No runtime invariant: 配置生成不发布事件或持有运行时状态。 */
const install: InvariantInstaller = () => {}

/**
 * 登记本包的不变量归属。
 * @param ctx - 包含不变量服务的上下文。
 * @returns 撤销登记的函数。
 */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register('coding-acp-profile', install))
