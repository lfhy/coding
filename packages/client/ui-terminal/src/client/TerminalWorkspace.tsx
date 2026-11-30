/** 已连接主机的中间内容：顶部终端标签栏，下面是可拖拽分屏的终端组。 */
import { useState } from 'react'
import {
  Button, IconChevronDownOutline14, IconCloseOutline16, IconPlusOutline16, IconSparkle16,
  Menu, type MenuEntry,
} from 'coding-client-ui-primitives'
import type { PropsLocale } from 'coding-client-ui-slots'
import type { SessionId } from 'coding-client-runtime/client'
import { NS } from './locales.ts'
import { TerminalPane, type TerminalPhase } from './TerminalPane.tsx'
import type { TerminalActionsBaked, TerminalViewState } from './terminal-store.ts'
import { TerminalSplit } from './TerminalSplit.tsx'
import { dropSideOf, paneIdsOf, type TerminalDropSide } from './terminal-layout.ts'
import css from './TerminalWorkspace.module.css'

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

/**
 * 已连接主机的三栏中间区：标签栏、终端分屏与空态。
 *
 * 标签就是终端分组本身：点击切换聚焦、标签上的叉关闭该分组；右侧加号在当前
 * 分组所属的主机上新开一个分组，下拉里提供两个方向的分屏。把左栏的主机拖到
 * 某个分组上，会在最近的边方向拆出新分屏并在那里打开它的终端。主机身份由
 * 左栏选中态与标签标题表达，这里不再单独画页头，把高度全留给终端。
 * @param props - 分屏状态、会话表与页面动作。
 * @returns 中间内容区。
 */
export function TerminalWorkspace({
  view, sessions, terminalUrl, actions, draggingHost, onDropHost,
  assistantOpen, assistantPanelId, toggleAssistant, t,
}: TerminalWorkspaceProps) {
  const activePane = view.panes.find(pane => pane.id === view.activePaneId)
  const activeHost = activePane?.host ?? view.panes[0]?.host
  const [menuOpen, setMenuOpen] = useState(false)
  const [phases, setPhases] = useState<Record<string, TerminalPhase>>({})
  const [dropHint, setDropHint] = useState<{ paneId: string; side: TerminalDropSide } | undefined>(undefined)
  // 标签顺序跟随分屏布局：标签从左到右就是分组在树里的渲染顺序。
  const orderedPanes = paneIdsOf(view.layout).flatMap((id) => {
    const pane = view.panes.find(candidate => candidate.id === id)
    return pane === undefined ? [] : [pane]
  })
  /** 正在拖动的标签与它悬停的目标；拖到另一个标签上即交换两者位置。 */
  const [tabDrag, setTabDrag] = useState<{ from: string; over: string | null } | null>(null)
  const open = (orientation: 'row' | 'column'): void => {
    if (activeHost === undefined) return
    actions.openPane(activeHost, { from: view.activePaneId, orientation })
  }
  const splits: readonly MenuEntry[] = [
    { id: 'row', label: t('splitRight') },
    { id: 'column', label: t('splitDown') },
  ]
  return <section className={css.work} aria-label={t('title')}>
    <div className={css.tabs}>
      <div className={css.tabList} role="tablist" aria-label={t('title')}>
        {orderedPanes.map(pane => <div key={pane.id} className={css.tab}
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
            if (tabDrag.from !== pane.id) actions.swapPanes(tabDrag.from, pane.id)
            setTabDrag(null)
          }}>
          <span className={css.dot} data-phase={phases[pane.id] ?? 'connecting'} aria-hidden="true" />
          <button type="button" role="tab" className={css.tabLabel}
            aria-selected={pane.id === view.activePaneId} title={pane.title} draggable
            onDragStart={(event) => {
              event.dataTransfer.effectAllowed = 'move'
              // 浏览器只在设了数据后才肯启动拖拽；目标读的是本组件状态。
              event.dataTransfer.setData('text/plain', pane.title)
              setTabDrag({ from: pane.id, over: null })
            }}
            onDragEnd={() => { setTabDrag(null) }}
            onClick={() => { actions.activatePane(pane.id) }}>{pane.title}</button>
          <button type="button" className={css.tabClose} aria-label={t('closeTerminal', { title: pane.title })}
            title={t('closeTerminal', { title: pane.title })}
            onClick={() => { actions.closePane(pane.id) }}><IconCloseOutline16 size={12} /></button>
        </div>)}
      </div>
      <div className={css.tools}>
        <button type="button" className={css.tool} aria-label={t('newTerminal')} title={t('newTerminal')}
          onClick={() => { open('row') }}><IconPlusOutline16 size={14} /></button>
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
        <Button variant="primary" icon={<IconPlusOutline16 size={16} />} onClick={() => { open('row') }}>
          {t('newTerminal')}
        </Button>
      </div>
      : <div className={css.panes}>
        <TerminalSplit node={view.layout} path={[]} label={t('dragHint')}
          onRatio={(path, ratio) => { actions.setRatio(path, ratio) }}
          renderPane={(paneId) => {
            const pane = view.panes.find(candidate => candidate.id === paneId)
            const session = pane === undefined ? undefined : sessions[pane.host]
            /* v8 ignore next -- 分屏树只由本页的打开／关闭动作改写，叶子始终对应现存分组。 */
            if (pane === undefined || session === undefined) return null
            return <div key={pane.id} className={css.paneBody}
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
              <TerminalPane title={pane.title} active={pane.id === view.activePaneId} t={t}
                terminalUrl={(cols, rows) => terminalUrl(session, cols, rows)}
                onPhase={(phase) => {
                  setPhases(previous => previous[pane.id] === phase
                    ? previous
                    : { ...previous, [pane.id]: phase })
                }} />
              {dropHint?.paneId === pane.id && <span className={css.dropHint} data-side={dropHint.side}
                role="presentation">{t('dropHint')}</span>}
            </div>
          }} />
      </div>}
  </section>
}
