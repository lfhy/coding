// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { VIEWPORT_MENU_CARD, viewportMenuContent, viewportMenuHeight } from '../src/client/viewport-menu.ts'

afterEach(() => { document.body.innerHTML = '' })

describe('页面尺寸原生菜单内容', () => {
  it('窄面板菜单为附加操作和分组标题预留空间，并转义本地化文本', () => {
    const { html, css } = viewportMenuContent([], [
      { command: 'pointer', label: '<pointer>' }, { command: 'downloads', label: '下载' },
    ], '页面 & 尺寸')
    expect(viewportMenuHeight(2)).toBe(VIEWPORT_MENU_CARD.height + 3 * 26)
    expect(css).toContain(`height: ${viewportMenuHeight(2)}px`)
    document.body.innerHTML = html
    expect(document.querySelector('pointer')).toBeNull()
    expect(document.querySelector('[data-overlay-command="pointer"]')?.textContent).toBe('<pointer>')
    expect(document.querySelector('.ovp-label')?.textContent).toBe('页面 & 尺寸')
  })

  it('把五个动作写成可回传命令，并保留选中与禁用状态', () => {
    const { html, css } = viewportMenuContent([
      { command: 'original', label: '恢复原始尺寸', disabled: true, selected: false },
      { command: 'responsive', label: '响应式', disabled: false, selected: false },
      { command: 'mobile', label: '手机 390 × 844', disabled: false, selected: true },
      { command: 'tablet', label: '平板 768 × 1024', disabled: false, selected: false },
      { command: 'custom', label: '自定义尺寸…', disabled: false, selected: false },
    ])
    expect([...html.matchAll(/data-overlay-command="([a-z]+)"/gu)].map(match => match[1]))
      .toEqual(['original', 'responsive', 'mobile', 'tablet', 'custom'])
    expect(html).toContain('disabled')
    expect(html).toContain('data-overlay-focus')
    expect(html).toContain('data-overlay-dismiss')
    expect(html).toContain('手机 390 × 844')
    expect(css).toContain(`width: ${VIEWPORT_MENU_CARD.width}px`)
    expect(css).toContain(`height: ${VIEWPORT_MENU_CARD.height}px`)
  })
})
