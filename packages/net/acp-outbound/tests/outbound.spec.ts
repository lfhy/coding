/** ACP 渠道配置、原生解析结果与逐目标路由的无密钥测试。 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AcpOutboundError,
  parseAcpOutboundConfig,
  parseSystemProxyResult,
  resolveAcpOutbound,
  type AcpOutboundConfig,
} from '../src/index.ts'

const remote = 'https://api.example.test/v1?tenant=one'
const direct = { kind: 'direct' }

afterEach(() => vi.unstubAllEnvs())

describe('parseAcpOutboundConfig', () => {
  it('defaults each absent channel configuration to system', () => {
    const first = parseAcpOutboundConfig(undefined)
    const second = parseAcpOutboundConfig({})
    expect(first).toEqual({ mode: 'system' })
    expect(second).toEqual({ mode: 'system' })
    expect(first).not.toBe(second)
  })

  it.each(['system', 'direct', 'pool'] as const)('accepts an independent %s selection', (mode) => {
    expect(parseAcpOutboundConfig({ mode })).toEqual({ mode })
  })

  it('归一化不含凭据的 HTTP、HTTPS 和 SOCKS5 代理', () => {
    expect(parseAcpOutboundConfig({ mode: 'custom', customUrl: 'HTTPS://PROXY.example:443/' }))
      .toEqual({ mode: 'custom', customUrl: 'https://proxy.example' })
    expect(parseAcpOutboundConfig({ mode: 'custom', customUrl: 'socks5://proxy.test:1080' }))
      .toEqual({ mode: 'custom', customUrl: 'socks5://proxy.test:1080' })
  })

  it.each([
    null,
    [],
    'system',
    { mode: null },
    { mode: 'future' },
    { mode: 'system', customUrl: 'http://proxy.test:80' },
    { mode: 'pool', password: 'secret' },
    { mode: 'custom' },
    { mode: 'custom', customUrl: 'socks4://proxy.test:1080' },
    { mode: 'custom', customUrl: 'http:proxy.test:8080' },
    { mode: 'custom', customUrl: 'http://user:secret@proxy.test' },
    { mode: 'custom', customUrl: 'http://@proxy.test' },
    { mode: 'custom', customUrl: 'http://proxy.test/path' },
    { mode: 'custom', customUrl: 'http://proxy.test?token=secret' },
    { mode: 'custom', customUrl: 'http://proxy.test?' },
    { mode: 'custom', customUrl: 'http://proxy.test#' },
    { mode: 'custom', customUrl: 'http://proxy.test:0' },
    { mode: 'custom', customUrl: 'http://proxy.test:70000' },
    { mode: 'custom', customUrl: 'http://bad host' },
  ])('rejects invalid or secret-bearing config without echoing it', (input) => {
    try {
      parseAcpOutboundConfig(input)
      expect.fail('expected config rejection')
    } catch (error) {
      expect(error).toBeInstanceOf(AcpOutboundError)
      expect(error).toMatchObject({ code: 'ACP_PROXY_CONFIG_INVALID' })
      expect(String(error)).not.toContain('secret')
    }
  })
})

describe('parseSystemProxyResult', () => {
  it('preserves protocol and fallback order including an explicit DIRECT', () => {
    expect(parseSystemProxyResult('PROXY proxy.test:8080; HTTPS secure.test:443; SOCKS socks.test:1080; SOCKS5 [::1]:1081; DIRECT'))
      .toEqual([
        { kind: 'proxy', url: 'http://proxy.test:8080' },
        { kind: 'proxy', url: 'https://secure.test' },
        { kind: 'proxy', url: 'socks4://socks.test:1080' },
        { kind: 'proxy', url: 'socks5://[::1]:1081' },
        direct,
      ])
    expect(parseSystemProxyResult(' direct ; HTTP proxy.test:80; SOCKS4 proxy.test:1080;'))
      .toEqual([direct, { kind: 'proxy', url: 'http://proxy.test' }, { kind: 'proxy', url: 'socks4://proxy.test:1080' }])
  })

  it.each([
    undefined,
    '',
    ';',
    'DIRECT;;PROXY proxy.test:80',
    'DIRECT unexpected',
    'PROXY proxy.test',
    'PROXY proxy.test:0',
    'PROXY proxy.test:65536',
    'PROXY proxy.test:80/path',
    'PROXY user:secret@proxy.test:80',
    'PROXY proxy.test:80?token=secret',
    'PROXY %zz:80',
    'QUIC proxy.test:443; DIRECT',
    'DIRECT; INVALID secret',
  ])('rejects invalid native results without falling back or exposing them', (value) => {
    try {
      parseSystemProxyResult(value)
      expect.fail('expected resolver output rejection')
    } catch (error) {
      expect(error).toMatchObject({ code: 'ACP_PROXY_SYSTEM_INVALID' })
      expect(String(error)).not.toContain('secret')
    }
  })
})

describe('resolveAcpOutbound', () => {
  it('resolves system independently for each full target URL', async () => {
    const native = vi.fn(async (target: string) => target.includes('tenant=one')
      ? 'PROXY one.test:8080; DIRECT'
      : 'SOCKS5 two.test:1080')
    expect(await resolveAcpOutbound({ targetUrl: remote }, { resolveSystemProxy: native }))
      .toEqual({ source: 'system', routes: [{ kind: 'proxy', url: 'http://one.test:8080' }, direct] })
    const second = 'https://api.example.test/v1?tenant=two'
    expect(await resolveAcpOutbound({ targetUrl: second, config: { mode: 'system' } }, { resolveSystemProxy: native }))
      .toEqual({ source: 'system', routes: [{ kind: 'proxy', url: 'socks5://two.test:1080' }] })
    expect(native.mock.calls).toEqual([[remote], [second]])
  })

  it('requires a system resolver and sanitizes its failures', async () => {
    await expect(resolveAcpOutbound({ targetUrl: remote })).rejects.toMatchObject({ code: 'ACP_PROXY_SYSTEM_UNAVAILABLE' })
    const failure = resolveAcpOutbound({ targetUrl: remote }, {
      resolveSystemProxy: async () => { throw new Error('token=secret') },
    })
    await expect(failure).rejects.toMatchObject({ code: 'ACP_PROXY_SYSTEM_FAILED' })
    await expect(failure).rejects.not.toThrow('secret')
    await expect(resolveAcpOutbound({ targetUrl: remote }, {
      resolveSystemProxy: async () => '',
    })).rejects.toMatchObject({ code: 'ACP_PROXY_SYSTEM_INVALID' })
  })

  it('only returns direct in system mode when the resolver explicitly selects it', async () => {
    expect(await resolveAcpOutbound({ targetUrl: remote }, { resolveSystemProxy: async () => 'DIRECT' }))
      .toEqual({ source: 'system', routes: [direct] })
  })

  it('uses the explicit channel mode without consulting inherited proxy variables', async () => {
    vi.stubEnv('HTTP_PROXY', 'http://ambient.invalid:1234')
    vi.stubEnv('HTTPS_PROXY', 'http://ambient.invalid:1234')
    const native = vi.fn(async () => 'PROXY native.test:8080')
    const pool = { proxyURL: vi.fn(() => 'http://pool.test:8080') }
    expect(await resolveAcpOutbound({ targetUrl: remote, config: { mode: 'direct' } }, { resolveSystemProxy: native, pool }))
      .toEqual({ source: 'direct', routes: [direct] })
    expect(await resolveAcpOutbound({ targetUrl: remote, config: { mode: 'custom', customUrl: 'http://custom.test:8080' } }, { resolveSystemProxy: native, pool }))
      .toEqual({ source: 'custom', routes: [{ kind: 'proxy', url: 'http://custom.test:8080' }] })
    expect(native).not.toHaveBeenCalled()
    expect(pool.proxyURL).not.toHaveBeenCalled()
  })

  it('reuses pool resolution, including its explicitly configured direct rule', async () => {
    const pool = { proxyURL: vi.fn((): string | undefined => 'http://127.0.0.1:8123') }
    const request = { targetUrl: remote, config: { mode: 'pool' } as AcpOutboundConfig }
    expect(await resolveAcpOutbound(request, { pool }))
      .toEqual({ source: 'pool', routes: [{ kind: 'proxy', url: 'http://127.0.0.1:8123' }] })
    expect(pool.proxyURL).toHaveBeenCalledWith({ kind: 'pool' })
    pool.proxyURL.mockReturnValueOnce(undefined)
    expect(await resolveAcpOutbound(request, { pool })).toEqual({ source: 'pool', routes: [direct] })
  })

  it('fails closed when the pool is missing, rejects, or returns unsafe data', async () => {
    const request = { targetUrl: remote, config: { mode: 'pool' } as AcpOutboundConfig }
    await expect(resolveAcpOutbound(request)).rejects.toMatchObject({ code: 'ACP_PROXY_POOL_UNAVAILABLE' })
    await expect(resolveAcpOutbound(request, { pool: { proxyURL: () => { throw new Error('secret') } } }))
      .rejects.toMatchObject({ code: 'ACP_PROXY_POOL_FAILED', message: 'ACP proxy pool resolution failed' })
    await expect(resolveAcpOutbound(request, { pool: { proxyURL: () => 'http://user:secret@proxy.test' } }))
      .rejects.toMatchObject({ code: 'ACP_PROXY_POOL_INVALID' })
  })

  it.each([
    'http://localhost:8080/callback',
    'http://LOCALHOST.:8080/',
    'https://auth.localhost/',
    'http://127.0.0.1:8080/',
    'http://127.200.10.8/',
    'http://0x7f000001/',
    'http://0.0.0.0/',
    'http://[::1]/',
    'http://[::]/',
    'http://[::ffff:127.0.0.1]/',
    'ws://localhost:8080/',
  ])('bypasses every outbound mode for local target %s', async (targetUrl) => {
    const configs: AcpOutboundConfig[] = [
      { mode: 'system' }, { mode: 'pool' }, { mode: 'direct' },
      { mode: 'custom', customUrl: 'http://proxy.test:8080' },
    ]
    const native = vi.fn(async () => { throw new Error('must not run') })
    const pool = { proxyURL: vi.fn(() => { throw new Error('must not run') }) }
    for (const config of configs) {
      expect(await resolveAcpOutbound({ targetUrl, config }, { resolveSystemProxy: native, pool }))
        .toEqual({ source: 'loopback', routes: [direct] })
    }
    expect(native).not.toHaveBeenCalled()
    expect(pool.proxyURL).not.toHaveBeenCalled()
  })

  it('仅允许本机 OAuth 回调直连，拒绝以回调名义绕过远程代理', async () => {
    const native = vi.fn(async () => { throw new Error('must not run') })
    expect(await resolveAcpOutbound({ targetUrl: 'http://127.0.0.1:1455/callback', purpose: 'oauth-callback' }, { resolveSystemProxy: native }))
      .toEqual({ source: 'oauth-callback', routes: [direct] })
    await expect(resolveAcpOutbound({ targetUrl: remote, purpose: 'oauth-callback' }, { resolveSystemProxy: native }))
      .rejects.toMatchObject({ code: 'ACP_PROXY_TARGET_INVALID' })
    await expect(resolveAcpOutbound({ targetUrl: 'ws://localhost:1455', purpose: 'oauth-callback' }))
      .rejects.toMatchObject({ code: 'ACP_PROXY_TARGET_INVALID' })
    expect(native).not.toHaveBeenCalled()
  })

  it.each(['https://127.example.test/', 'https://localhost.evil.test/', 'https://127-0-0-1.test/', 'https://[::2]/'])
  ('does not mistake a remote or non-loopback address for localhost: %s', async (targetUrl) => {
    const native = vi.fn(async () => 'PROXY proxy.test:8080')
    const result = await resolveAcpOutbound({ targetUrl }, { resolveSystemProxy: native })
    expect(result.source).toBe('system')
    expect(native).toHaveBeenCalledWith(targetUrl)
  })

  it.each(['', '/relative?token=secret', 'file:///secret', 'ftp://proxy.test', 'http://bad host/', 'https://user:secret@example.test/'])
  ('rejects invalid targets without leaking the input', async (targetUrl) => {
    const native = vi.fn(async () => 'DIRECT')
    const result = resolveAcpOutbound({ targetUrl }, { resolveSystemProxy: native })
    await expect(result).rejects.toMatchObject({ code: 'ACP_PROXY_TARGET_INVALID' })
    await expect(result).rejects.not.toThrow('secret')
    expect(native).not.toHaveBeenCalled()
  })
})
