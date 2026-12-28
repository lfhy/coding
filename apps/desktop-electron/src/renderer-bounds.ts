/** 将受信任主框架上报的 CSS 矩形换算到 Electron 内容区的设备无关像素。 */
import type { BrowserWindow, Rectangle } from 'electron'

/**
 * 先在来源坐标系校验，再对四条边向内取整。系统屏幕倍率由 Electron 处理，只计入页面缩放。
 * @param value 主框架经 IPC 发送的矩形。
 * @param window 页面或浮层所属窗口。
 * @param allowEmpty 仅撤回呈现时允许空矩形。
 * @returns 窗口内的原生视图边界，非法或越界时返回 undefined。
 */
export function rendererBounds(value: unknown, window: BrowserWindow, allowEmpty = false): Rectangle | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)
    || Object.keys(value).sort().join() !== 'height,width,x,y') return undefined
  const { x, y, width, height } = value as Record<string, unknown>
  const coordinate = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
  if (!coordinate(x) || !coordinate(y) || !coordinate(width) || !coordinate(height)) return undefined
  const zoom = window.webContents.getZoomFactor()
  const content = window.getContentBounds()
  if (!(zoom > 0) || !Number.isFinite(zoom)
    || x + width > Math.ceil(content.width / zoom) || y + height > Math.ceil(content.height / zoom)) return undefined
  const left = Math.ceil(x * zoom)
  const top = Math.ceil(y * zoom)
  const right = Math.min(content.width, Math.floor((x + width) * zoom))
  const bottom = Math.min(content.height, Math.floor((y + height) * zoom))
  if (right < left || bottom < top || (!allowEmpty && (right === left || bottom === top))) return undefined
  return { x: left, y: top, width: right - left, height: bottom - top }
}
