/** 校验独立渠道的外部出站配置。 */
import { OutboundConfigSchema, toProxyMode } from 'coding-proxy-pool'
import type { OutboundConfig } from 'coding-proxy-pool'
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
  if (record.mode === undefined || record.mode === 'system') {
    if ('customUrl' in record) throw invalidConfig()
    return { mode: 'system' }
  }
  // 共享 schema 的 null 默认值为 direct；ACP 不允许无效配置变成直连。
  if (typeof record.mode !== 'string') throw invalidConfig()
  try {
    const selection = OutboundConfigSchema(record as unknown as OutboundConfig)
    if (selection.mode !== 'custom') return { mode: selection.mode }
    const customUrl = normalizeProxyUrl(selection.customUrl, ['http:', 'https:', 'socks5:'])
    if (customUrl === undefined) throw invalidConfig()
    const config = { mode: 'custom', customUrl } as const
    // SOCKS5 不在共享 HTTP 出站规则中，由 ACP 传输适配器处理。
    if (!customUrl.startsWith('socks5://')) toProxyMode(config)
    return config
  } catch {
    throw invalidConfig()
  }
}

function invalidConfig(): AcpOutboundError {
  return new AcpOutboundError('ACP_PROXY_CONFIG_INVALID', 'Invalid ACP outbound configuration')
}
