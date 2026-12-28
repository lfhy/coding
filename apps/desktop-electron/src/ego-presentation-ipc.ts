/** 工作台只能调整由页面宿主创建的页面位置；任何越权请求在这里拒绝。 */
import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { rendererBounds } from './renderer-bounds.ts'
import type { EgoPageHostHandle, EgoPresentation } from './ego-page-host.ts'

const CHANNEL = 'coding:ego-present'
/** 只接受页面宿主识别的目标标识。 */
const ID = /^[a-zA-Z0-9._~-]{1,128}$/u

let activeInstallation: (() => void) | undefined
let epoch = 0

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 除可选的第二栏标志外，请求只接受目标、显隐与边界；拒绝任意槽位号。 */
function presentation(value: unknown, window: BrowserWindow): EgoPresentation | undefined {
  if (!record(value)) return undefined
  const keys = Object.keys(value).sort().join()
  if (keys !== 'bounds,targetId,visible' && (keys !== 'bounds,secondary,targetId,visible' || value.secondary !== true)) return undefined
  const { targetId, visible, bounds } = value
  if (typeof targetId !== 'string' || !ID.test(targetId) || typeof visible !== 'boolean') return undefined
  const area = rendererBounds(bounds, window, !visible)
  if (area === undefined) return undefined
  return { targetId, visible, bounds: area, ...value.secondary === true ? { secondary: true } : {} }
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

/**
 * 授权当前窗口的 Host 主 frame 上报页面矩形。
 *
 * 呈现只影响原生视图的位置，不传递页面内容，因此这里不接触 IPC 载荷以外的东西；
 * 但越权窗口、子 frame 与跨站页面仍然一律拒绝，避免宿主的页面被别的页面搬动。
 * @returns 幂等卸载函数；窗口销毁或 Host 主 frame 换页时自动撤销。
 */
export function installEgoPresentationIpc(options: {
  window: BrowserWindow
  origin: string
  pages: EgoPageHostHandle
  /** 页面视图重新挂到窗口后，把透明的浮层视图再次置顶。 */
  raiseOverlay?: () => void
}): () => void {
  const { window, origin, pages, raiseOverlay } = options
  if (!originOf(origin)) throw new Error('Invalid Agent browser presentation origin')
  activeInstallation?.()
  const contents = window.webContents
  const installationEpoch = ++epoch
  let disposed = false
  const present = new Map<boolean, string>()

  const withdraw = (secondary: boolean): void => {
    const targetId = present.get(secondary)
    if (targetId === undefined) return
    present.delete(secondary)
    try { pages.present({ targetId, bounds: { x: 0, y: 0, width: 0, height: 0 }, visible: false }) }
    catch { /* 页面可能已经被关闭。 */ }
  }
  const conceal = (): void => { withdraw(false); withdraw(true) }

  const frameURL = (event: IpcMainInvokeEvent): string | null => {
    const sender = event.sender
    if (sender !== contents || window.isDestroyed()) return null
    const frame = event.senderFrame
    if (frame !== sender.mainFrame) return null
    const url = frame.url
    return hostURL(url, origin) ? url : null
  }

  const handler = (event: IpcMainInvokeEvent, input: unknown): void => {
    if (disposed || installationEpoch !== epoch) throw new Error('Agent browser presentation is unauthorized')
    if (frameURL(event) === null) throw new Error('Agent browser presentation is unauthorized')
    const value = presentation(input, window)
    if (value === undefined) throw new Error('Invalid Agent browser presentation')
    const secondary = value.secondary === true
    if (!value.visible) {
      // 后台标签的挂载或清理只能撤回它自己的页面；不能把前台标签停回后台视口。
      if (present.get(secondary) === value.targetId) withdraw(secondary)
      return
    }
    pages.present(value)
    if (present.get(!secondary) === value.targetId) present.delete(!secondary)
    present.set(secondary, value.targetId)
    raiseOverlay?.()
  }

  ipcMain.handle(CHANNEL, handler)

  const onNavigation = (_event: unknown, ...rest: unknown[]): void => {
    const details = rest[0] as { isMainFrame?: boolean; isSameDocument?: boolean } | undefined
    if (details?.isMainFrame === false || details?.isSameDocument === true) return
    // 换页或 reload 后旧位置不再可信：先撤下页面，等新主 frame 重新上报。
    // 每次调用都会独立复核来源，因此不需要连带撤销整次安装。
    conceal()
  }
  const onDestroyed = (): void => { dispose() }

  contents.on('did-start-navigation', onNavigation)
  window.once('closed', onDestroyed)

  function dispose(): void {
    if (disposed) return
    disposed = true
    conceal()
    ipcMain.removeHandler(CHANNEL)
    contents.removeListener('did-start-navigation', onNavigation)
    if (!window.isDestroyed()) window.removeListener('closed', onDestroyed)
    if (activeInstallation === dispose) activeInstallation = undefined
  }

  activeInstallation = dispose
  return dispose
}
