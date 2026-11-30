/** 已连接主机的中间内容：页头动作与可拖拽分屏的终端组。 */
import {
  Button, IconPlusOutline16, IconSparkle16, IconTerminalOutline16,
} from 'coding-client-ui-primitives'
import type { PropsLocale } from 'coding-client-ui-slots'
import type { SessionId } from 'coding-client-runtime/client'
import { NS } from './locales.ts'
import type { TerminalHostRow } from './TerminalPage.tsx'
import { TerminalPane } from './TerminalPane.tsx'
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
 * 已连接主机的三栏中间区：页头、终端分屏与空态。
 * @param props - 主机、分屏状态与页面动作。
 * @returns 中间内容区。
 */
export function TerminalWorkspace({
  host, view, sessionId, terminalUrl, actions, assistantOpen, assistantPanelId, toggleAssistant, t,
}: TerminalWorkspaceProps) {
  const connection = host.id
  const activePane = view.panes.find(pane => pane.id === view.activePaneId)
  const open = (orientation: 'row' | 'column'): void => {
    actions.openPane(connection, { from: view.activePaneId, orientation })
  }
  return <section className={css.work} aria-label={t('title')}>
    <header className={css.header}>
      <span className={css.headerIcon} aria-hidden="true"><IconTerminalOutline16 size={18} /></span>
      <h1 className={css.title} title={host.title}>{host.title}</h1>
      {host.path !== '' && <span className={css.path} title={host.path}>{host.path}</span>}
      <div className={css.actions}>
        <Button size="sm" variant="outline" icon={<IconPlusOutline16 size={14} />}
          aria-label={t('newTerminal')} title={t('newTerminal')}
          onClick={() => { open('row') }}>{t('newTerminal')}</Button>
        <Button size="sm" variant="outline" disabled={view.panes.length === 0}
          aria-label={t('splitDown')} title={t('splitDown')}
          onClick={() => { open('column') }}>{t('splitDown')}</Button>
        <Button size="sm" className={css.assistant} icon={<IconSparkle16 />}
          aria-label={t('assistant')} title={t('assistant')} aria-expanded={assistantOpen}
          aria-controls={assistantPanelId} onClick={toggleAssistant}>
          <span className={css.assistantLabel}>{t('assistant')}</span>
        </Button>
      </div>
    </header>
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
            return <TerminalPane key={pane.id} title={pane.title} active={pane.id === activePane?.id}
              t={t} closeLabel={t('closeTerminal', { title: pane.title })}
              terminalUrl={(cols, rows) => terminalUrl(sessionId, cols, rows)}
              onClose={() => { actions.closePane(connection, pane.id) }} />
          }} />
      </div>}
  </section>
}
