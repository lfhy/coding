/** ACP 渠道出站解析的纯类型，不保存任何渠道状态。 */

import type { OutboundConfig, ProxyPoolService } from 'coding-proxy-pool'

/** 复用模型渠道的出站配置，并为 ACP 增加系统代理选择。 */
export type AcpOutboundConfig = OutboundConfig | { mode: 'system' }

/** 本次请求的一条候选路线；代理 URL 不含凭据。 */
export type AcpOutboundRoute =
  | { kind: 'direct' }
  | { kind: 'proxy'; url: string }

/**
 * 原生系统解析器；应针对每个目标单独调用，不得记录输入或底层凭据。
 * @param targetUrl - 包含路径和查询的完整目标 URL。
 * @returns Chromium 风格的有序代理指令；失败时拒绝 Promise。
 */
export type NativeSystemProxyResolver = (targetUrl: string) => Promise<string>

/** 直接复用代理池的地址解析接口。 */
export type ProxyPoolResolver = Pick<ProxyPoolService, 'proxyURL'>

/** 一次请求的输入；OAuth 回调必须使用回环地址。 */
export interface AcpOutboundRequest {
  targetUrl: string
  config?: AcpOutboundConfig
  purpose?: 'request' | 'oauth-callback'
}

/** 由 Host 注入的系统解析器和既有代理池。 */
export interface AcpOutboundDependencies {
  resolveSystemProxy?: NativeSystemProxyResolver
  pool?: ProxyPoolResolver
}

/** 按顺序执行的候选路线，以及决定本次解析的来源。 */
export interface AcpOutboundDecision {
  source: 'system' | 'direct' | 'pool' | 'custom' | 'loopback' | 'oauth-callback'
  routes: readonly AcpOutboundRoute[]
}

/** 不包含原始 URL、凭据或原生异常的稳定错误码。 */
export type AcpOutboundErrorCode =
  | 'ACP_PROXY_CONFIG_INVALID'
  | 'ACP_PROXY_TARGET_INVALID'
  | 'ACP_PROXY_SYSTEM_UNAVAILABLE'
  | 'ACP_PROXY_SYSTEM_FAILED'
  | 'ACP_PROXY_SYSTEM_INVALID'
  | 'ACP_PROXY_POOL_UNAVAILABLE'
  | 'ACP_PROXY_POOL_FAILED'
  | 'ACP_PROXY_POOL_INVALID'
