import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { CredentialProvider, type CredentialRef } from 'coding-credentials'
import { SettingsProvider, type SettingsNamespace } from 'coding-settings'
import { McpManager, MCP_SETTINGS_NAMESPACE } from '../src/index.ts'

class MemoryCredentials extends CredentialProvider {
  readonly values = new Map<string, string>()
  readonly writable = true

  resolve(ref: CredentialRef): Promise<{ value: string; source: string } | undefined> {
    const value = this.values.get(ref)
    return Promise.resolve(value === undefined ? undefined : { value, source: 'memory' })
  }

  describe(ref: CredentialRef): Promise<{ configured: boolean; source?: string; writable: boolean }> {
    return Promise.resolve({
      configured: this.values.has(ref),
      ...(this.values.has(ref) ? { source: 'memory' } : {}),
      writable: true,
    })
  }

  set(ref: CredentialRef, value: string): Promise<void> { this.values.set(ref, value); return Promise.resolve() }
  unset(ref: CredentialRef): Promise<void> { this.values.delete(ref); return Promise.resolve() }
}

class MemorySettings extends SettingsProvider {
  override readonly writable = true
  private stored: Record<string, unknown> = {}

  protected override load(): Promise<Record<string, unknown>> { return Promise.resolve(this.stored) }
  protected override persist(ns: SettingsNamespace, section: Record<string, unknown>): Promise<void> {
    this.stored[ns] = structuredClone(section)
    return Promise.resolve()
  }
}

describe('McpManager', () => {
  it('stores header values in credentials and removes them with the server', async () => {
    const ctx = new Context()
    await ctx.plugin(MemoryCredentials)
    await ctx.plugin(MemorySettings)
    const fiber = await ctx.plugin(McpManager, { servers: [] })
    const manager = ctx.get('mcpManager') as McpManager
    await manager.ready()

    await manager.upsert({
      name: 'docs', enabled: true, transport: 'streamable-http', url: 'https://docs.example.test/mcp',
      headerValues: { Authorization: 'Bearer test' },
    })
    const credentials = ctx.get('credentials') as MemoryCredentials
    expect(credentials.values.get('MCP_DOCS_HEADER_AUTHORIZATION')).toBe('Bearer test')
    expect(ctx.settings.get(MCP_SETTINGS_NAMESPACE)).toMatchObject({ servers: [{ name: 'docs', headers: { Authorization: 'MCP_DOCS_HEADER_AUTHORIZATION' } }] })
    expect(manager.list()[0]).toMatchObject({ name: 'docs', transport: 'streamable-http', headerNames: ['Authorization'] })

    await manager.remove('docs')
    expect(credentials.values.has('MCP_DOCS_HEADER_AUTHORIZATION')).toBe(false)
    expect(manager.list()).toEqual([])
    await fiber.dispose()
  })
})
