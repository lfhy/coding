/**
 * 渠道控制台登录的共享类型：网关种类、已探测的登录态、分组与模型目录。
 * 只有类型，没有运行时代码。
 * @module coding-channel-login/types
 */

/** 支持控制台登录的网关种类。 */
export type ChannelGatewayKind = 'new-api' | 'sub2api'

/** 一次登录向导里由用户填写或选择的基础信息。 */
export interface ChannelLoginDraft {
  /** 渠道显示名称。 */
  readonly displayName: string
  /** 网关种类。 */
  readonly kind: ChannelGatewayKind
  /** 控制台根地址；不含路径与凭据。 */
  readonly baseUrl: string
}

/** 控制台登录成功后读到的会话凭据；按用户要求明文保存。 */
export interface ChannelConsoleSession {
  /** 网关种类。 */
  readonly kind: ChannelGatewayKind
  /** 控制台根地址。 */
  readonly baseUrl: string
  /** Bearer 访问令牌；New API 与 Sub2API 都放在 `Authorization` 头。 */
  readonly accessToken: string
  /** 续期凭据：Sub2API 的 refresh token，或 New API 的 `new_api_refresh` cookie 值。 */
  readonly refreshToken: string
  /**
   * New API 家族的两代分支：v2 用 JWT 访问令牌加续期 cookie，v1 系分支用会话 cookie。
   *
   * 用户在选择控制台类型时就定下这一项，登录与后续调用都只走对应那条路；
   * 缺省表示沿用自动判断（老记录没有这一项）。
   */
  readonly apiVersion?: 'v1' | 'v2'
  /**
   * 老版本 New API 家族的浏览器会话 cookie 值（gin sessions 的 `session`）。
   *
   * v1 系分支用会话 cookie 鉴权，没有可续期的访问令牌；Host 侧调用改为带这个
   * cookie。它与 `accessToken` 二选一：存在时不再用 Bearer。
   */
  readonly sessionCookie?: string
  /** 访问令牌过期的 Unix 毫秒时间戳；网关未声明时缺省。 */
  readonly accessExpiresAt?: number
  /** New API 的用户 id；建令牌与拉目录时随 `New-Api-User` 头发送。 */
  readonly userId?: number
  /** 登录用户名，仅用于展示。 */
  readonly username?: string
}

/** key 可绑定的一个分组。 */
export interface ChannelGroup {
  /** 稳定的分组标识：Sub2API 的数字 id，或 New API 的分组名。 */
  readonly id: string
  /** 展示名称。 */
  readonly name: string
  /** 分组说明；网关未提供时缺省。 */
  readonly description?: string
}

/** 渠道控制台上为推理创建的一把 key。 */
export interface ChannelApiKey {
  /** 网关侧的 key 记录 id；用于后续切换分组。 */
  readonly id: string
  /** 完整 key 值，写进凭据服务。 */
  readonly secret: string
  /** key 名称。 */
  readonly name: string
  /** key 当前绑定的分组标识；未绑定时缺省。 */
  readonly group?: string
}

/** 一次控制台登录的结果：会话凭据、新建的 key、可用分组与默认分组的模型目录。 */
export interface ChannelLoginResult {
  /** 控制台会话凭据。 */
  readonly session: ChannelConsoleSession
  /** 名为 `coding` 的推理 key。 */
  readonly key: ChannelApiKey
  /** 该账号可绑定的全部分组。 */
  readonly groups: readonly ChannelGroup[]
  /** 当前分组下可用的模型 id。 */
  readonly models: readonly string[]
  /** key 当前绑定的分组标识；未绑定时缺省。 */
  readonly group?: string
}

/** 一次失败的可操作原因；文案面向用户，不含凭据。 */
export type ChannelLoginFailure =
  | 'browser-unavailable'
  | 'not-logged-in'
  | 'login-required'
  | 'key-creation-failed'
  | 'group-listing-failed'
  | 'model-listing-failed'
  | 'invalid-response'
  | 'invalid-request'

/** 一次控制台调用的结果：成功带数据，失败带可操作的原因。 */
export type ChannelConsoleOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: ChannelLoginFailure; readonly message?: string }
