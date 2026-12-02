/**
 * 宿主半边：注册持久化的主题外观分节，并注入首屏主题引导脚本。
 *
 * 内置主题随包提供，选择只是设置文档里的一个字符串；引导脚本按它先铺一层
 * 画布底色，插件加载前不会闪错配色。
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from 'coding-host-webserver'
import { settingsNamespace } from 'coding-settings'
import { injectBootTheme } from './boot-theme.ts'
import { THEME_SETTINGS_NAMESPACE, ThemeSettingsSchema, type ThemeSettings } from './theme-settings.ts'

export {
  DEFAULT_PREFERENCE, THEME_PREFERENCE_FIELD, THEME_PREFERENCES, THEME_SETTINGS_NAMESPACE,
  ThemeSettingsSchema, isThemePreference,
  type ThemePreference, type ThemeSelection, type ThemeSettings,
} from './theme-settings.ts'
export { THEME_PRESETS, THEME_SOURCES, type ThemePreset, type ThemeSourceId, type ThemeTokens } from './themes/catalog.ts'

const THEME_NAMESPACE = settingsNamespace(THEME_SETTINGS_NAMESPACE)

/** 读取已注册的主题分节；没有设置提供方时返回 undefined。 */
function readSettings(ctx: Context): ThemeSettings | undefined {
  return ctx.get('settings')?.get(THEME_NAMESPACE) as ThemeSettings | undefined
}

/**
 * 在可选宿主服务被组合时注册主题分节与首屏主题替换。
 * @param ctx - 可能获得 settings 与 HTTP 服务的宿主上下文。
 */
export function apply(ctx: Context): void {
  ctx.inject(['settings'], (settingsCtx) => {
    settingsCtx.settings.register(THEME_NAMESPACE, ThemeSettingsSchema)
  })
  ctx.inject(['webServer'], (httpCtx) => {
    httpCtx.effect(
      () => httpCtx.webServer.tapIndex(html => injectBootTheme(html, readSettings(ctx))),
      'client-ui-theme: initial theme bootstrap',
    )
  })
}
