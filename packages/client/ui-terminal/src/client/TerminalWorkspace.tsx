/** 已连接主机的中间内容：顶部终端标签栏，下面是可拖拽分屏的终端组。 */
import { useState } from 'react'
import {
  Button, IconChevronDownOutline14, IconCloseOutline16, IconPlusOutline16, IconSparkle16,
  Menu, type MenuEntry,
} from 'coding-client-ui-primitives'
import type { PropsLocale } from 'coding-client-ui-slots'
import type { SessionId } from 'coding-client-runtime/client'
import { NS } from './locales.ts'
import type { TerminalHostRow } from './TerminalPage.tsx'
import { TerminalPane, type TerminalPhase } from './TerminalPane.tsx'
import type { TerminalActionsBaked, TerminalConnectionView } from './terminal-store.ts'
import { TerminalSplit } from './TerminalSplit.tsx'
import css from './TerminalWorkspace.module.css'

/** 已连接视图的显示与动作。 */
export interface TerminalWorkspaceProps {
  host: TerminalHostRow
  view: TerminalConnectionView
  /** 该连接绑定的会话；终端 WebSocket 与助手对话都用它。 */
  sessionId: SessionId
  terminalUrl: (sessionId: SessionId, cols: number, rows: number) => string
  actions: TerminalActionsBaked
  assistantOpen: boolean
  assistantPanelId: string
  toggleAssistant: () => void
  t: PropsLocale<typeof NS>['t']
}

/**
 * 已连接主机的三栏中间区：标签栏、终端分屏与空态。
 *
 * 标签就是终端分组本身：点击切换聚焦、标签上的叉关闭该分组；右侧加号新建
 * 一个同向分组，下拉里提供两个方向的分屏。主机身份由左栏选中态与标签标题
 * 表达，这里不再单独画页头，把高度全留给终端。
 * @param props - 主机、分屏状态与页面动作。
 * @returns 中间内容区。
 */
export function TerminalWorkspace({
  host, view, sessionId, terminalUrl, actions, assistantOpen, assistantPanelId, toggleAssistant, t,
}: TerminalWorkspaceProps) {
  const connection = host.id
  const activePaneId = view.activePaneId
  const [menuOpen, setMenuOpen] = useState(false)
  const [phases, setPhases] = useState<Record<string, TerminalPhase>>({})
  const open = (orientation: 'row' | 'column'): void => {
    actions.openPane(connection, { from: activePaneId, orientation })
  }
  const splits: readonly MenuEntry[] = [
    { id: 'row', label: t('splitRight') },
    { id: 'column', label: t('splitDown') },
  ]
  return <section className={css.work} aria-label={t('title')}>
    <div className={css.tabs}>
      <div className={css.tabList} role="tablist" aria-label={t('title')}>
        {view.panes.map(pane => <div key={pane.id} className={css.tab}
          data-active={pane.id === activePaneId ? '' : undefined}>
          <span className={css.dot} data-phase={phases[pane.id] ?? 'connecting'} aria-hidden="true" />
          <button type="button" role="tab" className={css.tabLabel}
            aria-selected={pane.id === activePaneId} title={pane.title}
            onClick={() => { actions.activatePane(connection, pane.id) }}>{pane.title}</button>
          <button type="button" className={css.tabClose} aria-label={t('closeTerminal', { title: pane.title })}
            title={t('closeTerminal', { title: pane.title })}
            onClick={() => { actions.closePane(connection, pane.id) }}><IconCloseOutline16 size={12} /></button>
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
          onRatio={(path, ratio) => { actions.setRatio(connection, path, ratio) }}
          renderPane={(paneId) => {
            const pane = view.panes.find(candidate => candidate.id === paneId)
            /* v8 ignore next -- 分屏树只由本页的打开／关闭动作改写，叶子始终对应现存分组。 */
            if (pane === undefined) return null
            return <TerminalPane key={pane.id} title={pane.title} active={pane.id === activePaneId}
              t={t} terminalUrl={(cols, rows) => terminalUrl(sessionId, cols, rows)}
              onPhase={(phase) => {
                setPhases(previous => previous[pane.id] === phase
                  ? previous
                  : { ...previous, [pane.id]: phase })
              }} />
          }} />
      </div>}
  </section>
}
