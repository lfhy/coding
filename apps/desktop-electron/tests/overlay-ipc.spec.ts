import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { installDesktopOverlayIpc } from '../src/overlay-ipc.ts'
import type { OverlayManager } from '../src/overlay-manager.ts'

const electron = vi.hoisted(() => ({ ipcMain: { handle: vi.fn(), removeHandler: vi.fn() } }))
vi.mock('electron', () => electron)
const origin = 'http://127.0.0.1:45671'
const content = { html: '<div>menu</div>', css: '.menu{color:red}' }
const request = { id: 'menu', bounds: { x: 10, y: 20, width: 180, height: 120 }, content }

function fixture() {
  const frame = { url: `${origin}/` }
  const contents = Object.assign(new EventEmitter(), {
    mainFrame: frame, isDestroyed: () => false, getZoomFactor: vi.fn(() => 1),
  })
  const window = Object.assign(new EventEmitter(), {
    webContents: contents, isDestroyed: () => false,
    getContentBounds: () => ({ x: 0, y: 0, width: 1000, height: 800 }),
  }) as unknown as BrowserWindow
  const show = vi.fn(async () => true)
  const hide = vi.fn()
  const overlays = { show, hide } as unknown as OverlayManager
  const dispose = installDesktopOverlayIpc({ window, origin, overlays })
  const handler = (electron.ipcMain.handle.mock.lastCall?.[1]
    ?? (() => {})) as (event: IpcMainInvokeEvent, value: unknown) => Promise<unknown>
  const event = { sender: contents, senderFrame: frame } as unknown as IpcMainInvokeEvent
  return { window, frame, contents, show, hide, dispose, handler, event }
}

describe('桌面原生浮层 IPC', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('原生菜单使用与缩放后工具栏一致的坐标', async () => {
    const { contents, handler, event, show, dispose } = fixture()
    contents.getZoomFactor.mockReturnValue(0.8)
    await handler(event, { action: 'show', request })
    expect(show).toHaveBeenCalledWith({ ...request, bounds: { x: 8, y: 16, width: 144, height: 96 } })
    dispose()
  })

  it('只让窗口主 frame 呈现和关闭浮层，载荷按完整形状校验', async () => {
    const { handler, event, show, hide, dispose } = fixture()
    await expect(handler(event, { action: 'show', request })).resolves.toEqual({ ok: true })
    expect(show).toHaveBeenCalledWith(request)
    await expect(handler(event, { action: 'hide', id: 'menu' })).resolves.toEqual({ ok: true })
    expect(hide).toHaveBeenCalledWith('menu')
    await expect(handler(event, { action: 'hide' })).resolves.toEqual({ ok: true })
    expect(hide).toHaveBeenLastCalledWith(undefined)
    for (const value of [
      { action: 'show', request: { ...request, extra: 1 } },
      { action: 'show', request: { ...request, id: '../menu' } },
      { action: 'show', request: { ...request, bounds: { ...request.bounds, x: 950 } } },
      { action: 'show', request: { ...request, content: { html: '', css: '' } } },
      { action: 'show', request: { ...request, focus: 'false' } },
      { action: 'show', request: { ...request, dismissOnBlur: 1 } },
      { action: 'hide', id: 'bad id' },
      { action: 'show', request, extra: 1 },
    ]) await expect(handler(event, value)).rejects.toThrow('Invalid desktop overlay request')
    dispose()
    expect(electron.ipcMain.removeHandler).toHaveBeenCalledWith('coding:desktop-overlay')
  })

  it('拒绝越权窗口、子 frame 与非 Host 页面', async () => {
    const { handler, event, show, window, frame, dispose } = fixture()
    await expect(handler({ ...event, sender: {} } as IpcMainInvokeEvent,
      { action: 'show', request })).rejects.toThrow('unauthorized')
    await expect(handler({ ...event, senderFrame: {} } as IpcMainInvokeEvent,
      { action: 'show', request })).rejects.toThrow('unauthorized')
    frame.url = `${origin}.evil.test/`
    await expect(handler(event, { action: 'show', request })).rejects.toThrow('unauthorized')
    frame.url = `${origin}/`
    ;(window as unknown as { isDestroyed: () => boolean }).isDestroyed = () => true
    await expect(handler(event, { action: 'show', request })).rejects.toThrow('unauthorized')
    expect(show).not.toHaveBeenCalled()
    dispose()
  })

  it('只接受回环 Host origin', () => {
    const window = { webContents: new EventEmitter(), isDestroyed: () => false } as unknown as BrowserWindow
    const overlays = { show: vi.fn(), hide: vi.fn() } as unknown as OverlayManager
    expect(() => installDesktopOverlayIpc({ window, origin: 'https://127.0.0.1:45671', overlays }))
      .toThrow('Invalid desktop overlay origin')
  })
})
