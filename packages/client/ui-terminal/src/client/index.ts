/** 终端页面的外侧入口、主机列表、分屏终端与终端专用模式。 */
import type { ClientContext, SessionId, WorkspaceId } from 'coding-client-runtime/client'
import type { ConnectionHandle } from 'coding-api-remotes/client'
import type {} from 'coding-client-locale/client'
import type {} from 'coding-client-ui-layout/client'
import type { DirectoryFlowOwnerProps } from 'coding-client-ui-workspace/client'
import { OPEN_IN_APP_TERMINAL_ROUTE } from 'coding-host-open-in-app/shared'
import { TerminalNavigationEntry } from './TerminalNavigationEntry.tsx'
import { TerminalPage, LOCAL_CONNECTION, type TerminalPageFace } from './TerminalPage.tsx'
import { createTerminalStore } from './terminal-store.ts'
import { en, NS, zh, type TerminalLocaleKey } from './locales.ts'

const PAGE = 'terminal'
/** 随包的终端专用模式；名单里没有它时会话保持原模式。 */
const PRESET = 'terminal'
/** 欢迎页承载会话在状态里的键：复用同一条空白对话，不随每次进入新建。 */
const WELCOME = 'welcome'

declare module 'coding-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** 终端页文案。 */
    'terminal': TerminalLocaleKey
  }

  interface SlotMap {
    /** 欢迎页「新连接」打开的目录选择交互；由已装配的目录选择包占用。 */
    'shell.terminal.welcome.directoryFlow': { kind: 'single'; scope: 'root'; owner: DirectoryFlowOwnerProps }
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
   * 连接一台主机：绑定或新建会话、切到终端模式、补齐首个终端并打开页面。
   * @param connection - 连接键（`local` 或工作区 id）。
   * @param label - 主机标题，作为首个终端的名称。
   * @param resolve - 没有可复用会话时建立会话的动作。
   * @returns 会话是否运行在终端模式；连接本身失败时抛出。
   */
  const anchor = async (
    connection: string,
    label: string,
    resolve: () => Promise<SessionId>,
  ): Promise<boolean> => {
    const listed = ctx.sessions.list.getSnapshot()
    const bound = state.getSnapshot().sessions[connection]
    const sessionId = bound !== undefined && listed.byId[bound] !== undefined ? bound : await resolve()
    const presetApplied = await ensureTerminalPreset(ctx, sessionId)
    state.actions.bindSession(connection, sessionId, label)
    state.actions.enter(connection)
    const view = state.getSnapshot().views[connection]
    if (view === undefined || view.panes.length === 0) state.actions.openPane(connection, { orientation: 'row' })
    const page = ctx.layout.page.getSnapshot()
    const origin = page?.returnSessionId ?? page?.sessionId ?? listed.current
    ctx.sessions.open(sessionId)
    await openPage(sessionId, origin)
    return presetApplied
  }

  const connectLocal = async (): Promise<boolean> =>
    await anchor(LOCAL_CONNECTION, ctx.locale.bind(NS)('localHost'), async () => await ctx.workspaces.connectHome())

  const connectWorkspace = async (workspaceId: WorkspaceId): Promise<boolean> => {
    const workspace = ctx.workspaces.list.getSnapshot().items.find(item => item.workspaceId === workspaceId)
    return await anchor(workspaceId, workspace?.title ?? workspaceId,
      async () => await ctx.workspaces.connectWorkspace(workspaceId))
  }

  const face: TerminalPageFace = {
    hooks: { terminalState: state },
    actions: state.actions,
    terminalUrl,
    connectLocal,
    connectWorkspace,
    createWorkspace: async input => await ctx.workspaces.create(input),
  }

  ctx.slots.inject('shell.navigation.entry', () => ctx.slots.register({
    name: 'shell.navigation.entry', id: 'terminal', order: 13, locale: NS,
    inject: () => ({ hooks: { terminalPage: ctx.layout.page }, openTerminal: openTerminalFor(ctx, state, openPage) }),
  }, TerminalNavigationEntry))
  ctx.slots.inject('shell.page', () => ctx.slots.register({
    name: 'shell.page', key: PAGE, locale: NS,
    children: { 'shell.terminal.welcome.directoryFlow': { kind: 'single', scope: 'root' } },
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
        state.actions.enter(null)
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
