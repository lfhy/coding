/** 本包不会发出可供运行时观察的事件；文件安全边界由独立测试覆盖。 */
import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from 'coding-invariants'

/** 不变量伴随插件名称。 */
export const name = 'acp-managed-install-invariant'
/** 安装伴随插件所需的服务。 */
export const inject = ['invariants']

/** No runtime invariant: 安装包暂存原语不拥有事件流或发布状态。 */
const install: InvariantInstaller = () => {}

/**
 * 登记本包的不变量归属。
 * @param ctx - 包含不变量服务的上下文。
 * @returns 用于撤销登记的函数。
 */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register('coding-acp-managed-install', install))
