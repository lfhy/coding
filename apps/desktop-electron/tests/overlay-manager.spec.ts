import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { createOverlayManager } from '../src/overlay-manager.ts'

const native = vi.hoisted(() => ({
  command: undefined as ((event: unknown, value: unknown) => void) | undefined,
  ipcOn: vi.fn((_channel: string, listener: (event: unknown, value: unknown) => void) => {
    native.command = listener
  }),
  ipcRemove: vi.fn(),
}))

const views = vi.hoisted(() => [] as unknown[])

vi.mock('electron', () => ({
  ipcMain: { on: native.ipcOn, removeListener: native.ipcRemove },
  WebContentsView: class {
    readonly webContents = Object.assign(new EventEmitter(), {
      send: vi.fn(),
      setZoomFactor: vi.fn(),
      focus: vi.fn(),
      isDestroyed: vi.fn(() => false),
      setWindowOpenHandler: vi.fn(),
      session: {
        setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(), on: vi.fn(),
      },
      loadURL: vi.fn(async () => undefined),
      close: vi.fn(),
    })
    readonly setBounds = vi.fn()
    readonly setVisible = vi.fn()
    readonly setBackgroundColor = vi.fn()
    constructor() { views.push(this) }
  },
}))

function fixture() {
  const children: unknown[] = []
  const contents = Object.assign(new EventEmitter(), { focus: vi.fn(), getZoomFactor: vi.fn(() => 1) })
  const window = Object.assign(new EventEmitter(), {
    webContents: contents,
    isDestroyed: () => false,
    getContentBounds: () => ({ x: 0, y: 0, width: 1000, height: 800 }),
    contentView: {
      children,
      addChildView: (view: unknown) => { children.push(view) },
      removeChildView: (view: unknown) => { children.splice(children.indexOf(view), 1) },
    },
  }) as unknown as BrowserWindow
  const events: unknown[] = []
  const manager = createOverlayManager({ window, onEvent: (event) => { events.push(event) } })
  return { window, contents, children, events, manager }
}

describe('桌面通用浮层管理器', () => {
  beforeEach(() => {
    views.length = 0
    native.command = undefined
    vi.clearAllMocks()
  })

  it('惰性创建透明视图，按矩形呈现并把浮层命令回传给窗口', async () => {
    const { children, events, manager } = fixture()
    const content = { html: '<button data-overlay-command="mobile">手机</button>', css: '' }
    const request = { id: 'menu', bounds: { x: 40, y: 50, width: 188, height: 134 }, content }
    await expect(manager.show(request)).resolves.toBe(true)
    expect(views).toHaveLength(1)
    const view = views[0] as {
      setBackgroundColor: ReturnType<typeof vi.fn>
      setBounds: ReturnType<typeof vi.fn>
      setVisible: ReturnType<typeof vi.fn>
      webContents: {
        send: ReturnType<typeof vi.fn>
        setZoomFactor: ReturnType<typeof vi.fn>
        focus: ReturnType<typeof vi.fn>
        close: ReturnType<typeof vi.fn>
      }
    }
    expect(view.setBackgroundColor).toHaveBeenCalledWith('#00000000')
    expect(view.setBounds).toHaveBeenCalledWith(request.bounds)
    expect(view.webContents.setZoomFactor).toHaveBeenCalledWith(1)
    expect(view.setVisible).toHaveBeenCalledWith(true)
    expect(view.webContents.send).toHaveBeenCalledWith('coding:desktop-overlay-render', content)
    expect(view.webContents.focus).toHaveBeenCalledOnce()
    expect(children).toEqual([view])
    native.command?.({ sender: view.webContents }, { type: 'command', command: 'mobile' })
    expect(events).toEqual([{ id: 'menu', type: 'command', command: 'mobile' }])
    manager.hide('menu')
    expect(view.setVisible).toHaveBeenLastCalledWith(false)
    expect(children).toEqual([view])
    manager.dispose()
    expect(view.webContents.close).toHaveBeenCalledOnce()
    expect(native.ipcRemove).toHaveBeenCalledWith('coding:desktop-overlay-command', expect.any(Function))
  })

  it('拒绝窗口外矩形与越权命令来源，失焦时隐藏并报告关闭', async () => {
    const { manager, children } = fixture()
    await expect(manager.show({ id: 'menu', bounds: { x: 900, y: 50, width: 188, height: 134 },
      content: { html: 'x', css: '' } })).resolves.toBe(false)
    expect(children).toHaveLength(0)
    await expect(manager.show({ id: 'menu', bounds: { x: 10, y: 10, width: 100, height: 100 },
      content: { html: 'x', css: '' } })).resolves.toBe(true)
    const view = views[0] as { webContents: EventEmitter & Record<string, unknown> }
    native.command?.({ sender: {} }, { type: 'dismiss' })
    ;(view.webContents as unknown as EventEmitter).emit('blur')
    expect(children).toHaveLength(1)
    manager.dispose()
  })

  it('通知类浮层不抢焦点，也不因页面失焦提前消失', async () => {
    const { manager, events } = fixture()
    await expect(manager.show({ id: 'toast', bounds: { x: 10, y: 10, width: 300, height: 72 },
      content: { html: '通知', css: '' }, focus: false, dismissOnBlur: false })).resolves.toBe(true)
    const view = views[0] as {
      setVisible: ReturnType<typeof vi.fn>
      webContents: EventEmitter & { focus: ReturnType<typeof vi.fn> }
    }
    expect(view.webContents.focus).not.toHaveBeenCalled()
    view.webContents.emit('blur')
    expect(view.setVisible).not.toHaveBeenLastCalledWith(false)
    expect(events).toEqual([])
    manager.dispose()
  })
})
