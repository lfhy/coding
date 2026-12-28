/** 底栏、右侧工作台与独立终端页共享的 xterm 外观，连接和输入仍由各页面持有。 */
import type { ITerminalOptions, Terminal } from '@xterm/xterm'
import { TerminalTheme } from '@deepseek-ai/dsh-client-ui-sidebar-terminal/src/client/terminal-theme.ts'
import { observeTerminalCursor } from '@deepseek-ai/dsh-client-ui-sidebar-terminal/src/client/terminal-cursor.ts'

/** 与 dsh 终端一致的默认字号、光标和最小对比度，不覆盖各终端的滚屏行数。 */
export const TERMINAL_APPEARANCE = {
  cursorBlink: true,
  cursorStyle: 'block',
  cursorInactiveStyle: 'outline',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  fontSize: 13,
  minimumContrastRatio: 4.5,
} as const satisfies ITerminalOptions

/**
 * 在已打开的 xterm 上跟随应用主题并保留终端程序设置的调色板。光标只修改当前容器内的样式变量。
 * @param terminal 已完成 open 的终端。
 * @param node 承载当前终端的画面容器。
 * @returns 在释放终端前调用的清理函数。
 */
export function observeTerminalAppearance(terminal: Terminal, node: HTMLElement): () => void {
  const palette = new TerminalTheme(terminal)
  const update = () => {
    const style = getComputedStyle(node)
    palette.update(style.backgroundColor, style.color)
  }
  update()
  const cursor = observeTerminalCursor(terminal, node, () => palette.cursor)
  const observer = new MutationObserver(update)
  observer.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme', 'style'] })
  return () => {
    observer.disconnect()
    cursor.dispose()
    palette.dispose()
  }
}
