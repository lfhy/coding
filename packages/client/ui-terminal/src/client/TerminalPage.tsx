/**
 * 终端页根：左侧主机列表固定存在，中间在欢迎页与连接后的分屏终端之间切换。
 *
 * 页面不渲染右侧助手：它由根布局按 `shell.page` owner 的并排助手提供，本包只负责
 * 打开页面时把助手展开，并在页头提供显隐开关。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Button, IconChevronRightOutline14, IconCloudOutline16, IconFolderClose16, IconPlusOutline16,
  IconTerminalOutline16, SidebarRoot, Toast,
  type SidebarRootItem,
} from 'coding-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime } from 'coding-client-ui-slots'
import type { SessionId, WorkspaceId, WorkspaceView } from 'coding-client-runtime/client'
import { isRemoteWorkspacePath, remoteWorkspaceDisplayPath } from 'coding-client-runtime/client'
import type { DirectoryFlowOwnerProps } from 'coding-client-ui-workspace/client'
import { NS, type TerminalLocaleKey } from './locales.ts'
import type { TerminalActionsBaked, TerminalState } from './terminal-store.ts'
import { TerminalWorkspace } from './TerminalWorkspace.tsx'
import css from './TerminalPage.module.css'

/** 本地终端在连接键里的固定身份；工作区连接直接用工作区 id。 */
export const LOCAL_CONNECTION = 'local'

/** 页面可用能力：状态源、会话绑定与终端地址。 */
export interface TerminalPageFace {
  hooks: { terminalState: HostObservable<TerminalState> }
  actions: TerminalActionsBaked
  /** 为某会话的终端分配 Host WebSocket 地址。 */
  terminalUrl: (sessionId: SessionId, cols: number, rows: number) => string
  /** 连接本地终端：在 Host 用户主目录建立或复用会话；返回会话是否运行在终端模式。 */
  connectLocal: () => Promise<boolean>
  /** 连接一个工作区主机；返回会话是否运行在终端模式。 */
  connectWorkspace: (workspaceId: WorkspaceId) => Promise<boolean>
  /** 打开目录后注册为工作区并连接。 */
  createWorkspace: (input: { path: string }) => Promise<WorkspaceView>
}

export type TerminalPageProps = PropsRuntime<'shell.page'> & PropsLocale<typeof NS>
  & PropsRenderSlots<'shell.terminal.welcome.directoryFlow'> & InjectFace<TerminalPageFace>

/** 主机在界面上的稳定身份、标题与说明。 */
export interface HostRow {
  id: string
  title: string
  path: string
  remote: boolean
}

/**
 * 主机列表：本地终端固定第一，其后按最近更新时间排列工作区。
 * @param workspaces - Host 台账里的工作区投影。
 * @param localLabel - 本地终端行文案。
 * @returns 供侧栏与欢迎页共用的主机行。
 */
export function hostRows(workspaces: readonly WorkspaceView[], localLabel: string): HostRow[] {
  const local: HostRow = { id: LOCAL_CONNECTION, title: localLabel, path: '', remote: false }
  const rest = [...workspaces]
    .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
    .map(workspace => ({
      id: workspace.workspaceId as string,
      title: workspace.title,
      path: remoteWorkspaceDisplayPath(workspace.path) ?? workspace.path,
      remote: isRemoteWorkspacePath(workspace.path),
    }))
  return [local, ...rest]
}

/**
 * 终端页根组件；连接为空或绑定的工作区已消失时显示欢迎页。
 * @param props - 页面 owner、注入面与本地化文案。
 * @returns 页内左侧栏与中间内容。
 */
export function TerminalPage(props: TerminalPageProps) {
  const {
    useTerminalState, actions, terminalUrl, connectLocal, connectWorkspace, createWorkspace,
    useWorkspaces, renderSlot, sidebarCollapsed, sidebarWidth, t,
  } = props
  const connection = useTerminalState(state => state.connection)
  const views = useTerminalState(state => state.views)
  const sessions = useTerminalState(state => state.sessions)
  const workspaces = useWorkspaces(state => state.items)
  const hosts = useMemo(() => hostRows(workspaces, t('localHost')), [workspaces, t])
  const host = connection === null ? undefined : hosts.find(row => row.id === connection)
  const view = connection === null ? undefined : views[connection]
  const sessionId = connection === null ? undefined : sessions[connection]
  const [flowOpen, setFlowOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null)
  const alive = useRef(true)
  const heading = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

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

  const connect = (row: HostRow): void => {
    void run(async () => {
      const applied = row.id === LOCAL_CONNECTION
        ? await connectLocal()
        : await connectWorkspace(row.id as WorkspaceId)
      if (!applied) notify(t('presetError'))
    }, 'connectError')
  }

  const flow: DirectoryFlowOwnerProps = {
    open: flowOpen,
    busy,
    onPicked: (path) => {
      setFlowOpen(false)
      void run(async () => {
        const workspace = await createWorkspace({ path })
        await connectWorkspace(workspace.workspaceId)
      }, 'workspaceError')
    },
    onCancel: () => { setFlowOpen(false) },
    onError: () => {
      setFlowOpen(false)
      notify(t('workspaceError'))
    },
  }

  const items: SidebarRootItem[] = hosts.map(row => ({
    id: row.id,
    label: row.title,
    icon: row.id === LOCAL_CONNECTION ? 'terminal-menu' : 'files',
    active: connection === row.id,
    ...row.path === '' ? {} : { meta: row.path },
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
    {renderSlot('shell.terminal.welcome.directoryFlow', flow)}
    {toast !== null && <Toast key={toast.id} text={toast.text} onDone={() => { setToast(null) }} />}
  </main>
}

/** 欢迎页：尚未连接任何主机时介绍页面并列出可直接连接的主机。 */
function TerminalWelcome({ hosts, busy, heading, onConnect, onNewConnection, t }: {
  hosts: readonly HostRow[]
  busy: boolean
  heading: React.RefObject<HTMLHeadingElement>
  onConnect: (row: HostRow) => void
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
                : row.remote ? <IconCloudOutline16 size={18} /> : <IconFolderClose16 size={18} />}
            </span>
            <span className={css.rowText}>
              <span className={css.rowTitle}>{row.title}</span>
              <span className={css.rowPath}>{row.path === '' ? t('localHint') : t('hostHint', { path: row.path })}</span>
            </span>
            <IconChevronRightOutline14 className={css.chevron} size={14} />
          </button>
        </li>)}
      </ul>
    </div>
  </section>
}
