/**
 * 宿主渲染的主题引导脚本，覆盖浏览器在插件树激活前的空窗期。
 *
 * 每次 index 响应都带上当前持久化的选择；内置主题自己声明了浅色与深色两套
 * 令牌，这里把两套画布底色都交给脚本，由它在系统配色解析后先铺一层，避免
 * 插件加载前闪一帧错的颜色。
 */
import { DEFAULT_PREFERENCE, isThemePreference, type ThemeSettings } from './theme-settings.ts'
import { THEME_PRESETS } from './themes/catalog.ts'

/** 引导脚本需要的明暗与两套画布底色。 */
interface BootTheme {
  /** 解析后的明暗；`auto` 与 `system` 都交给系统配色。 */
  scheme: 'light' | 'dark' | 'system' | 'auto'
  /** 浅色方案的画布底色。 */
  light: string | undefined
  /** 深色方案的画布底色。 */
  dark: string | undefined
}

/**
 * 把一次持久化选择解析成引导脚本要的明暗与底色。
 * @param preference - 设置文档里的选择（内置偏好或内置主题 id）。
 * @returns 明暗与两套画布底色；未知 id 与 `system` 都交给系统配色。
 */
export function bootThemeOf(preference: string): BootTheme {
  if (isThemePreference(preference)) return { scheme: preference, light: undefined, dark: undefined }
  const preset = THEME_PRESETS.find(candidate => candidate.id === preference)
  if (preset === undefined) return { scheme: 'system', light: undefined, dark: undefined }
  return {
    scheme: preset.scheme,
    light: preset.palettes.light?.['--dsw-alias-bg-base'],
    dark: preset.palettes.dark?.['--dsw-alias-bg-base'],
  }
}

/** 生成一段自包含的引导脚本（数据仍按 HTML 语境转义 `<`）。 */
function bootThemeScript(theme: BootTheme): string {
  const literal = (value: string): string => JSON.stringify(value).replace(/</g, '\\u003c')
  return `<script>(() => {
  const scheme = ${literal(theme.scheme)}
  const light = ${literal(theme.light ?? '')}
  const darkColor = ${literal(theme.dark ?? '')}
  const systemDark = (scheme === 'system' || scheme === 'auto')
    && typeof matchMedia !== 'undefined'
    && matchMedia('(prefers-color-scheme: dark)').matches
  const dark = scheme === 'dark' || systemDark
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
  document.body.toggleAttribute('data-ds-dark-theme', dark)
  const background = dark ? darkColor : light
  if (background !== '') {
    document.body.style.backgroundColor = background
    // 标记这一笔来自引导脚本：插件接管后由呈现器摘掉，别让不透明的内联底色
    // 盖住主题的底纹。
    document.body.setAttribute('data-dsh-boot-bg', '')
  }
})()</script>`
}

/**
 * 在 body 起始标签之后插入主题引导脚本，先于外壳挂载与模块脚本。没有 body
 * 的片段插在末尾——那里的解析器已经补过 body。
 * @param html - 原始应用 index HTML。
 * @param settings - 当前宿主设置里的主题分节；缺省时按默认外观处理。
 * @returns 含引导脚本的 HTML。
 */
export function injectBootTheme(
  html: string,
  settings?: ThemeSettings,
): string {
  const script = bootThemeScript(bootThemeOf(settings?.preference ?? DEFAULT_PREFERENCE))
  const body = /<body(?:\s[^>]*)?>/i.exec(html)
  if (body === null) return `${html}${script}`
  const at = body.index + body[0].length
  return `${html.slice(0, at)}${script}${html.slice(at)}`
}
