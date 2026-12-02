/**
 * 主题插件浏览器半边：`--dsw-*` 令牌样式表、主题注册表（内置三项 + 七套内置
 * 主题），以及设置里的「主题外观」页。
 *
 * 服务 `ctx.theme` 把明暗已解析的快照交给 ui-layout 的呈现器；本插件不直接
 * 写 body（唯一例外是全局样式表，随插件 fiber 一起装卸）。所有内置主题都声明
 * `auto`：浅色／深色两套令牌跟随系统配色，切换后写进 `ui-theme` 设置分节，
 * 重启仍是同一套。
 */
import type { ClientContext } from 'coding-client-runtime/client'
// Type-only: the ctx.settingsScope Context merge. Cross-plugin collaboration
// goes through the service, never a value import (client bundle purity gate).
import type {} from 'coding-client-ui-settings/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from 'coding-client-locale/client'
import { ThemeRuntime } from './theme-runtime.ts'
import { ThemeGalleryController } from './controller.ts'
import { createThemeGalleryStore } from './gallery-store.ts'
import { installThemeStyles } from './styles.ts'
import { en, zh, type ThemeKey } from './locales.ts'
import { registerThemeGallery, SETTINGS_NS } from './register.ts'
import { THEME_ENTRIES, type ThemeEntry } from './theme-entries.ts'
import type { ThemeDefinition } from './theme-runtime.ts'
import { THEME_SETTINGS_NAMESPACE, type ThemeSettings } from '../theme-settings.ts'

export type { ThemeGalleryInjected } from './controller.ts'
export type { ThemeGalleryComponentProps } from './ThemeGallery.tsx'
export type { ThemeGallerySnapshot, ThemeGalleryState } from './gallery-store.ts'
export type { ThemeKey } from './locales.ts'
export type { ThemeEntry } from './theme-entries.ts'
export type { ThemePreference, ThemeSelection, ThemeSettings } from '../theme-settings.ts'
export type { ThemePreset, ThemeSourceId } from '../themes/catalog.ts'
export type {
  ActiveTheme, ThemeColorScheme, ThemeDefinition, ThemeSchemeDeclaration, ThemeSnapshot,
  ThemeTokenInspection, ThemeTokenModes, ThemeTokenOverrides, ThemeTokens,
} from './theme-runtime.ts'
export { ThemeRuntime } from './theme-runtime.ts'
export { SETTINGS_NS }

declare module 'coding-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** 主题页文案。 */
    'settings.theme': ThemeKey
  }
}

/** 旧版本留在分节里的字段；读取时清掉，设置文档不再背着它们。 */
const LEGACY_FIELDS: readonly string[] = ['installed', 'accent', 'wallpaper', 'glass', 'favorites']

/** 清掉旧字段：只在第一次拿到宿主文档时做一次，失败不影响使用。 */
function clearLegacyFields(host: ReturnType<ClientContext['settingsScope']['bind']>): void {
  const user = host.getSnapshot().user
  if (typeof user !== 'object' || user === null) return
  const record = user as Record<string, unknown>
  for (const field of LEGACY_FIELDS) {
    if (field in record) void host.unset(field).catch(() => undefined)
  }
}

/** 必需服务：设置传输、slot 与文案；当前选择经设置作用域读写。 */
export const inject = ['slots', 'locale', 'connection', 'remote', 'settingsScope']

/** 目录条目转成运行时主题定义；内置主题都声明 `auto`，跟随应用外观。 */
export function definitionOf(entry: ThemeEntry): ThemeDefinition {
  return {
    id: entry.id,
    colorScheme: 'auto',
    tokens: {},
    palettes: { light: entry.palettes.light ?? {}, dark: entry.palettes.dark ?? {} },
    backdrops: entry.backdrops,
    backdropSizes: entry.backdropSizes,
  }
}

/**
 * 客户端插件体：提供主题服务，注册内置主题与「主题外观」页面。
 * @param ctx - 客户端 cordis 上下文。
 */
export function apply(ctx: ClientContext): void {
  installThemeStyles(ctx)
  const host = ctx.settingsScope.bind<ThemeSettings>({ namespace: THEME_SETTINGS_NAMESPACE })
  const theme = new ThemeRuntime(ctx, host)
  ctx.provide('theme', theme)
  for (const entry of THEME_ENTRIES) {
    ctx.effect(() => theme.register(definitionOf(entry)), `ui-theme: preset ${entry.id}`)
  }

  let cleaned = false
  const cleanOnce = (): void => {
    if (cleaned) return
    cleaned = true
    clearLegacyFields(host)
  }
  cleanOnce()
  ctx.effect(() => host.subscribe(cleanOnce), 'ui-theme: legacy settings cleanup')

  ctx.effect(() => ctx.locale.register(SETTINGS_NS, { zh, en }), 'ui-theme: settings dictionaries')
  const controller = new ThemeGalleryController(theme, listener => ctx.on('theme/change', () => { listener() }))
  registerThemeGallery(ctx, controller, createThemeGalleryStore())
}
