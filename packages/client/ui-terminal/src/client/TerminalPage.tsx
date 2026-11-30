/**
 * 终端页根：左侧主机列表固定存在，中间在欢迎页与连接后的分屏终端之间切换。
 *
 * 主机指「能开 shell 的机器」：本机固定第一，其后是桌面端已保存的 SSH 主机。
 * 页面不渲染右侧助手：它由根布局按 `shell.page` owner 的并排助手提供，本包只负责
 * 打开页面时把助手展开，并在页头提供显隐开关。
 */
import { useEffect, useRef, useState } from 'react'
import {
  Button, IconChevronRightOutline14, IconCloudOutline16, IconPlusOutline16, IconTerminalOutline16,
  SidebarRoot, Toast, type SidebarRootItem,
} from 'coding-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime } from 'coding-client-ui-slots'
import type { RemoteHostFlowOwnerProps, SessionId, WorkspaceId } from 'coding-client-runtime/client'
import { NS, type TerminalLocaleKey } from './locales.ts'
import type { TerminalActionsBaked, TerminalState } from './terminal-store.ts'
import { TerminalWorkspace } from './TerminalWorkspace.tsx'
import css from './TerminalPage.module.css'

/** 本地终端在连接键里的固定身份；远端主机用 `ssh:<档案 id>`。 */
export const LOCAL_CONNECTION = 'local'

/** 页面可用能力：状态源、主机清单与终端地址。 */
export interface TerminalPageFace {
  hooks: { terminalState: HostObservable<TerminalState> }
  actions: TerminalActionsBaked
  /** 为某会话的终端分配 Host WebSocket 地址。 */
  terminalUrl: (sessionId: SessionId, cols: number, rows: number) => string
  /** 列出桌面端已保存的 SSH 主机；Web 端没有档案时返回空数组。 */
  listHosts: () => Promise<readonly TerminalHostRow[]>
  /** 连接本地终端：在 Host 用户主目录建立或复用会话；返回会话是否运行在终端模式。 */
  connectLocal: () => Promise<boolean>
  /** 连接一台已保存的远端主机；返回会话是否运行在终端模式。 */
  connectHost: (hostId: string) => Promise<boolean>
  /** 连接新主机向导刚刚建立的远端工作区。 */
  connectWorkspace: (workspaceId: WorkspaceId) => Promise<boolean>
}

export type TerminalPageProps = PropsRuntime<'shell.page'> & PropsLocale<typeof NS>
  & PropsRenderSlots<'shell.terminal.host.remoteFlow'> & InjectFace<TerminalPageFace>

/** 主机在界面上的稳定身份、标题、远端目录与可连接性。 */
export interface TerminalHostRow {
  /** 连接键：本机是 `local`，远端主机是 `ssh:<档案 id>`。 */
  id: string
  /** 用户可见主机名：本机文案或 `user@host:port`。 */
  title: string
  /** 远端根目录；本机为空字符串。 */
  path: string
  /** 远端主机是否已选过目录。未选过目录时不能直接开终端，只能重新连接一次。 */
  ready: boolean
}

/**
 * 终端页根组件；连接为空或指向已消失的主机时显示欢迎页。
 * @param props - 页面 owner、注入面与本地化文案。
 * @returns 页内左侧栏与中间内容。
 */
export function TerminalPage(props: TerminalPageProps) {
  const {
    useTerminalState, actions, terminalUrl, listHosts, connectLocal, connectHost, connectWorkspace,
    renderSlot, sidebarCollapsed, sidebarWidth, t,
  } = props
  const connection = useTerminalState(state => state.connection)
  const views = useTerminalState(state => state.views)
  const sessions = useTerminalState(state => state.sessions)
  const [savedHosts, setSavedHosts] = useState<readonly TerminalHostRow[]>([])
  const [flowOpen, setFlowOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null)
  const alive = useRef(true)
  const heading = useRef<HTMLHeadingElement>(null)

  /** 重新读取主机档案；失败保留上一次列表，页面仍可用本机终端。 */
  const refreshHosts = (): void => {
    listHosts().then(
      (rows) => { if (alive.current) setSavedHosts(rows) },
      () => {},
    )
  }

  useEffect(() => {
    alive.current = true
    refreshHosts()
    return () => { alive.current = false }
  }, [listHosts])

  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
  }, [connection])

  const notify = (text: string): void => {
    setToast(previous => ({ id: (previous?.id ?? 0) + 1, text }))
  }

  /** 连接动作串行执行；失败保留在当前视图并用共享 Toast 提示。 */
  const run = async (action: () => Promise<void>, failure: TerminalLocaleKey): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      await action()
    } catch {
      if (alive.current) notify(t(failure))
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  const hosts: readonly TerminalHostRow[] = [
    { id: LOCAL_CONNECTION, title: t('localHost'), path: '', ready: true },
    ...savedHosts,
  ]
  const host = connection === null ? undefined : hosts.find(row => row.id === connection)
  const view = connection === null ? undefined : views[connection]
  const sessionId = connection === null ? undefined : sessions[connection]

  const connect = (row: TerminalHostRow): void => {
    void run(async () => {
      if (row.id !== LOCAL_CONNECTION && !row.ready) {
        notify(t('hostNotReady'))
        return
      }
      const applied = row.id === LOCAL_CONNECTION ? await connectLocal() : await connectHost(row.id)
      if (!applied) notify(t('presetError'))
    }, 'connectError')
  }

  const flow: RemoteHostFlowOwnerProps = {
    open: flowOpen,
    onClose: () => { setFlowOpen(false) },
    onConnected: (workspaceId) => {
      setFlowOpen(false)
      void run(async () => {
        await connectWorkspace(workspaceId)
        // 新主机刚写入档案，刷新后出现在左栏。
        refreshHosts()
      }, 'connectError')
    },
  }

  const items: SidebarRootItem[] = hosts.map(row => ({
    id: row.id,
    label: row.title,
    icon: row.id === LOCAL_CONNECTION ? 'terminal-menu' : 'remote-host',
    active: connection === row.id,
    onSelect: () => { connect(row) },
  }))

  const newConnection = <Button variant="outline" size="sm" icon={<IconPlusOutline16 size={14} />}
    disabled={busy} aria-label={t('newConnection')} title={t('newConnection')}
    onClick={() => { setFlowOpen(true) }}>
    <span className={css.newLabel}>{t('newConnection')}</span>
  </Button>

  return <main className={css.page} style={{ '--page-sidebar-width': `${sidebarWidth}px` } as React.CSSProperties}
    aria-label={t('title')}>
    <SidebarRoot label={t('title')} title={t('hosts')} items={items} collapsed={sidebarCollapsed}
      width={sidebarWidth} variant="rows"
      empty={t('empty')}
      header={sidebarCollapsed ? undefined : <div className={css.newRow}>{newConnection}</div>}
      headerAction={sidebarCollapsed ? newConnection : undefined} />
    {host === undefined || view === undefined || sessionId === undefined
      ? <TerminalWelcome hosts={hosts} busy={busy} heading={heading} onConnect={connect}
        onNewConnection={() => { setFlowOpen(true) }} t={t} />
      : <TerminalWorkspace host={host} view={view} sessionId={sessionId} terminalUrl={terminalUrl}
        actions={actions}
        assistantOpen={props.assistantOpen} assistantPanelId={props.assistantPanelId}
        toggleAssistant={props.toggleAssistant} t={t} />}
    {renderSlot('shell.terminal.host.remoteFlow', flow)}
    {toast !== null && <Toast key={toast.id} text={toast.text} onDone={() => { setToast(null) }} />}
  </main>
}

/** 欢迎页：尚未连接任何主机时介绍页面并列出可连接的主机。 */
function TerminalWelcome({ hosts, busy, heading, onConnect, onNewConnection, t }: {
  hosts: readonly TerminalHostRow[]
  busy: boolean
  heading: React.RefObject<HTMLHeadingElement>
  onConnect: (row: TerminalHostRow) => void
  onNewConnection: () => void
  t: PropsLocale<typeof NS>['t']
}) {
  return <section className={css.welcome}>
    <div className={css.content}>
      <div className={css.heroIcon} aria-hidden="true"><IconTerminalOutline16 size={32} /></div>
      <h1 ref={heading} tabIndex={-1} className={css.headline}>{t('welcomeHeadline')}</h1>
      <p className={css.description}>{t('welcomeDescription')}</p>
      <Button variant="primary" icon={<IconPlusOutline16 size={16} />} disabled={busy}
        onClick={onNewConnection}>{t('newConnection')}</Button>
      <div className={css.recentHeading}><span>{t('hosts')}</span><i aria-hidden="true" /></div>
      <ul className={css.hostList}>
        {hosts.map(row => <li key={row.id}>
          <button type="button" className={css.hostRow} disabled={busy} title={row.title}
            onClick={() => { onConnect(row) }}>
            <span className={css.rowIcon} aria-hidden="true">
              {row.id === LOCAL_CONNECTION
                ? <IconTerminalOutline16 size={18} />
                : <IconCloudOutline16 size={18} />}
            </span>
            <span className={css.rowText}>
              <span className={css.rowTitle}>{row.title}</span>
              <span className={css.rowPath}>
                {row.id === LOCAL_CONNECTION
                  ? t('localHint')
                  : row.ready ? t('hostHint', { path: row.path }) : t('hostPending')}
              </span>
            </span>
            <IconChevronRightOutline14 className={css.chevron} size={14} />
          </button>
        </li>)}
      </ul>
    </div>
  </section>
}
