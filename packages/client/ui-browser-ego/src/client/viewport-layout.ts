/** 预览按网页的 CSS 像素排版，显示比例只决定屏幕上的尺寸与手柄移动距离。 */
export interface BrowserViewportChoice {
  readonly width: number
  readonly height: number
}

/** 面板上的拖动边，底角同时改变两个方向。 */
export type ViewportEdge = 'left' | 'right' | 'bottom' | 'bottom-left' | 'bottom-right'

/** 手动预览的宽高边界，与 Host 的人工视口协议一致。 */
export const VIEWPORT_LIMITS = { width: [200, 3840], height: [200, 2160] } as const

/** 地址栏和尺寸栏使用同一组预设。 */
export const VIEWPORT_PRESETS = {
  responsive: { width: 1280, height: 800 },
  mobile: { width: 390, height: 844 },
  tablet: { width: 768, height: 1024 },
} as const

/** 预览两侧和底栏的手柄热区，单位为屏幕上的 CSS 像素。 */
export const VIEWPORT_GRIP = 18

/**
 * 校验手动输入的尺寸，禁止小数、科学计数法和部分解析。
 * @param value 用户输入。
 * @param axis 需要校验的方向。
 * @returns 合法的正整数，输入无效时返回 null。
 */
export function viewportDimension(value: string, axis: keyof BrowserViewportChoice): number | null {
  const [min, max] = VIEWPORT_LIMITS[axis]
  const n = Number(value)
  return /^\d+$/u.test(value) && n >= min && n <= max ? n : null
}

interface ViewportLayout extends BrowserViewportChoice {
  scale: number
  visibleWidth: number
  visibleHeight: number
}

/**
 * 预览贴顶水平居中，为手柄留出空间。固定缩放超出时只让内部视图滚动。
 * @param available 尺寸栏以下的可见空间。
 * @param viewport 网页的实际排版宽高。
 * @param zoom 手动显示倍率，null 表示自动适应。
 * @param gutter 实测系统滚动条占用的空间，悬浮滚动条为零。
 * @returns 排版到屏幕的比例、完整画面宽高与实际可见区域的大小。
 */
export function viewportLayout(available: BrowserViewportChoice, viewport: BrowserViewportChoice,
  zoom: number | null, gutter = 0): ViewportLayout {
  const maxWidth = Math.max(1, available.width - 2 * VIEWPORT_GRIP)
  const maxHeight = Math.max(1, available.height - VIEWPORT_GRIP)
  const scale = zoom ?? Math.min(1, maxWidth / viewport.width, maxHeight / viewport.height)
  const width = Math.max(1, Math.round(viewport.width * scale))
  const height = Math.max(1, Math.round(viewport.height * scale))
  // 只在单轴溢出且另一轴有余量时给系统滚动条让位，避免引出一条多余的滚动条。
  const visibleWidth = Math.min(width + (height > maxHeight ? gutter : 0), maxWidth)
  const visibleHeight = Math.min(height + (width > maxWidth ? gutter : 0), maxHeight)
  return { scale, width, height, visibleWidth, visibleHeight }
}

/**
 * 以按下时的尺寸和比例计算，避免缩放和 Host 回执改变拖动基准。两侧对称移动，顶边保持固定。
 * @param start 按下时的排版尺寸。
 * @param edge 正在拖动的手柄。
 * @param dx 指针横向位移。
 * @param dy 指针纵向位移。
 * @param scale 按下时的画面比例。
 * @returns 受协议范围约束的 CSS 像素宽高。
 */
export function resizeViewport(start: BrowserViewportChoice, edge: ViewportEdge, dx: number, dy: number,
  scale: number): BrowserViewportChoice {
  const horizontal = edge.endsWith('left') ? -1 : edge.endsWith('right') ? 1 : 0
  const [minWidth, maxWidth] = VIEWPORT_LIMITS.width
  const [minHeight, maxHeight] = VIEWPORT_LIMITS.height
  return {
    width: Math.max(minWidth, Math.min(maxWidth, Math.round(start.width + horizontal * 2 * dx / scale))),
    height: Math.max(minHeight, Math.min(maxHeight, Math.round(start.height + (edge.startsWith('bottom') ? dy / scale : 0)))),
  }
}
