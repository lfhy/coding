/** 文件、Git、终端和外部插件共用的工作台标签状态；根 store 按 Session 保留各自内容。 */

import { defineStore, type EngineStoreHandle } from 'coding-client-runtime/client'
import type { SessionId } from 'coding-session/types'
import { activeDockPaneId, arrangeDock, emptyDock, findTabPane, getPane, renameDockTabs, syncDock, tabRecord,
  type DockCommand, type LayoutState, type PaneId, type TabId, type TabOpenMode, type TabRecord } from './dock.ts'

/** 已打开文件；segments 原样来自 Host provider。 */
export interface WorkbenchFileTab {
  type: 'file'
  id: string
  name: string
  segments: string[]
}

/** 每栏重复打开文件复用同一文件页，分栏之间不抢占标签。 */
export interface WorkbenchFileManagerTab {
  type: 'file-manager'
  id: 'file-manager' | `file-manager:${number}`
}

/** 独占一个 PTY 的终端标签；编号在所属 Session 内递增。 */
export interface WorkbenchTerminalTab {
  type: 'terminal'
  id: string
  name?: string
  number: number
}

/** 当前 Session 的只读 Git 提交历史标签；重复打开只切回同一标签。 */
export interface WorkbenchHistoryTab {
  type: 'history'
  id: 'git-history'
}

/** 仅在 Client 中打开功能菜单；不占用其他功能的资源。 */
export interface WorkbenchLauncherTab {
  type: 'launcher'
  id: string
  number: number
  /**
   * 是否由共享 `+` 新建。新建入口选择带新建动作的引导项时替换自身并创建资源；
   * 打开右侧边栏时补的空闲入口只查看现有内容，不替用户创建页面或终端。
   */
  fresh: boolean
}

/** 第三方标签的导航参数只接受可序列化的 JSON 值。 */
export type WorkbenchExternalParams = string | number | boolean | null
  | readonly WorkbenchExternalParams[] | { readonly [key: string]: WorkbenchExternalParams }

/** 第三方定义在当前 Session 中打开的标签；kind 用于去重，definitionId 保留初次打开的归属。 */
export interface WorkbenchExternalTab {
  type: 'external'
  id: string
  definitionId: string
  kind: string
  name: string
  address: string
  params?: WorkbenchExternalParams
  revision: number
  openMode?: TabOpenMode
  /** 后台懒加载在首次选中后也适用定义的保活策略。 */
  visited?: boolean
}

/** 标签类型决定工作台内容和关闭行为。 */
export type WorkbenchTab = WorkbenchFileTab | WorkbenchFileManagerTab | WorkbenchHistoryTab | WorkbenchTerminalTab
  | WorkbenchExternalTab | WorkbenchLauncherTab

/** 单个 Session 的标签和当前视图。 */
export type WorkbenchState = {
  view: 'menu' | 'files' | 'history' | 'terminal' | 'external'
  tabs: WorkbenchTab[]
  dock: LayoutState
  nextDockNumber: number
  activeId: string | null
  nextTerminalNumber: number
  nextLauncherNumber: number
  nextExternalNumber: number
  /** 最近一次目录中的目标地址；关闭视图后同一页面不会被轮询重新打开。 */
  knownExternalAddresses: Readonly<Record<string, readonly string[]>>
}

interface OpenFileInput {
  readonly name: string
  readonly segments: readonly string[]
}

interface OpenExternalTabInput {
  readonly definitionId: string
  readonly kind: string
  readonly name: string
  readonly address: string
  readonly params?: WorkbenchExternalParams
  readonly multiple?: boolean
  readonly reuseAddress?: boolean
  readonly paneId?: PaneId
  readonly replaceTab?: string
  readonly openMode?: TabOpenMode
  readonly matchAddress?: boolean
  readonly duplicate?: boolean
  readonly page?: boolean
  /** 异步新建仅能消费发起请求时的本地菜单标签，失焦或关闭后不抢占其它标签。 */
  readonly launcherId?: string
}

interface UpdateExternalTabInput {
  readonly name?: string
  readonly address: string
  readonly params?: WorkbenchExternalParams
}

interface SyncExternalTabsInput {
  readonly kind: string
  readonly definitionId: string
  readonly fallback: { readonly address: string; readonly name: string }
  readonly pages: readonly { readonly address: string; readonly name: string; readonly params: WorkbenchExternalParams }[]
  readonly firstSeen?: string
}

type WorkbenchActions = {
  arrange: (draft: WorkbenchState, command: DockCommand) => void
  setView: (draft: WorkbenchState, view: WorkbenchState['view']) => void
  openFile: (draft: WorkbenchState, file: OpenFileInput) => void
  openFileManager: (draft: WorkbenchState) => void
  openHistory: (draft: WorkbenchState) => void
  openTerminal: (draft: WorkbenchState) => void
  openLauncher: (draft: WorkbenchState) => void
  ensureLauncher: (draft: WorkbenchState) => void
  openExternalTab: (draft: WorkbenchState, input: OpenExternalTabInput) => void
  syncExternalTabs: (draft: WorkbenchState, input: SyncExternalTabsInput) => void
  updateExternalTab: (draft: WorkbenchState, tabId: string, update: UpdateExternalTabInput) => void
  closeExternalTab: (draft: WorkbenchState, tabId: string) => void
  activateTab: (draft: WorkbenchState, id: string) => void
  closeTab: (draft: WorkbenchState, id: string) => void
  activateFile: (draft: WorkbenchState, id: string) => void
  closeFile: (draft: WorkbenchState, id: string) => void
  /** 改名后重写已打开标签的标识和名称。 */
  renameFile: (draft: WorkbenchState, from: readonly string[], to: readonly string[], name: string) => void
  /** 删除后关闭该条目及其后代对应的已打开标签，并丢弃它们的目录缓存。 */
  dropFile: (draft: WorkbenchState, segments: readonly string[]) => void
}

/** 根级工作台保存的各 Session 状态。 */
export type RetainedWorkbenchState = {
  sessions: Record<string, WorkbenchState>
}

type RetainedWorkbenchActions = {
  initSession: (draft: RetainedWorkbenchState, sessionId: SessionId) => void
  retainSessions: (draft: RetainedWorkbenchState, sessionIds: readonly SessionId[]) => void
  closeExternalByDefinition: (draft: RetainedWorkbenchState, definitionId: string) => void
} & {
  [Action in keyof WorkbenchActions]: WorkbenchActions[Action] extends
  (draft: WorkbenchState, ...args: infer Args) => void
    ? (draft: RetainedWorkbenchState, sessionId: SessionId, ...args: Args) => void : never
}

/**
 * 为 provider segment 链生成不解释分隔符的标签 identity。
 * @param segments - Host 返回的 segment 链。
 * @returns 可逆且不会混淆 Windows／POSIX 分隔符的 JSON identity。
 */
export function tabIdForSegments(segments: readonly string[]): string {
  return JSON.stringify(segments)
}

function initialWorkbenchState(): WorkbenchState {
  return {
    view: 'menu',
    tabs: [],
    dock: emptyDock(),
    nextDockNumber: 2,
    activeId: null,
    nextTerminalNumber: 1,
    nextLauncherNumber: 1,
    nextExternalNumber: 1,
    knownExternalAddresses: {},
  }
}

/** 根据标签对应的内容类型选择工作台视图。
 * @param tab 当前标签。
 * @returns 视图名称。
 */
export function viewForTab(tab: WorkbenchTab): WorkbenchState['view'] {
  return tab.type === 'file' || tab.type === 'file-manager' ? 'files'
    : tab.type === 'launcher' ? 'menu' : tab.type
}

function selectTab(draft: WorkbenchState, tab: WorkbenchTab, paneId?: PaneId, replaced?: string): void {
  if (tab.type === 'external' && tab.openMode === 'background-lazy') tab.visited = true
  draft.activeId = tab.id
  draft.view = viewForTab(tab)
  syncDock(draft, paneId, replaced)
}

function consumeLauncher(draft: WorkbenchState): number | undefined {
  const index = draft.tabs.findIndex(tab => tab.id === draft.activeId && tab.type === 'launcher')
  if (index < 0) return undefined
  draft.tabs.splice(index, 1)
  draft.activeId = null
  return index
}

function addTab(draft: WorkbenchState, tab: WorkbenchTab, index: number | undefined): void {
  if (index === undefined) draft.tabs.push(tab)
  else draft.tabs.splice(index, 0, tab)
  selectTab(draft, tab)
}

function externalTabId(kind: string, number?: number): string {
  return `external:${JSON.stringify(number === undefined ? [kind] : [kind, number])}`
}

const workbenchActions: WorkbenchActions = {
  arrange: (draft, command) => {
    const active = arrangeDock(draft, command)
    if (active) selectTab(draft, active)
  },
  setView: (draft, view) => {
    if (view !== 'menu') consumeLauncher(draft)
    draft.view = view
    if (view === 'menu') return
    const active = draft.tabs.find(tab => tab.id === draft.activeId && viewForTab(tab) === view)
    const next = active ?? draft.tabs.find(tab => viewForTab(tab) === view)
    draft.activeId = next?.id ?? null
    syncDock(draft)
  },
  openFile: (draft, file) => {
    const id = tabIdForSegments(file.segments)
    if (!draft.tabs.some(tab => tab.id === id)) {
      draft.tabs.push({ type: 'file', id, name: file.name, segments: [...file.segments] })
    }
    draft.activeId = id
    draft.view = 'files'
    syncDock(draft)
  },
  openFileManager: (draft) => {
    const pane = getPane(draft.dock, activeDockPaneId(draft.dock))
    const launcherIndex = consumeLauncher(draft)
    const existing = draft.tabs.find(tab => tab.type === 'file-manager' && pane.tabs.includes(tab.id as TabId))
    if (existing) { selectTab(draft, existing); return }
    const id: WorkbenchFileManagerTab['id'] = draft.tabs.some(tab => tab.id === 'file-manager')
      ? `file-manager:${draft.nextDockNumber++}` : 'file-manager'
    addTab(draft, { type: 'file-manager', id }, launcherIndex)
  },
  openHistory: (draft) => {
    const launcherIndex = consumeLauncher(draft)
    const existing = draft.tabs.find((tab): tab is WorkbenchHistoryTab => tab.type === 'history')
    if (existing !== undefined) { selectTab(draft, existing); return }
    addTab(draft, { type: 'history', id: 'git-history' }, launcherIndex)
  },
  openTerminal: (draft) => {
    const launcherIndex = consumeLauncher(draft)
    const number = draft.nextTerminalNumber++
    const tab: WorkbenchTerminalTab = { type: 'terminal', id: `terminal:${String(number)}`, number }
    addTab(draft, tab, launcherIndex)
  },
  openLauncher: (draft) => {
    const number = draft.nextLauncherNumber++
    const tab: WorkbenchLauncherTab = { type: 'launcher', id: `launcher:${String(number)}`, number, fresh: true }
    draft.tabs.push(tab)
    selectTab(draft, tab)
  },
  /**
   * 让功能菜单有承载它的标签：已有任一“新标签页”时切回它，否则补一个空闲入口。
   * 右侧边栏的显隐由标签数量决定，所以打开边栏和返回功能菜单都走这条路径。
   */
  ensureLauncher: (draft) => {
    const pane = getPane(draft.dock, activeDockPaneId(draft.dock))
    const existing = draft.tabs.find((tab): tab is WorkbenchLauncherTab => tab.type === 'launcher'
      && pane.tabs.includes(tab.id as TabId))
    if (existing !== undefined) {
      selectTab(draft, existing)
      return
    }
    const number = draft.nextLauncherNumber++
    const tab: WorkbenchLauncherTab = { type: 'launcher', id: `launcher:${String(number)}`, number, fresh: false }
    draft.tabs.push(tab)
    selectTab(draft, tab)
  },
  openExternalTab: (draft, input) => {
    if (input.launcherId !== undefined && (draft.activeId !== input.launcherId
      || !draft.tabs.some(tab => tab.id === input.launcherId && tab.type === 'launcher'))) return
    const background = input.openMode !== undefined && input.openMode !== 'foreground' && input.replaceTab === undefined
    const target = input.paneId === undefined ? undefined : draft.dock.nodes[input.paneId]
    if (input.paneId !== undefined && target?.kind !== 'pane') return
    const replace = input.replaceTab ?? (background ? undefined
      : target?.kind === 'pane' ? target.activeTabId : draft.activeId ?? undefined)
    const replacement = draft.tabs.find(tab => tab.id === replace && (tab.type === 'launcher' || input.replaceTab !== undefined))
    if (input.replaceTab !== undefined && !replacement) return
    const exact = draft.tabs.find((tab): tab is WorkbenchExternalTab => tab.type === 'external'
      && tab.kind === input.kind && tab.address === input.address)
    // dsh 的单实例类型入口按停靠栏去重。目录地址和 Coding 原有的会话级打开规则保持独立。
    const pagePane = input.replaceTab ? findTabPane(draft.dock, input.replaceTab as TabId).id
      : input.paneId ?? activeDockPaneId(draft.dock)
    const existing = input.duplicate ? undefined : input.page
      ? draft.tabs.find((tab): tab is WorkbenchExternalTab => tab.type === 'external'
        && tab.kind === input.kind && tab.address === input.address
        && findTabPane(draft.dock, tab.id as TabId).id === pagePane)
      : input.matchAddress ? exact : input.reuseAddress
        ? exact ?? (input.params === undefined ? draft.tabs.find((tab): tab is WorkbenchExternalTab =>
          tab.type === 'external' && tab.kind === input.kind && tab.address !== input.address
        && (draft.knownExternalAddresses[input.kind] ?? []).includes(tab.address)) : undefined)
        : !input.multiple ? draft.tabs.find((tab): tab is WorkbenchExternalTab =>
          tab.type === 'external' && tab.kind === input.kind) : undefined
    const index = replacement && replacement.id !== existing?.id ? draft.tabs.indexOf(replacement) : -1
    if (index >= 0) draft.tabs.splice(index, 1)
    const finish = (tab: WorkbenchExternalTab) => {
      if (input.openMode !== undefined) tab.openMode = input.openMode
      else if (tab.openMode !== undefined) tab.openMode = 'foreground'
      if (background) syncDock(draft, input.paneId)
      else selectTab(draft, tab, input.paneId, replacement?.id)
    }
    if (existing !== undefined) {
      if (existing === exact || !input.reuseAddress) {
        existing.name = input.name
        existing.address = input.address
        if (input.params === undefined) delete existing.params
        else existing.params = input.params
        existing.revision++
      }
      if (input.reuseAddress) {
        draft.knownExternalAddresses = { ...draft.knownExternalAddresses,
          [input.kind]: [...new Set([...(draft.knownExternalAddresses[input.kind] ?? []), input.address])] }
      }
      finish(existing)
      return
    }
    const id = input.multiple || input.matchAddress || input.duplicate
      || draft.tabs.some(candidate => candidate.id === externalTabId(input.kind))
      ? externalTabId(input.kind, draft.nextExternalNumber++)
      : externalTabId(input.kind)
    const tab: WorkbenchExternalTab = {
      type: 'external', id, definitionId: input.definitionId, kind: input.kind,
      name: input.name, address: input.address, revision: 0,
      ...(input.params === undefined ? {} : { params: input.params }),
    }
    if (index >= 0) draft.tabs.splice(index, 0, tab)
    else draft.tabs.push(tab)
    finish(tab)
    if (input.reuseAddress) {
      draft.knownExternalAddresses = { ...draft.knownExternalAddresses,
        [input.kind]: [...new Set([...(draft.knownExternalAddresses[input.kind] ?? []), input.address])] }
    }
  },
  syncExternalTabs: (draft, { kind, definitionId, fallback, pages, firstSeen }) => {
    const current = new Set(pages.map(page => page.address))
    const previous = new Set(draft.knownExternalAddresses[kind] ?? [])
    // 只有用户正停在共享 + 的新建入口时才按“手动新建”处理；打开边栏补的空闲入口照常接收目录里的新页面。
    const freshLauncher = draft.tabs.some(tab => tab.type === 'launcher' && tab.id === draft.activeId && tab.fresh)
    const isNewBrowserPage = (address: string) => freshLauncher && kind === 'ego-browser:watch' && !previous.has(address)
    const existing = draft.tabs.filter((tab): tab is WorkbenchExternalTab => tab.type === 'external' && tab.kind === kind)
    for (const tab of existing) {
      if (tab.address !== fallback.address && !current.has(tab.address)) workbenchActions.closeExternalTab(draft, tab.id)
    }
    // 只给首次出现的目标开标签；手动关闭的视图不会在下一次目录轮询中复活。
    for (const page of pages) {
      const tab = draft.tabs.find((candidate): candidate is WorkbenchExternalTab =>
        candidate.type === 'external' && candidate.kind === kind && candidate.address === page.address)
      if (tab !== undefined) {
        if (tab.name !== page.name) tab.name = page.name
        continue
      }
      const fallbackTab = draft.tabs.find((tab): tab is WorkbenchExternalTab =>
        tab.type === 'external' && tab.kind === kind && tab.address === fallback.address)
      if (fallbackTab !== undefined) {
        fallbackTab.address = page.address
        fallbackTab.name = page.name
        fallbackTab.params = page.params
        fallbackTab.revision++
        continue
      }
      if (previous.has(page.address) || isNewBrowserPage(page.address)) continue
      const newTab: WorkbenchExternalTab = { type: 'external', id: externalTabId(kind, draft.nextExternalNumber++),
        definitionId, kind, name: page.name, address: page.address, params: page.params, revision: 0 }
      draft.tabs.push(newTab)
      if (page.address === firstSeen && draft.activeId === null) selectTab(draft, newTab)
    }
    draft.knownExternalAddresses = { ...draft.knownExternalAddresses,
      [kind]: [...current].filter(address => !isNewBrowserPage(address)) }
    syncDock(draft)
  },
  updateExternalTab: (draft, tabId, update) => {
    const tab = draft.tabs.find((candidate): candidate is WorkbenchExternalTab => candidate.type === 'external' && candidate.id === tabId)
    if (tab === undefined) return
    tab.address = update.address
    if (update.params === undefined) delete tab.params
    else tab.params = update.params
    if (update.name !== undefined) tab.name = update.name
    tab.revision++
    syncDock(draft)
  },
  closeExternalTab: (draft, tabId) => {
    if (draft.tabs.some(tab => tab.type === 'external' && tab.id === tabId)) workbenchActions.closeTab(draft, tabId)
  },
  activateTab: (draft, id) => {
    const tab = draft.tabs.find(tab => tab.id === id)
    if (tab !== undefined) {
      selectTab(draft, tab)
    }
  },
  closeTab: (draft, id) => {
    const index = draft.tabs.findIndex(tab => tab.id === id)
    if (index < 0) return
    const pane = findTabPane(draft.dock, id as TabId)
    const inPane = pane.tabs.indexOf(id as TabId)
    const neighbor = pane.tabs[inPane + 1] ?? pane.tabs[inPane - 1]
    draft.tabs.splice(index, 1)
    syncDock(draft)
    if (draft.tabs.length === 0) {
      draft.activeId = null
      draft.view = 'menu'
      return
    }
    if (draft.activeId !== id) return
    const selected = neighbor ?? getPane(draft.dock, draft.dock.activePaneId).activeTabId
    const next = draft.tabs.find(tab => tab.id === selected) ?? draft.tabs[index] ?? draft.tabs[index - 1]
    if (next !== undefined) selectTab(draft, next)
  },
  activateFile: (draft, id) => {
    if (draft.tabs.some(tab => tab.id === id && tab.type === 'file')) workbenchActions.activateTab(draft, id)
  },
  closeFile: (draft, id) => {
    if (draft.tabs.some(tab => tab.id === id && tab.type === 'file')) workbenchActions.closeTab(draft, id)
  },
  renameFile: (draft, from, to, name) => {
    const matches = (segments: readonly string[]): boolean =>
      from.every((segment, index) => segments[index] === segment)
    const changes = new Map<TabId, TabRecord>()
    for (const tab of draft.tabs) {
      if (tab.type !== 'file' || !matches(tab.segments)) continue
      const oldId = tab.id as TabId
      tab.segments = [...to, ...tab.segments.slice(from.length)]
      tab.id = tabIdForSegments(tab.segments)
      if (draft.activeId === oldId) draft.activeId = tab.id
      if (tab.segments.length === to.length) tab.name = name
      changes.set(oldId, tabRecord(tab))
    }
    draft.dock = renameDockTabs(draft.dock, changes)
  },
  /** 删除会带走整棵子树，按同一前缀关闭预览。 */
  dropFile: (draft, segments) => {
    const matches = (candidate: readonly string[]): boolean =>
      segments.every((segment, index) => candidate[index] === segment)
    const removed = new Set(draft.tabs.filter(tab => tab.type === 'file' && matches(tab.segments)).map(tab => tab.id))
    for (const id of removed) workbenchActions.closeTab(draft, id)
  },
}

function sessionState(draft: RetainedWorkbenchState, sessionId: SessionId): WorkbenchState {
  return draft.sessions[sessionId] ??= initialWorkbenchState()
}

/**
 * 创建单个 Session 的工作台 store，供独立组件与状态测试使用。
 * @returns 包含统一标签动作的 store handle。
 */
export function createWorkbenchStore(): EngineStoreHandle<WorkbenchState, WorkbenchActions> {
  return defineStore({ init: initialWorkbenchState, actions: workbenchActions })
}

/**
 * 创建按 Session 保留内容的根级工作台 store；移除会话时删除其全部状态。
 * @returns 由根 slot 实例化、动作以 Session id 为首参的 store handle。
 */
export function createRetainedWorkbenchStore(): EngineStoreHandle<RetainedWorkbenchState, RetainedWorkbenchActions> {
  return defineStore({
    init: (): RetainedWorkbenchState => ({ sessions: {} }),
    actions: {
      arrange: (draft, id: SessionId, command: DockCommand) => { workbenchActions.arrange(sessionState(draft, id), command) },
      initSession: (draft, id: SessionId) => { sessionState(draft, id) },
      retainSessions: (draft, ids: readonly SessionId[]) => {
        const retained = new Set<string>(ids)
        if (Object.keys(draft.sessions).every(id => retained.has(id))) return
        draft.sessions = Object.fromEntries(Object.entries(draft.sessions).filter(([id]) => retained.has(id)))
      },
      closeExternalByDefinition: (draft, definitionId: string) => {
        for (const session of Object.values(draft.sessions)) {
          const ids = session.tabs.filter(tab => tab.type === 'external' && tab.definitionId === definitionId)
            .map(tab => tab.id)
          for (const id of ids) workbenchActions.closeTab(session, id)
        }
      },
      setView: (draft, id: SessionId, view: WorkbenchState['view']) => {
        workbenchActions.setView(sessionState(draft, id), view)
      },
      openFile: (draft, id: SessionId, file: OpenFileInput) => {
        workbenchActions.openFile(sessionState(draft, id), file)
      },
      openFileManager: (draft, id: SessionId) => { workbenchActions.openFileManager(sessionState(draft, id)) },
      openHistory: (draft, id: SessionId) => { workbenchActions.openHistory(sessionState(draft, id)) },
      openTerminal: (draft, id: SessionId) => { workbenchActions.openTerminal(sessionState(draft, id)) },
      openLauncher: (draft, id: SessionId) => { workbenchActions.openLauncher(sessionState(draft, id)) },
      ensureLauncher: (draft, id: SessionId) => { workbenchActions.ensureLauncher(sessionState(draft, id)) },
      openExternalTab: (draft, id: SessionId, input: OpenExternalTabInput) => {
        workbenchActions.openExternalTab(sessionState(draft, id), input)
      },
      syncExternalTabs: (draft, id: SessionId, input: SyncExternalTabsInput) => {
        workbenchActions.syncExternalTabs(sessionState(draft, id), input)
      },
      updateExternalTab: (draft, id: SessionId, tabId: string, update: UpdateExternalTabInput) => {
        workbenchActions.updateExternalTab(sessionState(draft, id), tabId, update)
      },
      closeExternalTab: (draft, id: SessionId, tabId: string) => {
        workbenchActions.closeExternalTab(sessionState(draft, id), tabId)
      },
      activateTab: (draft, id: SessionId, tabId: string) => {
        workbenchActions.activateTab(sessionState(draft, id), tabId)
      },
      closeTab: (draft, id: SessionId, tabId: string) => { workbenchActions.closeTab(sessionState(draft, id), tabId) },
      activateFile: (draft, id: SessionId, tabId: string) => {
        workbenchActions.activateFile(sessionState(draft, id), tabId)
      },
      closeFile: (draft, id: SessionId, tabId: string) => { workbenchActions.closeFile(sessionState(draft, id), tabId) },
      renameFile: (draft, id: SessionId, from: readonly string[], to: readonly string[], name: string) => {
        workbenchActions.renameFile(sessionState(draft, id), from, to, name)
      },
      dropFile: (draft, id: SessionId, segments: readonly string[]) => {
        workbenchActions.dropFile(sessionState(draft, id), segments)
      },
    },
  })
}
