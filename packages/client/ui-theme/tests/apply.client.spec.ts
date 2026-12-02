/** ui-theme 浏览器半边的接线：主题服务、内置主题注册、主题页与持久选择。 */
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { SlotRegistry } from 'coding-client-runtime/client'
import { LocaleRuntime } from 'coding-client-locale/client'
import { TestRemote } from 'coding-client-test-runtime'
import { apply as settingsApply, inject as settingsInject } from 'coding-client-ui-settings/client'
import { resolveSlotLabel } from 'coding-client-ui-slots'
import { apply, inject, SETTINGS_NS, type ThemeGalleryInjected, type ThemeRuntime } from 'coding-client-ui-theme/client'
import { THEME_SETTINGS_NAMESPACE, ThemeSettingsSchema } from '../src/theme-settings.ts'
import { ThemeGallery } from '../src/client/ThemeGallery.tsx'
import type { createThemeGalleryStore } from '../src/client/gallery-store.ts'

async function bench(isLoopback = true) {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('zh')
  ctx.provide('locale', locale)
  let section: { preference: string } = { preference: 'system' }
  const namespace = () => ({
    ns: THEME_SETTINGS_NAMESPACE,
    schema: ThemeSettingsSchema.toJSON(),
    value: { ...section },
    applies: 'live' as const,
    secrets: [],
    revision: 0,
  })
  const describe = vi.fn(() => Promise.resolve({
    rpcId: 'theme-describe' as never,
    result: {
      ok: true as const,
      value: { writable: true, hasDocument: true, namespaces: [namespace()] },
    },
  }))
  const mutate = vi.fn((request: { ops: { path: string[]; value: unknown }[] }) => {
    const op = request.ops[0]!
    section = { preference: String(op.value) }
    return Promise.resolve({
      rpcId: 'theme-mutate' as never,
      result: { ok: true as const, value: namespace() },
    })
  })
  ctx.provide('connection', { api: { settings: { describe, mutate } }, isLoopback } as never)
  new TestRemote(ctx)
  await ctx.plugin({ inject: [...settingsInject], apply: settingsApply }).await()
  return { ctx, slots: ctx.get('slots') as SlotRegistry, locale, describe, mutate, setHost: (next: typeof section) => { section = next } }
}

/** 扮演设置外壳：从 root 声明主题页座位。 */
function declareSlots(slots: SlotRegistry): () => void {
  return slots.register(
    { name: 'root', children: { 'settings.section': { kind: 'list', scope: 'root' } } } as never,
    () => null,
  )
}

/** 取主题页的注入面。 */
function galleryFace(slots: SlotRegistry): { face: ThemeGalleryInjected; instance: ReturnType<ReturnType<typeof createThemeGalleryStore>['create']> } {
  const entry = slots.entries('settings.section').find(candidate => candidate.component === ThemeGallery)!
  const handle = entry.store as ReturnType<typeof createThemeGalleryStore>
  const instance = handle.create()
  const face = (entry.inject as unknown as (actions: typeof instance.actions) => ThemeGalleryInjected)(instance.actions)
  return { face, instance }
}

describe('ui-theme apply', () => {
  it('declares the slot and locale services', () => {
    expect(inject).toEqual(['slots', 'locale', 'connection', 'remote', 'settingsScope'])
  })

  it('provides the service, registers the built-in themes, and localizes the page', async () => {
    const b = await bench()
    declareSlots(b.slots)
    await b.ctx.plugin({ inject: [...inject], apply }).await()
    const theme = b.ctx.get('theme') as ThemeRuntime
    const ids = theme.getTheme().themes.map(candidate => candidate.id)
    expect(ids).toEqual(expect.arrayContaining(['light', 'dark', 'joi-flowers', 'joi-library', 'go-paper']))
    expect(b.locale.bind(SETTINGS_NS)('page.title')).toBe('主题外观')
    const entry = b.slots.entries('settings.section').find(candidate => candidate.component === ThemeGallery)!
    expect(entry.options).toMatchObject({ id: 'appearance', order: 11 })
    expect(resolveSlotLabel(entry.options.label)).toBe('主题外观')
  })

  it('switches themes from the page and persists the choice', async () => {
    const b = await bench()
    declareSlots(b.slots)
    await b.ctx.plugin({ inject: [...inject], apply }).await()
    const theme = b.ctx.get('theme') as ThemeRuntime
    const { face, instance } = galleryFace(b.slots)
    expect(instance.getSnapshot().preference).toBe('system')

    face.selectTheme('joi-flowers')
    expect(theme.getTheme().preference).toBe('joi-flowers')
    expect(theme.getTheme().active.backdrop).toBeDefined()
    await vi.waitFor(() => {
      expect(b.mutate).toHaveBeenCalledWith(expect.objectContaining({
        ops: [{ op: 'set', path: ['preference'], value: 'joi-flowers' }],
      }))
    })
    expect(instance.getSnapshot().activeId).toBe('joi-flowers')
  })

  it('reloads the durable choice on boot so a restart keeps the theme', async () => {
    const b = await bench()
    b.setHost({ preference: 'go-bamboo-celadon' })
    b.ctx.remote.$dispatch('settings/document-updated', [THEME_SETTINGS_NAMESPACE, 0])
    declareSlots(b.slots)
    await b.ctx.plugin({ inject: [...inject], apply }).await()
    const theme = b.ctx.get('theme') as ThemeRuntime
    await vi.waitFor(() => { expect(theme.getTheme().active.id).toBe('go-bamboo-celadon') })
  })

  it('waits for the declaring entry and recovers after an HMR collapse', async () => {
    const b = await bench()
    const host = declareSlots(b.slots)
    await b.ctx.plugin({ inject: [...inject], apply }).await()
    expect(b.slots.entries('settings.section')).toHaveLength(1)
    host()
    expect(b.slots.entries('settings.section')).toHaveLength(0)
    declareSlots(b.slots)
    await Promise.resolve()
    expect(b.slots.entries('settings.section').some(entry => entry.component === ThemeGallery)).toBe(true)
  })

  it('keeps remote browsers process-local', async () => {
    const remote = await bench(false)
    declareSlots(remote.slots)
    await remote.ctx.plugin({ inject: [...inject], apply }).await()
    const theme = remote.ctx.get('theme') as ThemeRuntime
    theme.setTheme('dark')
    await Promise.resolve()
    expect(remote.describe).not.toHaveBeenCalled()
    expect(remote.mutate).not.toHaveBeenCalled()
  })
})
