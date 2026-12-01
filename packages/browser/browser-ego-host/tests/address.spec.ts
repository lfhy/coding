import { describe, expect, it, vi } from 'vitest'
import { resolveManualUrl, type SchemeProbe } from '../src/address.ts'

/** 只声明哪些协议“能握手”；探测调用本身也记录下来供断言。 */
function probe(available: Partial<Record<'http' | 'https', boolean>>): SchemeProbe {
  return vi.fn<(scheme: 'http' | 'https', host: string, port: number) => Promise<boolean>>(
    async scheme => available[scheme] === true)
}

describe('地址栏协议补全', () => {
  it('https 能握手时停在 https', async () => {
    expect(await resolveManualUrl('www.baidu.com', probe({ https: true }))).toBe('https://www.baidu.com')
  })

  it('https 失败时退回 http，并保留端口与路径', async () => {
    const seen = probe({ http: true })
    expect(await resolveManualUrl('10.5.50.11:5173/web', seen)).toBe('http://10.5.50.11:5173/web')
    expect(seen).toHaveBeenCalledWith('https', '10.5.50.11', 5173)
    expect(seen).toHaveBeenCalledWith('http', '10.5.50.11', 5173)
  })

  it('两个协议都不通时仍按 https 交给浏览器', async () => {
    const seen = probe({})
    expect(await resolveManualUrl('example.org', seen)).toBe('https://example.org')
    // 没写端口时分别按 443 与 80 探测。
    expect(seen).toHaveBeenCalledWith('https', 'example.org', 443)
    expect(seen).toHaveBeenCalledWith('http', 'example.org', 80)
  })

  it('IPv6 字面量按去掉方括号的主机探测', async () => {
    const seen = probe({ http: true })
    expect(await resolveManualUrl('[::1]:3000/app', seen)).toBe('http://[::1]:3000/app')
    expect(seen).toHaveBeenCalledWith('https', '::1', 3000)
  })

  it('已写协议的地址保持原样，不触发探测', async () => {
    const seen = probe({ http: true })
    expect(await resolveManualUrl('http://example.org/page', seen)).toBe('http://example.org/page')
    expect(seen).not.toHaveBeenCalled()
  })

  it.each([
    ['凭据', 'alice@example.org/'],
    ['可执行协议', 'javascript:alert(1)'],
    ['越界端口', 'example.org:70000'],
    ['含空格的地址', 'example.org/a b'],
    ['空地址', '   '],
  ])('拒绝%s', async (_case, raw) => {
    const seen = probe({ https: true })
    expect(await resolveManualUrl(raw, seen)).toBeNull()
    expect(seen).not.toHaveBeenCalled()
  })
})
