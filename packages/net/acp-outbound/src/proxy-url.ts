/** 只接受不携带秘密或额外 URL 部件的代理地址。 */
export function normalizeProxyUrl(value: unknown, protocols: readonly string[]): string | undefined {
  if (typeof value !== 'string' || /[\s\\@?#]/.test(value)) return undefined
  if (!/^[a-z0-9]+:\/\/[^/]+\/?$/i.test(value)) return undefined
  try {
    const url = new URL(value)
    if (!protocols.includes(url.protocol) || !url.hostname) return undefined
    if (url.port === '0') return undefined
    return `${url.protocol}//${url.host}`
  } catch {
    return undefined
  }
}
