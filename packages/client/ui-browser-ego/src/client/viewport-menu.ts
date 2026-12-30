/** 页面尺寸菜单的原生浮层内容；与桌面 OverlayManager 的内容协议解耦。 */
import { desktopOverlayToken, type DesktopOverlayContent } from 'coding-client-ui-primitives'

export const VIEWPORT_OVERLAY_ID = 'browser-viewport-menu'
/** 菜单卡片与阴影留白；桌面浮层视图按这个矩形定位。 */
export const VIEWPORT_MENU_CARD = { width: 164, height: 136, padding: 12 } as const

/** 窄栏把可用的浏览器操作并入尺寸菜单，原生浮层只收到标识与文案。 */
export interface BrowserMenuAction {
  readonly command: 'external' | 'pointer' | 'downloads'
  readonly label: string
}

/**
 * 计算菜单卡片高度，原生浮层和内容区共用同一行高与分组标题。
 * @param count 附加操作数。
 * @returns 未含阴影的内容高度。
 */
export function viewportMenuHeight(count: number): number {
  return VIEWPORT_MENU_CARD.height + (count ? (count + 1) * 26 : 0)
}

export interface ViewportMenuItem {
  readonly command: 'original' | 'responsive' | 'mobile' | 'tablet' | 'custom'
  readonly label: string
  readonly disabled: boolean
  readonly selected: boolean
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/gu, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character] ?? character)
}

/**
 * 生成页面尺寸菜单的 HTML/CSS。
 * @param items - 当前预览状态下要显示的菜单项。
 * @param tools 窄栏的附加操作。
 * @param heading 存在附加操作时显示的尺寸分组标题。
 * @returns 交给桌面浮层桥的卡片内容。
 */
export function viewportMenuContent(
  items: readonly ViewportMenuItem[], tools: readonly BrowserMenuAction[] = [], heading = '',
): DesktopOverlayContent {
  const background = desktopOverlayToken('--dsw-specific-menu', 'Canvas')
  const label = desktopOverlayToken('--dsw-alias-label-primary', 'CanvasText')
  const border = desktopOverlayToken('--dsw-alias-border-inverted', 'GrayText')
  const hover = desktopOverlayToken('--dsw-alias-interactive-bg-hover', 'color-mix(in srgb, CanvasText 6%, transparent)')
  const accent = desktopOverlayToken('--dsw-alias-state-business-primary', 'Highlight')
  const shadow = desktopOverlayToken('--dsw-shadow-lv3', '0 12px 32px rgba(0, 0, 0, .16)')
  const font = desktopOverlayToken('--dsw-font-family', 'sans-serif')
  const dark = document.body.hasAttribute('data-ds-dark-theme')
  const rows = items.map(item => `<button type="button" class="ovp-item" role="menuitem"
    data-overlay-command="${item.command}"${item.disabled ? ' disabled' : ''}${item.selected ? ' data-overlay-focus' : ''}>
    <span>${escapeHtml(item.label)}</span>${item.selected ? '<span class="ovp-check" aria-hidden="true">✓</span>' : ''}
  </button>`).join('')
  const actions = tools.map(tool => `<button type="button" class="ovp-item" role="menuitem"
    data-overlay-command="${tool.command}"><span>${escapeHtml(tool.label)}</span></button>`).join('')
  const group = tools.length ? `<div class="ovp-label">${escapeHtml(heading)}</div>` : ''
  const html = `<div class="ovp-screen" data-overlay-dismiss>
    <div class="ovp-card" role="menu">${actions}${group}${rows}</div>
  </div>`
  const css = `
    :root { color-scheme: ${dark ? 'dark' : 'light'}; }
    html, body { font-family: ${font}; color: ${label}; }
    .ovp-screen { box-sizing: border-box; width: 100%; height: 100%; padding: ${VIEWPORT_MENU_CARD.padding}px; }
    .ovp-card { box-sizing: border-box; width: ${VIEWPORT_MENU_CARD.width}px;
      height: ${viewportMenuHeight(tools.length)}px; padding: 2px; overflow: hidden;
      border: 1px solid ${border}; border-radius: 7px; background: ${background};
      box-shadow: ${shadow}; }
    .ovp-label { box-sizing: border-box; padding: 4px 7px; height: 26px; border-top: 1px solid ${border};
      color: ${desktopOverlayToken('--dsw-alias-label-secondary', 'GrayText')}; font: 12px/18px ${font}; }
    .ovp-item { display: flex; align-items: center; justify-content: space-between; gap: 8px;
      box-sizing: border-box; width: 100%; height: 26px; padding: 3px 7px; border: 0;
      border-radius: 5px; background: transparent; color: ${label};
      font: 12px/18px ${font}; text-align: left; cursor: pointer; }
    .ovp-item:hover:not(:disabled), .ovp-item:focus-visible { background: ${hover}; outline: none; }
    .ovp-item:focus-visible { box-shadow: inset 0 0 0 1px ${accent}; }
    .ovp-item:disabled { opacity: .4; cursor: default; }
    .ovp-check { flex: none; color: ${accent}; font-size: 12px; line-height: 18px; }
  `
  return { html, css }
}
