/** 已连接主机的中间内容：平面面板层（每个窗口自带标签）+ 分隔条层。 */
import { useRef, useState } from 'react'
import {
  Button, Icon, IconChevronDownOutline14, IconSparkle16,
  Menu, type MenuEntry,
} from 'coding-client-ui-primitives'
import type { PropsLocale } from 'coding-client-ui-slots'
import type { SessionId } from 'coding-client-runtime/client'
import { NS } from './locales.ts'
import { TerminalPane, type TerminalPhase } from './TerminalPane.tsx'
import type { TerminalActionsBaked, TerminalViewState } from './terminal-store.ts'
import { clampRatio, dropSideOf, layoutRects, type DividerSpec, type TerminalDropSide } from './terminal-layout.ts'
import css from './TerminalWorkspace.module.css'

/** 键盘每按一次方向键调整的比例。 */
const KEYBOARD_STEP = 0.02

/** 已连接视图的显示与动作。 */
export interface TerminalWorkspaceProps {
  view: TerminalViewState
  /** 每台主机绑定的会话；分组按自己的主机取用。 */
  sessions: Record<string, SessionId>
  terminalUrl: (sessionId: SessionId, cols: number, rows: number) => string
  actions: TerminalActionsBaked
  /** 正在拖拽的主机连接键；非空时分组接受投放并在落点方向拆出新分屏。 */
  draggingHost: string | null
  onDropHost: (host: string, target: { from: string; side: TerminalDropSide }) => void
  assistantOpen: boolean
  assistantPanelId: string
  toggleAssistant: () => void
  t: PropsLocale<typeof NS>['t']
}

/** 一条分隔条在平面层里的绝对位置；左右分屏画成竖条，上下分屏画成横条。 */
function dividerStyle(divider: DividerSpec): React.CSSProperties {
  if (divider.orientation === 'row') {
    return {
      left: `${(divider.left + divider.width * divider.ratio) * 100}%`,
      top: `${divider.top * 100}%`,
      height: `${divider.height * 100}%`,
    }
  }
  return {
    left: `${divider.left * 100}%`,
    top: `${(divider.top + divider.height * divider.ratio) * 100}%`,
    width: `${divider.width * 100}%`,
  }
}

/**
 * 已连接主机的中间区：每个窗口自带标签的平面面板层，加一层分隔条。
 *
 * 面板按 `view.panes` 的创建顺序渲染在同一个固定父级下，只用比例样式决定位置，
 * 所以交换标签、拆出新分屏、关闭某个分组都不会重挂幸存的 `TerminalPane`——重挂会
 * 关掉 WebSocket，Host 随即终止对应 PTY。标签就贴在各自窗口顶部，拖到另一个
 * 标签上即交换两个窗口的位置；主机身份由左栏选中态与标签标题表达。
 * @param props - 分屏状态、会话表与页面动作。
 * @returns 中间内容区。
 */
export function TerminalWorkspace({
  view, sessions, terminalUrl, actions, draggingHost, onDropHost,
  assistantOpen, assistantPanelId, toggleAssistant, t,
}: TerminalWorkspaceProps) {
  const activePane = view.panes.find(pane => pane.id === view.activePaneId)
  const activeHost = activePane?.host ?? view.panes[0]?.host
  const plane = useRef<HTMLDivElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [phases, setPhases] = useState<Record<string, TerminalPhase>>({})
  const [dropHint, setDropHint] = useState<{ paneId: string; side: TerminalDropSide } | undefined>(undefined)
  /** 正在拖动的标签与它悬停的目标；拖到另一个标签上即交换两者位置。 */
  const [tabDrag, setTabDrag] = useState<{ from: string; over: string | null } | null>(null)
  /** 让某个窗口的 xterm 取回键盘焦点；自增即请求，不改变选中状态。 */
  const [focusRequest, setFocusRequest] = useState(0)
  const rects = layoutRects(view.layout)
  const rectOf = new Map(rects.panes.map(rect => [rect.paneId, rect]))
  const open = (orientation: 'row' | 'column'): void => {
    if (activeHost === undefined) return
    actions.openPane(activeHost, { from: view.activePaneId, orientation })
    setFocusRequest(value => value + 1)
  }
  const splits: readonly MenuEntry[] = [
    { id: 'row', label: t('splitRight') },
    { id: 'column', label: t('splitDown') },
  ]

  /** 指针拖动分隔条：按平面层实测尺寸换算成该分屏节点内部的局部比例。 */
  const startDividerDrag = (event: React.PointerEvent<HTMLDivElement>, divider: DividerSpec): void => {
    const box = plane.current
    /* v8 ignore next -- 分隔条只随平面层一起渲染，按下去时容器必然已挂载。 */
    if (box === null) return
    const rect = box.getBoundingClientRect()
    const horizontal = divider.orientation === 'row'
    const span = horizontal ? rect.width : rect.height
    if (span === 0) return
    event.preventDefault()
    const move = (moveEvent: globalThis.PointerEvent): void => {
      const offset = (horizontal ? moveEvent.clientX - rect.left : moveEvent.clientY - rect.top) / span
      const local = horizontal
        ? (offset - divider.left) / divider.width
        : (offset - divider.top) / divider.height
      /* v8 ignore next -- 分屏节点的跨度由树保证非零，除零只防御极端测量。 */
      if (!Number.isFinite(local)) return
      actions.setRatio(divider.path, clampRatio(local))
    }
    const finish = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
  }

  const onDividerKeyDown = (event: React.KeyboardEvent<HTMLDivElement>, divider: DividerSpec): void => {
    const horizontal = divider.orientation === 'row'
    const decrease = horizontal ? 'ArrowLeft' : 'ArrowUp'
    const increase = horizontal ? 'ArrowRight' : 'ArrowDown'
    if (event.key !== decrease && event.key !== increase) return
    event.preventDefault()
    actions.setRatio(divider.path, clampRatio(divider.ratio + (event.key === decrease ? -KEYBOARD_STEP : KEYBOARD_STEP)))
  }

  return <section className={css.work} aria-label={t('title')}>
    <div className={css.toolbar}>
      <div className={css.tools}>
        <button type="button" className={css.tool} aria-label={t('newTerminal')} title={t('newTerminal')}
          onClick={() => { open('row') }}><Icon name="terminal-new" size={16} /></button>
        <Menu open={menuOpen} align="end" items={splits}
          anchor={<button type="button" className={css.tool} aria-label={t('split')} title={t('split')}
            aria-expanded={menuOpen} onClick={() => { setMenuOpen(value => !value) }}>
            <IconChevronDownOutline14 size={14} />
          </button>}
          onSelect={(id) => {
            setMenuOpen(false)
            open(id === 'column' ? 'column' : 'row')
          }}
          onClose={() => { setMenuOpen(false) }} />
        <Button size="sm" variant="ghost" className={css.assistant} icon={<IconSparkle16 />}
          aria-label={t('assistant')} title={t('assistant')} aria-expanded={assistantOpen}
          aria-controls={assistantPanelId} onClick={toggleAssistant}>
          <span className={css.assistantLabel}>{t('assistant')}</span>
        </Button>
      </div>
    </div>
    {view.layout === null || view.panes.length === 0
      ? <div className={css.empty}>
        <p role="status">{t('noTerminal')}</p>
        <Button variant="primary" icon={<Icon name="terminal-new" size={16} />} onClick={() => { open('row') }}>
          {t('newTerminal')}
        </Button>
      </div>
      : <div className={css.panes} ref={plane}>
        {view.panes.map((pane) => {
          const rect = rectOf.get(pane.id)
          const session = sessions[pane.host]
          /* v8 ignore next -- 平面几何与分组表由同一次状态投影生成，缺项只防御瞬时不一致。 */
          if (rect === undefined || session === undefined) return null
          return <div key={pane.id} className={css.paneBody}
            style={{
              left: `${rect.left * 100}%`,
              top: `${rect.top * 100}%`,
              width: `${rect.width * 100}%`,
              height: `${rect.height * 100}%`,
            }}
            data-active={pane.id === view.activePaneId ? '' : undefined}
            data-drop={dropHint?.paneId === pane.id ? dropHint.side : undefined}
            onDragOver={(event) => {
              if (draggingHost === null) return
              event.preventDefault()
              event.dataTransfer.dropEffect = 'copy'
              setDropHint({
                paneId: pane.id,
                side: dropSideOf(event.currentTarget.getBoundingClientRect(), event.clientX, event.clientY),
              })
            }}
            onDragLeave={() => {
              setDropHint(current => current?.paneId === pane.id ? undefined : current)
            }}
            onDrop={(event) => {
              if (draggingHost === null) return
              event.preventDefault()
              const side = dropSideOf(event.currentTarget.getBoundingClientRect(), event.clientX, event.clientY)
              setDropHint(undefined)
              onDropHost(draggingHost, { from: pane.id, side })
            }}>
            <div className={css.tab}
              data-active={pane.id === view.activePaneId ? '' : undefined}
              data-drop={tabDrag !== null && tabDrag.over === pane.id && tabDrag.from !== pane.id ? '' : undefined}
              onDragOver={(event) => {
                if (tabDrag === null) return
                event.preventDefault()
                event.dataTransfer.dropEffect = 'move'
                setTabDrag(current => current === null || current.over === pane.id ? current : { ...current, over: pane.id })
              }}
              onDragLeave={() => {
                setTabDrag(current => current?.over === pane.id ? { ...current, over: null } : current)
              }}
              onDrop={(event) => {
                if (tabDrag === null) return
                event.preventDefault()
                if (tabDrag.from !== pane.id) {
                  actions.swapPanes(tabDrag.from, pane.id)
                  setFocusRequest(value => value + 1)
                }
                setTabDrag(null)
              }}>
              <span className={css.glyph} aria-hidden="true">
                <Icon name="terminal-tab" size={16} />
                <span className={css.dot} data-phase={phases[pane.id] ?? 'connecting'} />
              </span>
              <button type="button" className={css.tabLabel} aria-pressed={pane.id === view.activePaneId}
                title={pane.title} draggable
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = 'move'
                  // 浏览器只在设了数据后才肯启动拖拽；目标读的是本组件状态。
                  event.dataTransfer.setData('text/plain', pane.title)
                  setTabDrag({ from: pane.id, over: null })
                }}
                onDragEnd={() => { setTabDrag(null) }}
                onClick={() => {
                  actions.activatePane(pane.id)
                  setFocusRequest(value => value + 1)
                }}>{pane.title}</button>
              <button type="button" className={css.tabClose} aria-label={t('closeTerminal', { title: pane.title })}
                title={t('closeTerminal', { title: pane.title })}
                onClick={() => { actions.closePane(pane.id) }}><Icon name="workbench-close" size={14} /></button>
            </div>
            <TerminalPane title={pane.title} active={pane.id === view.activePaneId} t={t}
              focusRequest={focusRequest}
              terminalUrl={(cols, rows) => terminalUrl(session, cols, rows)}
              onPhase={(phase) => {
                setPhases(previous => previous[pane.id] === phase
                  ? previous
                  : { ...previous, [pane.id]: phase })
              }} />
            {dropHint?.paneId === pane.id && <span className={css.dropHint} data-side={dropHint.side}
              role="presentation">{t('dropHint')}</span>}
          </div>
        })}
        {rects.dividers.map(divider => <div key={divider.path.join('/')} className={css.divider}
          role="separator" tabIndex={0} aria-label={t('dragHint')}
          aria-orientation={divider.orientation === 'row' ? 'vertical' : 'horizontal'}
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(divider.ratio * 100)}
          data-orientation={divider.orientation} style={dividerStyle(divider)}
          onPointerDown={(event) => { startDividerDrag(event, divider) }}
          onKeyDown={(event) => { onDividerKeyDown(event, divider) }}>
          <span className={css.handle} aria-hidden="true" />
        </div>)}
      </div>}
  </section>
}
