/**
 * Global theme DOM applier: projects the resolved ThemeSnapshot onto the
 * document — `html { color-scheme }` for native UA chrome (scrollbars, form
 * controls), `body[data-ds-dark-theme]` for the token palette, the active
 * theme's alias-token overrides as inline CSS variables on body, and one
 * presenter-owned `meta[name="theme-color"]` for surrounding browser UI. Pure
 * DOM writes, no React involvement; the presenter only ever retracts what it
 * wrote itself, so foreign attributes, metadata, and inline styles survive.
 */
import type { ThemeSnapshot } from 'coding-client-ui-theme/client'

/** Body attribute selecting the dark base palette in the token stylesheets. */
export const DARK_ATTRIBUTE = 'data-ds-dark-theme'

/** 引导脚本铺首帧底色时留下的标记。 */
const BOOT_BACKGROUND_ATTRIBUTE = 'data-dsh-boot-bg'

/** 主题底纹变量：值是该方案的 CSS `background-image`。 */
export const BACKDROP_VARIABLE = '--dsh-theme-backdrop'

/** 主题底纹的平铺尺寸变量。 */
export const BACKDROP_SIZE_VARIABLE = '--dsh-theme-backdrop-size'

/** 有底纹时的画布底色变量：画布令牌已置为透明，颜色由 body 自己画。 */
export const CANVAS_VARIABLE = '--dsh-theme-canvas'

/** Applies theme snapshots to the document; one instance per plugin fiber. */
export class ThemePresenter {
  /** Token names this presenter wrote in the last apply (its retraction set). */
  private appliedTokens: string[] = []
  /** The single metadata node this presenter inserts and removes. */
  private readonly themeColorMeta: HTMLMetaElement

  /** Create the presenter-owned metadata node before the first snapshot arrives. */
  constructor() {
    this.themeColorMeta = document.createElement('meta')
    this.themeColorMeta.name = 'theme-color'
  }

  /**
   * Project a snapshot onto the document: set root `color-scheme` and the body
   * palette attribute from `active.colorScheme` (never the id — `system` is
   * resolved upstream), then replace the previously applied token variables
   * with `active.tokens`. Browser theme-color metadata follows the computed
   * body background after those writes, so the rendered palette remains the
   * color authority.
   * @param snapshot - resolved theme snapshot from ctx.theme.
   */
  apply(snapshot: ThemeSnapshot): void {
    const scheme = snapshot.active.colorScheme
    document.documentElement.style.colorScheme = scheme
    const body = document.body
    // 引导脚本的首帧底色是不透明的；令牌接管后必须摘掉，否则主题底纹透不出来。
    if (body.hasAttribute(BOOT_BACKGROUND_ATTRIBUTE)) {
      body.style.removeProperty('background-color')
      body.removeAttribute(BOOT_BACKGROUND_ATTRIBUTE)
    }
    if (scheme === 'dark') body.setAttribute(DARK_ATTRIBUTE, '')
    else body.removeAttribute(DARK_ATTRIBUTE)
    for (const name of this.appliedTokens) body.style.removeProperty(name)
    this.appliedTokens = []
    for (const [name, value] of Object.entries(snapshot.active.tokens)) {
      body.style.setProperty(name, value)
      this.appliedTokens.push(name)
    }
    // 底纹挂在根元素上：body 的底线由令牌决定，纹理从透明处透出来。
    const root = document.documentElement
    // 画布底色始终有值：没有底纹时就是画布令牌自己，样式表可以无条件引用。
    root.style.setProperty(CANVAS_VARIABLE, snapshot.active.canvas ?? 'var(--dsw-alias-bg-base)')
    if (snapshot.active.backdrop === undefined) {
      root.style.removeProperty(BACKDROP_VARIABLE)
      root.style.removeProperty(BACKDROP_SIZE_VARIABLE)
    } else {
      root.style.setProperty(BACKDROP_VARIABLE, snapshot.active.backdrop)
      if (snapshot.active.backdropSize === undefined) root.style.removeProperty(BACKDROP_SIZE_VARIABLE)
      else root.style.setProperty(BACKDROP_SIZE_VARIABLE, snapshot.active.backdropSize)
    }
    this.themeColorMeta.content = getComputedStyle(body).backgroundColor
    if (!this.themeColorMeta.isConnected) document.head.append(this.themeColorMeta)
  }

  /** Retract root color-scheme, the palette attribute, token variables, and the owned metadata node. */
  dispose(): void {
    document.documentElement.style.removeProperty('color-scheme')
    const body = document.body
    body.removeAttribute(DARK_ATTRIBUTE)
    for (const name of this.appliedTokens) body.style.removeProperty(name)
    this.appliedTokens = []
    document.documentElement.style.removeProperty(BACKDROP_VARIABLE)
    document.documentElement.style.removeProperty(BACKDROP_SIZE_VARIABLE)
    document.documentElement.style.removeProperty(CANVAS_VARIABLE)
    this.themeColorMeta.remove()
  }
}
