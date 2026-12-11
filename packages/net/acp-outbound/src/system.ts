/** 将原生解析器的 Chromium 风格结果转换为有序候选；不执行 PAC。 */
import { AcpOutboundError } from './errors.ts'
import { normalizeProxyUrl } from './proxy-url.ts'
import type { AcpOutboundRoute } from './types.ts'

const schemes: Readonly<Record<string, string>> = {
  PROXY: 'http',
  HTTP: 'http',
  HTTPS: 'https',
  SOCKS: 'socks4',
  SOCKS4: 'socks4',
  SOCKS5: 'socks5',
}

/**
 * 解析原生代理解析器返回的候选序列，保留显式 DIRECT 的优先顺序。
 * @param result - 例如 `PROXY proxy.example:8080; DIRECT` 的原生结果。
 * @returns 非空的有序候选路线；SOCKS 与 SOCKS4 均表示 SOCKS4。
 * @throws 指令缺失、无效、含凭据或包含不支持的协议时抛出脱敏错误。
 */
export function parseSystemProxyResult(result: unknown): readonly AcpOutboundRoute[] {
  if (typeof result !== 'string' || result.trim() === '') throw invalidSystemResult()
  const parts = result.split(';')
  if (parts.at(-1)?.trim() === '') parts.pop()
  return parts.map((part) => {
    const directive = part.trim()
    if (/^DIRECT$/i.test(directive)) return { kind: 'direct' }
    const match = /^([a-z0-9]+)\s+(\S+)$/i.exec(directive)
    if (match === null) throw invalidSystemResult()
    const scheme = schemes[(match[1] as string).toUpperCase()]
    const authority = match[2] as string
    const port = /^(?:\[[0-9a-f:.]+\]|[^:@/?#\[\]\\]+):(\d{1,5})$/i.exec(authority)?.[1]
    if (scheme === undefined || port === undefined || Number(port) < 1 || Number(port) > 65535) {
      throw invalidSystemResult()
    }
    const url = normalizeProxyUrl(`${scheme}://${authority}`, [`${scheme}:`])
    if (url === undefined) throw invalidSystemResult()
    return { kind: 'proxy', url }
  })
}

function invalidSystemResult(): AcpOutboundError {
  return new AcpOutboundError('ACP_PROXY_SYSTEM_INVALID', 'Invalid or unsupported system proxy result')
}
