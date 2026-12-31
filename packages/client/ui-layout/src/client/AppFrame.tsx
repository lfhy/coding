/**
 * 应用固定布局壳：导航栏占左列，对话与右侧详情／工作台占上方主区域，
 * 工作台底栏横跨两个主内容列。所有 slot 始终在固定树位置渲染，视觉关闭只
 * 改变网格尺寸、可见性和 inert 状态，不销毁占用者。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import type { HostObservable, InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime, PropsStore } from 'coding-client-ui-slots'
import type { ThemeSnapshot } from 'coding-client-ui-theme/client'
import { IconChevronUpOutline14 } from 'coding-client-ui-icons'
import type { SessionId } from 'coding-session/types'
import type { WorkbenchLayoutSnapshot } from './service.ts'
import {
  computeColumns,
  computePageAssistant,
  computeWorkbenchBottom,
  computeWorkbenchColumns,
  DETAILS_MAX,
  DETAILS_MIN,
  PAGE_ASSISTANT_MAX,
  PAGE_ASSISTANT_MIN,
  PAGE_BODY_MIN,
  SIDEBAR_AUTO_COLLAPSE,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  WORKBENCH_BOTTOM_DEFAULT,
  WORKBENCH_BOTTOM_MAX,
  WORKBENCH_BOTTOM_MIN,
  WORKBENCH_CONVERSATION_MIN,
  WORKBENCH_DEFAULT,
  WORKBENCH_MAX,
  WORKBENCH_MIN,
} from './columns.ts'
import type { createLayoutStore } from './stores.ts'
import type { PageRoute } from './stores.ts'
import type { FloatingDock } from './floating-dock.ts'
import { CONVERSATION_COLUMN_ID, ConversationColumn, hasInnerPopup } from './ConversationColumn.tsx'
import { DragHandle } from './DragHandle.tsx'
import css from './AppFrame.module.css'

/** AppFrame 向布局服务回报当前会话工作台投影的注入面。 */
export interface AppFrameInjected {
  /** 归还页面打开前的会话；会话列表已失效时由调用方直接丢弃请求。 */
  restoreConversation: (sessionId: SessionId) => void
  /** 发布布局当前页面供侧栏入口回显。 */
  publishPage: (page: PageRoute | null) => void
  /** 发布当前会话的工作台状态。 */
  publishWorkbench: (sessionId: SessionId | undefined, state: WorkbenchLayoutSnapshot) => void
  /** 清理已离开会话列表的工作台状态源。 */
  retainWorkbenchViews: (sessionIds: readonly SessionId[]) => void
  /** 解析会话所属的工作区键，供尺寸与底栏使用。 */
  workspaceKeyOf: (sessionId: SessionId) => string
  hooks: {
    /** 当前主题快照，供外层导航按生效明暗更新入口图标。 */
    theme: HostObservable<ThemeSnapshot>
    /** 独立页助手是否存在「新对话」入口；为真时手势交给 startPageConversation。 */
    pageConversation: HostObservable<boolean>
  }
  /** 切换到外层明暗按钮指定的内置偏好。 */
  setTheme: (id: 'light' | 'dark' | 'system') => void
  /** 打开设置里的主题外观分区；设置外壳未挂载时无动作。 */
  openThemeAppearance: () => void
  /** 发起独立页助手的「新对话」；页面插件未登记入口时无动作。 */
  startPageConversation: () => void
}

/** AppFrame 的框架派生 props。 */
export type AppFrameProps =
  & PropsRuntime<'root'>
  & PropsRenderSlots<'sidebar' | 'conversation' | 'details' | 'workbench' | 'workbench.bottom' | 'shell.overlay' | 'shell.page'>
  & PropsStore<ReturnType<typeof createLayoutStore>>
  & InjectFace<AppFrameInjected>
  & PropsLocale<'layout'>

const SIDEBAR_ID = 'dsh-layout-sidebar'
const DETAILS_ID = 'dsh-layout-details'
const WORKBENCH_ID = 'dsh-layout-workbench'
const WORKBENCH_BOTTOM_ID = 'dsh-layout-workbench-bottom'
const FLOATING_GAP = 12

interface SurfaceProps {
  children?: ReactNode
  hidden: boolean
}

/** 内层侧栏列；独立主内容页打开时随页面隐藏，页面关闭后按用户的栏宽偏好恢复。 */
function SidebarColumn({ children, hidden, covered }: SurfaceProps & { covered: boolean }) {
  const hiddenAttributes = hidden || covered ? { 'aria-hidden': true, inert: '' } as const : {}
  return (
    <div
      id={SIDEBAR_ID}
      className={css.sidebarCol}
      data-hidden={hidden || undefined}
      {...hiddenAttributes}
    >
      {children}
    </div>
  )
}

/** 详情列；关闭时保持挂载。 */
function DetailsColumn({ children, hidden }: SurfaceProps) {
  const hiddenAttributes = hidden ? { 'aria-hidden': true, inert: '' } as const : {}
  return (
    <div
      id={DETAILS_ID}
      className={css.detailsCol}
      data-hidden={hidden || undefined}
      {...hiddenAttributes}
    >
      {children}
    </div>
  )
}

/** 工作台在网格和抽屉间切换时复用同一列，避免终端和原生浏览器重挂载。 */
function WorkbenchColumn({ children, hidden, drawer, label, onDismiss }: SurfaceProps & {
  drawer: boolean
  label: string
  onDismiss: () => void
}) {
  const hiddenAttributes = hidden ? { 'aria-hidden': true, inert: '' } as const : {}
  const column = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = column.current
    if (!drawer || !node) return
    if (!node.contains(document.activeElement)) node.focus({ preventScroll: true })
    // 内层文件树在 document 消费 Escape。等它、菜单和对话框先处理完，终端保留自己的按键。
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing
        || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      const target = event.target
      if (target instanceof Element && target !== document.body && !node.contains(target)) return
      if (target instanceof Element && target.closest('[data-terminal-screen]')) return
      if (hasInnerPopup(node, target)) return
      event.preventDefault()
      onDismiss()
    }
    window.addEventListener('keydown', dismiss)
    return () => { window.removeEventListener('keydown', dismiss) }
  }, [drawer, onDismiss])
  return (
    <div
      ref={column}
      id={WORKBENCH_ID}
      className={css.workbenchCol}
      role={drawer ? 'dialog' : undefined}
      aria-label={drawer ? label : undefined}
      tabIndex={drawer ? -1 : undefined}
      data-hidden={hidden || undefined}
      {...hiddenAttributes}
    >
      {children}
    </div>
  )
}

/** 工作台底栏；关闭时保持挂载并退出可访问树。 */
function WorkbenchBottom({ children, hidden }: SurfaceProps) {
  const hiddenAttributes = hidden ? { 'aria-hidden': true, inert: '' } as const : {}
  return (
    <div
      id={WORKBENCH_BOTTOM_ID}
      className={css.bottomCol}
      data-hidden={hidden || undefined}
      {...hiddenAttributes}
    >
      {children}
    </div>
  )
}

/** 工作区没有尺寸偏好时，`width` 为 0 由求解器按 1:2 分配主内容。 */
const WORKBENCH_FALLBACK = {
  width: WORKBENCH_DEFAULT,
  bottomOpen: false,
  bottomHeight: WORKBENCH_BOTTOM_DEFAULT,
}

/**
 * 固定工作台布局壳。
 * @param props 根布局的渲染能力和状态，抽屉显隐通过 onDrawerChange 同步给窗口导航。
 * @returns 保持各个面板挂载的布局网格。
 */
export function AppFrame({
  useStore,
  useSessions,
  actions,
  renderSlot,
  publishWorkbench,
  retainWorkbenchViews,
  publishPage,
  restoreConversation,
  workspaceKeyOf,
  startPageConversation,
  usePageConversation,
  onDrawerChange,
  t,
}: AppFrameProps & { onDrawerChange?: (visible: boolean) => void }) {
  const rootPanels = useStore(state => state)
  const activeSession = useSessions((state) => {
    const current = state.current
    return current !== undefined && state.byId[current] !== undefined ? current : undefined
  })
  const activeTitle = useSessions((state) => {
    const current = state.current
    return current === undefined ? undefined : state.byId[current]?.displayTitle
  })
  const welcomeSession = useSessions((state) => {
    const current = state.current
    return current === undefined || state.byId[current]?.blank === true
  })
  const activeBlank = useSessions((state) => {
    const current = state.current
    return current !== undefined && state.byId[current]?.blank === true
  })
  const liveSessionIds = useSessions(state => state.ids)
  const page = rootPanels.page
  const pageVisible = page !== null && page.sessionId === activeSession && liveSessionIds.includes(page.sessionId)
  useEffect(() => { publishPage(pageVisible ? page : null) }, [page, pageVisible, publishPage])
  const conversationReturn = rootPanels.conversationReturn
  useLayoutEffect(() => {
    if (conversationReturn === null) return
    actions.acknowledgeConversationReturn(conversationReturn.seq)
    // 导航选中其他会话、来源已经移除，或目标不存在时，不得以旧请求抢回用户当前选择。
    if (activeSession !== conversationReturn.from || !liveSessionIds.includes(conversationReturn.sessionId)) return
    restoreConversation(conversationReturn.sessionId)
  }, [actions, activeSession, conversationReturn, liveSessionIds, restoreConversation])
  useEffect(() => {
    if (page !== null && !pageVisible) actions.discardPage()
  }, [actions, page, pageVisible])
  const activeKey = activeSession === undefined ? undefined : workspaceKeyOf(activeSession)
  const panels = (activeKey === undefined ? undefined : rootPanels.workbench[activeKey]) ?? WORKBENCH_FALLBACK
  const right = activeSession === undefined ? undefined : rootPanels.rightWorkbench[activeSession]
  const frameRef = useRef<HTMLDivElement | null>(null)
  const [viewport, setViewport] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }))

  const lastSession = useRef(activeSession)
  useLayoutEffect(() => {
    if (activeSession === undefined) return
    if (lastSession.current !== undefined && lastSession.current !== activeSession) actions.closeDetails()
    lastSession.current = activeSession
  }, [actions, activeSession])

  // 工作台布局与 Session 生命周期绑定；离开会话列表时同步释放瞬时状态与页头投影。
  useEffect(() => {
    // 由路由直达的子会话可能不在列表中，但在它仍被选中时需要保留布局。
    const retained = activeSession !== undefined && !liveSessionIds.includes(activeSession)
      ? [...liveSessionIds, activeSession] : liveSessionIds
    actions.retainWorkbenchSessions(retained.map(workspaceKeyOf), retained)
    retainWorkbenchViews(retained)
  }, [actions, activeSession, liveSessionIds, retainWorkbenchViews, workspaceKeyOf])

  useLayoutEffect(() => {
    const element = frameRef.current
    /* v8 ignore next -- frame 容器始终渲染，layout effect 执行时 ref 必定存在。 */
    if (element === null) return
    let pending: number | null = null
    const measure = () => {
      const rect = element.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      setViewport(current => current.width === rect.width && current.height === rect.height
        ? current
        : { width: rect.width, height: rect.height })
    }
    measure()
    const observer = new ResizeObserver(() => {
      pending ??= requestAnimationFrame(() => {
        pending = null
        measure()
      })
    })
    observer.observe(element)
    return () => {
      observer.disconnect()
      if (pending !== null) cancelAnimationFrame(pending)
    }
  }, [])

  const narrow = viewport.width < SIDEBAR_AUTO_COLLAPSE
  useEffect(() => { actions.setNarrow(narrow) }, [actions, narrow])

  const workbenchShown = right !== undefined && rootPanels.details === 0
  const workbenchMaximized = workbenchShown && right.fullscreen
  // 导航栏只服从自身开关和响应式断点；工作台不隐式抢占会话导航。
  const sidebarCollapsed = narrow ? !rootPanels.narrowExpanded : rootPanels.sidebar === 0
  const sidebarPreference = sidebarCollapsed
    ? 0
    : rootPanels.sidebar === 0 ? rootPanels.sidebarExpandedWidth : rootPanels.sidebar

  const detailsColumns = computeColumns(
    viewport.width,
    sidebarPreference,
    activeSession === undefined || activeBlank || workbenchShown ? 0 : rootPanels.details,
  )
  const workbenchColumns = computeWorkbenchColumns(
    viewport.width,
    sidebarPreference,
    panels.width,
    workbenchMaximized,
  )
  const { drawerWidth } = workbenchColumns
  const drawer = workbenchShown && drawerWidth !== undefined
  const drawerVisible = drawer && !pageVisible
  // 主导航在网格外，需与会话列表同时退出焦点顺序。
  useLayoutEffect(() => { onDrawerChange?.(drawerVisible) }, [drawerVisible, onDrawerChange])
  const welcomeActionsVisible = welcomeSession && !workbenchMaximized && !drawer
  const dismissDrawer = useCallback(() => {
    if (activeSession !== undefined) actions.closeWorkbench(activeSession)
  }, [actions, activeSession])
  const drawerSession = useRef<SessionId>()
  useLayoutEffect(() => {
    const previous = drawerSession.current
    drawerSession.current = drawerVisible ? activeSession : undefined
    if (previous === undefined || previous !== activeSession || pageVisible || workbenchShown) return
    frameRef.current?.querySelector<HTMLElement>(`button[aria-controls="${WORKBENCH_ID}"]:enabled`)?.focus({ preventScroll: true })
  }, [drawerVisible, activeSession, pageVisible, workbenchShown])
  const sidebarWidth = workbenchShown ? workbenchColumns.sidebar : detailsColumns.sidebar
  // 助手宽度先按用户偏好求解：正文下限不够时改抽屉，够用时按剩余空间收窄。
  const assistant = computePageAssistant(viewport.width - sidebarWidth, rootPanels.pageAssistantWidth)
  const hasPageAssistant = pageVisible && rootPanels.pageAssistant !== null
  const assistantOpen = hasPageAssistant && (rootPanels.pageAssistant === 'auto' ? assistant.docked : rootPanels.pageAssistant === true)
  const assistantMode = assistantOpen ? (assistant.docked ? 'dock' : 'drawer') : null
  const assistantWidth = assistant.width
  const pageRef = useRef<HTMLDivElement>(null)
  const restoreAssistantFocus = useRef(false)
  const closePage = useCallback(() => { actions.closePage() }, [actions])
  const toggleAssistant = () => { actions.setPageAssistant(!assistantOpen) }
  const pageConversationAvailable = usePageConversation(available => available)
  const closeAssistant = () => {
    restoreAssistantFocus.current = true
    actions.setPageAssistant(false)
  }
  useLayoutEffect(() => {
    if (assistantOpen || !restoreAssistantFocus.current) return
    restoreAssistantFocus.current = false
    pageRef.current?.querySelector<HTMLElement>(`[aria-controls="${CONVERSATION_COLUMN_ID}"]`)?.focus({ preventScroll: true })
  }, [assistantOpen])
  const detailsWidth = workbenchShown ? 0 : detailsColumns.details
  const workbenchWidth = workbenchShown ? workbenchColumns.workbench : 0
  const rightWidth = detailsWidth + workbenchWidth
  const bottomRequested = activeSession !== undefined && (rootPanels.details === 0 || activeBlank) && panels.bottomOpen
  const [conversationMin, setConversationMin] = useState(0)
  const reserveChat = bottomRequested && !pageVisible && !workbenchMaximized && !activeBlank
  const topMin = reserveChat ? conversationMin : 0
  const bottomHeight = computeWorkbenchBottom(
    viewport.height,
    panels.bottomHeight,
    bottomRequested,
    topMin,
  )
  const bottomShown = bottomRequested && bottomHeight > 0
  const floatingEligible = workbenchMaximized && !pageVisible
  const [floatingSession, setFloatingSession] = useState<SessionId | undefined>()
  const [floatingDock, setFloatingDock] = useState<FloatingDock>('center')
  const dockSession = useRef(activeSession)
  const floatingOpen = floatingEligible && floatingSession === activeSession
  const launcherRef = useRef<HTMLButtonElement | null>(null)
  const minimizeRef = useRef(false)

  useLayoutEffect(() => {
    if (dockSession.current === activeSession) return
    dockSession.current = activeSession
    setFloatingDock('center')
  }, [activeSession])

  useLayoutEffect(() => {
    if (floatingSession !== undefined && (!floatingEligible || floatingSession !== activeSession)) {
      setFloatingSession(undefined)
    }
  }, [activeSession, floatingEligible, floatingSession])

  useLayoutEffect(() => {
    if (minimizeRef.current && !floatingOpen) {
      minimizeRef.current = false
      launcherRef.current?.focus()
    }
  }, [floatingOpen])

  const minimizeConversation = useCallback(() => {
    minimizeRef.current = true
    setFloatingSession(undefined)
  }, [])

  const conversationRequest = rootPanels.conversationRequest
  useLayoutEffect(() => {
    if (conversationRequest === null) return
    actions.acknowledgeConversationRequest(conversationRequest.seq)
    if (conversationRequest.sessionId !== activeSession || !liveSessionIds.includes(conversationRequest.sessionId)) return
    if (pageVisible) actions.closePage()
    if (workbenchMaximized) setFloatingSession(activeSession)
    else if (drawer) actions.closeWorkbench(activeSession)
  }, [actions, activeSession, conversationRequest, liveSessionIds, pageVisible, workbenchMaximized, drawer])

  useLayoutEffect(() => {
    publishWorkbench(activeSession, {
      open: workbenchShown,
      fullscreen: workbenchMaximized,
      bottomOpen: bottomRequested,
      // 浮窗压在工作台内容之上：桌面端原生页面据此让位，DOM 层才谈得上层级。
      floating: floatingOpen,
    })
  }, [activeSession, bottomRequested, floatingOpen, publishWorkbench, workbenchMaximized, workbenchShown])

  const geometry = useRef({ sidebarWidth, detailsWidth, workbenchWidth, bottomHeight, assistantWidth })
  geometry.current = { sidebarWidth, detailsWidth, workbenchWidth, bottomHeight, assistantWidth }
  const sidebarBase = useRef(0)
  const detailsBase = useRef(0)
  const workbenchBase = useRef(0)
  const bottomBase = useRef(0)
  const assistantBase = useRef(0)
  const [dragging, setDragging] = useState(false)
  const onDragEnd = useCallback(() => { setDragging(false) }, [])
  const onSidebarStart = useCallback(() => { sidebarBase.current = geometry.current.sidebarWidth; setDragging(true) }, [])
  const onDetailsStart = useCallback(() => { detailsBase.current = geometry.current.detailsWidth; setDragging(true) }, [])
  const onWorkbenchStart = useCallback(() => { workbenchBase.current = geometry.current.workbenchWidth; setDragging(true) }, [])
  const onBottomStart = useCallback(() => { bottomBase.current = geometry.current.bottomHeight; setDragging(true) }, [])
  const onSidebarDrag = useCallback((delta: number) => { actions.setSidebar(sidebarBase.current + delta) }, [actions])
  const onDetailsDrag = useCallback((delta: number) => { actions.setDetails(detailsBase.current - delta) }, [actions])
  const onAssistantStart = useCallback(() => { assistantBase.current = geometry.current.assistantWidth; setDragging(true) }, [])
  const onAssistantDrag = useCallback((delta: number) => {
    actions.setPageAssistantWidth(assistantBase.current - delta)
  }, [actions])
  // 拖拽过程中不跨进抽屉模式，否则会卸载正在捕获指针的分隔条。
  const workbenchMax = Math.min(WORKBENCH_MAX, Math.floor(viewport.width - sidebarWidth - WORKBENCH_CONVERSATION_MIN))
  const setWorkbench = useCallback((value: number) => {
    if (activeKey !== undefined) actions.setWorkbench(activeKey, Math.min(value, workbenchMax))
  }, [actions, activeKey, workbenchMax])
  const onWorkbenchDrag = useCallback((delta: number) => { setWorkbench(workbenchBase.current - delta) }, [setWorkbench])
  const onBottomDrag = useCallback((delta: number) => {
    if (activeKey !== undefined) actions.setWorkbenchBottom(activeKey, bottomBase.current - delta)
  }, [actions, activeKey])
  const nudgeSidebar = useCallback((delta: number) => { actions.setSidebar(geometry.current.sidebarWidth + delta) }, [actions])
  const nudgeDetails = useCallback((delta: number) => { actions.setDetails(geometry.current.detailsWidth - delta) }, [actions])
  const nudgeAssistant = useCallback((delta: number) => {
    actions.setPageAssistantWidth(geometry.current.assistantWidth - delta)
  }, [actions])
  const setAssistantWidth = useCallback((value: number) => { actions.setPageAssistantWidth(value) }, [actions])
  const nudgeWorkbench = useCallback((delta: number) => {
    setWorkbench(geometry.current.workbenchWidth + delta)
  }, [setWorkbench])
  const nudgeBottom = useCallback((delta: number) => {
    if (activeKey !== undefined) actions.setWorkbenchBottom(activeKey, geometry.current.bottomHeight - delta)
  }, [actions, activeKey])
  const setWorkbenchBottom = useCallback((value: number) => {
    if (activeKey !== undefined) actions.setWorkbenchBottom(activeKey, value)
  }, [actions, activeKey])
  return (
    <div
      ref={frameRef}
      className={css.frame}
      data-window-frame
      style={{
        // 独立页覆盖整行时保留对话侧栏的网格宽度；返回对话不会从零宽重新展开。
        gridTemplateColumns: `${sidebarWidth}px minmax(0, 1fr) ${rightWidth}px`,
        gridTemplateRows: `minmax(0, 1fr) ${bottomHeight}px`,
        '--layout-sidebar-width': `${sidebarWidth}px`,
        '--layout-bottom-height': `${bottomHeight}px`,
        '--layout-floating-edge': `${FLOATING_GAP}px`,
        '--layout-page-assistant-width': `${assistantWidth}px`,
        '--layout-workbench-drawer-width': drawerVisible ? `${drawerWidth}px` : undefined,
      } as CSSProperties}
      data-sidebar-collapsed={sidebarCollapsed || undefined}
      data-details-collapsed={detailsWidth === 0 || undefined}
      data-workbench-shown={workbenchShown || undefined}
      data-workbench-fullscreen={workbenchMaximized || undefined}
      data-workbench-drawer={drawerVisible || undefined}
      data-floating-dock={floatingDock}
      data-bottom-open={bottomShown || undefined}
      data-dragging={dragging || undefined}
      data-page-open={pageVisible || undefined}
    >
      <SidebarColumn hidden={pageVisible} covered={drawerVisible}>
        {renderSlot('sidebar', { collapsed: sidebarCollapsed, width: sidebarWidth, welcomeActionsVisible })}
      </SidebarColumn>
      {pageVisible && (
        <div ref={pageRef} className={css.pageCol} data-shell-page data-page-assistant={assistantMode ?? undefined}
          {...(assistantMode === 'drawer' ? { 'aria-hidden': true, inert: '' } as const : {})}>
          {renderSlot('shell.page', {
            closePage,
            sidebarCollapsed,
            sidebarWidth,
            assistantOpen,
            assistantPanelId: CONVERSATION_COLUMN_ID,
            toggleAssistant,
          }, { entryKey: page.kind })}
        </div>
      )}
      {assistantMode === 'drawer' && <div className={css.assistantMask} aria-hidden="true" onClick={closeAssistant} />}
      <ConversationColumn
        hidden={(workbenchMaximized || pageVisible) && !floatingOpen && !assistantOpen}
        covered={drawerVisible}
        floating={floatingOpen}
        dock={floatingDock}
        bounds={{
          left: sidebarWidth + FLOATING_GAP,
          right: viewport.width - FLOATING_GAP,
          top: FLOATING_GAP,
          bottom: viewport.height - bottomHeight - FLOATING_GAP,
        }}
        title={activeTitle ?? t('floating.open')}
        dialogLabel={t('floating.dialog.label')}
        minimizeLabel={t('floating.minimize.label')}
        dragLabel={t('floating.drag.label')}
        dragHint={t('floating.drag.hint', { position: t(`floating.dock.${floatingDock}`) })}
        onMinimize={minimizeConversation}
        onDock={setFloatingDock}
        assistant={assistantMode}
        assistantLabel={t('assistant.title')}
        assistantCloseLabel={t('assistant.close')}
        assistantNewLabel={t('assistant.new')}
        onNewAssistantConversation={pageConversationAvailable ? startPageConversation : undefined}
        onCloseAssistant={closeAssistant}
      >
        {renderSlot('conversation', {
          sidebarCollapsed,
          ...(hasPageAssistant ? { inPageAssistant: true } : {}),
          ...(reserveChat ? { onMinimumHeightChange: setConversationMin } : {}),
        })}
      </ConversationColumn>
      <button
        ref={launcherRef}
        className={css.floatingLauncher}
        type="button"
        aria-label={t('floating.open.label')}
        aria-controls={CONVERSATION_COLUMN_ID}
        aria-expanded={floatingOpen}
        aria-hidden={!floatingEligible || floatingOpen}
        {...(!floatingEligible || floatingOpen ? { inert: '' as const } : {})}
        data-hidden={!floatingEligible || floatingOpen || undefined}
        onClick={() => { if (activeSession !== undefined) setFloatingSession(activeSession) }}
      >
        <span className={css.launcherLabel}>{t('floating.open')}</span>
        {activeTitle && <span className={css.launcherTitle} title={activeTitle}>{activeTitle}</span>}
        <IconChevronUpOutline14 />
      </button>
      <DetailsColumn hidden={detailsWidth === 0 || pageVisible}>
        {renderSlot('details', {})}
      </DetailsColumn>
      {drawerVisible && <div className={css.workbenchMask} data-workbench-mask=""
        aria-hidden="true" onClick={dismissDrawer} />}
      <WorkbenchColumn hidden={!workbenchShown || pageVisible} drawer={drawerVisible} label={t('workbench.drawer')}
        onDismiss={dismissDrawer}>
        {renderSlot('workbench', {
          shown: workbenchShown,
          fullscreen: workbenchMaximized,
          ...drawer ? { drawer: true } : {},
          bottomOpen: bottomShown,
        })}
      </WorkbenchColumn>
      <WorkbenchBottom hidden={!bottomShown || pageVisible}>
        {renderSlot('workbench.bottom', { sessionId: activeSession, shown: bottomShown })}
      </WorkbenchBottom>
      <div className={css.overlayLayer} data-shell-overlay>
        {renderSlot('shell.overlay', {})}
      </div>
      {!sidebarCollapsed && !drawerVisible && (
        <DragHandle
          side="sidebar"
          orientation="vertical"
          position={sidebarWidth}
          value={sidebarWidth}
          min={SIDEBAR_MIN}
          max={SIDEBAR_MAX}
          controls={SIDEBAR_ID}
          onStart={onSidebarStart}
          onDrag={onSidebarDrag}
          onNudge={nudgeSidebar}
          onSet={actions.setSidebar}
          onEnd={onDragEnd}
        />
      )}
      {detailsWidth > 0 && (
        <DragHandle
          side="details"
          orientation="vertical"
          position={viewport.width - detailsWidth}
          value={detailsWidth}
          min={DETAILS_MIN}
          max={DETAILS_MAX}
          controls={DETAILS_ID}
          onStart={onDetailsStart}
          onDrag={onDetailsDrag}
          onNudge={nudgeDetails}
          onSet={actions.setDetails}
          onEnd={onDragEnd}
        />
      )}
      {workbenchShown && !workbenchMaximized && !drawer && (
        <DragHandle
          side="workbench"
          orientation="vertical"
          position={viewport.width - workbenchWidth}
          endInset={bottomHeight}
          value={workbenchWidth}
          min={WORKBENCH_MIN}
          max={workbenchMax}
          controls={WORKBENCH_ID}
          onStart={onWorkbenchStart}
          onDrag={onWorkbenchDrag}
          onNudge={nudgeWorkbench}
          onSet={setWorkbench}
          onEnd={onDragEnd}
        />
      )}
      {bottomShown && (
        <DragHandle
          side="bottom"
          orientation="horizontal"
          position={viewport.height - bottomHeight}
          startInset={sidebarWidth}
          value={bottomHeight}
          min={Math.min(WORKBENCH_BOTTOM_MIN, bottomHeight)}
          max={computeWorkbenchBottom(viewport.height, WORKBENCH_BOTTOM_MAX, true, topMin)}
          controls={WORKBENCH_BOTTOM_ID}
          onStart={onBottomStart}
          onDrag={onBottomDrag}
          onNudge={nudgeBottom}
          onSet={setWorkbenchBottom}
          onEnd={onDragEnd}
        />
      )}
      {assistantMode === 'dock' && (
        <DragHandle
          side="assistant"
          orientation="vertical"
          position={viewport.width - assistantWidth}
          value={assistantWidth}
          min={PAGE_ASSISTANT_MIN}
          max={Math.max(
            PAGE_ASSISTANT_MIN,
            Math.min(PAGE_ASSISTANT_MAX, viewport.width - sidebarWidth - PAGE_BODY_MIN),
          )}
          controls={CONVERSATION_COLUMN_ID}
          onStart={onAssistantStart}
          onDrag={onAssistantDrag}
          onNudge={nudgeAssistant}
          onSet={setAssistantWidth}
          onEnd={onDragEnd}
        />
      )}
    </div>
  )
}
