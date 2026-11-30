/**
 * 终端页根：左侧主机列表固定存在，中间在欢迎页与连接后的分屏终端之间切换。
 *
 * 主机指「能开 shell 的机器」：本机固定第一，其后是桌面端已保存的 SSH 主机。
 * 把左栏的主机拖到终端区域，会在落点方向的最近边缘拆出新分屏并在那里打开它，
 * 所以两台机器的终端可以并排。
 *
 * 页面不渲染右侧助手：它由根布局按 `shell.page` owner 的并排助手提供，本包只负责
 * 打开页面时把助手展开，并在页头提供显隐开关。
 */
import { useEffect, useRef, useState } from 'react'
import {
  Button, IconPlusOutline16, IconTerminalOutline16, SidebarRoot, Toast, type SidebarRootItem,
} from 'coding-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime } from 'coding-client-ui-slots'
import type { RemoteHostFlowOwnerProps, SessionId, WorkspaceId } from 'coding-client-runtime/client'
import { NS, type TerminalLocaleKey } from './locales.ts'
import type { TerminalActionsBaked, TerminalState } from './terminal-store.ts'
import type { TerminalDropSide } from './terminal-layout.ts'
import { TerminalWorkspace } from './TerminalWorkspace.tsx'
import css from './TerminalPage.module.css'

/** 本地终端在连接键里的固定身份；远端主机用 `ssh:<档案 id>`。 */
export const LOCAL_CONNECTION = 'local'

/** 页面可用能力：状态源、主机清单与终端地址。 */
export interface TerminalPageFace {
  hooks: {
    terminalState: HostObservable<TerminalState>
    /** 「新连接」流程是否已就位；由占用 `shell.terminal.host.remoteFlow` 的插件决定。 */
    hostFlow: HostObservable<boolean>
  }
  actions: TerminalActionsBaked
  /** 为某会话的终端分配 Host WebSocket 地址。 */
  terminalUrl: (sessionId: SessionId, cols: number, rows: number) => string
  /** 列出桌面端已保存的 SSH 主机；Web 端没有档案时返回空数组。 */
  listHosts: () => Promise<readonly TerminalHostRow[]>
  /** 连接本地终端：在 Host 用户主目录建立或复用会话；返回会话是否运行在终端模式。 */
  connectLocal: () => Promise<boolean>
  /** 连接一台已保存的远端主机，聚焦或新开它的第一个分组。 */
  connectHost: (hostId: string) => Promise<boolean>
  /** 把一台主机拖到某个分组旁：在落点方向拆出新分屏并在那里打开它。 */
  connectHostAt: (hostId: string, target: { from: string; side: TerminalDropSide }) => Promise<boolean>
  /** 连接新主机向导刚刚建立的远端工作区。 */
  connectWorkspace: (workspaceId: WorkspaceId) => Promise<boolean>
}

export type TerminalPageProps = PropsRuntime<'shell.page'> & PropsLocale<typeof NS>
  & PropsRenderSlots<'shell.terminal.host.remoteFlow'> & InjectFace<TerminalPageFace>

/** 主机在界面上的稳定身份与可连接性。 */
export interface TerminalHostRow {
  /** 连接键：本机是 `local`，远端主机是 `ssh:<档案 id>`。 */
  id: string
  /** 用户可见主机名：本机文案或 `user@host:port`。 */
  title: string
  /** 远端根目录，用于页头定位；本机为空字符串。 */
  path: string
  /** 远端主机是否已选过目录。未选过目录时不能直接开终端，只能重新连接一次。 */
  ready: boolean
}

/**
 * 终端页根组件；没有聚焦主机或指向已消失的主机时显示欢迎页。
 * @param props - 页面 owner、注入面与本地化文案。
 * @returns 页内左侧栏与中间内容。
 */
export function TerminalPage(props: TerminalPageProps) {
  const {
    useTerminalState, useHostFlow, actions, terminalUrl, listHosts, connectLocal, connectHost,
    connectHostAt, connectWorkspace, renderSlot, sidebarCollapsed, sidebarWidth, t,
  } = props
  const connection = useTerminalState(state => state.connection)
  const view = useTerminalState(state => state.view)
  const sessions = useTerminalState(state => state.sessions)
  const flowAvailable = useHostFlow(value => value)
  const [savedHosts, setSavedHosts] = useState<readonly TerminalHostRow[]>([])
  const [draggingHost, setDraggingHost] = useState<string | null>(null)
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
    draggable: true,
    onDragStart: (event) => {
      event.dataTransfer.effectAllowed = 'copy'
      // 浏览器只在设了数据后才肯启动拖拽；投放目标读的是页面状态，不是这里的文本。
      event.dataTransfer.setData('text/plain', row.title)
      setDraggingHost(row.id)
    },
    onDragEnd: () => { setDraggingHost(null) },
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
      header={flowAvailable && !sidebarCollapsed ? <div className={css.newRow}>{newConnection}</div> : undefined}
      headerAction={flowAvailable && sidebarCollapsed ? newConnection : undefined} />
    {host === undefined || view.panes.length === 0
      ? <TerminalWelcome busy={busy} flowAvailable={flowAvailable} draggingHost={draggingHost} heading={heading}
        onNewConnection={() => { setFlowOpen(true) }}
        onDropHost={(hostId) => {
          setDraggingHost(null)
          const row = hosts.find(item => item.id === hostId)
          if (row !== undefined) connect(row)
        }} t={t} />
      : <TerminalWorkspace view={view} sessions={sessions} terminalUrl={terminalUrl} actions={actions}
        draggingHost={draggingHost}
        onDropHost={(hostId, target) => {
          setDraggingHost(null)
          void run(async () => {
            await connectHostAt(hostId, target)
          }, 'connectError')
        }}
        assistantOpen={props.assistantOpen} assistantPanelId={props.assistantPanelId}
        toggleAssistant={props.toggleAssistant} t={t} />}
    {renderSlot('shell.terminal.host.remoteFlow', flow)}
    {toast !== null && <Toast key={toast.id} text={toast.text} onDone={() => { setToast(null) }} />}
  </main>
}

/**
 * 欢迎页：尚未连接任何主机时的一句说明与新建入口。
 *
 * 这里同样是投放目标：还没有终端时没有可并排的分组，把左栏主机拖进来就直接
 * 打开它（等价于点击），所以拖拽在空页面也不会落空。
 */
function TerminalWelcome({
  busy, flowAvailable, draggingHost, heading, onNewConnection, onDropHost, t,
}: {
  busy: boolean
  flowAvailable: boolean
  draggingHost: string | null
  heading: React.RefObject<HTMLHeadingElement>
  onNewConnection: () => void
  onDropHost: (hostId: string) => void
  t: PropsLocale<typeof NS>['t']
}) {
  return <section className={css.welcome}
    data-drop={draggingHost === null ? undefined : ''}
    onDragOver={(event) => {
      if (draggingHost === null) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
    }}
    onDrop={(event) => {
      if (draggingHost === null) return
      event.preventDefault()
      onDropHost(draggingHost)
    }}>
    <div className={css.content}>
      <div className={css.heroIcon} aria-hidden="true"><IconTerminalOutline16 size={32} /></div>
      <h1 ref={heading} tabIndex={-1} className={css.headline}>{t('welcomeHeadline')}</h1>
      <p className={css.description}>{t('welcomeDescription')}</p>
      {flowAvailable
        ? <Button variant="primary" icon={<IconPlusOutline16 size={16} />} disabled={busy}
          onClick={onNewConnection}>{t('newConnection')}</Button>
        : <p className={css.notice} role="note">{t('hostFlowUnavailable')}</p>}
      {draggingHost !== null && <p className={css.dropHint} role="presentation">{t('dropOpen')}</p>}
    </div>
  </section>
}
