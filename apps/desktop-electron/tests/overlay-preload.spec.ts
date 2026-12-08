// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, value: unknown) => void>(),
  send: vi.fn(),
  on: vi.fn((channel: string, handler: (event: unknown, value: unknown) => void) => {
    electron.handlers.set(channel, handler)
  }),
}))
vi.mock('electron', () => ({ ipcRenderer: { send: electron.send, on: electron.on } }))

async function load(): Promise<void> {
  vi.resetModules()
  await import('../src/overlay-preload.ts')
}

describe('透明浮层页面桥', () => {
  beforeEach(() => {
    electron.handlers.clear()
    vi.clearAllMocks()
  })
  afterEach(() => { vi.unstubAllGlobals() })

  it('渲染卡片并把菜单命令、Escape 与失焦回传主进程', async () => {
    await load()
    // 预加载先于页面标记执行：渲染事件到达时才创建内容。
    document.body.innerHTML = '<div id="root"></div>'
    electron.handlers.get('coding:desktop-overlay-render')?.({}, {
      html: '<div data-overlay-dismiss><button data-overlay-command="mobile" data-overlay-focus>手机</button></div>',
      css: '.x { color: red }',
    })
    const button = document.querySelector<HTMLButtonElement>('button[data-overlay-command="mobile"]')
    expect(button).not.toBeNull()
    expect(document.activeElement).toBe(button)
    button?.click()
    expect(electron.send).toHaveBeenCalledWith('coding:desktop-overlay-command',
      { type: 'command', command: 'mobile' })
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(electron.send).toHaveBeenLastCalledWith('coding:desktop-overlay-command', { type: 'dismiss' })
    window.dispatchEvent(new Event('blur'))
    expect(electron.send).toHaveBeenLastCalledWith('coding:desktop-overlay-command', { type: 'dismiss' })
    // 畸形渲染载荷不修改现有内容。
    electron.handlers.get('coding:desktop-overlay-render')?.({}, { html: 1, css: '' })
    expect(document.querySelector('button[data-overlay-command="mobile"]')).not.toBeNull()
  })
})
