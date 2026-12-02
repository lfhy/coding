/** 宿主半边：主题分节与首屏引导。 */
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import type { WebServer } from 'coding-host-webserver'
import { SettingsProvider, settingsNamespace, type SettingsNamespace } from 'coding-settings'
import { DEFAULT_PREFERENCE, THEME_SETTINGS_NAMESPACE, apply } from 'coding-client-ui-theme'

class MemorySettings extends SettingsProvider {
  readonly writable = true
  protected load(): Promise<Record<string, unknown>> { return Promise.resolve({}) }
  protected persist(_ns: SettingsNamespace, _section: Record<string, unknown>): Promise<void> {
    return Promise.resolve()
  }
}

describe('ui-theme host', () => {
  it('registers, validates, and disposes the durable theme namespace with its fiber', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySettings).await()
    const fiber = ctx.plugin({ apply })
    await fiber.await()
    const ns = settingsNamespace(THEME_SETTINGS_NAMESPACE)
    expect(ctx.settings.get(ns)).toMatchObject({ preference: DEFAULT_PREFERENCE })
    await ctx.settings.update(ns, { preference: 'joi-flowers' })
    expect(ctx.settings.get(ns)).toMatchObject({ preference: 'joi-flowers' })
    await expect(ctx.settings.update(ns, { preference: 3 })).rejects.toThrow()
    await fiber.dispose()
    expect(ctx.settings.describe().map(row => row.ns)).not.toContain(ns)
  })

  it('boots the first frame from the durable preference, including a built-in theme', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySettings).await()
    let transform: ((html: string) => string) | undefined
    let disposed = false
    ctx.provide('webServer', {
      tapIndex: (next: (html: string) => string) => {
        transform = next
        return () => { disposed = true }
      },
    } as WebServer)
    const fiber = ctx.plugin({ apply })
    await fiber.await()
    expect(transform?.('<body></body>')).toContain('const scheme = "system"')

    const ns = settingsNamespace(THEME_SETTINGS_NAMESPACE)
    await ctx.settings.update(ns, { preference: 'dark' })
    expect(transform?.('<body></body>')).toContain('const scheme = "dark"')

    // 内置主题自己带两套画布底色，引导脚本按系统配色挑一层先铺上。
    await ctx.settings.update(ns, { preference: 'joi-flower' })
    expect(transform?.('<body></body>')).toContain('const scheme = "system"')
    await ctx.settings.update(ns, { preference: 'joi-flowers' })
    const booted = transform?.('<body></body>') ?? ''
    expect(booted).toContain('const scheme = "auto"')
    expect(booted).toContain('const light = "#FFFAF2"')
    expect(booted).toContain('const darkColor = "#')
    await fiber.dispose()
    expect(disposed).toBe(true)
  })

  it('uses the default appearance when only an HTTP server exists', async () => {
    const ctx = new Context()
    let transform: ((html: string) => string) | undefined
    ctx.provide('webServer', {
      tapIndex: (next: (html: string) => string) => {
        transform = next
        return () => undefined
      },
    } as WebServer)
    await ctx.plugin({ apply }).await()
    expect(transform?.('<body></body>')).toContain('const scheme = "system"')
  })
})
