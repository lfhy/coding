/**
 * 主题外观的持久化契约：宿主设置文档里的 `ui-theme` 分节。
 *
 * 分节只存当前选择（内置三项或内置主题 id）。内置主题随包提供，选择随设置
 * 文档落盘，重启后仍是当前主题；远程浏览器没有特权设置通道，它的改动只留在
 * 进程内。
 */
import z from '@deepseek-ai/schemastery'

/** 内置外观偏好：跟随系统与两套基础配色。 */
export const THEME_PREFERENCES = ['light', 'dark', 'system'] as const

/** 设置分节名。 */
export const THEME_SETTINGS_NAMESPACE = 'ui-theme'

/** 承载所选主题的字段名。 */
export const THEME_PREFERENCE_FIELD = 'preference'

/** 内置外观偏好。 */
export type ThemePreference = typeof THEME_PREFERENCES[number]

/** 持久化的主题选择：内置偏好或已安装主题的 id。 */
export type ThemeSelection = string

/** 没有用户选择时的默认外观。 */
export const DEFAULT_PREFERENCE: ThemePreference = 'system'

/** 主题外观分节。 */
export interface ThemeSettings {
  /** 所选主题：内置偏好或内置主题 id。 */
  preference: ThemeSelection
}

/** 分节 schema：宿主注册与浏览器校验共用同一份。 */
export const ThemeSettingsSchema: z<ThemeSettings> = z.object({
  [THEME_PREFERENCE_FIELD]: z.string().default(DEFAULT_PREFERENCE),
})

/**
 * 窄化一个跨边界值是否为内置外观偏好。
 * @param value - 设置或注册边界上的值。
 * @returns 是否为内置偏好。
 */
export function isThemePreference(value: unknown): value is ThemePreference {
  return THEME_PREFERENCES.some(preference => preference === value)
}
