// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import type { ITheme, Terminal } from '@xterm/xterm'
import { observeTerminalAppearance, TERMINAL_APPEARANCE } from '../src/terminal-appearance.ts'

/** 只替代 xterm 的事件来源，调色板和光标计算运行官方代码。 */
function screen() {
  const node = document.createElement('div')
  document.body.append(node)
  node.style.cssText = 'color: rgb(20, 21, 22); background: rgb(249, 250, 251)'
  const events = new Map<number, (data: string) => boolean>()
  const renders = new Set<() => void>()
  const options: { theme?: ITheme } = {}
  const terminal = {
    options,
    parser: {
      registerOscHandler(code: number, callback: (data: string) => boolean) {
        events.set(code, callback)
        return { dispose: () => { events.delete(code) } }
      },
    },
    onRender(callback: () => void) {
      renders.add(callback)
      return { dispose: () => { renders.delete(callback) } }
    },
  } as unknown as Terminal
  const dispose = observeTerminalAppearance(terminal, node)
  return { node, options, dispose, events, renders }
}

afterEach(() => {
  document.body.replaceChildren()
  document.body.removeAttribute('data-ds-dark-theme')
})

describe('终端的主题、调色板与光标', () => {
  it('保留程序指定的颜色，重置后使用新主题，卸载后不再监听', async () => {
    const { node, events, renders, options, dispose } = screen()
    expect(TERMINAL_APPEARANCE).toMatchObject({ fontSize: 13, cursorBlink: true, minimumContrastRatio: 4.5 })
    expect(options.theme).toMatchObject({ foreground: 'rgb(20, 21, 22)', background: 'rgb(249, 250, 251)' })
    expect(events.get(4)?.('1;#112233;18;rgb:ff/00/ff')).toBe(false)
    expect(events.get(12)?.('#00ff22')).toBe(false)
    node.style.cssText = 'color: rgb(255, 255, 255); background: rgb(30, 31, 32)'
    document.body.setAttribute('data-ds-dark-theme', '')
    await Promise.resolve()
    expect(options.theme).toMatchObject({ red: '#112233', cursor: '#00ff22', background: 'rgb(30, 31, 32)' })
    expect(options.theme?.extendedAnsi?.[2]).toBe('#ff00ff')
    expect(events.get(104)?.('1')).toBe(false)
    expect(options.theme?.red).toBeUndefined()
    expect(options.theme?.extendedAnsi?.[2]).toBe('#ff00ff')
    expect(events.get(112)?.('')).toBe(false)
    expect(options.theme?.cursor).toBe('rgb(255, 255, 255)')
    const last = options.theme
    dispose()
    expect(events.size).toBe(0)
    expect(renders.size).toBe(0)
    node.style.color = 'rgb(70, 71, 72)'
    document.body.removeAttribute('data-ds-dark-theme')
    await Promise.resolve()
    expect(options.theme).toBe(last)
  })

  it('反色单元格优先保证光标可见，移到浅色格子后恢复原色，不改其它终端', () => {
    const { node, renders, dispose } = screen()
    const other = screen()
    const cursor = document.createElement('span')
    cursor.className = 'xterm-cursor'
    cursor.style.cssText = 'color: white; background: rgb(20, 21, 22)'
    node.append(cursor)
    for (const draw of renders) draw()
    expect(node.style.getPropertyValue('--terminal-cursor')).toBe('#ffffff')
    expect(node.style.getPropertyValue('--terminal-cursor-accent')).toBe('#000000')
    expect(cursor.classList.contains('xterm-cursor')).toBe(true)
    cursor.style.cssText = 'color: black; background: rgb(255, 255, 255)'
    for (const draw of renders) draw()
    expect(node.style.getPropertyValue('--terminal-cursor')).toBe('rgb(20, 21, 22)')
    expect(other.node.style.getPropertyValue('--terminal-cursor')).toBe('')
    dispose()
    other.dispose()
  })
})
