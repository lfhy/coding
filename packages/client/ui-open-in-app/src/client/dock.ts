/**
 * 工作台持有文件与终端等业务记录，DockKit 只决定标签所在的分栏、顺序和焦点。
 * 布局操作全部通过 dsh 的纯函数引擎执行，不在框架 store 中存放 DOM、信号或回调。
 */
import type { FloatRect, LayoutState, PaneId, PaneNode, TabId, TabRecord } from '@deepseek-ai/dsh-client-ui-dockkit/src/client/contract/types.ts'
import { createIdMinter, createInitialState } from '@deepseek-ai/dsh-client-ui-dockkit/src/client/engine/initial.ts'
import { applyOp, replay } from '@deepseek-ai/dsh-client-ui-dockkit/src/client/engine/operations.ts'
import { activeDockPaneId, planFloatTab, planPlaceTab, planResizeSplit, planSettle, planSplitPane, planUnfloatPane, type Mint } from '@deepseek-ai/dsh-client-ui-dockkit/src/client/engine/planner.ts'
import { dockPaneIds, findTabPane, getPane } from '@deepseek-ai/dsh-client-ui-dockkit/src/client/engine/tree.ts'
import type { WorkbenchState, WorkbenchTab } from './store.ts'

export type { FloatRect, LayoutState, PaneId, PaneNode, TabId, TabRecord }
export { activeDockPaneId, dockPaneIds, findTabPane, getPane }
export type { TabOpenMode } from '@deepseek-ai/dsh-client-ui-dockkit/src/client/contract/types.ts'

/** 与官方右侧栏一样，最多并排两栏；每个浮动面板只展示一个标签。 */
export type DockCommand =
  | { type: 'split'; paneId?: PaneId }
  | { type: 'place'; tabId: string; paneId: PaneId; index: number }
  | { type: 'resize'; fraction: number }
  | { type: 'float'; tabId: string; rect?: FloatRect }
  | { type: 'dock'; paneId: PaneId }
  | { type: 'resizeFloat'; paneId: PaneId; rect: FloatRect }
  | { type: 'focusPane'; paneId: PaneId }

/** @returns 含一个空停靠栏的新布局，展开和全屏仍由外层布局管理。 */
export function emptyDock(): LayoutState {
  return createInitialState(createIdMinter())
}

/**
 * 转为插件可读取的标签摘要，导航参数仅传给该标签的渲染位置。
 * @param tab 工作台标签。
 * @returns DockKit 标准记录。
 */
export function tabRecord(tab: WorkbenchTab): TabRecord {
  const id = tab.id as TabId
  if (tab.type === 'external') return { id, kind: tab.kind, title: tab.name, contentId: tab.address }
  const kind = tab.type === 'launcher' ? 'guide' : tab.type
  const title = tab.type === 'file' ? tab.name : tab.type === 'terminal' ? tab.name ?? `coding ${tab.number}` : kind
  const contentId = tab.type === 'file' ? `dsh-resource://file/${tab.segments.map(encodeURIComponent).join('/')}`
    : tab.type === 'terminal' ? `sidebar://terminal/${tab.number}` : `sidebar://${kind}`
  return { id, kind, title, contentId }
}

/**
 * 改名只替换标签标识，不走关闭再打开。关闭浮窗的唯一标签会销毁宿主，重新打开也会落到当前分栏。
 * @param layout 当前会话的停靠布局。
 * @param changes 旧标签标识与改名后的标签记录。
 * @returns 保留分栏位置、浮窗矩形、顺序和选中项的布局。
 */
export function renameDockTabs(layout: LayoutState, changes: ReadonlyMap<TabId, TabRecord>): LayoutState {
  if (!changes.size) return layout
  const tabs: Record<TabId, TabRecord> = {}
  const nodes = { ...layout.nodes }
  for (const current of Object.values(layout.tabs)) {
    const record = changes.get(current.id) ?? current
    tabs[record.id] = record
  }
  const rename = (id: TabId) => changes.get(id)?.id ?? id
  for (const pane of Object.values(nodes)) {
    if (pane.kind !== 'pane' || !pane.tabs.some(id => changes.has(id))) continue
    nodes[pane.id] = {
      ...pane, tabs: pane.tabs.map(rename),
      activeTabId: pane.activeTabId === undefined ? undefined : rename(pane.activeTabId),
    }
  }
  return { ...layout, tabs, nodes }
}

function mintFor(draft: WorkbenchState): Mint {
  return ((prefix: string) => `${prefix}${draft.nextDockNumber++}`) as Mint
}

/**
 * 在与业务记录相同的事务中更新布局。先补替换项再合并空栏，避免新建时原栏被提前移除。
 * @param draft 当前会话的工作台草稿。
 * @param paneId 新标签的目标栏，省略则用当前停靠栏。
 * @param replaceId 原标签，替换时沿用其位置。
 */
export function syncDock(draft: WorkbenchState, paneId?: PaneId, replaceId?: string): void {
  let layout = draft.dock
  const desired = new Set(draft.tabs.map(tab => tab.id))
  const original = replaceId && layout.tabs[replaceId as TabId] ? findTabPane(layout, replaceId as TabId) : undefined
  const target = paneId ?? (original?.host === 'dock' ? original.id : activeDockPaneId(layout))
  const replacedIndex = original?.id === target ? original.tabs.indexOf(replaceId as TabId) : -1
  for (const current of Object.values(layout.tabs)) {
    if (!desired.has(current.id)) layout = applyOp(layout, { type: 'closeTab', tabId: current.id }).state
  }
  for (const tab of draft.tabs) {
    const record = tabRecord(tab)
    const previous = layout.tabs[record.id]
    if (!previous) {
      const node = layout.nodes[target]
      const pane = getPane(layout, node?.kind === 'pane' && node.host === 'dock' ? target : activeDockPaneId(layout))
      const index = replacedIndex < 0 ? pane.tabs.length : Math.min(replacedIndex, pane.tabs.length)
      layout = applyOp(layout, { type: 'insertTab', paneId: pane.id, tab: record, index }).state
    } else if (previous.contentId !== record.contentId || previous.title !== record.title || previous.kind !== record.kind) {
      layout = { ...layout, tabs: { ...layout.tabs, [record.id]: record } }
    }
  }
  const active = draft.activeId as TabId | null
  if (active !== null && layout.tabs[active] && getPane(layout, layout.activePaneId).activeTabId !== active) {
    layout = applyOp(layout, { type: 'focusTab', tabId: active }).state
  }
  draft.dock = replay(layout, planSettle(layout, mintFor(draft)))
}

/**
 * 处理布局手势和插件动作。竞态中已被移除的目标保持原状。
 * @param draft 当前会话的工作台草稿。
 * @param command 单次布局意图。
 * @returns 布局操作后的焦点标签。
 */
export function arrangeDock(draft: WorkbenchState, command: DockCommand): WorkbenchTab | undefined {
  const layout = draft.dock
  const mint = mintFor(draft)
  const paneId = 'paneId' in command ? command.paneId : activeDockPaneId(layout)
  const pane = layout.nodes[paneId]
  if (pane?.kind !== 'pane') return
  let next: LayoutState
  switch (command.type) {
    case 'split': {
      if (pane.host !== 'dock' || pane.tabs.length === 0 || dockPaneIds(layout).length >= 2) return
      const number = draft.nextLauncherNumber++
      const tab: WorkbenchTab = { type: 'launcher', id: `launcher:${number}`, number, fresh: true }
      const ops = planSplitPane(layout, mint, pane.id, () => tabRecord(tab))
      if (ops.length === 0) return
      draft.tabs.push(tab)
      next = replay(layout, ops)
      break
    }
    case 'resize': {
      const root = layout.nodes[layout.rootId]
      if (root?.kind !== 'split' || !Number.isFinite(command.fraction)) return
      next = replay(layout, planResizeSplit(root.id, [command.fraction, 1 - command.fraction]))
      break
    }
    case 'place': {
      const tabId = command.tabId as TabId
      if (pane.host !== 'dock' || !layout.tabs[tabId] || command.index < 0 || command.index > pane.tabs.length) return
      next = replay(layout, planPlaceTab(layout, tabId, pane.id, command.index))
      next = applyOp(next, { type: 'focusTab', tabId }).state
      break
    }
    case 'float': {
      const tabId = command.tabId as TabId
      if (!layout.tabs[tabId] || findTabPane(layout, tabId).host === 'float') return
      next = replay(layout, planFloatTab(layout, mint, tabId, command.rect).ops)
      break
    }
    case 'dock':
      if (pane.host !== 'float') return
      next = replay(layout, planUnfloatPane(layout, pane.id))
      break
    case 'resizeFloat':
      if (pane.host !== 'float') return
      next = applyOp(layout, command).state
      break
    case 'focusPane':
      if (layout.activePaneId === command.paneId) return
      next = applyOp(layout, command).state
      break
  }
  draft.dock = replay(next, planSettle(next, mint))
  const active = getPane(draft.dock, draft.dock.activePaneId).activeTabId
  return draft.tabs.find(tab => tab.id === active)
}
