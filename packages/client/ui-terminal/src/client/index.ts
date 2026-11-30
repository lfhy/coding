/** 终端页面的外侧入口、主机列表、分屏终端与终端专用模式。 */
import type { ConnectionHandle } from 'coding-api-remotes/client'
import type {
  ClientContext, RemoteHostFlowOwnerProps, RemoteHostProfile, RemoteHostsSource, RemoteWorkspaceActivation,
  SessionId, WorkspaceId,
} from 'coding-client-runtime/client'
import type {} from 'coding-client-locale/client'
import type {} from 'coding-client-ui-layout/client'
import { OPEN_IN_APP_TERMINAL_ROUTE } from 'coding-host-open-in-app/shared'
import { TerminalNavigationEntry } from './TerminalNavigationEntry.tsx'
import {
  TerminalPage, LOCAL_CONNECTION, type TerminalHostRow, type TerminalPageFace,
} from './TerminalPage.tsx'
import { splitAtSide, type TerminalDropSide } from './terminal-layout.ts'
import { createTerminalStore, type TerminalOpenOptions } from './terminal-store.ts'
import { en, NS, zh, type TerminalLocaleKey } from './locales.ts'

const PAGE = 'terminal'
/** 随包的终端专用模式；名单里没有它时会话保持原模式。 */
const PRESET = 'terminal'
/** 欢迎页承载会话在状态里的键：复用同一条空白对话，不随每次进入新建。 */
const WELCOME = 'welcome'
/** 远端主机连接键前缀：档案 id 由桌面端派生，与工作区台账无关。 */
const REMOTE_PREFIX = 'ssh:'

declare module 'coding-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** 终端页文案。 */
    'terminal': TerminalLocaleKey
  }

  interface SlotMap {
    /** 「新连接」打开的远端主机连接流程；由已装配的远端 SSH 向导占用。 */
    'shell.terminal.host.remoteFlow': { kind: 'single'; scope: 'root'; owner: RemoteHostFlowOwnerProps }
  }
}

/** 页面、主机与会话所需服务。 */
export const inject = ['slots', 'locale', 'layout', 'sessions', 'workspaces', 'connection']

/**
 * 解析当前浏览器对应的 Host 基址；测试与非 http 环境回退到固定占位地址。
 * @returns 可用于拼装 WebSocket 地址的 origin。
 */
function hostBase(): string {
  const origin = (globalThis as { location?: { origin?: string } }).location?.origin
  return origin !== undefined && origin !== 'null' ? origin : 'http://dsh.internal'
}

/**
 * 为指定会话的终端生成 Host WebSocket 地址。
 * @param sessionId - 页面锚定的会话；Host 用它定位 PTY 的执行世界。
 * @param cols - 实测终端列数。
 * @param rows - 实测终端行数。
 * @returns 带尺寸查询参数的 ws(s) 地址。
 */
function terminalUrl(sessionId: SessionId, cols: number, rows: number): string {
  const url = new URL(OPEN_IN_APP_TERMINAL_ROUTE, hostBase())
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.searchParams.set('sessionId', sessionId)
  url.searchParams.set('cols', String(cols))
  url.searchParams.set('rows', String(rows))
  return url.toString()
}

/**
 * 远端主机在终端页里的连接键。
 * @param profileId - 桌面端档案 id。
 * @returns 稳定的连接键，与工作区 id 区分开。
 */
function remoteHostKey(profileId: string): string {
  return `${REMOTE_PREFIX}${profileId}`
}

/**
 * 主机行的标题：`user@host`，非默认端口带上端口号。
 * @param profile - 已保存的 SSH 主机档案。
 * @returns 可展示且不含凭据的主机名。
 */
function hostTitle(profile: RemoteHostProfile): string {
  const port = profile.port === 22 ? '' : `:${String(profile.port)}`
  return `${profile.username}@${profile.host}${port}`
}

/**
 * 把空白会话切到终端专用模式，让助手按终端用途工作。
 *
 * 已有历史的会话不回改模式：Host 只接受空白会话的切换，这里也不替用户改写
 * 正在进行的对话。名单里没有终端模式时返回 false，连接本身仍然成立。
 * @param ctx - 浏览器插件 Context。
 * @param sessionId - 目标会话。
 * @returns 会话是否已运行在终端模式。
 */
async function ensureTerminalPreset(ctx: ClientContext, sessionId: SessionId): Promise<boolean> {
  const summary = ctx.sessions.list.getSnapshot().byId[sessionId]
  if (summary?.agentPreset === PRESET) return true
  if (summary === undefined || !summary.blank) return true
  const api = (ctx.get('connection') as ConnectionHandle).api
  const response = await api.agentPresets.select({ sessionId, agentPreset: PRESET })
  if (!response.result.ok || response.result.value.agentPreset !== PRESET) return false
  ctx.sessions.noteAgentPreset(sessionId, PRESET)
  return true
}

/**
 * 注册终端导航入口与主内容页。
 *
 * 页面状态实例在 apply 里创建一次、经 inject 面交给页面：连接切换会换掉页面锚点
 * 会话，注册成会话级 store 会随会话重建，分屏树与绑定会话都会丢失。
 * @param ctx - 浏览器插件 Context。
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-terminal: dictionaries')
  const state = createTerminalStore().create()

  /** 桌面端提供的主机档案服务；Web 端没有该服务，主机列表只剩本机。 */
  const hostsSource = (): RemoteHostsSource | undefined => ctx.get('remoteHosts') as RemoteHostsSource | undefined

  /** 读取当前主机档案；服务缺失时返回空清单。 */
  const readHosts = async (): Promise<readonly RemoteHostProfile[]> => {
    const source = hostsSource()
    return source === undefined ? [] : await source.hosts()
  }

  /**
   * 恢复远端工作区的执行世界。
   * @param markerPath - 已注册远端工作区的本地占位目录。
   * @throws 当前端不具备 SSH 能力，或桌面端重连失败时。
   */
  const activateRemote = async (markerPath: string): Promise<void> => {
    const activation = ctx.get('remoteWorkspace') as RemoteWorkspaceActivation | undefined
    if (activation === undefined) throw new Error('remote workspace activation is unavailable')
    await activation.activate(markerPath)
  }

  /**
   * 主机列表：桌面端已保存的 SSH 主机，按最近更新排在前面。
   * 还没有选定远端目录的档案也列出，只是不能直接开终端。
   * @returns 左栏共用的主机行（不含本机）。
   */
  const listHosts = async (): Promise<readonly TerminalHostRow[]> => {
    const profiles = await readHosts()
    return [...profiles]
      .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
      .map(profile => ({
        id: remoteHostKey(profile.id),
        title: hostTitle(profile),
        path: profile.remoteRoot ?? '',
        ready: profile.markerPath !== undefined,
      }))
  }

  /** 打开终端页；页面座位可能尚未声明，短暂重试后再放弃。 */
  const openPage = async (sessionId: SessionId, origin: SessionId | undefined): Promise<void> => {
    for (let attempt = 0; attempt < 30; attempt++) {
      try {
        ctx.layout.openPage(PAGE, sessionId, origin)
        ctx.layout.setPageAssistant('auto')
        return
      } catch {
        await new Promise<void>((resolve) => { window.setTimeout(resolve, 32) })
      }
    }
    throw new Error('terminal page unavailable')
  }

  /**
   * 打开一台主机的终端：绑定或新建会话、切到终端模式、补上分组并打开页面。
   *
   * 不指定位置时，已有这台主机的分组就聚焦它，否则在当前分组旁新开一个；
   * 指定位置时（拖拽投放）在目标分组的那一侧拆出新分屏。
   * @param connection - 连接键（`local`、`ssh:<档案 id>` 或工作区回退键）。
   * @param label - 主机标题，作为分组名称。
   * @param resolve - 没有可复用会话时建立会话的动作。
   * @param placement - 拖放得到的插入位置；省略表示普通进入。
   * @returns 会话是否运行在终端模式；连接本身失败时抛出。
   */
  const openHost = async (
    connection: string,
    label: string,
    resolve: () => Promise<SessionId>,
    placement?: TerminalOpenOptions,
  ): Promise<boolean> => {
    const listed = ctx.sessions.list.getSnapshot()
    const bound = state.getSnapshot().sessions[connection]
    const sessionId = bound !== undefined && listed.byId[bound] !== undefined ? bound : await resolve()
    const presetApplied = await ensureTerminalPreset(ctx, sessionId)
    state.actions.bindSession(connection, sessionId, label)
    if (placement === undefined) state.actions.enter(connection)
    else state.actions.openPane(connection, placement)
    const page = ctx.layout.page.getSnapshot()
    const origin = page?.returnSessionId ?? page?.sessionId ?? listed.current
    ctx.sessions.open(sessionId)
    await openPage(sessionId, origin)
    return presetApplied
  }

  const connectLocal = async (): Promise<boolean> =>
    await openHost(LOCAL_CONNECTION, ctx.locale.bind(NS)('localHost'), async () => await ctx.workspaces.connectHome())

  /**
   * 连接一台已保存的远端主机：复用或注册它上次的远端工作区，恢复 SSH 路由后
   * 进入终端。终端 PTY 由 Host 按会话 cwd 路由到远端，本包不保存任何凭据。
   * @param hostId - 左栏里的主机连接键。
   * @returns 会话是否运行在终端模式。
   * @throws 档案已消失、还没有远端目录，或桌面端重连失败时。
   */
  const connectHost = async (hostId: string, placement?: TerminalOpenOptions): Promise<boolean> => {
    const profile = (await readHosts()).find(candidate => remoteHostKey(candidate.id) === hostId)
    if (profile === undefined) throw new Error(`unknown remote host '${hostId}'`)
    const markerPath = profile.markerPath
    if (markerPath === undefined) throw new Error(`remote host '${hostId}' has no remote directory yet`)
    const title = hostTitle(profile)
    const registered = ctx.workspaces.list.getSnapshot().items.find(item => item.path === markerPath)
    const workspace = registered ?? await ctx.workspaces.create({ path: markerPath, title })
    await activateRemote(markerPath)
    return await openHost(hostId, title,
      async () => await ctx.workspaces.connectWorkspace(workspace.workspaceId), placement)
  }

  /**
   * 把左栏的一台主机拖到某个分组旁：按落点方向拆出新分屏并在那里打开它的终端。
   * 本地终端没有档案，直接复用本机会话。
   * @param hostId - 被拖动的主机连接键。
   * @param target - 投放目标分组与落点方向。
   * @returns 会话是否运行在终端模式。
   */
  const connectHostAt = async (
    hostId: string,
    target: { from: string; side: TerminalDropSide },
  ): Promise<boolean> => {
    const { orientation, placement } = splitAtSide(target.side)
    const at: TerminalOpenOptions = { from: target.from, orientation, placement }
    if (hostId === LOCAL_CONNECTION) {
      return await openHost(LOCAL_CONNECTION, ctx.locale.bind(NS)('localHost'),
        async () => await ctx.workspaces.connectHome(), at)
    }
    return await connectHost(hostId, at)
  }

  /**
   * 连接新主机向导刚建立的远端工作区。
   *
   * 向导已经连上主机并发布了 marker，这里只补会话与页面；按档案反查主机键，
   * 使左栏同一台主机在向导结束后仍是同一个连接。
   * @param workspaceId - 向导注册的远端工作区。
   * @returns 会话是否运行在终端模式。
   * @throws 工作区不存在，或桌面端重连失败时。
   */
  const connectWorkspaceHost = async (workspaceId: WorkspaceId): Promise<boolean> => {
    const workspace = ctx.workspaces.list.getSnapshot().items.find(item => item.workspaceId === workspaceId)
    if (workspace === undefined) throw new Error(`unknown workspace '${workspaceId}'`)
    const profile = (await readHosts()).find(candidate => candidate.markerPath === workspace.path)
    const connection = profile === undefined ? `workspace:${String(workspaceId)}` : remoteHostKey(profile.id)
    await activateRemote(workspace.path)
    return await openHost(connection, workspace.title,
      async () => await ctx.workspaces.connectWorkspace(workspaceId))
  }

  const face: TerminalPageFace = {
    hooks: {
      terminalState: state,
      // 占用方来自另一个插件：未装配时页面不提供「新连接」，免得点了没有任何反应。
      hostFlow: {
        getSnapshot: () => ctx.slots.entries('shell.terminal.host.remoteFlow').length > 0,
        subscribe: listener => ctx.slots.subscribe('shell.terminal.host.remoteFlow', listener),
      },
    },
    actions: state.actions,
    terminalUrl,
    listHosts,
    connectLocal,
    connectHost: async hostId => await connectHost(hostId),
    connectHostAt,
    connectWorkspace: connectWorkspaceHost,
  }

  ctx.slots.inject('shell.navigation.entry', () => ctx.slots.register({
    name: 'shell.navigation.entry', id: 'terminal', order: 13, locale: NS,
    inject: () => ({ hooks: { terminalPage: ctx.layout.page }, openTerminal: openTerminalFor(ctx, state, openPage) }),
  }, TerminalNavigationEntry))
  ctx.slots.inject('shell.page', () => ctx.slots.register({
    name: 'shell.page', key: PAGE, locale: NS,
    children: { 'shell.terminal.host.remoteFlow': { kind: 'single', scope: 'root' } },
    inject: () => face,
  }, TerminalPage))
}

type TerminalStateHandle = ReturnType<ReturnType<typeof createTerminalStore>['create']>

/**
 * 创建外侧导航入口的打开动作。
 *
 * 已有连接时回到它绑定的会话；连接还在但不作为当前会话时切回该会话。没有连接或
 * 绑定会话已被移除时停在欢迎页：沿用本页的欢迎页会话，第一次进入才向 Host 建一条
 * 以主目录为工作目录的空白会话。
 * @param ctx - 浏览器插件 Context。
 * @param state - 终端页状态实例。
 * @param openPage - 打开页面座位的动作。
 * @returns 幂等的打开函数；并发点击共用同一次在途打开。
 */
function openTerminalFor(
  ctx: ClientContext,
  state: TerminalStateHandle,
  openPage: (sessionId: SessionId, origin: SessionId | undefined) => Promise<void>,
): () => Promise<void> {
  let opening: Promise<void> | undefined
  return () => {
    opening ??= (async () => {
      const page = ctx.layout.page.getSnapshot()
      const current = ctx.sessions.list.getSnapshot().current
      const origin = page?.returnSessionId ?? current
      const connection = state.getSnapshot().connection
      const listed = ctx.sessions.list.getSnapshot()
      if (connection !== null) {
        const bound = state.getSnapshot().sessions[connection]
        const live = bound === undefined ? undefined : listed.byId[bound]
        if (live !== undefined) {
          ctx.sessions.open(bound as SessionId)
          await openPage(bound as SessionId, origin)
          return
        }
        // 绑定会话已被归档或删除：连接失效，回到欢迎页而不是留下空终端。
        state.actions.leave()
      }
      const remembered = state.getSnapshot().sessions[WELCOME]
      const welcome = remembered === undefined ? undefined : listed.byId[remembered]
      let target = welcome?.id
      if (target === undefined) {
        target = await ctx.workspaces.connectHome()
        state.actions.bindSession(WELCOME, target, ctx.locale.bind(NS)('localHost'))
      }
      await ensureTerminalPreset(ctx, target)
      ctx.sessions.open(target)
      await openPage(target, origin)
    })().finally(() => { opening = undefined })
    return opening
  }
}
