/** 校验独立渠道的外部出站配置。 */
import { AcpOutboundError } from './errors.ts'
import { normalizeProxyUrl } from './proxy-url.ts'
import type { AcpOutboundConfig } from './types.ts'

/**
 * 校验并复制单个 ACP 渠道的配置；未指定模式时选择系统代理。
 * @param input - 设置文件中的单渠道出站配置，或 undefined。
 * @returns 可安全保存且没有代理凭据的配置。
 * @throws 配置包含未知字段、不支持的模式或不安全的代理地址时抛出脱敏错误。
 */
export function parseAcpOutboundConfig(input: unknown): AcpOutboundConfig {
  if (input === undefined) return { mode: 'system' }
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw invalidConfig()
  const record = input as Record<string, unknown>
  if (Object.keys(record).some(key => key !== 'mode' && key !== 'customUrl')) throw invalidConfig()
  const mode = record.mode === undefined ? 'system' : record.mode
  if (mode === 'system' || mode === 'direct' || mode === 'pool') {
    if ('customUrl' in record) throw invalidConfig()
    return { mode }
  }
  if (mode === 'custom') {
    const customUrl = normalizeProxyUrl(record.customUrl, ['http:', 'https:', 'socks5:'])
    if (customUrl !== undefined) return { mode, customUrl }
  }
  throw invalidConfig()
}

function invalidConfig(): AcpOutboundError {
  return new AcpOutboundError('ACP_PROXY_CONFIG_INVALID', 'Invalid ACP outbound configuration')
}
