/**
 * 内置主题目录的数据形状。
 *
 * 数据文件只描述上游给的东西：令牌、明暗归属、自带底纹与缩略图键。把它们
 * 整理成项目设计令牌、推导 dsh-Go 系列的中间色，都在 `catalog.ts` 里完成。
 */

/** 主题令牌表：`--dsw-*` 变量名 → CSS 值。 */
export type ThemeTokens = Record<string, string>

/** 内置主题的来源分组。 */
export type ThemeSourceId = 'joi' | 'dsh-go'

/** 主题的明暗归属；`auto` 表示跟随应用外观（浅色/深色各一套令牌）。 */
export type ThemeScheme = 'light' | 'dark' | 'auto'

/** 一条内置预设的原始数据（来自上游主题仓库）。 */
export interface ThemePresetData {
  /** 目录内唯一的预设 id。 */
  id: string
  /** 中文显示名。 */
  name: string
  /** 英文显示名。 */
  englishName: string
  /** 明暗归属；`auto` 时 `palettes` 必须两套齐全。 */
  scheme: ThemeScheme
  /** 单套色预设的令牌表。 */
  tokens?: ThemeTokens
  /** 跟随明暗的预设：浅色与深色各一套令牌。 */
  palettes?: { light: ThemeTokens; dark: ThemeTokens }
  /** 主题自带的底纹（CSS `background` 简写），按方案各给一份。 */
  backdrop?: string | { light?: string; dark?: string }
  /** 缩略图键（生成时换成内联的 data URL）：单套色一个，跟随明暗的按方案各一张。 */
  thumbnails?: { light?: string; dark?: string }
}

/** 一套 dsh-Go 配色的锚点色。 */
export interface DshGoColors {
  /** 画布渐变的上端。 */
  top: string
  /** 画布渐变的下端。 */
  bottom: string
  /** 正文色。 */
  ink: string
  /** 次级正文色；缺省时由正文色与画布插值。 */
  inkMuted?: string
  /** 品牌强调色。 */
  brand: string
  /** 用户气泡底色。 */
  bubble: string
  /** 气泡上的文字色。 */
  onBubble: string
  /** 分隔线／描边基准色；缺省时由画布与正文插值。 */
  rule?: string
  /** 代码块底色。 */
  codeWell: string
  /** 代码块标题条底色。 */
  codeHeader: string
  /** 行内代码底色。 */
  inlineCode: string
  /** 语法高亮六色：关键字、字符串、数字、注释、函数、类型。 */
  syntax: readonly [string, string, string, string, string, string]
}

/** 一套 dsh-Go 主题：两套锚点色与一个界面图标字形。 */
export interface DshGoThemeData {
  /** 目录内唯一的预设 id。 */
  id: string
  /** 中文显示名。 */
  name: string
  /** 英文显示名。 */
  englishName: string
  /** 卡片与列表上的标识字形（上游 hero glyph）。 */
  glyph: string
  /** 来源说明。 */
  attribution: string
  /** 浅色锚点。 */
  light: DshGoColors
  /** 深色锚点。 */
  dark: DshGoColors
}

/** 目录里一条可注册的主题：令牌已按本项目设计令牌整理好。 */
export interface ThemePreset {
  /** 主题 id（`ThemeRuntime.setTheme` 的取值，也是持久化的偏好值）。 */
  id: string
  /** 来源分组。 */
  source: ThemeSourceId
  /** 中文显示名。 */
  name: string
  /** 英文显示名。 */
  englishName: string
  /** 明暗归属。 */
  scheme: ThemeScheme
  /** 令牌：`auto` 两套齐全，单套色只给对应一侧。 */
  palettes: { light?: ThemeTokens; dark?: ThemeTokens }
  /** 自带底纹（CSS `background-image` 值），按方案给出。 */
  backdrops: { light?: string; dark?: string }
  /** 底纹的平铺尺寸，按方案给出；缺省时按图片原始尺寸。 */
  backdropSizes: { light?: string; dark?: string }
  /** 缩略图键，按方案给出；生成时换成 data URL。 */
  thumbnails: { light?: string; dark?: string }
  /** 界面标识字形。 */
  glyph?: string
  /** 来源说明。 */
  attribution: string
  /** 卡片预览色。 */
  preview: { background: string; text: string; accent: string }
}
