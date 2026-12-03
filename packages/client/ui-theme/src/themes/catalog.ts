/**
 * 内置主题目录：把两个上游来源整理成可下载的主题列表。
 *
 * 轴伊（dsh-joi-channel-theme）自带两套十六进制令牌，直接用；dsh-Go 只给
 * 锚点色，这里按中性阶插值推导出完整令牌。目录在模块加载时构建一次，之后
 * 只读；只有生成脚本引用它，客户端不再包含任何主题数据。
 */
import { JOI_PRESETS } from './data/joi.ts'
import { DSH_GO_THEMES } from './data/dsh-go.ts'
import { mixHex, readableOn } from './mix.ts'
import type {
  DshGoColors, DshGoThemeData, ThemePreset, ThemePresetData, ThemeSourceId, ThemeTokens,
} from './types.ts'

export type { ThemePreset, ThemeSourceId, ThemeTokens } from './types.ts'

/** 来源的展示名与说明。 */
export const THEME_SOURCES: readonly { id: ThemeSourceId; name: string; attribution: string }[] = [
  { id: 'joi', name: '轴伊', attribution: '移植自 dsh-joi-channel-theme' },
  { id: 'dsh-go', name: 'dsh-Go', attribution: '参考 dsh-Go 内置主题' },
]

/** 中性阶的 19 个档位名（与设计令牌静态尺度同名）。 */
const NEUTRAL_STEPS = [
  '00', '50', '60', '75', '100', '150', '200', '300', '400', '500',
  '600', '700', '750', '800', '850', '875', '900', '950', '1000',
] as const

/** 一条 dsh-Go 主题的 19 级中性阶：从最浅到最深。 */
function neutralScale(theme: DshGoThemeData): string[] {
  const lightest = mixHex(theme.light.top, '#FFFFFF', 0.6)
  const darkest = mixHex(theme.dark.top, '#000000', 0.35)
  return NEUTRAL_STEPS.map((_step, index) => mixHex(lightest, darkest, index / (NEUTRAL_STEPS.length - 1)))
}

/** 取中性阶里的一档，越界时夹到两端。 */
function stepOf(scale: readonly string[], index: number): string {
  const clamped = scale[Math.max(0, Math.min(scale.length - 1, index))]
  if (clamped === undefined) throw new Error('theme neutral scale is empty')
  return clamped
}

/**
 * 把一套 dsh-Go 锚点色推成项目设计令牌。
 * @param colors - 该方案的关键色。
 * @param scale - 该主题共享的中性阶。
 * @param mode - 目标明暗。
 * @returns `--dsw-*` 令牌表。
 */
function dshGoPalette(colors: DshGoColors, scale: readonly string[], mode: 'light' | 'dark'): ThemeTokens {
  const dark = mode === 'dark'
  const base = stepOf(scale, dark ? 18 : 2)
  const layer1 = stepOf(scale, dark ? 17 : 0)
  const layer2 = stepOf(scale, dark ? 16 : 3)
  const layer3 = stepOf(scale, dark ? 15 : 0)
  const sidebar = stepOf(scale, dark ? 18 : 1)
  const ink = colors.ink
  const inkMuted = colors.inkMuted ?? mixHex(ink, base, 0.35)
  const rule = colors.rule ?? mixHex(base, ink, 0.12)
  const [keyword, string, number, comment, fn, type] = colors.syntax
  const tokens: ThemeTokens = {
    '--dsw-alias-bg-base': base,
    '--dsw-alias-bg-layer-1': layer1,
    '--dsw-alias-bg-layer-2': layer2,
    '--dsw-alias-bg-layer-3': layer3,
    '--dsw-alias-bg-overlay': layer3,
    '--dsw-alias-bg-module-platform': layer2,
    '--dsw-specific-sidebar-fill': sidebar,
    '--dsw-specific-menu': layer1,
    '--dsw-specific-input-major': layer1,
    '--dsw-specific-login-input': layer1,
    '--dsw-specific-bubble': colors.bubble,
    '--dsw-specific-bubble-highlight': mixHex(colors.bubble, colors.brand, 0.12),
    '--dsw-specific-selector': layer2,
    '--dsw-specific-tip': layer2,
    '--dsw-specific-sidebar-nav-item-active': mixHex(base, colors.brand, 0.14),
    '--dsw-specific-sidebar-nav-item-active-accent': colors.brand,
    '--dsw-specific-sidebar-nav-item-hover': layer2,
    '--dsw-alias-button-elevated-fill': layer1,
    '--dsw-alias-button-floating-fill': layer1,
    '--dsw-alias-button-floating-hover': layer2,
    '--dsw-alias-button-contrast-fill': ink,
    '--dsw-alias-label-primary': ink,
    '--dsw-alias-label-secondary': inkMuted,
    '--dsw-alias-label-tertiary': mixHex(ink, base, 0.45),
    '--dsw-alias-label-caption': mixHex(ink, base, 0.55),
    '--dsw-alias-label-dimmed': mixHex(ink, base, 0.6),
    '--dsw-alias-label-primary-bluish': ink,
    '--dsw-alias-border-l1': rule,
    '--dsw-alias-border-l2': mixHex(base, ink, dark ? 0.1 : 0.08),
    '--dsw-alias-border-l3': mixHex(base, ink, dark ? 0.16 : 0.14),
    '--dsw-alias-brand-primary': colors.brand,
    '--dsw-alias-brand-text': readableOn(colors.brand),
    '--dsw-alias-button-primary-fill': colors.brand,
    '--dsw-alias-button-primary-hover': mixHex(colors.brand, ink, 0.18),
    '--dsw-alias-button-info-fill': colors.brand,
    '--dsw-alias-state-business-primary': colors.brand,
    '--dsw-alias-state-error-primary': dark ? '#F87171' : '#C0392B',
    '--dsw-alias-state-warn-primary': dark ? '#E8B272' : '#B67A1F',
    '--dsw-alias-state-warn-label': readableOn(dark ? '#E8B272' : '#B67A1F'),
    '--dsw-alias-markdown-code-block': colors.codeWell,
    '--dsw-alias-markdown-inline-code': colors.inlineCode,
    '--dsw-alias-markdown-code-block-banner': colors.codeHeader,
    '--shiki-token-keyword': keyword,
    '--shiki-token-string': string,
    '--shiki-token-constant': number,
    '--shiki-token-function': fn,
    '--shiki-token-parameter': mixHex(fn, base, 0.3),
    '--shiki-token-comment': comment,
    '--shiki-token-punctuation': mixHex(inkMuted, base, 0.2),
    '--shiki-token-string-expression': mixHex(string, base, 0.25),
    '--shiki-token-link': type,
  }
  for (const [index, step] of NEUTRAL_STEPS.entries()) {
    tokens[`--dsw-static-neutral-bluish-${step}`] = stepOf(scale, index)
  }
  return tokens
}

/** 轴伊点阵／方格纸的平铺尺寸。 */
export const PATTERN_TILE = '40px 40px'

/**
 * 抬高底纹颜色的不透明度。
 *
 * 上游的点阵／方格纸按「壁纸压在 55% 不透明画布之后」设计，直接搬到本项目
 * 只剩几级色差。画布本身已经让出三分之一透明，这里把每层颜色的 alpha 提亮
 * 到原来的 1.8 倍，纹理才看得出来。
 * @param value - 上游给的 `background-image` 值。
 * @returns 提亮后的同形值。
 */
function boostPattern(value: string): string {
  return value
    .replace(
      /color-mix\(in srgb, (#[0-9a-fA-F]{6}) (\d+(?:\.\d+)?)%, transparent\)/g,
      (_match, color: string, alpha: string) => {
        const raised = Math.min(100, Math.round(Number(alpha) * 1.8))
        return `color-mix(in srgb, ${color} ${String(raised)}%, transparent)`
      },
    )
    // 点阵半径和线宽放大到整数像素：1.5px 的细点、1px 的网格线在 100% 缩放下
    // 会被抗锯齿抹成半透明，看起来就像没有纹理。
    .replace(/(\d+(?:\.\d+)?)px/g, (_match, size: string) => `${String(Math.max(2, Math.round(Number(size) * 1.8)))}px`)
}

/** dsh-Go 主题的底纹：画布顶部的柔光叠到两端渐变上，铺满整屏。 */
function dshGoBackdrop(colors: DshGoColors): string {
  return `radial-gradient(circle at 50% -10%, ${mixHex(colors.top, colors.brand, 0.18)} 0%, `
    + `color-mix(in srgb, ${colors.top} 0%, transparent) 62%),`
    + ` linear-gradient(180deg, ${colors.top} 0%, ${colors.bottom} 100%)`
}

/** 轴伊数据整理成目录条目。 */
function joiPreset(data: ThemePresetData): ThemePreset {
  const backdrop = typeof data.backdrop === 'string'
    ? { light: boostPattern(data.backdrop), dark: boostPattern(data.backdrop) }
    : Object.fromEntries(
      Object.entries(data.backdrop ?? {}).map(([scheme, value]) => [scheme, boostPattern(value)]),
    )
  const previewTokens = data.palettes?.dark ?? data.palettes?.light ?? {}
  return {
    id: data.id,
    source: 'joi',
    name: data.name,
    englishName: data.englishName,
    scheme: data.scheme,
    palettes: data.palettes ?? { light: data.tokens ?? {} },
    backdrops: backdrop,
    backdropSizes: backdrop.light === undefined ? {} : { light: PATTERN_TILE, dark: PATTERN_TILE },
    thumbnails: data.thumbnails ?? {},
    attribution: THEME_SOURCES[0]?.attribution ?? '',
    preview: {
      background: previewTokens['--dsw-alias-bg-base'] ?? '#1b1d21',
      text: previewTokens['--dsw-alias-label-primary'] ?? '#f4f4f5',
      accent: previewTokens['--dsw-alias-brand-primary'] ?? '#5a6cff',
    },
  }
}

/** dsh-Go 数据整理成目录条目。 */
function dshGoPreset(theme: DshGoThemeData): ThemePreset {
  const scale = neutralScale(theme)
  return {
    id: theme.id,
    source: 'dsh-go',
    name: theme.name,
    englishName: theme.englishName,
    scheme: 'auto',
    palettes: {
      light: dshGoPalette(theme.light, scale, 'light'),
      dark: dshGoPalette(theme.dark, scale, 'dark'),
    },
    backdrops: { light: dshGoBackdrop(theme.light), dark: dshGoBackdrop(theme.dark) },
    backdropSizes: { light: 'cover', dark: 'cover' },
    thumbnails: {},
    glyph: theme.glyph,
    attribution: theme.attribution,
    preview: {
      background: theme.light.top,
      text: theme.light.ink,
      accent: theme.light.brand,
    },
  }
}

/** 全部可下载的内置主题。 */
export const THEME_PRESETS: readonly ThemePreset[] = [
  ...JOI_PRESETS.map(joiPreset),
  ...DSH_GO_THEMES.map(dshGoPreset),
]

{
  const ids = new Set(THEME_PRESETS.map(preset => preset.id))
  if (ids.size !== THEME_PRESETS.length) throw new Error('theme catalog contains duplicate preset ids')
}
