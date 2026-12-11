/** 按目标 URL 和渠道配置计算显式出站路线。 */
import { isIP } from 'node:net'
import { parseAcpOutboundConfig } from './config.ts'
import { AcpOutboundError } from './errors.ts'
import { normalizeProxyUrl } from './proxy-url.ts'
import { parseSystemProxyResult } from './system.ts'
import type { AcpOutboundDecision, AcpOutboundDependencies, AcpOutboundRequest } from './types.ts'

/**
 * 为一次目标请求选择显式出站路线，不读取环境变量或缓存系统代理。
 * @param request - 目标 URL、独立渠道配置和请求用途。
 * @param dependencies - 原生系统解析器与既有代理池的注入接口。
 * @returns 必须按顺序使用的非空候选；回环请求直连，OAuth 回调不允许指向远程地址。
 * @throws 配置、目标或解析器结果无效，以及所选系统解析器或池不可用时抛出脱敏错误。
 */
export async function resolveAcpOutbound(
  request: AcpOutboundRequest,
  dependencies: AcpOutboundDependencies = {},
): Promise<AcpOutboundDecision> {
  const config = parseAcpOutboundConfig(request.config)
  const target = parseTarget(request.targetUrl)
  if (request.purpose === 'oauth-callback') {
    if (!isLoopback(target.hostname) || (target.protocol !== 'http:' && target.protocol !== 'https:')) throw invalidTarget()
    return direct('oauth-callback')
  }
  if (isLoopback(target.hostname)) return direct('loopback')

  switch (config.mode) {
    case 'direct':
      return direct('direct')
    case 'custom':
      return { source: 'custom', routes: [{ kind: 'proxy', url: config.customUrl }] }
    case 'pool': {
      if (dependencies.pool === undefined) {
        throw new AcpOutboundError('ACP_PROXY_POOL_UNAVAILABLE', 'ACP proxy pool is unavailable')
      }
      let rawUrl: string | undefined
      try {
        rawUrl = dependencies.pool.proxyURL({ kind: 'pool' })
      } catch {
        throw new AcpOutboundError('ACP_PROXY_POOL_FAILED', 'ACP proxy pool resolution failed')
      }
      if (rawUrl === undefined) return direct('pool')
      const url = normalizeProxyUrl(rawUrl, ['http:', 'https:'])
      if (url === undefined) throw new AcpOutboundError('ACP_PROXY_POOL_INVALID', 'Invalid ACP proxy pool result')
      return { source: 'pool', routes: [{ kind: 'proxy', url }] }
    }
    case 'system': {
      if (dependencies.resolveSystemProxy === undefined) {
        throw new AcpOutboundError('ACP_PROXY_SYSTEM_UNAVAILABLE', 'System proxy resolver is unavailable')
      }
      let result: unknown
      try {
        result = await dependencies.resolveSystemProxy(request.targetUrl)
      } catch {
        throw new AcpOutboundError('ACP_PROXY_SYSTEM_FAILED', 'System proxy resolution failed')
      }
      return { source: 'system', routes: parseSystemProxyResult(result) }
    }
  }
}

function parseTarget(value: string): URL {
  try {
    const url = new URL(value)
    if (['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) && url.hostname !== ''
      && url.username === '' && url.password === '') return url
  } catch {
    // 不能把原始目标或包含凭据的 URL 错误传给上层日志。
  }
  throw invalidTarget()
}

function invalidTarget(): AcpOutboundError {
  return new AcpOutboundError('ACP_PROXY_TARGET_INVALID', 'Invalid ACP request target URL')
}

function direct(source: AcpOutboundDecision['source']): AcpOutboundDecision {
  return { source, routes: [{ kind: 'direct' }] }
}

function isLoopback(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.+$/, '')
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  if (isIP(host) === 4 && (host === '0.0.0.0' || host.startsWith('127.'))) return true
  const ipv6 = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : ''
  return ipv6 === '::1' || ipv6 === '::' || /^::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}$/.test(ipv6)
}
