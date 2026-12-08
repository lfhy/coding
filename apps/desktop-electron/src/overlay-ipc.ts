/** Host 主 frame 才能请求原生浮层；越权窗口、子 frame 与畸形内容一律拒绝。 */
import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import type { OverlayBounds, OverlayContent, OverlayManager, OverlayRequest } from './overlay-manager.ts'

const CHANNEL = 'coding:desktop-overlay'
const ID = /^[a-zA-Z0-9._~-]{1,128}$/u
const MAX_HTML = 262_144
const MAX_CSS = 131_072

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hostURL(value: string, origin: string): boolean {
  if (!value.startsWith(origin) || !['/', '?', '#'].includes(value.charAt(origin.length))) return false
  try {
    const url = new URL(value)
    return url.origin === origin && url.username === '' && url.password === ''
  } catch { return false }
}

function originOf(value: string): boolean {
  const match = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/u.exec(value)
  return match !== null && Number(match[1]) <= 65535
}

function boundsOf(value: unknown, window: BrowserWindow): OverlayBounds | null {
  if (!record(value) || Object.keys(value).sort().join() !== 'height,width,x,y') return null
  const { x, y, width, height } = value
  if (![x, y, width, height].every(item => typeof item === 'number' && Number.isSafeInteger(item))) return null
  const area = { x: x as number, y: y as number, width: width as number, height: height as number }
  if (area.x < 0 || area.y < 0 || area.width < 1 || area.height < 1) return null
  const content = window.getContentBounds()
  if (area.x + area.width > content.width || area.y + area.height > content.height) return null
  return area
}

function contentOf(value: unknown): OverlayContent | null {
  if (!record(value) || Object.keys(value).sort().join() !== 'css,html') return null
  const { html, css } = value
  if (typeof html !== 'string' || html.length === 0 || html.length > MAX_HTML) return null
  if (typeof css !== 'string' || css.length > MAX_CSS) return null
  if (/[\u0000]/u.test(html) || /[\u0000]/u.test(css)) return null
  return { html, css }
}

function requestOf(value: unknown, window: BrowserWindow): OverlayRequest | null {
  if (!record(value)) return null
  const keys = Object.keys(value)
  if (keys.some(key => !['id', 'bounds', 'content', 'focus', 'dismissOnBlur'].includes(key))
    || !['id', 'bounds', 'content'].every(key => key in value)) return null
  if (typeof value.id !== 'string' || !ID.test(value.id)) return null
  if (value.focus !== undefined && typeof value.focus !== 'boolean') return null
  if (value.dismissOnBlur !== undefined && typeof value.dismissOnBlur !== 'boolean') return null
  const bounds = boundsOf(value.bounds, window)
  const content = contentOf(value.content)
  return bounds === null || content === null ? null : {
    id: value.id, bounds, content,
    ...value.focus === undefined ? {} : { focus: value.focus },
    ...value.dismissOnBlur === undefined ? {} : { dismissOnBlur: value.dismissOnBlur },
  }
}

/**
 * 授权当前窗口的 Host 主 frame 驱动透明浮层。
 * @param options - 宿主窗口、Host origin 与窗口自己的浮层管理器。
 * @returns 幂等卸载函数。
 */
export function installDesktopOverlayIpc(options: {
  window: BrowserWindow
  origin: string
  overlays: OverlayManager
}): () => void {
  const { window, origin, overlays } = options
  if (!originOf(origin)) throw new Error('Invalid desktop overlay origin')
  let disposed = false

  const trusted = (event: IpcMainInvokeEvent): boolean => {
    const sender = event.sender
    if (sender !== window.webContents || window.isDestroyed()) return false
    const frame = event.senderFrame
    return frame === sender.mainFrame && hostURL(frame.url, origin)
  }

  const handler = async (event: IpcMainInvokeEvent, input: unknown): Promise<{ ok: boolean }> => {
    if (disposed || !trusted(event) || !record(input)) throw new Error('Desktop overlay is unauthorized')
    if (input.action === 'show') {
      if (Object.keys(input).sort().join() !== 'action,request') throw new Error('Invalid desktop overlay request')
      const request = requestOf(input.request, window)
      if (request === null) throw new Error('Invalid desktop overlay request')
      return { ok: await overlays.show(request) }
    }
    if (input.action === 'hide') {
      if (Object.keys(input).some(key => key !== 'action' && key !== 'id')) throw new Error('Invalid desktop overlay request')
      if (input.id !== undefined && (typeof input.id !== 'string' || !ID.test(input.id))) {
        throw new Error('Invalid desktop overlay request')
      }
      overlays.hide(input.id)
      return { ok: true }
    }
    throw new Error('Invalid desktop overlay request')
  }

  ipcMain.handle(CHANNEL, handler)
  return () => {
    if (disposed) return
    disposed = true
    ipcMain.removeHandler(CHANNEL)
  }
}
