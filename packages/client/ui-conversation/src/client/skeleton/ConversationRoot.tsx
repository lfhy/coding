// 常驻会话骨架在无会话与有会话之间切换时保留 Hero、编辑器定位、接管链和
// session-maybe 输入栏；没有会话时由 owner props 锁定输入栏。

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import clsx from 'clsx'
import { isRemoteWorkspacePath, type SessionId } from 'coding-client-runtime/client'
import { Toast } from 'coding-client-ui-primitives'
import type { ConversationSlotProps, InputZone } from '../contract/slots.ts'
import { AssistantWelcome } from './AssistantWelcome.tsx'
import { HeroGlow, HeroShell, WorkspaceChip, workspaceLabel } from './EmptyHero.tsx'
import { useHeroSelection } from './hero-selection.ts'
import css from './ConversationRoot.module.css'

/** 由 slot 契约组合得到的完整 props。 */
export type ConversationRootProps = ConversationSlotProps

// 748px 居中消息列与右侧 288px 卡片之间保留至少 16px，另计卡片右边距 16px。
const OVERVIEW_MIN_COLUMN_WIDTH = 1_388
// 底部终端挤压工作区时，消息至少保留两行正文和行间距。
const MIN_TRANSCRIPT_HEIGHT = 64

/** 展开靠近下沿的面板时，仅在面板区内滚动。超出一屏的内容从标题开始阅读。 */
function revealExpandedPanel(event: MouseEvent<HTMLDivElement>): void {
  const viewport = event.currentTarget
  const button = event.target instanceof Element ? event.target.closest('button[aria-expanded="false"]') : null
  if (!button) return
  // 等待各面板提交展开状态。直接调整局部滚动位置，避免 scrollIntoView 同时移动外层聊天记录。
  requestAnimationFrame(() => {
    if (!viewport.contains(button) || button.getAttribute('aria-expanded') !== 'true') return
    const panel = button.closest('[data-slot="conversation.input.dock"] > *')
    if (!panel) return
    const bounds = viewport.getBoundingClientRect()
    const item = panel.getBoundingClientRect()
    const start = item.top - bounds.top
    const overflow = Math.max(0, item.bottom - bounds.bottom)
    viewport.scrollTop += Math.min(start, overflow)
  })
}

export function ConversationRoot({
  sessionId, sidebarCollapsed, useSession, useSessions, useWorkspaces, useInput, inputActions, useComposerBlock,
  renderSlot, renderSlotChain, selectWorkspace, selectWithoutWorkspace, abortBlankSelection, resumeSession, t,
  focusInput, inPageAssistant = false, onMinimumHeightChange,
}: ConversationRootProps) {
  const openState = useSession(s => s.openState)
  const composerPhase = useSession(s => s.composerPhase)
  const pending = useSession(s => s.pending) ?? []
  const session = useSession(s => s)
  const inputState = useInput(s => s)
  const summary = useSessions(state => sessionId === undefined ? undefined : state.byId[sessionId])
  const { cwd, blank: summaryBlank } = summary ?? {}
  const workspaces = useWorkspaces(s => s)
  // 本包不能导入的 ui-model-selection 等插件可限制会话发送，并提供本地化理由。
  const composerBlock = useComposerBlock(block => block)

  const [pickerOpen, setPickerOpen] = useState(false)
  const modeId = useId()
  const pickerAnchor = useRef<HTMLButtonElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const [columnWidth, setColumnWidth] = useState(0)
  const [overviewPreference, setOverviewPreference] = useState<{
    sessionId: SessionId | undefined
    compact: boolean
    expanded: boolean
  } | null>(null)

  useLayoutEffect(() => {
    const root = rootRef.current
    if (root === null) return
    const measure = () => { setColumnWidth(root.getBoundingClientRect().width || window.innerWidth) }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    return () => { observer.disconnect() }
  }, [])
  const overviewCompact = columnWidth < OVERVIEW_MIN_COLUMN_WIDTH
  const overviewExpanded = overviewPreference !== null
    && overviewPreference.sessionId === sessionId
    && overviewPreference.compact === overviewCompact
    ? overviewPreference.expanded
    : !overviewCompact
  useEffect(() => { setOverviewPreference(null) }, [overviewCompact, sessionId])
  const toggleOverview = () => {
    setOverviewPreference({ sessionId, compact: overviewCompact, expanded: !overviewExpanded })
  }

  // 底栏、分屏和页头都会改变可用高度。面板按对话主体限高，消息浮动控件按输入区实际高度避让。
  const seatObserver = useRef<ResizeObserver | null>(null)
  const panelsRef = useRef<HTMLDivElement>(null)
  const seatResizeRef = useCallback((seat: HTMLDivElement | null): void => {
    seatObserver.current?.disconnect()
    seatObserver.current = null
    const scroller = seat?.parentElement ?? null
    if (seat === null || scroller === null) return
    seatObserver.current = new ResizeObserver(() => {
      const gutter = scroller.offsetWidth - scroller.clientWidth
      const available = scroller.clientHeight
      const height = seat.offsetHeight
      // 底栏只根据输入区的最小高度让位，避免按面板的实时高度反复改变两区的分配。
      if (onMinimumHeightChange) {
        const floor = Number.parseFloat(getComputedStyle(seat).getPropertyValue('--stack-floor'))
        onMinimumHeightChange(panelsRef.current?.offsetHeight ? scroller.offsetTop + floor + MIN_TRANSCRIPT_HEIGHT : 0)
      }
      seat.style.setProperty('--dsh-composer-gutter', `${gutter}px`)
      seat.style.setProperty('--dsh-conversation-height', `${available}px`)
      scroller.style.setProperty('--dsh-composer-height', `${height}px`)
    })
    seatObserver.current.observe(scroller)
    seatObserver.current.observe(seat)
  }, [onMinimumHeightChange])

  const sessionWorkspace = sessionId === undefined
    ? undefined
    : workspaces.items.find(workspace => workspace.sessionIds.includes(sessionId))

  // 日志回放期间尚不能确定 Hero 或底部编辑器布局，先隐藏编辑器以免跳动。
  // 列表摘要已确认空白的会话除外：它没有历史，cold、loading 与 error 状态都
  // 保持 Hero，避免启动自动选择时在历史请求期间整列闪空。
  const settling = sessionId !== undefined && composerPhase === 'blank' && openState === 'loading'
    && summaryBlank !== true
  const hero = sessionId === undefined
    || (composerPhase === 'blank' && (openState === 'open' || summaryBlank === true))
  const assistantWelcome = inPageAssistant && hero
  const projectHero = hero && !inPageAssistant
  const assistantHistory = useSessions(state => assistantWelcome && cwd !== undefined && cwd !== ''
    && state.current === sessionId && state.phase === 'ready' && workspaces.baselinesReady ? state : undefined)
  const { archivedSessionIds } = workspaces
  const recentAssistantSessions = useMemo(() => {
    if (assistantHistory === undefined) return undefined
    const archived = new Set(archivedSessionIds)
    return assistantHistory.ids.flatMap((id) => {
      const row = assistantHistory.byId[id]
      return id !== sessionId && !archived.has(id) && row !== undefined
        && row.cwd === cwd && !row.blank && row.origin !== 'subagent' ? [row] : []
    })
      .sort((left, right) => right.updatedAt - left.updatedAt)
      .slice(0, 3)
      .map(({ id, title }) => ({ id, title }))
  }, [archivedSessionIds, assistantHistory, cwd, sessionId])
  const selection = useHeroSelection({
    sessionId, workspaceId: sessionWorkspace?.workspaceId,
    workspacesReady: workspaces.phase === 'ready', hero: projectHero,
    selectWorkspace, selectWithoutWorkspace, abortBlankSelection,
  })
  const { mode, pendingWorkspaceId } = selection
  const pendingWorkspace = pendingWorkspaceId === sessionWorkspace?.workspaceId ? undefined
    : workspaces.items.find(workspace => workspace.workspaceId === pendingWorkspaceId)
  useEffect(() => { setPickerOpen(false) }, [mode, sessionId, hero, inPageAssistant])
  const zone: InputZone | undefined =
    session === undefined || inputState === undefined ? undefined : { session, input: inputState }

  // 菜单刚选中的工作区优先显示；列表尚未就绪时以 cwd 名称防闪烁，确认
  // 没有工作区归属时恢复选择入口，不把无项目会话冒充成工作模式的目标。
  const chipTitle = pendingWorkspace?.title
    ?? (sessionId === undefined
      ? undefined
      : sessionWorkspace?.title
        ?? (workspaces.phase === 'ready'
          ? undefined
          : cwd === undefined || cwd === ''
            ? undefined
            : workspaceLabel(cwd)))

  // 欢迎页的分支探测会执行远端 Git；未发送时不隐式唤起 SSH。
  const workspaceGitSessionId = pendingWorkspace === undefined && sessionWorkspace !== undefined
    && !isRemoteWorkspacePath(sessionWorkspace.path)
    ? sessionId : undefined
  const heroWorkspaceRow = projectHero && (
    <div className={css.heroWorkspaceRow}>
      {mode === 'work' && <>
        {renderSlot('conversation.hero.agentPreset', {})}
        <WorkspaceChip
          buttonRef={pickerAnchor}
          label={chipTitle}
          menuOpen={pickerOpen}
          // 选择器菜单把按钮当作自己的外置触发器（anchorRef），因此这次点击
          // 不算外部点击：按钮的 click 单独负责开关，同时别的已展开菜单会照常收起。
          onClick={() => { if (!selection.busy) setPickerOpen(open => !open) }}
          t={t}
        />
        {renderSlot('conversation.hero.git', { sessionId: workspaceGitSessionId })}
        {renderSlot('conversation.hero.workspace', {
          open: pickerOpen,
          anchorRef: pickerAnchor,
          selectedId: pendingWorkspaceId ?? sessionWorkspace?.workspaceId,
          startSessionWithoutWorkspace: async () => {
            try { await selection.selectConversation() }
            catch { throw new Error(t('hero.startFailed')) }
          },
          onPick: (workspaceId) => {
            setPickerOpen(false)
            selection.pickWorkspace(workspaceId)
          },
          onClose: () => { setPickerOpen(false) },
        })}
      </>}
    </div>
  )

  // 工作模式必须有项目归属；返回未选项目的工作模式时仍保留无项目草稿，
  // 但不能继续向它发送。模式切换与异步创建始终复用同一棵输入树。
  const inert = selection.locked
  const applyAssistantPrompt = useCallback((prompt: string): void => {
    const current = inputState?.draft ?? ''
    const separator = current === '' || current.endsWith('\n') ? '' : '\n\n'
    inputActions?.setDraft(`${current}${separator}${prompt}`)
    focusInput?.()
  }, [focusInput, inputActions, inputState?.draft])
  // 发送限制仍优先于普通输入；模型选择器保留可用，便于解除其自身的限制。
  const blocked = !inert && composerBlock !== undefined
  const canApplyAssistantPrompt = !inert && !blocked && !session?.removed && inputActions !== undefined
    && inputState !== undefined && inputState.phase !== 'adjudicating' && inputState.phase !== 'submitting'
  const inputBar = renderSlot('conversation.composer.bar', {
    variant: projectHero ? 'hero' : 'composer',
    ...(inert
      ? {
        disabled: true,
        placeholder: t(inPageAssistant ? 'placeholder.unavailable' : 'placeholder.workspace'),
        workspacePickerOpen: pickerOpen,
        ...(projectHero && mode === 'work' && !selection.busy ? { onRequestWorkspace: () => { setPickerOpen(true) } } : {}),
      }
      : blocked
        // 使用 blocked 而非 disabled：输入栏都会拒绝输入，但阻塞态必须保留模型
        // seat，用户选择模型后才能解除这个阻塞。
        ? { blocked: composerBlock, placeholder: composerBlock.reason }
        : projectHero ? { placeholder: t('placeholder.hero') } : {}),
    overlay: renderSlot('conversation.input.overlay', {}),
    leftItems: zone === undefined ? null : renderSlot('conversation.input.left', zone),
    rightItems: zone === undefined ? null : renderSlot('conversation.input.right', zone),
    // 输入栏下方的扩展 dock 仍保留座位；会话统计由页面概览卡显示。
    footer: !hero && zone !== undefined ? renderSlot('conversation.composer.dock', zone) : null,
  })

  const composerBar = (
    <div className={clsx(css.composerStack, projectHero && css.composerHero)}>
      {projectHero && <HeroGlow className={css.heroGlow} />}
      {projectHero && <HeroShell t={t} renderSlot={renderSlot} />}
      {heroWorkspaceRow}
      {zone !== undefined && renderSlot('conversation.input.status', zone)}
      {zone !== undefined && (
        <div key={sessionId} ref={panelsRef} className={css.contextPanels} data-composer-panels="" onClickCapture={revealExpandedPanel}>
          {renderSlot('conversation.input.dock', zone)}
        </div>
      )}
      {inputBar}
    </div>
  )

  const phase = settling ? 'settling' : assistantWelcome ? 'assistant' : hero ? 'hero' : 'active'
  const composer = renderSlotChain(
    'conversation.composer',
    { interactions: pending, session },
    { fallback: composerBar, overlay: true },
  )

  // sticky 必须包住整条接管链输出；overlay:true 将 fallback 和接管面板渲染为
  // 兄弟节点，只固定 .composerStack 会让问题或审批面板在未滚到底时落到屏幕外。
  const composerSeat = (
    <div ref={seatResizeRef} className={css.composerSeat} data-composer-seat="">
      {composer}
    </div>
  )

  return (
    <div ref={rootRef} className={css.root} data-phase={phase}>
      {/* 保留 Hero 拖拽条的常驻结构；页内助手通过阶段样式隐藏它。 */}
      {(hero || settling) && <div className={css.windowDragStrip} data-window-drag-strip data-window-drag-region aria-hidden="true" />}
      {projectHero && <div className={css.heroMode}>
        {renderSlot('conversation.hero.mode', {
          mode, busy: selection.busy || inputState?.phase === 'adjudicating' || inputState?.phase === 'submitting',
          onPick: selection.pickMode, id: modeId,
        })}
      </div>}
      {projectHero && (
        <div className={css.heroActions}>
          {renderSlot('conversation.hero.actions', { sidebarCollapsed })}
        </div>
      )}
      {!inPageAssistant && renderSlot('conversation.session.header', { overviewExpanded, toggleOverview })}
      <div className={css.scrollBody} data-conversation-scroll=""
        role={projectHero ? 'tabpanel' : undefined}
        id={projectHero ? `${modeId}-panel` : undefined}
        aria-labelledby={projectHero
          ? `${modeId}-${mode === 'conversation' ? 'conversations' : 'work'}` : undefined}
      >
        {assistantWelcome && <AssistantWelcome
          t={t}
          onPrompt={canApplyAssistantPrompt ? applyAssistantPrompt : undefined}
          recentSessions={recentAssistantSessions}
          onResume={resumeSession}
        />}
        {renderSlot('conversation.session', {})}
        {composerSeat}
      </div>
      {!hero && !settling && renderSlot('conversation.overview', { overviewExpanded, toggleOverview })}
      {selection.failure > 0 && <Toast key={selection.failure} text={t('hero.startFailed')}
        anchor={rootRef.current} onDone={selection.dismissFailure} />}
    </div>
  )
}
