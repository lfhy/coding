/**
 * 工作区浏览器与欢迎页选择器分别占用侧栏和对话 slot，均通过全局 hook 读取 Host 工作区。
 * 两者各自声明目录流子 slot，供可替换的选择器插件占用。
 */
import type { ConnectionHandle } from 'coding-client-connection/client'
import type { HostObservable } from 'coding-client-ui-slots'
import type { ClientContext, RemoteHostsSource } from 'coding-client-runtime/client'
// 类型导入补齐 locale 与 layout 对 Context 的服务声明。
import type {} from 'coding-client-locale/client'
import type {} from 'coding-client-ui-layout/client'
// 仅类型引入：拉入终端页声明的「新连接」主机连接流程槽位。
import type {} from 'coding-client-ui-terminal/client'
import { GitCloneAuthRequired } from './contract/slots.ts'
import type { WorkspaceBrowserInjected, WorkspacePickerInjected } from './contract/slots.ts'
import { createWorkspaceViewStore } from './stores.ts'
import { WorkspaceBrowser } from './WorkspaceBrowser.tsx'
import { WorkspacePicker } from './WorkspacePicker.tsx'
import { NewConversationModeSwitch } from './NewConversationModeSwitch.tsx'
import { TerminalRemoteHostFlow, type TerminalRemoteHostFlowFace } from './TerminalRemoteHostFlow.tsx'
import { getRemoteSshBridge } from './remote.ts'
import { en, zh, type WorkspaceKey } from './locales.ts'

export type {
  DirectoryFlowOwnerProps, DirectoryFlowSlotName, DirectoryPickingHooks, DirectoryPickingInjected,
  GitCloneOutcome, GitCloneRequestInput, WorkspaceBrowserInjected, WorkspaceBrowserProps,
  WorkspacePickerInjected, WorkspacePickerProps,
} from './contract/slots.ts'
export { GitCloneAuthRequired } from './contract/slots.ts'
export type { WorkspaceKey } from './locales.ts'

declare module 'coding-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** 工作区浏览与选择流程文案。 */
    workspace: WorkspaceKey
  }
}

/** 本插件持有的字典命名空间。 */
const NS = 'workspace'

/**
 * 必需服务。目标 slot 由侧栏和对话插件声明，其加载元数据不保证 apply 顺序；
 * 注册仍通过 `slots.inject()` 等待各自的 slot 声明。
 */
export const inject = ['slots', 'layout', 'sessions', 'workspaces', 'locale', 'connection']

/**
 * 在目标 slot 声明后注册浏览器与选择器；注入只返回回调，数据由全局 hook 读取。
 * @param ctx - Client 根上下文。
 */
export function apply(ctx: ClientContext): void {
  const connection = ctx.get('connection') as ConnectionHandle
  const hostDescription = connection.hostDescription
  // 两个根作用域入口共用同一份浏览 store；页面模式仍由新对话 owner 单独持有。
  const viewStore = createWorkspaceViewStore()
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-workspace: dictionaries')

  // 桌面端可用已保存的凭据恢复远端连接；普通 Web 没有 preload 桥，不注册该服务。
  const remoteBridge = getRemoteSshBridge()
  if (remoteBridge !== undefined) {
    ctx.effect(() => ctx.reflect.provide('remoteWorkspace', {
      activate: async (path: string): Promise<void> => {
        const result = await remoteBridge.reconnectWorkspace(path)
        if (result.kind === 'error') throw new Error(result.message)
        if (result.kind === 'host-key-confirmation') {
          throw new Error('远端主机密钥需要重新确认，请从连接向导重新连接。')
        }
      },
    }), 'ui-workspace: remote workspace activation')
    // 终端页的主机列表与侧栏共用同一份档案：只暴露目标身份与目录，凭据仍留在桌面壳。
    const inventory: RemoteHostsSource = { hosts: async () => await remoteBridge.profiles() }
    ctx.effect(() => ctx.reflect.provide('remoteHosts', inventory), 'ui-workspace: remote host inventory')
  }

  const searchSessions: WorkspaceBrowserInjected['searchSessions'] = async (query, signal) => {
    const result = await ctx.sessions.search(query, signal)
    if (!result.ok) throw new Error(result.error.message)
    return result.value
  }

  // Stable per-surface occupancy sources (the renderer's hook cache keys by
  // source identity): true while the surface's directory-flow hole is filled.
  const flowSource = (hole: 'sidebar.workspaces.directoryFlow' | 'conversation.hero.workspace.directoryFlow'): HostObservable<boolean> => ({
    getSnapshot: () => ctx.slots.entries(hole).length > 0,
    subscribe: listener => ctx.slots.subscribe(hole, listener),
  })
  const browserFlowSource = flowSource('sidebar.workspaces.directoryFlow')
  const pickerFlowSource = flowSource('conversation.hero.workspace.directoryFlow')
  const browserInjected = (): WorkspaceBrowserInjected => ({
    // 分组动作保留指定工作区；无指定时由运行时继承当前会话工作区，再退到最近工作区。
    startSession: (workspaceId) => {
      ctx.layout.beginNewConversation()
      ctx.workspaces.startSession(workspaceId)
    },
    open: (sessionId) => { ctx.sessions.open(sessionId) },
    searchSessions,
    searchResultLimit: ctx.sessions.searchResultLimit,
    renameSession: async (sessionId, title) => {
      // Row → session-face hop: rename is a per-session verb (ISession), not
      // a list-service verb; the binding resolves any listed session.
      const session = ctx.sessions.binding(sessionId)?.session
      if (session === undefined) throw new Error(`unknown session "${sessionId}"`)
      const result = await session.rename(title)
      if (!result.ok) throw new Error(result.error.message)
    },
    forkSession: (sessionId) => {
      ctx.sessions.fork({ sessionId, increaseTitle: true })
        .then((childId) => { ctx.sessions.open(childId) })
        .catch(() => {
          // Fork or child-rename failure keeps the current selection.
        })
    },
    renameWorkspace: async (workspaceId, title) => { await ctx.workspaces.rename(workspaceId, title) },
    deleteWorkspace: async (workspaceId) => { await ctx.workspaces.delete(workspaceId) },
    insertWorkspaceBefore: async (workspaceId, beforeWorkspaceId) => {
      await ctx.workspaces.insertBefore(workspaceId, beforeWorkspaceId)
    },
    archiveSession: async (sessionId) => { await ctx.workspaces.archiveSession(sessionId) },
    insertSessionBefore: async (workspaceId, sessionId, beforeSessionId) => {
      await ctx.workspaces.insertSessionBefore(workspaceId, sessionId, beforeSessionId)
    },
    createWorkspace: input => ctx.workspaces.create(input),
    hooks: { directoryFlow: browserFlowSource, hostDescription },
  })
  const pickerInjected = (): WorkspacePickerInjected => ({
    createWorkspace: input => ctx.workspaces.create(input),
    startUnscopedSession: () => {
      ctx.layout.beginNewConversation()
      return ctx.workspaces.startSessionWithoutWorkspace()
    },
    // 克隆只负责把远端落到目录，工作区注册仍由上方 createWorkspace 完成；
    // 需要认证时把远端交给界面弹窗，绝不在这里静默重试。
    cloneRepository: async (input) => {
      const response = await connection.api.workspace.gitClone(input)
      if (response.result.ok) return response.result.value
      const { error } = response.result
      if (error.code === 'git-clone-auth-required') {
        throw new GitCloneAuthRequired(error.details.url, error.details.credentialRef)
      }
      throw new Error(error.message)
    },
    forgetGitCredentials: async (ref) => {
      const response = await connection.api.credentials.unset({ ref })
      if (!response.result.ok) throw new Error(response.result.error.message)
    },
    hooks: { directoryFlow: pickerFlowSource },
  })
  // Each registration declares its directory-flow child in the same call;
  // slot injection follows both the owner and declaration HMR lifetimes.
  ctx.slots.inject('sidebar.workspaces', () => ctx.slots.register(
    {
      name: 'sidebar.workspaces',
      children: { 'sidebar.workspaces.directoryFlow': { kind: 'single', scope: 'root' } },
      store: viewStore,
      inject: browserInjected,
      locale: NS,
    },
    WorkspaceBrowser,
  ))
  ctx.slots.inject('conversation.hero.mode', () => ctx.slots.register({
    name: 'conversation.hero.mode',
    store: viewStore,
    locale: NS,
  }, NewConversationModeSwitch))
  ctx.slots.inject('conversation.hero.workspace', () => ctx.slots.register(
    {
      name: 'conversation.hero.workspace',
      children: { 'conversation.hero.workspace.directoryFlow': { kind: 'single', scope: 'root' } },
      inject: pickerInjected,
      locale: NS,
    },
    WorkspacePicker,
  ))
  // 终端页「新连接」复用同一套远端 SSH 向导；声明归终端页，占用在这里。
  ctx.slots.inject('shell.terminal.host.remoteFlow', () => ctx.slots.register({
    name: 'shell.terminal.host.remoteFlow',
    locale: NS,
    inject: (): TerminalRemoteHostFlowFace => ({ createWorkspace: input => ctx.workspaces.create(input) }),
  }, TerminalRemoteHostFlow))
}
