/** ACP 渠道出站配置与目标 URL 的无状态 Host 侧解析。 */
export { parseAcpOutboundConfig } from './config.ts'
export { AcpOutboundError } from './errors.ts'
export { resolveAcpOutbound } from './resolve.ts'
export { parseSystemProxyResult } from './system.ts'
export type {
  AcpOutboundConfig,
  AcpOutboundDecision,
  AcpOutboundDependencies,
  AcpOutboundErrorCode,
  AcpOutboundRequest,
  AcpOutboundRoute,
  NativeSystemProxyResolver,
  ProxyPoolResolver,
} from './types.ts'
