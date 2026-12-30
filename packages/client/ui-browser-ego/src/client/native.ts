/**
 * 桌面端的原生呈现入口。
 *
 * 桌面壳把页面放进应用窗口自己的原生视图，工作台只需要说明「页面该占哪块矩形」；
 * Web 与 CLI 没有这个入口，仍按帧流渲染。入口由 preload 提供，页面只拿到一个
 * 异步方法，不接触进程、会话或页面内容。
 */

/** 上报给桌面壳的矩形，坐标相对窗口内容区（CSS 像素）。 */
export interface EgoSurfaceBounds {
  x: number
  y: number
  width: number
  height: number
}

/** 原生呈现请求；`visible: false` 表示撤回该页面。 */
export interface EgoSurfaceRequest {
  targetId: string
  visible: boolean
  /** 仅第二个停靠分栏带此标记，旧请求默认属于第一栏。 */
  secondary?: true
  bounds: EgoSurfaceBounds
  /** 仅手动预览可传入完整画面大小及其可见左上角相对画面的偏移。 */
  crop?: EgoSurfaceBounds
}

export interface EgoNativeSurface {
  present(request: EgoSurfaceRequest): Promise<unknown>
}

const EMPTY: EgoSurfaceBounds = { x: 0, y: 0, width: 0, height: 0 }

/**
 * 读取桌面端原生呈现入口。
 * @returns 桌面壳提供了该能力时为入口对象，否则为 null（走帧流）。
 */
export function nativeEgoSurface(): EgoNativeSurface | null {
  const desktop = (globalThis as { codingDesktop?: { egoBrowser?: unknown } }).codingDesktop
  const candidate = desktop?.egoBrowser
  if (typeof candidate !== 'object' || candidate === null) return null
  const present = (candidate as { present?: unknown }).present
  if (typeof present !== 'function') return null
  return { present: input => (present as EgoNativeSurface['present']).call(candidate, input) }
}

/**
 * 撤回某个页面的呈现。
 * @param surface 原生呈现入口。
 * @param targetId 页面标识；缺失时什么也不做。
 * @param secondary 是否属于第二个停靠分栏。
 */
export function concealEgoSurface(surface: EgoNativeSurface, targetId: string | null | undefined, secondary = false): void {
  if (targetId === null || targetId === undefined) return
  void surface.present({ targetId, visible: false, bounds: EMPTY, ...secondary ? { secondary: true } : {} }).catch(() => undefined)
}

/**
 * 给底栏和水平分隔条留出空间。展开时预留网格的目标高度，缩小时仍以尚未退去的实际边界为限。
 * @param frame 当前浏览器所属的工作台布局根。
 * @param bottom 同一布局内的终端底栏。
 * @returns 浏览器可占据的最下边界；底栏未显示时不增加裁剪。
 */
export function terminalCeiling(frame: HTMLElement | null, bottom: Element | null): number {
  if (!frame?.hasAttribute('data-bottom-open') || !bottom) return Infinity
  const handle = frame.querySelector('[role="separator"][aria-controls="dsh-layout-workbench-bottom"]')
  const divider = handle?.getBoundingClientRect()
  const rect = bottom.getBoundingClientRect()
  const height = Number.parseFloat(frame.style.getPropertyValue('--layout-bottom-height'))
  const target = height > 0 ? frame.getBoundingClientRect().bottom - height : Infinity
  const edge = Math.min(target, rect.height > 0 ? rect.top : Infinity)
  return divider && divider.height > 0 ? Math.min(edge - divider.height / 2, divider.top) : edge
}
