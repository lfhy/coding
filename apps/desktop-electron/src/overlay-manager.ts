/**
 * 桌面窗口的通用原生浮层管理器。
 *
 * 原生网页视图始终压在网页内容之上，DOM 菜单和弹窗无法靠 z-index 越过它。管理器
 * 在同一个窗口里维护一块透明 WebContentsView，把调用方生成的浮层 HTML/CSS 放到
 * 页面之上，并把点击命令与关闭原因回传给窗口 renderer。浮层只覆盖自己的矩形，
 * 范围外仍由底层页面接收输入。
 */
import { fileURLToPath } from 'node:url'
import { ipcMain, WebContentsView, type BrowserWindow, type WebContents } from 'electron'

const PRELOAD = fileURLToPath(new URL('./overlay-preload.cjs', import.meta.url))
const RENDER_CHANNEL = 'coding:desktop-overlay-render'
const COMMAND_CHANNEL = 'coding:desktop-overlay-command'
const ID = /^[a-zA-Z0-9._~-]{1,128}$/u
const COMMAND = /^[a-zA-Z0-9._~:-]{1,128}$/u

const DOCUMENT = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<style>html,body,#root{margin:0;width:100%;height:100%;overflow:hidden;background:transparent;}</style>
<div id="root"></div>`

export interface OverlayBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface OverlayContent {
  html: string
  css: string
}

export interface OverlayRequest {
  id: string
  bounds: OverlayBounds
  content: OverlayContent
  focus?: boolean
  dismissOnBlur?: boolean
}

export type OverlayEvent =
  | { id: string; type: 'command'; command: string }
  | { id: string; type: 'dismiss' }

interface OverlayManagerOptions {
  window: BrowserWindow
  /** 用户对浮层的操作；由主进程转交窗口 renderer。 */
  onEvent: (event: OverlayEvent) => void
}

export interface OverlayManager {
  readonly webContents: WebContents | undefined
  show(request: OverlayRequest): Promise<boolean>
  hide(id?: string): void
  /** 重新置顶，供页面原生视图在浮层期间改变布局时调用。 */
  raise(): void
  dispose(): void
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function command(value: unknown): { type: 'command'; command: string } | { type: 'dismiss' } | null {
  if (!record(value)) return null
  if (value.type === 'dismiss') return { type: 'dismiss' }
  if (value.type !== 'command' || typeof value.command !== 'string' || !COMMAND.test(value.command)) return null
  return { type: 'command', command: value.command }
}

/**
 * 创建一个惰性初始化的透明浮层视图。
 * @param options - 宿主窗口与向 renderer 转发命令的回调。
 * @returns 浮层生命周期操作；未显示前不创建 WebContents。
 */
export function createOverlayManager(options: OverlayManagerOptions): OverlayManager {
  const { window, onEvent } = options
  let view: WebContentsView | undefined
  let ready: Promise<WebContentsView> | undefined
  let current: string | undefined
  let currentFocus = false
  let currentDismissOnBlur = true
  let visible = false
  let disposed = false

  const conceal = (restoreFocus = true): void => {
    if (view === undefined || view.webContents.isDestroyed()) return
    view.setVisible(false)
    visible = false
    current = undefined
    if (restoreFocus && currentFocus && !window.isDestroyed()) window.webContents.focus()
    currentFocus = false
    currentDismissOnBlur = true
  }

  const onBlur = (): void => {
    if (!visible || current === undefined || !currentDismissOnBlur) return
    const id = current
    conceal(false)
    onEvent({ id, type: 'dismiss' })
  }
  const onResize = (): void => { conceal() }

  const create = async (): Promise<WebContentsView> => {
    if (disposed || window.isDestroyed()) throw new Error('overlay window is unavailable')
    const next = new WebContentsView({ webPreferences: {
      partition: 'persist:coding-desktop-overlay',
      preload: PRELOAD,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false,
      devTools: false,
      backgroundThrottling: false,
    } })
    const wc = next.webContents
    try {
      next.setBackgroundColor('#00000000')
      next.setVisible(false)
      wc.setWindowOpenHandler(() => ({ action: 'deny' }))
      wc.session.setPermissionRequestHandler((_contents, _permission, callback) => { callback(false) })
      wc.session.setPermissionCheckHandler(() => false)
      wc.session.on('will-download', (event) => { event.preventDefault() })
      wc.on('will-navigate', (event) => { event.preventDefault() })
      wc.on('blur', onBlur)
      wc.on('render-process-gone', () => { dispose() })
      wc.on('destroyed', () => { if (!disposed) dispose() })
      await wc.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(DOCUMENT)}`)
      view = next
      return next
    } catch (error) {
      try { wc.close() } catch { /* 构造失败时视图可能已经不可用。 */ }
      throw error
    }
  }

  const ensure = (): Promise<WebContentsView> => {
    if (view !== undefined && !view.webContents.isDestroyed()) return Promise.resolve(view)
    ready ??= create().finally(() => { ready = undefined })
    return ready
  }

  const attach = (target: WebContentsView): void => {
    if (window.isDestroyed()) return
    if (window.contentView.children.includes(target)) window.contentView.removeChildView(target)
    window.contentView.addChildView(target)
  }

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    current = undefined
    visible = false
    ipcMain.removeListener(COMMAND_CHANNEL, onCommand)
    window.removeListener('resize', onResize)
    window.removeListener('hide', onResize)
    window.removeListener('closed', dispose)
    const target = view
    view = undefined
    if (target !== undefined) {
      if (!window.isDestroyed() && window.contentView.children.includes(target)) {
        window.contentView.removeChildView(target)
      }
      if (!target.webContents.isDestroyed()) target.webContents.close()
    }
  }

  function onCommand(event: Electron.IpcMainEvent, value: unknown): void {
    const target = view
    if (target === undefined || event.sender !== target.webContents || current === undefined) return
    const parsed = command(value)
    if (parsed === null) return
    if (parsed.type === 'command') {
      onEvent({ id: current, type: 'command', command: parsed.command })
      return
    }
    const id = current
    conceal()
    onEvent({ id, type: 'dismiss' })
  }

  ipcMain.on(COMMAND_CHANNEL, onCommand)
  window.on('resize', onResize)
  window.on('hide', onResize)
  window.on('closed', dispose)

  return {
    get webContents() { return view?.webContents },
    async show(request) {
      if (disposed || window.isDestroyed() || !ID.test(request.id)) return false
      try {
        const target = await ensure()
        if (window.isDestroyed() || target.webContents.isDestroyed()) return false
        const content = window.getContentBounds()
        const { x, y, width, height } = request.bounds
        if (![x, y, width, height].every(Number.isSafeInteger)
          || x < 0 || y < 0 || width < 1 || height < 1
          || x + width > content.width || y + height > content.height) return false
        const previous = current
        current = request.id
        currentFocus = request.focus !== false
        currentDismissOnBlur = request.dismissOnBlur !== false
        // 浮层内部仍用 CSS 像素排版，必须与提交锚点的主框架使用同一缩放。
        target.webContents.setZoomFactor(window.webContents.getZoomFactor())
        target.setBounds({ x, y, width, height })
        attach(target)
        target.webContents.send(RENDER_CHANNEL, request.content)
        target.setVisible(true)
        visible = true
        if (currentFocus) target.webContents.focus()
        if (previous !== undefined && previous !== request.id) onEvent({ id: previous, type: 'dismiss' })
        return true
      } catch {
        return false
      }
    },
    hide(id) {
      if (id !== undefined && id !== current) return
      // 主动隐藏时把焦点还给窗口页面，避免下一次键入仍落在不可见浮层。
      conceal()
    },
    raise() {
      if (!visible || view === undefined || view.webContents.isDestroyed()) return
      attach(view)
    },
    dispose,
  }
}

export { COMMAND_CHANNEL as OVERLAY_COMMAND_CHANNEL, RENDER_CHANNEL as OVERLAY_RENDER_CHANNEL }
