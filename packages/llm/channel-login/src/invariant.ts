/**
 * `coding-channel-login` 的不变量伴生插件。
 * @module coding-channel-login/invariant
 */

import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from 'coding-invariants'

const PACKAGE_NAME = 'coding-channel-login'

/** Cordis 伴生插件名称。 */
export const name = 'channel-login-invariant'
/** 登记前要求不变量服务。 */
export const inject = ['invariants']

/**
 * No runtime invariant: 本包只在 Host 侧探测浏览器登录态、调用网关控制台并续期，
 * 不写会话日志，也不持有需要跨事件校验的持久事实——渠道 profile、推理 key 与控制台
 * 会话都由设置页落盘，续期失败的判定由设置值与包级测试覆盖。
 */
const install: InvariantInstaller = () => {}

/**
 * 登记本包的不变量伴生插件。
 * @param ctx - 携带不变量服务的 Cordis 上下文。
 * @returns 安装完成后的注销函数。
 */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
