/**
 * 人工地址栏的协议补全。
 *
 * 用户输入 `10.5.50.11:5173/web` 这种没写协议的地址时，如果一律按 https 打开，
 * 局域网里的开发服务器就只剩一条 TLS 握手失败的提示。这里先探测 https 能否握手，
 * 失败再退回 http；两个都不通时仍按 https 交给浏览器，由页面显示它自己的错误，
 * 而不是在这里编一个原因。已写协议的地址原样走 {@link navigationUrl} 的严格校验，
 * 探测只服务于“没写协议”这一种输入。
 * @module coding-browser-ego-host/address
 */

import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { navigationUrl } from './navigation.ts'

/** 单个协议的单次探测上限；两个协议都超时也只让用户等这么久的两倍。 */
const PROBE_TIMEOUT_MS = 1200
const MAX_ADDRESS_CHARS = 4096
/** 没有协议时接受 `主机[:端口][/路径][?查询][#锚点]`；主机可以是 IPv6 字面量。 */
const SCHEME_LESS = /^(?<host>\[[0-9a-fA-F:.]{2,45}\]|[^/?#:@\s]+)(?::(?<port>\d{1,5}))?(?<rest>[/?#].*)?$/u
const ABSOLUTE = /^[a-z][\w+.-]*:\/\//iu

/** 探测某个协议能否在这个主机端口上握手；实现可注入，测试因此不触网。 */
export type SchemeProbe = (scheme: 'http' | 'https', host: string, port: number) => Promise<boolean>

function reachable(scheme: 'http' | 'https', host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    const settle = (value: boolean): void => { if (!settled) { settled = true; resolve(value) } }
    try {
      const send = scheme === 'https' ? httpsRequest : httpRequest
      const probe = send({
        host, port, method: 'HEAD', path: '/', timeout: PROBE_TIMEOUT_MS,
        // 局域网自签证书也算“https 可用”：浏览器会给出警告，但协议选对了。
        ...scheme === 'https' ? { rejectUnauthorized: false } : {},
      }, (response) => {
        settle(true)
        response.resume()
      })
      probe.on('timeout', () => { probe.destroy(); settle(false) })
      probe.on('error', () => { settle(false) })
      probe.end()
    } catch { settle(false) }
  })
}

/**
 * 把人工输入的地址补全成可直接导航的绝对 URL。
 * @param raw - 地址栏里的原文，可能没有写协议。
 * @param probe - 协议探测实现；缺省用真实网络探测。
 * @returns 绝对地址；输入不接受时返回 null。
 */
export async function resolveManualUrl(raw: unknown, probe: SchemeProbe = reachable): Promise<string | null> {
  if (typeof raw !== 'string') return null
  const value = raw.trim()
  if (value.length === 0 || value.length > MAX_ADDRESS_CHARS || /[\s\\]/u.test(value)) return null
  if (ABSOLUTE.test(value)) return navigationUrl(value)
  const groups = SCHEME_LESS.exec(value)?.groups
  const host = groups?.host
  if (host === undefined) return null
  const explicit = groups?.port === undefined ? undefined : Number(groups.port)
  if (explicit !== undefined && (explicit < 1 || explicit > 65535)) return null
  const rest = groups?.rest ?? ''
  const probeHost = host.startsWith('[') ? host.slice(1, -1) : host
  const scheme = await probe('https', probeHost, explicit ?? 443) ? 'https'
    : await probe('http', probeHost, explicit ?? 80) ? 'http' : 'https'
  return navigationUrl(`${scheme}://${host}${explicit === undefined ? '' : `:${explicit}`}${rest}`)
}
