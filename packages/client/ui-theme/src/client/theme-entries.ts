/**
 * 主题页要用的内置条目：把目录里的缩略图键换成内联 data URL。
 *
 * 目录本身（`src/themes/catalog.ts`）不含图片，宿主首屏引导只读它算画布底色；
 * 缩略图只出现在浏览器半边，因此在这里合并，避免宿主产物里多一份图片。
 */
import { THEME_PRESETS, type ThemePreset } from '../themes/catalog.ts'
import { THEME_THUMBNAILS } from '../themes/thumbnails.generated.ts'

/** 一条内置主题加它的界面缩略图。 */
export interface ThemeEntry extends ThemePreset {
  /** 缩略图 data URL，按方案给出；空对象表示只显示配色块与字形。 */
  images: { light?: string | undefined; dark?: string | undefined }
}

/** 解析缩略图键；键不存在时抛错，数据与图片不同步是笔误级别的错误。 */
function imageOf(key: string | undefined): string | undefined {
  if (key === undefined) return undefined
  const url = THEME_THUMBNAILS[key]
  if (url === undefined) throw new Error(`theme thumbnail "${key}" is missing from thumbnails.generated.ts`)
  return url
}

/** 全部内置主题条目，按目录顺序。 */
export const THEME_ENTRIES: readonly ThemeEntry[] = THEME_PRESETS.map(preset => ({
  ...preset,
  images: {
    ...(preset.thumbnails.light === undefined ? {} : { light: imageOf(preset.thumbnails.light) }),
    ...(preset.thumbnails.dark === undefined ? {} : { dark: imageOf(preset.thumbnails.dark) }),
  },
}))
