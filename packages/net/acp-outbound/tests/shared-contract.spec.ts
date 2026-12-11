/** 验证 ACP 与模型渠道复用同一出站契约及真实代理池。 */
import { Context } from '@deepseek-ai/cordis'
import * as sharedOutbound from 'coding-proxy-pool'
import ProxyPoolService, { OutboundConfigSchema, PROXY_POOL_SETTINGS_NAMESPACE, resolveOutboundURL, toProxyMode } from 'coding-proxy-pool'
import type { OutboundConfig } from 'coding-proxy-pool'
import { SettingsProvider } from 'coding-settings'
import type { SettingsNamespace } from 'coding-settings'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseAcpOutboundConfig, resolveAcpOutbound } from '../src/index.ts'
import type { AcpOutboundConfig, ProxyPoolResolver } from '../src/index.ts'

const targetUrl = 'https://api.example.test/v1'
const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  vi.restoreAllMocks()
})

/** 不落盘的设置提供方，用真实池服务验证出站规则切换。 */
class MemorySettings extends SettingsProvider {
  private doc: Record<string, unknown> = {}

  get writable(): boolean { return true }
  override get documentPath(): string | undefined { return '/tmp/acp-outbound-settings.yaml' }
  override prepareDocument(): Promise<string | undefined> { return Promise.resolve(this.documentPath) }
  protected load(): Promise<Record<string, unknown>> { return Promise.resolve(structuredClone(this.doc)) }
  protected persist(ns: SettingsNamespace, section: Record<string, unknown>): Promise<void> {
    this.doc[ns] = structuredClone(section)
    return Promise.resolve()
  }
}

async function realPool(): Promise<{ pool: ProxyPoolService; settings: MemorySettings }> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(MemorySettings)
  const pool = new ProxyPoolService(ctx, { refresh: { enabled: false } })
  await pool.ready()
  return { pool, settings: ctx.get('settings') as MemorySettings }
}

describe('ACP 与共享出站契约', () => {
  it('共享模式使用 OutboundConfig，并只让 ACP 默认 system', () => {
    const values: OutboundConfig[] = [
      { mode: 'direct' },
      { mode: 'pool' },
      { mode: 'custom', customUrl: 'http://proxy.example:8080' },
    ]
    const acpValues: AcpOutboundConfig[] = values
    expect(acpValues.map(value => parseAcpOutboundConfig(value))).toEqual(values)
    expect(OutboundConfigSchema({} as OutboundConfig)).toEqual({ mode: 'direct' })
    expect(parseAcpOutboundConfig(undefined)).toEqual({ mode: 'system' })
    expect(parseAcpOutboundConfig({ mode: 'pool', customUrl: 'http://user:secret@unused.test' })).toEqual({ mode: 'pool' })
  })

  it('直连、池和 HTTP(S) 自定义地址遵循真实共享解析', async () => {
    const { pool, settings } = await realPool()
    const resolver: ProxyPoolResolver = pool
    const spy = vi.spyOn(pool, 'proxyURL')
    const direct: OutboundConfig = { mode: 'direct' }
    expect(resolveOutboundURL(resolver, direct)).toBeUndefined()
    spy.mockClear()
    expect(await resolveAcpOutbound({ targetUrl, config: direct }, { pool: resolver }))
      .toEqual({ source: 'direct', routes: [{ kind: 'direct' }] })
    expect(spy).not.toHaveBeenCalled()

    const custom: OutboundConfig = { mode: 'custom', customUrl: 'https://proxy.example:8443' }
    expect(toProxyMode(custom)).toEqual({ kind: 'custom', url: custom.customUrl })
    expect(await resolveAcpOutbound({ targetUrl, config: custom }, { pool: resolver }))
      .toEqual({ source: 'custom', routes: [{ kind: 'proxy', url: resolveOutboundURL(resolver, custom) }] })
    expect(spy).not.toHaveBeenCalled()

    const selection: OutboundConfig = { mode: 'pool' }
    expect(await resolveAcpOutbound({ targetUrl, config: selection }, { pool: resolver }))
      .toEqual({ source: 'pool', routes: [{ kind: 'direct' }] })
    expect(spy).toHaveBeenCalledWith({ kind: 'pool' })

    await settings.update(PROXY_POOL_SETTINGS_NAMESPACE, { mode: 'custom', customUrl: 'http://pool.example:8080' })
    const configured = resolveOutboundURL(resolver, selection)
    expect(configured).toBe('http://pool.example:8080')
    spy.mockClear()
    expect(await resolveAcpOutbound({ targetUrl, config: selection }, { pool: resolver }))
      .toEqual({ source: 'pool', routes: [{ kind: 'proxy', url: configured }] })
    expect(spy).toHaveBeenCalledWith({ kind: 'pool' })

    await settings.update(PROXY_POOL_SETTINGS_NAMESPACE, { mode: 'pool' })
    const frontend = resolveOutboundURL(resolver, selection)
    expect(frontend).toBe(`http://127.0.0.1:${pool.port}`)
    spy.mockClear()
    expect(await resolveAcpOutbound({ targetUrl, config: selection }, { pool: resolver }))
      .toEqual({ source: 'pool', routes: [{ kind: 'proxy', url: frontend }] })
    expect(spy).toHaveBeenCalledWith({ kind: 'pool' })
  })

  it.each(['抛出异常', '返回空值', '返回不安全地址'] as const)('共享解析器%s时不会泄密或静默直连', async (failure) => {
    const spy = vi.spyOn(sharedOutbound, 'resolveOutboundURL')
    if (failure === '抛出异常') spy.mockImplementation(() => { throw new Error('private-value') })
    else if (failure === '返回空值') spy.mockReturnValue(undefined)
    else spy.mockReturnValue('http://user:private-value@proxy.example')
    const selection: OutboundConfig = { mode: 'custom', customUrl: 'http://proxy.example:8080' }
    const result = resolveAcpOutbound({ targetUrl, config: selection })
    await expect(result).rejects.toMatchObject({ code: 'ACP_PROXY_CONFIG_INVALID' })
    await expect(result).rejects.not.toThrow('private-value')
    expect(spy).toHaveBeenCalledWith(undefined, selection)
  })

  it('SOCKS5 自定义地址只作为 ACP 传输例外，不改变共享规则', async () => {
    const { pool } = await realPool()
    const spy = vi.spyOn(pool, 'proxyURL')
    const custom: OutboundConfig = { mode: 'custom', customUrl: 'socks5://proxy.example:1080' }
    expect(() => toProxyMode(custom)).toThrow()
    expect(() => resolveOutboundURL(pool, custom)).toThrow()
    expect(await resolveAcpOutbound({ targetUrl, config: custom }, { pool }))
      .toEqual({ source: 'custom', routes: [{ kind: 'proxy', url: custom.customUrl }] })
    expect(spy).not.toHaveBeenCalled()
    expect(() => parseAcpOutboundConfig({ mode: 'custom', customUrl: 'socks5://user:secret@proxy.example:1080' }))
      .toThrow('Invalid ACP outbound configuration')
  })

  it('每个渠道独立选择，系统请求不使用池规则或缓存其他渠道的结果', async () => {
    const { pool, settings } = await realPool()
    await settings.update(PROXY_POOL_SETTINGS_NAMESPACE, { mode: 'custom', customUrl: 'http://pool.example:8080' })
    const spy = vi.spyOn(pool, 'proxyURL')
    const native = vi.fn(async (url: string) => url.includes('first') ? 'PROXY first.example:8080' : 'DIRECT')
    const first = parseAcpOutboundConfig({ mode: 'custom', customUrl: 'http://first.example:8080' })
    const second = parseAcpOutboundConfig({ mode: 'pool' })
    expect(await resolveAcpOutbound({ targetUrl, config: first }, { pool, resolveSystemProxy: native }))
      .toEqual({ source: 'custom', routes: [{ kind: 'proxy', url: 'http://first.example:8080' }] })
    expect(await resolveAcpOutbound({ targetUrl, config: second }, { pool, resolveSystemProxy: native }))
      .toEqual({ source: 'pool', routes: [{ kind: 'proxy', url: 'http://pool.example:8080' }] })
    spy.mockClear()
    expect(await resolveAcpOutbound({ targetUrl: 'https://first.example/path' }, { pool, resolveSystemProxy: native }))
      .toEqual({ source: 'system', routes: [{ kind: 'proxy', url: 'http://first.example:8080' }] })
    expect(await resolveAcpOutbound({ targetUrl: 'https://second.example/path' }, { pool, resolveSystemProxy: native }))
      .toEqual({ source: 'system', routes: [{ kind: 'direct' }] })
    expect(spy).not.toHaveBeenCalled()
    expect(native.mock.calls).toEqual([['https://first.example/path'], ['https://second.example/path']])
  })
})
