/** 把 dsh 右侧栏的插件动作和 Coding 的工作台、目录及会话生命周期绑定在一起。 */
import type { SessionId } from 'coding-session/types'
import { createSnapshotStore, type ObservableSnapshot } from 'coding-client-runtime/client'
import type { ILayout } from 'coding-client-ui-layout/client'
import type { SidebarRightTabRegistry } from './sidebar-tab-registry.ts'
import type { SidebarRightDestination, SidebarRightTabInfo, SidebarRightTabSlotInject, SidebarRightTabParamsFor } from './sidebar-tab-contract.ts'
import { SidebarTabLifetimes, type SidebarRightOpenTab } from './sidebar-tab-lifetime.ts'
import { activeDockPaneId, dockPaneIds, findTabPane, getPane, type FloatRect, type PaneId,
  type TabId, type TabOpenMode, type TabRecord } from './dock.ts'
import type { WorkbenchExternalParams, WorkbenchState, createRetainedWorkbenchStore } from './store.ts'

type WorkbenchStore = ReturnType<ReturnType<typeof createRetainedWorkbenchStore>['create']>
type Layout = Pick<ILayout, 'openWorkbench' | 'closeWorkbench' | 'toggleWorkbench' | 'toggleWorkbenchFullscreen' | 'workbench'>

export interface SidebarRightPlacement {
  readonly paneId?: PaneId
  readonly preferNewPane?: boolean
  readonly revealIfOpened?: boolean
  readonly replaceTab?: TabId
  readonly openMode?: TabOpenMode
}

export interface SidebarRightOpenContentOptions {
  readonly key?: string
  readonly destination?: SidebarRightDestination
}

export type SidebarRightOpenTabOptions<K extends string = string> = SidebarRightPlacement & {
  readonly params?: SidebarRightTabParamsFor<K>
}

export type SidebarRightKindOptions = SidebarRightOpenTabOptions
export type SidebarRightOpenResourceOptions = SidebarRightOpenOptions
export type SidebarRightCloseHandler = (sessionId: SessionId, tab: TabRecord) => void

/** 快捷键捕获时的焦点，执行时重新核对会话、面板与标签。 */
export interface SidebarRightTarget {
  readonly sessionId: SessionId
  readonly paneId: PaneId
  readonly host: 'dock' | 'float'
  readonly tabId: TabId
}

/** 资源地址的路由选择和导航数据。 */
export interface SidebarRightOpenOptions extends SidebarRightPlacement {
  readonly destination?: SidebarRightDestination
  readonly kind?: string
  readonly params?: WorkbenchExternalParams
  /** 目录管理的多实例标签可按稳定资源地址复用，普通多实例仍保持每次新开。 */
  readonly reuseAddress?: boolean
  /** 指定发起新建的菜单标签，只在它仍选中时完成替换。 */
  readonly launcherId?: string
}

/** 导航现有标签时可覆盖显示标题；地址仍由调用方提供。 */
export interface SidebarRightUpdateOptions {
  readonly address: string
  readonly name?: string
  readonly params?: WorkbenchExternalParams
}

/** 根据目录同步同一类外部页面；新页面加入工作台，关闭视图不影响远端页面。 */
export interface SidebarRightSyncOptions {
  readonly kind: string
  readonly fallback: { readonly address: string; readonly name: string }
  readonly pages: readonly { readonly address: string; readonly name: string; readonly params: WorkbenchExternalParams }[]
  readonly firstSeen?: string
}

/** 提供给右栏插件的会话级标签、导航、布局和清理接口。 */
export interface ISidebarRight {
  readonly mounted: ObservableSnapshot<SessionId | undefined>
  readonly openTabs: ObservableSnapshot<readonly SidebarRightOpenTab[]>
  openResource(address: string, options?: SidebarRightOpenOptions): void
  openContent<K extends string>(kind: K, content: SidebarRightTabParamsFor<K>, options?: SidebarRightOpenContentOptions): void
  openTab<K extends string>(kind: K, options?: SidebarRightOpenTabOptions<K>): void
  registerCloseHandler(kind: string, handler: SidebarRightCloseHandler): () => void
  close(tabId: TabId): void
  hide(tabId: TabId): void
  active(): TabRecord | undefined
  isExpanded(): boolean
  toggleExpanded(): void
  isFullscreen(): boolean
  enterFullscreen(): void
  exitFullscreen(): void
  focus(tabId: TabId, options?: { readonly reveal?: boolean }): void
  split(paneId?: PaneId): PaneId | undefined
  float(tabId: TabId, rect?: FloatRect): void
  dock(paneId: PaneId): void
  openTabForSession(sessionId: SessionId, kind: string, options?: SidebarRightKindOptions): void
  openResourceForSession(sessionId: SessionId, address: string, options?: SidebarRightOpenOptions): void
  syncTabsForSession(sessionId: SessionId, options: SidebarRightSyncOptions): void
  focusTab(sessionId: SessionId, tabId: string): void
  updateTab(sessionId: SessionId, tabId: string, update: SidebarRightUpdateOptions): void
  closeTab(sessionId: SessionId, tabId: string): void
}

/**
 * 读写与渲染器相同的根 store。每个标签的异步动作始终绑定到发起会话。
 */
export class SidebarRightController implements ISidebarRight {
  private store: WorkbenchStore | undefined
  private unsubscribe: (() => void) | undefined
  private readonly attached = createSnapshotStore(false)
  private readonly closeHandlers = new Map<string, SidebarRightCloseHandler>()
  private readonly domain = new SidebarTabLifetimes(this)
  readonly openTabs = this.domain.openTabs
  readonly mounted: ObservableSnapshot<SessionId | undefined>
  private width: number | undefined

  constructor(
    private readonly registry: SidebarRightTabRegistry,
    private readonly layout: Layout,
    private readonly currentSessionId: () => SessionId | undefined,
    subscribe: (listener: () => void) => () => void,
  ) {
    this.mounted = {
      getSnapshot: () => this.attached.getSnapshot() ? currentSessionId() : undefined,
      subscribe: (listener) => {
        const offSession = subscribe(listener)
        const offSurface = this.attached.subscribe(listener)
        return () => { offSession(); offSurface() }
      },
    }
  }

  /** 绑定工作台，先同步已有记录，再对外发布可用状态。 */
  attach(store: WorkbenchStore): void {
    if (this.store === store) return
    if (this.store) this.detach()
    this.store = store
    const sync = () => { this.domain.sync(store.getSnapshot()) }
    this.unsubscribe = store.subscribe(sync)
    sync()
    this.attached.set(true)
  }

  /** 撤下工作台时，先禁止后续写入，再释放所有标签。 */
  detach(): void {
    this.unsubscribe?.()
    this.unsubscribe = undefined
    this.store = undefined
    this.attached.set(false)
    this.domain.sync({ sessions: {} })
  }

  /** 已经最大化的工作台只需切换标签。从悬浮对话打开链接仍按原有布局返回并排模式。 */
  private reveal(sessionId: SessionId): void {
    const current = this.layout.workbench(sessionId).getSnapshot()
    if (!current.open || !current.fullscreen || current.floating) this.layout.openWorkbench(sessionId)
  }

  private get actions() { return this.store?.actions }

  private state(sessionId = this.currentSessionId()): WorkbenchState | undefined {
    return sessionId === undefined ? undefined : this.store?.getSnapshot().sessions[sessionId]
  }

  private requireSession(): SessionId {
    const id = this.currentSessionId()
    if (id === undefined) throw new Error('sidebarRight: no current session')
    return id
  }

  /** 已卸载的定义会连同其保留的标签一起移除。 */
  closeDefinitionTabs(definitionId: string): void {
    this.actions?.closeExternalByDefinition(definitionId)
  }

  /**
   * 文件页与预览随实际标签关闭才释放目录，切到其他标签时保留。
   * @param sessionId 持有文件页或预览的会话。
   * @param id 标签在停靠布局中的标识。
   * @returns 与该标签共用生命周期的取消信号和操作。
   */
  fileBinding(sessionId: SessionId, id: string): Pick<SidebarRightTabInfo['tab'], 'signal' | 'actions'> {
    const { signal, tabActions } = this.domain.occurrence(sessionId, { id: id as TabId })
    return { signal, actions: tabActions }
  }

  /** 绑定正文与标题的共同 Hook。标题在非活动标签上仍然可见。 */
  slotInject(title: boolean): SidebarRightTabSlotInject {
    return { hooks: { tabInfo: ({ sessionId }, owner) => () => {
      const state = this.state(sessionId)
      const id = owner.tab.id as TabId
      const record = state?.dock.tabs[id]
      if (!state || !record) throw new Error(`sidebarRight: missing tab "${id}"`)
      const pane = findTabPane(state.dock, id)
      const { signal, tabActions } = this.domain.occurrence(sessionId, record)
      const { open, fullscreen } = this.layout.workbench(sessionId).getSnapshot()
      return {
        ...owner,
        sidebar: { expanded: open, fullscreen },
        panel: { id: pane.id, isFloating: pane.host === 'float' },
        tab: {
          ...owner.tab, ...record, signal, actions: tabActions,
          visible: title ? open || pane.host === 'float' : owner.shown,
          navigation: { address: owner.tab.address, params: owner.tab.params, revision: owner.tab.revision,
            ...owner.tab.openMode === undefined ? {} : { openMode: owner.tab.openMode } },
        },
      }
    } } }
  }

  /** 指定资源地址在默认情况下复用同类型的已打开标签。 */
  openResource(address: string, options: SidebarRightOpenOptions = {}): void {
    this.openResourceIn(this.requireSession(), address, options)
  }

  /** 相同 key 可重新导航到同一内容；没有 key 的调用拥有独立资源地址。 */
  openContent<K extends string>(kind: K, content: SidebarRightTabParamsFor<K>, options: SidebarRightOpenContentOptions = {}): void {
    const address = `sidebar://${kind}/content/${encodeURIComponent(options.key ?? crypto.randomUUID())}`
    this.openResource(address, { kind, params: content,
      ...options.destination === undefined ? {} : { destination: options.destination } })
  }

  /** 打开当前会话中的页面类型。 */
  openTab<K extends string>(kind: K, options: SidebarRightOpenTabOptions<K> = {}): void {
    this.openTabIn(this.requireSession(), kind, options)
  }

  /** 多实例页面各自获得地址，目录型页面保留 Coding 的稳定目标地址。 */
  openTabIn(sessionId: SessionId, kind: string, options: SidebarRightKindOptions = {}): TabId | undefined {
    const definition = this.registry.get(kind)
    if (!definition) throw new Error(`sidebarRight: no tab type is registered as "${kind}"`)
    const address = definition.reuseAddress ? `sidebar://${encodeURIComponent(kind)}`
      : `sidebar://${kind}${definition.multiple ? `/${crypto.randomUUID()}` : ''}`
    return this.place(sessionId, address, { ...options, kind }, 'page')
  }

  /** 原有入口允许调用方在不切换会话的情况下操纵工作台。 */
  openTabForSession(sessionId: SessionId, kind: string, options: SidebarRightKindOptions = {}): void {
    this.openResourceForSession(sessionId, `sidebar://${encodeURIComponent(kind)}`, { kind, ...options })
  }

  /** 指定会话中的资源路由，避免异步回调打开到另一个会话。 */
  openResourceIn(sessionId: SessionId, address: string, options: SidebarRightOpenOptions = {}): void {
    this.place(sessionId, address, options, 'resource')
  }

  /** 在指定 Session 的工作台打开或激活一个文件标签；工作台未挂载时返回 false。 */
  openFileForSession(
    sessionId: SessionId,
    file: { readonly name: string; readonly segments: readonly string[] },
  ): boolean {
    const actions = this.actions
    if (actions === undefined) return false
    actions.openFile(sessionId, file)
    this.reveal(sessionId)
    return true
  }

  /** 在指定 Session 打开或激活文件管理器标签；工作台未挂载时返回 false。 */
  openFileManagerForSession(sessionId: SessionId): boolean {
    const actions = this.actions
    if (actions === undefined) return false
    actions.openFileManager(sessionId)
    this.reveal(sessionId)
    return true
  }

  /** 根据地址或显式 kind 路由并选中标签，随后展示该 Session 的工作台。 */
  openResourceForSession(sessionId: SessionId, address: string, options: SidebarRightOpenOptions = {}): void {
    this.place(sessionId, address, options, 'legacy')
  }

  private place(
    sessionId: SessionId, address: string, options: SidebarRightOpenOptions, mode: 'resource' | 'page' | 'legacy',
  ): TabId | undefined {
    const actions = this.requireActions()
    const claim = this.registry.claim(address, options.kind)
    const definition = this.registry.get(claim.kind)
    if (!definition) throw new Error(`sidebarRight: tab kind "${claim.kind}" disappeared`)
    const previous = this.state(sessionId)
    if (options.launcherId !== undefined && previous?.activeId !== options.launcherId) return
    const before = previous?.dock
    if (options.replaceTab !== undefined && !before?.tabs[options.replaceTab]) return
    let paneId = options.paneId
    if (paneId && before?.nodes[paneId]?.kind !== 'pane') return
    if (paneId && before && getPane(before, paneId).host === 'float') paneId = undefined
    const background = options.openMode !== undefined && options.openMode !== 'foreground' && options.replaceTab === undefined
    const existing = before && Object.values(before.tabs).find(tab => tab.kind === claim.kind && tab.contentId === claim.contentId)
    if (!background && options.preferNewPane && !options.replaceTab && (!existing || options.revealIfOpened === false)) {
      paneId = this.splitIn(sessionId, paneId) ?? paneId
    }
    if (options.replaceTab && before) {
      const replaced = before.tabs[options.replaceTab]
      if (replaced && replaced !== existing) this.closeHandlers.get(replaced.kind)?.(sessionId, replaced)
    }
    actions.openExternalTab(sessionId, {
      definitionId: definition.id, kind: claim.kind, name: claim.title, address: claim.contentId,
      ...options.params === undefined ? {} : { params: options.params },
      ...options.launcherId === undefined ? {} : { launcherId: options.launcherId },
      ...definition.multiple === undefined ? {} : { multiple: definition.multiple },
      ...definition.multiple && (definition.reuseAddress || options.reuseAddress) ? { reuseAddress: true } : {},
      ...paneId === undefined ? {} : { paneId },
      ...options.replaceTab === undefined ? {} : { replaceTab: options.replaceTab },
      ...options.openMode === undefined ? {} : { openMode: options.replaceTab ? 'foreground' : options.openMode },
      ...mode === 'page' && !definition.multiple ? { page: true } : {},
      ...mode === 'resource' ? { matchAddress: true, duplicate: options.revealIfOpened === false } : {},
    })
    const state = this.state(sessionId)
    const tabId = background ? Object.values(state?.dock.tabs ?? {}).findLast(tab =>
      tab.contentId === claim.contentId && tab.kind === claim.kind)?.id : state?.activeId as TabId | undefined
    if (!tabId) return
    const replaced = options.replaceTab !== undefined && before ? findTabPane(before, options.replaceTab) : undefined
    if (options.destination === 'float' || (replaced?.host === 'float' && !existing)) {
      actions.arrange(sessionId, { type: 'float', tabId, ...replaced?.rect ? { rect: replaced.rect } : {} })
    } else if (!background && state && findTabPane(state.dock, tabId).host !== 'float') {
      this.reveal(sessionId)
    }
    return tabId
  }

  /** 只在已挂载的工作台中同步目录，不改变用户当前选中的功能标签。 */
  syncTabsForSession(sessionId: SessionId, options: SidebarRightSyncOptions): void {
    const definition = this.registry.get(options.kind)
    if (definition === undefined || !definition.multiple || this.actions === undefined) return
    this.actions.syncExternalTabs(sessionId, { ...options, definitionId: definition.id })
  }

  /** 只聚焦已存在的标签；store 对已关闭的 id 保持幂等。 */
  focusTab(sessionId: SessionId, tabId: string): void {
    this.requireActions().activateTab(sessionId, tabId)
    this.reveal(sessionId)
  }

  /** 更新已存在的第三方标签，不影响同一 Session 的内置标签。 */
  updateTab(sessionId: SessionId, tabId: string, update: SidebarRightUpdateOptions): void {
    this.requireActions().updateExternalTab(sessionId, tabId, update)
  }

  /** 关闭前允许插件保存状态，抛错时保留原标签。 */
  registerCloseHandler(kind: string, handler: SidebarRightCloseHandler): () => void {
    if (this.closeHandlers.has(kind)) throw new Error(`sidebarRight: close handler already registered for ${kind}`)
    this.closeHandlers.set(kind, handler)
    return () => { if (this.closeHandlers.get(kind) === handler) this.closeHandlers.delete(kind) }
  }

  /** 兼容原有只关闭外部标签的入口。 */
  closeTab(sessionId: SessionId, tabId: string): void {
    if (this.state(sessionId)?.tabs.some(tab => tab.type === 'external' && tab.id === tabId)) {
      this.closeIn(sessionId, tabId as TabId)
    }
  }

  /** 对已经关闭或已被回收的会话幂等。 */
  closeIn(sessionId: SessionId, tabId: TabId): void {
    const tab = this.state(sessionId)?.dock.tabs[tabId]
    if (!tab) return
    this.closeHandlers.get(tab.kind)?.(sessionId, tab)
    this.actions?.closeTab(sessionId, tabId)
  }

  close(tabId: TabId): void { this.closeIn(this.requireSession(), tabId) }

  hide(tabId: TabId): void {
    const layout = this.state()?.dock
    if (!layout?.tabs[tabId]) return
    if (findTabPane(layout, tabId).host === 'float') this.close(tabId)
    else if (this.isExpanded()) this.layout.closeWorkbench(this.requireSession())
  }

  active(): TabRecord | undefined {
    const state = this.state()
    return state?.activeId ? state.dock.tabs[state.activeId as TabId] : undefined
  }

  tabsIn(sessionId: SessionId): readonly TabRecord[] {
    return Object.values(this.state(sessionId)?.dock.tabs ?? {})
  }

  isExpanded(): boolean {
    const id = this.mounted.getSnapshot()
    return id !== undefined && this.layout.workbench(id).getSnapshot().open
  }

  toggleExpanded(): void { this.layout.toggleWorkbench(this.requireSession()) }

  isFullscreen(): boolean {
    return this.isExpanded() && this.layout.workbench(this.requireSession()).getSnapshot().fullscreen
  }

  enterFullscreen(): void {
    if (!this.isExpanded()) this.reveal(this.requireSession())
    if (!this.isFullscreen()) this.layout.toggleWorkbenchFullscreen(this.requireSession())
  }

  exitFullscreen(): void {
    if (this.isFullscreen()) this.layout.toggleWorkbenchFullscreen(this.requireSession())
  }

  focus(tabId: TabId, options: { readonly reveal?: boolean } = {}): void {
    const sessionId = this.requireSession()
    if (!this.state(sessionId)?.dock.tabs[tabId]) return
    this.actions?.activateTab(sessionId, tabId)
    if (options.reveal) this.reveal(sessionId)
  }

  /** 记录实际可用宽度；未完成首次测量时不阻止插件发起分栏。 */
  measure(width: number): void { this.width = width }

  private splitIn(sessionId: SessionId, paneId?: PaneId): PaneId | undefined {
    const before = this.state(sessionId)?.dock
    if (!before || (this.width !== undefined && this.width < 640)) return
    this.actions?.arrange(sessionId, { type: 'split', paneId: paneId ?? activeDockPaneId(before) })
    const after = this.state(sessionId)?.dock
    if (!after) return
    return dockPaneIds(after).find(id => !before.nodes[id])
  }

  split(paneId?: PaneId): PaneId | undefined {
    const id = this.requireSession()
    const pane = this.splitIn(id, paneId)
    if (pane) this.reveal(id)
    return pane
  }

  float(tabId: TabId, rect?: FloatRect): void {
    this.requireActions().arrange(this.requireSession(), { type: 'float', tabId, ...rect ? { rect } : {} })
  }

  dock(paneId: PaneId): void {
    const id = this.requireSession()
    const pane = this.state(id)?.dock.nodes[paneId]
    if (pane?.kind !== 'pane' || pane.host !== 'float') return
    this.requireActions().arrange(id, { type: 'dock', paneId })
    this.reveal(id)
  }

  /** 只有当前面板的活动标签能接收快捷键。 */
  commandTarget(element: Element | null = document.activeElement): SidebarRightTarget | undefined {
    const sessionId = this.mounted.getSnapshot()
    if (!sessionId) return
    const layout = this.state(sessionId)?.dock
    if (!layout) return
    const location = element?.closest<HTMLElement>('[data-dockkit-pane],[data-dockkit-float]')
    const paneId = (location?.dataset.dockkitPane ?? location?.dataset.dockkitFloat ?? layout.activePaneId) as PaneId
    const pane = layout.nodes[paneId]
    if (pane?.kind !== 'pane' || !pane.activeTabId) return
    return { sessionId, paneId, tabId: pane.activeTabId, host: pane.host }
  }

  openTabFromTarget(kind: string, target: SidebarRightTarget): void {
    if (this.mounted.getSnapshot() !== target.sessionId) return
    const state = this.state(target.sessionId)
    const pane = state?.dock.nodes[target.paneId]
    if (!state || pane?.kind !== 'pane' || pane.activeTabId !== target.tabId) return
    this.openTabIn(target.sessionId, kind, { paneId: target.paneId })
  }

  /** 刷新请求只交给仍存活的标签最后一个命令绑定。 */
  refresh(sessionId: SessionId, tabId: string): boolean {
    const tab = this.state(sessionId)?.dock.tabs[tabId as TabId]
    if (!tab) return false
    const { refresh } = this.domain.occurrence(sessionId, tab).commands
    if (!refresh) return false
    refresh()
    return true
  }

  private requireActions(): WorkbenchStore['actions'] {
    if (this.actions === undefined) {
      throw new Error('sidebarRight: workbench actions are not wired (workbench entry not mounted)')
    }
    return this.actions
  }
}
