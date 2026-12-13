/** @module coding-client-ui-video-editor/invariant */
/* jscpd:ignore-start */
import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from 'coding-invariants'

const PACKAGE_NAME = 'coding-client-ui-video-editor'

/** Cordis companion 插件名。 */
export const name = 'client-ui-video-editor-invariant'
/** 不变量注册服务。 */
export const inject = ['invariants']

/** No runtime invariant: 剪辑页面只读取工作区投影，工程约束由视频项目自身和 Host 文件协议负责。 */
const install: InvariantInstaller = () => {}

/** 注册剪辑页面的空 companion。 */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
/* jscpd:ignore-end */
