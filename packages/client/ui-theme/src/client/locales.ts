/**
 * `settings.theme` 命名空间字典：主题外观页面用。
 *
 * 中文键集是唯一事实源，英文表按它逐键对齐；带 `{name}` 的条目由翻译函数
 * 做占位符替换。
 */

/** 简体中文字典（键集事实源）。 */
export const zh = {
  'page.title': '主题外观',
  'page.intro': '内置主题随应用提供，浅色与深色都跟随系统配色。点一行立即切换，选择会被记住；亮暗由下面的基础外观单独控制。',

  'base.title': '基础外观',
  'base.system': '跟随系统',
  'base.light': '浅色',
  'base.dark': '深色',

  'source.default': '默认',
  'entry.default.name': '默认主题',
  'entry.default.hint': '产品自带配色，只跟随系统明暗',
  'source.joi': '轴伊',
  'source.dshGo': 'dsh-Go',

  'scheme.auto': '跟随明暗',
  'action.current': '使用中',
} satisfies Record<string, string>

/** `settings.theme` 的键类型。 */
export type ThemeKey = keyof typeof zh

/** 英文字典，按中文键集校验完整性。 */
export const en = {
  'page.title': 'Appearance',
  'page.intro': 'Themes ship with the app and follow the system palette in both light and dark. Pick one to switch instantly — your choice is remembered.',

  'base.title': 'Base appearance',
  'base.system': 'Follow system',
  'base.light': 'Light',
  'base.dark': 'Dark',

  'source.default': 'Default',
  'entry.default.name': 'Default theme',
  'entry.default.hint': 'The stock palette, following the system scheme',
  'source.joi': 'Joi',
  'source.dshGo': 'dsh-Go',

  'scheme.auto': 'Follows appearance',
  'action.current': 'In use',
} satisfies Record<ThemeKey, string>
