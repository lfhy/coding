/**
 * AppFrame 的纯几何求解器。抽屉覆盖原列，不占网格宽度，也不改写用户偏好。
 */

/** 详情模式下的三列实际宽度。 */
export interface Columns { sidebar: number; center: number; details: number }

/** 三列实际宽度。抽屉宽度独立于网格，只有抽屉模式提供。 */
export interface WorkbenchColumns { sidebar: number; conversation: number; workbench: number; drawerWidth?: number }

/** 独立页助手的实际宽度与呈现方式；`docked: false` 时改用右侧抽屉。 */
export interface PageAssistant { width: number; docked: boolean }

/** 详情模式中优先保护的对话区宽度。 */
export const CENTER_MIN = 640
/** 右栏并排时对话区至少留出一列完整的助手与输入工具栏。 */
export const WORKBENCH_CONVERSATION_MIN = 400
/** 导航栏拖拽下限。 */
export const SIDEBAR_MIN = 264
/** 导航栏拖拽上限。 */
export const SIDEBAR_MAX = 420
/** 导航栏初始宽度。 */
export const SIDEBAR_DEFAULT = 280
/** 收起后的导航 rail：24px 图标列加两侧 16px 内边距。 */
export const SIDEBAR_COLLAPSED = 56
/** 导航栏自动收敛的视口断点。 */
export const SIDEBAR_AUTO_COLLAPSE = 1024
/** 详情栏拖拽下限。 */
export const DETAILS_MIN = 300
/** 详情栏拖拽上限。 */
export const DETAILS_MAX = 520
/** 详情栏初始宽度。 */
export const DETAILS_DEFAULT = 360
/** 工作台右栏拖拽下限。 */
export const WORKBENCH_MIN = 300
/** 自动并排时给工作台保留两栏各 320px 的空间。 */
const WORKBENCH_AUTO_MIN = 640
/** 工作台右栏拖拽上限，覆盖超宽桌面上的预览与文件树。 */
export const WORKBENCH_MAX = 2_400
/** 工作台右栏未手动调整时的宽度偏好；0 表示按默认比例自动分配。 */
export const WORKBENCH_DEFAULT = 0
/** 工作台默认占据导航栏之外主内容的比例：对话 1 份、右侧 2 份。 */
const WORKBENCH_DEFAULT_SHARE = 2 / 3
/** 独立页助手的拖拽下限；实测 359px 卡片仍能把模型与发送键排在一行。 */
export const PAGE_ASSISTANT_MIN = WORKBENCH_CONVERSATION_MIN
/** 独立页助手的拖拽上限。 */
export const PAGE_ASSISTANT_MAX = 760
/** 独立页助手的初始宽度；默认使用可拖拽下限。 */
export const PAGE_ASSISTANT_DEFAULT = PAGE_ASSISTANT_MIN
/** 助手并排时独立页正文保留的最小宽度，取笔记页并排视图的断点。 */
export const PAGE_BODY_MIN = 640
/** 工作台底栏拖拽下限。 */
export const WORKBENCH_BOTTOM_MIN = 160
/** 工作台底栏拖拽上限。 */
export const WORKBENCH_BOTTOM_MAX = 480
/** 工作台底栏初始高度。 */
export const WORKBENCH_BOTTOM_DEFAULT = 260
/** 底栏让步前优先保留的上方工作区高度。 */
export const WORKBENCH_TOP_MIN = 240

/**
 * 将面板尺寸限制到约定范围并取整。
 * @param px - 请求尺寸。
 * @param min - 下限。
 * @param max - 上限。
 * @returns 取整后的约束尺寸。
 */
export function clampWidth(px: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(px)))
}

/** 解析导航栏偏好；关闭时保留可操作的紧凑 rail。 */
function resolveSidebar(sidebar: number): number {
  return sidebar === 0 ? SIDEBAR_COLLAPSED : clampWidth(sidebar, SIDEBAR_MIN, SIDEBAR_MAX)
}

/**
 * 求解导航栏、对话和详情栏宽度。详情栏先收缩，再自动隐藏；偏好值不被改写。
 * @param viewport - AppFrame 可用宽度。
 * @param sidebar - 导航栏宽度偏好，0 表示收起。
 * @param details - 详情栏宽度偏好，0 表示关闭。
 * @returns 三列实际宽度。
 */
export function computeColumns(viewport: number, sidebar: number, details: number): Columns {
  const s = resolveSidebar(sidebar)
  const d0 = details === 0 ? 0 : clampWidth(details, DETAILS_MIN, DETAILS_MAX)

  if (s + d0 + CENTER_MIN <= viewport) return { sidebar: s, center: viewport - s - d0, details: d0 }

  const d1 = d0 === 0 ? 0 : Math.max(DETAILS_MIN, viewport - s - CENTER_MIN)
  if (s + d1 + CENTER_MIN <= viewport) return { sidebar: s, center: CENTER_MIN, details: d1 }

  return { sidebar: s, center: Math.max(0, viewport - s), details: 0 }
}

/**
 * 解析工作台宽度偏好：尚未手动调整时按主内容 2/3 自动分配（对话与右侧 1:2），
 * 其余情况使用用户拖拽出的像素偏好；两者都限制到可拖拽范围。
 * @param available - 导航栏之外的主内容宽度。
 * @param workbench - 工作台宽度偏好，0 表示自动分配。
 * @returns 取整后的工作台目标宽度。
 */
function resolveWorkbench(available: number, workbench: number): number {
  if (workbench === WORKBENCH_DEFAULT) {
    return clampWidth(available * WORKBENCH_DEFAULT_SHARE, WORKBENCH_MIN, WORKBENCH_MAX)
  }
  return clampWidth(workbench, WORKBENCH_MIN, WORKBENCH_MAX)
}

/**
 * 手动最大化优先。普通布局优先保留对话的可用宽度，放不下首选工作台就改为抽屉。
 * 极窄时抽屉可覆盖内层导航的一部分，始终留出至少一条图标轨宽度的关闭区域。
 * @param viewport - AppFrame 可用宽度。
 * @param sidebar - 导航栏宽度偏好，0 表示收起。
 * @param workbench - 工作台宽度偏好，0 表示按默认比例分配。
 * @param fullscreen - 是否使用工作台全屏呈现。
 * @returns 网格轨道及可选的抽屉宽度。
 */
export function computeWorkbenchColumns(
  viewport: number,
  sidebar: number,
  workbench: number,
  fullscreen: boolean,
): WorkbenchColumns {
  const s = resolveSidebar(sidebar)
  const available = Math.max(0, viewport - s)
  if (fullscreen) return { sidebar: s, conversation: 0, workbench: available }

  const preferred = resolveWorkbench(available, workbench)
  const protectedMaximum = available - WORKBENCH_CONVERSATION_MIN
  const minimum = workbench === WORKBENCH_DEFAULT ? WORKBENCH_AUTO_MIN : preferred
  if (protectedMaximum < minimum) {
    const drawerWidth = Math.min(
      Math.max(0, viewport - SIDEBAR_COLLAPSED),
      Math.max(WORKBENCH_MIN, Math.min(preferred, available - SIDEBAR_COLLAPSED)),
    )
    return { sidebar: s, conversation: available, workbench: 0, drawerWidth }
  }
  const resolved = Math.min(preferred, protectedMaximum)
  return {
    sidebar: s,
    conversation: Math.max(0, available - resolved),
    workbench: resolved,
  }
}

/**
 * 求解独立主内容页的助手宽度。
 * 空间够放下正文下限与助手下限时并排，并按可用宽度收窄用户偏好；
 * 否则保持偏好宽度改用抽屉呈现。正文下限优先，助手只在自己的预算里让步。
 * @param available - 独立页可用宽度（视口减去页内侧栏）。
 * @param preferred - 用户拖拽出的助手宽度偏好。
 * @returns 助手实际宽度，以及是否并排呈现。
 */
export function computePageAssistant(available: number, preferred: number): PageAssistant {
  const width = clampWidth(preferred, PAGE_ASSISTANT_MIN, PAGE_ASSISTANT_MAX)
  const budget = available - PAGE_BODY_MIN
  if (budget < PAGE_ASSISTANT_MIN) return { width, docked: false }
  return { width: Math.min(width, budget), docked: true }
}

/**
 * 求解底栏高度。视口过矮时底栏向上方工作区让步，但 store 中的偏好保持不变。
 * @param viewport - AppFrame 可用高度。
 * @param preferred - 底栏高度偏好。
 * @param shown - 是否请求显示底栏。
 * @param conversationMin - 当前对话有附加面板时需要保留的上方高度。
 * @returns 底栏实际高度；0 表示视觉隐藏但不卸载。
 */
export function computeWorkbenchBottom(viewport: number, preferred: number, shown: boolean, conversationMin = 0): number {
  if (!shown) return 0
  return Math.min(
    clampWidth(preferred, WORKBENCH_BOTTOM_MIN, WORKBENCH_BOTTOM_MAX),
    Math.max(0, viewport - Math.max(WORKBENCH_TOP_MIN, conversationMin)),
  )
}
