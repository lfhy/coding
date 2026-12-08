/** 页面尺寸菜单的原生浮层内容；与桌面 OverlayManager 的内容协议解耦。 */
import type { DesktopOverlayContent } from 'coding-client-ui-primitives'

export const VIEWPORT_OVERLAY_ID = 'browser-viewport-menu'
/** 菜单卡片与阴影留白；桌面浮层视图按这个矩形定位。 */
export const VIEWPORT_MENU_CARD = { width: 164, height: 110, padding: 12 } as const

export interface ViewportMenuItem {
  readonly command: 'original' | 'mobile' | 'tablet' | 'custom'
  readonly label: string
  readonly disabled: boolean
  readonly selected: boolean
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/gu, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character] ?? character)
}

/** 读取主题自定义属性并展开其中的 var() 引用，让浮层页面不必加载主页面样式表。 */
function token(read: (name: string) => string, name: string, fallback: string, depth = 0): string {
  const value = read(name).trim()
  if (value === '' || depth > 8) return fallback
  return value.replace(/var\((--[a-z0-9-]+)\)/giu,
    (_match, nested: string) => token(read, nested, fallback, depth + 1))
}

/**
 * 生成页面尺寸菜单的 HTML/CSS。
 * @param items - 当前预览状态下要显示的菜单项。
 * @returns 交给桌面浮层桥的卡片内容。
 */
export function viewportMenuContent(items: readonly ViewportMenuItem[]): DesktopOverlayContent {
  const body = getComputedStyle(document.body)
  const read = (name: string): string => body.getPropertyValue(name)
  const background = token(read, '--dsw-specific-menu', 'Canvas')
  const label = token(read, '--dsw-alias-label-primary', 'CanvasText')
  const border = token(read, '--dsw-alias-border-inverted', 'GrayText')
  const hover = token(read, '--dsw-alias-interactive-bg-hover', 'color-mix(in srgb, CanvasText 6%, transparent)')
  const accent = token(read, '--dsw-alias-state-business-primary', 'Highlight')
  const shadow = token(read, '--dsw-shadow-lv3', '0 12px 32px rgba(0, 0, 0, .16)')
  const font = token(read, '--dsw-font-family', 'sans-serif')
  const dark = document.body.hasAttribute('data-ds-dark-theme')
  const rows = items.map(item => `<button type="button" class="ovp-item" role="menuitem"
    data-overlay-command="${item.command}"${item.disabled ? ' disabled' : ''}${item.selected ? ' data-overlay-focus' : ''}>
    <span>${escapeHtml(item.label)}</span>${item.selected ? '<span class="ovp-check" aria-hidden="true">✓</span>' : ''}
  </button>`).join('')
  const html = `<div class="ovp-screen" data-overlay-dismiss>
    <div class="ovp-card" role="menu">${rows}</div>
  </div>`
  const css = `
    :root { color-scheme: ${dark ? 'dark' : 'light'}; }
    html, body { font-family: ${font}; color: ${label}; }
    .ovp-screen { box-sizing: border-box; width: 100%; height: 100%; padding: ${VIEWPORT_MENU_CARD.padding}px; }
    .ovp-card { box-sizing: border-box; width: ${VIEWPORT_MENU_CARD.width}px;
      height: ${VIEWPORT_MENU_CARD.height}px; padding: 2px; overflow: hidden;
      border: 1px solid ${border}; border-radius: 7px; background: ${background};
      box-shadow: ${shadow}; }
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
