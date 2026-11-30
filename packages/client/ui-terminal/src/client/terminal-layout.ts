/**
 * 终端页的分屏布局树：叶子是一个终端分组，节点记录左右或上下拆分与可拖拽比例。
 *
 * 树只描述几何，不持有终端连接；终端进程仍属于各自的 WebSocket 会话。
 */

/** 分屏方向：同一容器内左右排列或上下排列。 */
export type TerminalSplitOrientation = 'row' | 'column'

/** 拖放落点：指针离哪条边最近，决定新终端出现在哪个方向。 */
export type TerminalDropSide = 'left' | 'right' | 'top' | 'bottom'

/** 新终端相对原终端的位置。 */
export type TerminalPlacement = 'before' | 'after'

/** 分屏节点：叶子指向终端分组，节点按比例放置两个子树。 */
export type TerminalLayoutNode =
  | { kind: 'pane'; paneId: string }
  | {
    kind: 'split'
    orientation: TerminalSplitOrientation
    /** 第一个子树占用的比例，拖动分隔条时更新。 */
    ratio: number
    children: [TerminalLayoutNode, TerminalLayoutNode]
  }

/** 单次拖拽允许的最小比例，保证两侧都留有可点击区域。 */
export const MIN_SPLIT_RATIO = 0.2
/** 单次拖拽允许的最大比例。 */
export const MAX_SPLIT_RATIO = 0.8
/** 新建分屏时的初始比例。 */
export const DEFAULT_SPLIT_RATIO = 0.5

/**
 * 在指定分组旁插入一个新的终端分组。
 *
 * `targetPaneId` 不在树里（或树还为空）时，新分组追加到根节点：调用方只需保证
 * 目标来自当前渲染，这一支只处理没有活动分组的情况。
 * @param root - 当前分屏树；空页面为 null。
 * @param targetPaneId - 新分组要并排的目标；缺省时追加到根节点。
 * @param orientation - 新分组与原分组的分屏方向。
 * @param paneId - 新分组的 id。
 * @param placement - 新分组排在原分组之后（右／下）还是之前（左／上）。
 * @returns 新的分屏树。
 */
export function insertPane(
  root: TerminalLayoutNode | null,
  targetPaneId: string | null,
  orientation: TerminalSplitOrientation,
  paneId: string,
  placement: TerminalPlacement = 'after',
): TerminalLayoutNode {
  const leaf: TerminalLayoutNode = { kind: 'pane', paneId }
  if (root === null) return leaf
  const childrenOf = (node: TerminalLayoutNode): [TerminalLayoutNode, TerminalLayoutNode] =>
    placement === 'after' ? [node, leaf] : [leaf, node]
  if (targetPaneId === null) {
    return { kind: 'split', orientation, ratio: DEFAULT_SPLIT_RATIO, children: childrenOf(root) }
  }
  const replaced = replaceLeaf(root, targetPaneId, target => ({
    kind: 'split', orientation, ratio: DEFAULT_SPLIT_RATIO, children: childrenOf(target),
  }))
  return replaced ?? { kind: 'split', orientation, ratio: DEFAULT_SPLIT_RATIO, children: childrenOf(root) }
}

/**
 * 指针距离哪条边最近就落在哪个方向：四条边的距离里取最小的一侧。
 * @param rect - 目标区域的矩形（取自 getBoundingClientRect）。
 * @param clientX - 拖放指针的视口横坐标。
 * @param clientY - 拖放指针的视口纵坐标。
 * @returns 最近的左、右、上、下边缘。
 */
export function dropSideOf(
  rect: { left: number; top: number; width: number; height: number },
  clientX: number,
  clientY: number,
): TerminalDropSide {
  const x = clientX - rect.left
  const y = clientY - rect.top
  const candidates: ReadonlyArray<readonly [TerminalDropSide, number]> = [
    ['right', rect.width - x], ['top', y], ['bottom', rect.height - y],
  ]
  let side: TerminalDropSide = 'left'
  let nearest = x
  for (const [candidate, distance] of candidates) {
    if (distance < nearest) {
      nearest = distance
      side = candidate
    }
  }
  return side
}

/**
 * 把落点翻译成分屏参数：左右为水平并排，上下为上下排列。
 * @param side - 拖放落点。
 * @returns 分屏方向，以及新分组排在原分组之前还是之后。
 */
export function splitAtSide(side: TerminalDropSide): {
  orientation: TerminalSplitOrientation
  placement: TerminalPlacement
} {
  switch (side) {
    case 'left': return { orientation: 'row', placement: 'before' }
    case 'right': return { orientation: 'row', placement: 'after' }
    case 'top': return { orientation: 'column', placement: 'before' }
    case 'bottom': return { orientation: 'column', placement: 'after' }
  }
}

/**
 * 移除一个终端分组，并把它的父节点折叠成剩下的子树。
 * @param root - 当前分屏树。
 * @param paneId - 要移除的分组。
 * @returns 新的分屏树；移除的是最后一个分组时为 null。
 */
export function removePane(root: TerminalLayoutNode | null, paneId: string): TerminalLayoutNode | null {
  if (root === null) return null
  if (root.kind === 'pane') return root.paneId === paneId ? null : root
  const [first, second] = root.children
  const left = removePane(first, paneId)
  const right = removePane(second, paneId)
  if (left === null) return right
  if (right === null) return left
  return { ...root, children: [left, right] }
}

/**
 * 更新某个分屏节点的比例；路径由每层的子树下标组成。
 * @param root - 当前分屏树。
 * @param path - 从根到目标节点的子树下标序列。
 * @param ratio - 新的第一子树比例，超出范围时夹到允许区间。
 * @returns 新的分屏树；路径指向叶子或越界时原样返回。
 */
export function setSplitRatio(
  root: TerminalLayoutNode | null,
  path: readonly number[],
  ratio: number,
): TerminalLayoutNode | null {
  if (root === null) return null
  const [head, ...rest] = path
  if (root.kind === 'pane') return root
  if (head === undefined) {
    return { ...root, ratio: clampRatio(ratio) }
  }
  const index = head === 0 ? 0 : 1
  const children: [TerminalLayoutNode, TerminalLayoutNode] = [root.children[0], root.children[1]]
  const next = setSplitRatio(children[index], rest, ratio)
  /* v8 ignore next -- 子树非空，递归不会返回 null。 */
  if (next === null) return root
  children[index] = next
  return { ...root, children }
}

/** 把比例夹到允许的拖拽区间。 */
export function clampRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return DEFAULT_SPLIT_RATIO
  return Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, ratio))
}

/**
 * 交换两个终端分组在树里的位置：标签栏把某个分组拖到另一个上面时，
 * 几何形状不变，只换这两个叶子的身份。
 * @param root - 当前分屏树。
 * @param a - 被拖动的分组 id。
 * @param b - 目标分组 id。
 * @returns 新的分屏树；任一 id 不在树里时原样返回。
 */
export function swapPaneIds(
  root: TerminalLayoutNode | null,
  a: string,
  b: string,
): TerminalLayoutNode | null {
  if (root === null || a === b) return root
  if (!paneIdsOf(root).includes(a) || !paneIdsOf(root).includes(b)) return root
  return swapLeaves(root, a, b)
}

/** 递归交换两个叶子；未命中的子树原样返回。 */
function swapLeaves(node: TerminalLayoutNode, a: string, b: string): TerminalLayoutNode {
  if (node.kind === 'pane') {
    if (node.paneId === a) return { kind: 'pane', paneId: b }
    if (node.paneId === b) return { kind: 'pane', paneId: a }
    return node
  }
  return {
    ...node,
    children: [swapLeaves(node.children[0], a, b), swapLeaves(node.children[1], a, b)],
  }
}

/** 按渲染顺序列出树中的终端分组 id。 */
export function paneIdsOf(root: TerminalLayoutNode | null): string[] {
  if (root === null) return []
  if (root.kind === 'pane') return [root.paneId]
  return [...paneIdsOf(root.children[0]), ...paneIdsOf(root.children[1])]
}

/** 用同一位置的替换结果重写目标叶子；找不到时返回 null。 */
function replaceLeaf(
  node: TerminalLayoutNode,
  paneId: string,
  replace: (target: TerminalLayoutNode) => TerminalLayoutNode,
): TerminalLayoutNode | null {
  if (node.kind === 'pane') return node.paneId === paneId ? replace(node) : null
  const left = replaceLeaf(node.children[0], paneId, replace)
  if (left !== null) return { ...node, children: [left, node.children[1]] }
  const right = replaceLeaf(node.children[1], paneId, replace)
  if (right !== null) return { ...node, children: [node.children[0], right] }
  return null
}

/** 一个终端分组在容器里的位置，单位为 0–1 的比例。 */
export interface PaneRect {
  paneId: string
  left: number
  top: number
  width: number
  height: number
}

/** 一条分隔条：它控制的分屏路径、方向、比例，以及该分屏节点自身占用的区域。 */
export interface DividerSpec {
  path: readonly number[]
  orientation: TerminalSplitOrientation
  ratio: number
  left: number
  top: number
  width: number
  height: number
}

/** 遍历布局树得到的平面几何。 */
export interface LayoutRects {
  panes: PaneRect[]
  dividers: DividerSpec[]
}

/**
 * 把分屏树摊平成按比例定位的矩形。
 *
 * 终端实例必须挂在固定父级下才能保住 PTY，所以渲染层不再递归包父节点，
 * 而是用这里的比例把每个分组绝对定位；树只决定几何。
 * @param root - 当前分屏树；空页面为 null。
 * @returns 每个分组的位置，以及每条分隔条覆盖的分屏区域。
 */
export function layoutRects(root: TerminalLayoutNode | null): LayoutRects {
  const rects: LayoutRects = { panes: [], dividers: [] }
  if (root !== null) walk(root, [], { left: 0, top: 0, width: 1, height: 1 }, rects)
  return rects
}

/** 递归摊平；`box` 是当前节点在容器里的比例矩形。 */
function walk(
  node: TerminalLayoutNode,
  path: readonly number[],
  box: PaneRect | Omit<PaneRect, 'paneId'>,
  out: LayoutRects,
): void {
  if (node.kind === 'pane') {
    out.panes.push({ paneId: node.paneId, ...box })
    return
  }
  out.dividers.push({ path, orientation: node.orientation, ratio: node.ratio, ...box })
  const first = { left: box.left, top: box.top, width: box.width, height: box.height }
  const second = { left: box.left, top: box.top, width: box.width, height: box.height }
  if (node.orientation === 'row') {
    first.width = box.width * node.ratio
    second.left = box.left + first.width
    second.width = box.width - first.width
  } else {
    first.height = box.height * node.ratio
    second.top = box.top + first.height
    second.height = box.height - first.height
  }
  walk(node.children[0], [...path, 0], first, out)
  walk(node.children[1], [...path, 1], second, out)
}
