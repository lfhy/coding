/** 工作区本地启动入口、功能工作台与底栏终端的浏览器插件。 */

import type { ConnectionHandle } from 'coding-client-connection/client'
import { isRemoteWorkspacePath, type ClientContext } from 'coding-client-runtime/client'
import type { SessionId } from 'coding-session/types'
import type { HostObservable } from 'coding-client-ui-slots'
import type {} from 'coding-client-connection/client'
import type {} from 'coding-client-locale/client'
import type { ChatFileOpener } from 'coding-client-ui-conversation/client'
import type {} from 'coding-client-ui-layout/client'
import { OPEN_IN_APP_ICON_PREFIX } from 'coding-host-open-in-app/shared'
import { OpenInAppController } from './controller.ts'
import { OpenInAppAction, type OpenInAppActionInjected } from './OpenInAppAction.tsx'
import { WorkspaceWorkbench, type WorkspaceWorkbenchInjected } from './WorkspaceWorkbench.tsx'
import {
  HeroPanelToggle, WorkbenchPanelToggles,
  type HeroPanelToggleInjected, type WorkbenchPanelTogglesInjected,
} from './WorkbenchPanelToggles.tsx'
import { RetainedTerminalPanel } from './RetainedTerminalPanel.tsx'
import { createRetainedWorkbenchStore } from './store.ts'
import { registerWorkspaceFiles } from './sidebar-files.ts'
import type { WorkspaceFilesOwner } from './WorkspaceFiles.tsx'
import type { SidebarRightTabDefinition } from './sidebar-tab-registry.ts'
import { SidebarRightTabRegistry } from './sidebar-tab-registry.ts'
import { SidebarRightController } from './sidebar-tab-service.ts'
import type {
  SidebarRightTabMenuOwnerProps, SidebarRightTabOwnerProps, SidebarRightTabSlotInject,
  SidebarRightGuideEntryOwnerProps, SidebarRightGuideActionsOwnerProps,
} from './sidebar-tab-contract.ts'
import { workspaceFileName, workspaceFileSegments } from './workspace-path.ts'
import type {
  WorkspaceEntryMutationResult,
  WorkspaceEntryRemovalResult,
  WorkspaceFilePayload,
  WorkspaceFileSaveResult,
  WorkspaceFilesPayload,
  WorkspaceLocatedPath,
} from './wire.ts'
import { en, NS, zh } from './locales.ts'

export type { OpenInAppActionInjected, OpenInAppActionProps } from './OpenInAppAction.tsx'
export type { WorkbenchPanelTogglesInjected, WorkbenchPanelTogglesProps } from './WorkbenchPanelToggles.tsx'
export type { SidebarRightTabDefinition, SidebarRightGuideEntry, SidebarRightGuideBox } from './sidebar-tab-registry.ts'
export type {
  SidebarRightTabOwnerProps, SidebarRightTabInfo, SidebarRightTabInjected, UseSidebarRightTabInfo,
  SidebarRightTabActions, SidebarRightTabCommands, SidebarRightTabNavigation, SidebarRightTabPlacement,
  SidebarRightDestination, SidebarRightNavigationParams, SidebarRightTabParamsFor, SidebarRightResourceParams,
  SidebarRightTabParamsMap, SidebarRightResourceParamsMap, SidebarRightTabMenuOwnerProps,
  SidebarRightGuideEntryOwnerProps, SidebarRightGuideActionEntry, SidebarRightGuideActionsOwnerProps,
} from './sidebar-tab-contract.ts'
export type { SidebarRightOpenTab } from './sidebar-tab-lifetime.ts'
export type { FloatRect, PaneId, TabId, TabRecord, TabOpenMode } from './dock.ts'
export type {
  ISidebarRight, SidebarRightKindOptions, SidebarRightOpenOptions, SidebarRightUpdateOptions,
  SidebarRightPlacement, SidebarRightOpenContentOptions, SidebarRightOpenTabOptions, SidebarRightOpenResourceOptions,
  SidebarRightCloseHandler, SidebarRightTarget,
} from './sidebar-tab-service.ts'
export type {
  WorkspaceEntryMutationPayload, WorkspaceEntryMutationResult, WorkspaceEntryRemovalResult,
  WorkspaceFileEntry, WorkspaceFilePayload, WorkspaceFileSaveResult, WorkspaceFilesPayload, WorkspaceLocatedPath,
} from './wire.ts'

/** Session 绑定的工作区文件协议；IDE 与内置工作台共享同一 Host 边界。 */
export interface WorkspaceFilesService {
  list(sessionId: SessionId, segments: readonly string[], signal?: AbortSignal): Promise<WorkspaceFilesPayload>
  read(sessionId: SessionId, segments: readonly string[], signal?: AbortSignal): Promise<WorkspaceFilePayload>
  save(sessionId: SessionId, segments: readonly string[], baseVersion: string, content: string, signal?: AbortSignal):
  Promise<WorkspaceFileSaveResult>
  /** 同一目录内改名；返回新段链，调用方据此改写已打开的标签。 */
  rename(sessionId: SessionId, segments: readonly string[], name: string, signal?: AbortSignal):
  Promise<WorkspaceEntryMutationResult>
  /** 移动到另一个目录；`directory` 为空数组表示工作区根。 */
  move(sessionId: SessionId, segments: readonly string[], directory: readonly string[], signal?: AbortSignal):
  Promise<WorkspaceEntryMutationResult>
  /** 删除条目；目录必须显式 `recursive`，界面先向用户确认。 */
  remove(sessionId: SessionId, segments: readonly string[], recursive: boolean, signal?: AbortSignal):
  Promise<WorkspaceEntryRemovalResult>
  locate(sessionId: SessionId, path: string, signal?: AbortSignal): Promise<WorkspaceLocatedPath>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 当前 Client 插件树贡献的右侧标签类型。 */
    sidebarRightTabs: SidebarRightTabRegistry
    /** 会话级标签、资源导航与面板布局。 */
    sidebarRight: SidebarRightController
    /** Session 绑定的工作区目录、文本读取与版本化保存。 */
    workspaceFiles: WorkspaceFilesService
  }
}

declare module 'coding-client-ui-slots' {
  interface SlotMap {
    /** 官方文件插件按会话共享目录状态，为文件页和预览提供导航器与开关。 */
    'workbench.files': { kind: 'single'; scope: 'session'; owner: WorkspaceFilesOwner }
    /** 按优先级注册 select，首个命中项接管新标签页，通过 useTabInfo() 操作当前引导标签。全部返回 null 时显示 Coding 功能菜单。 */
    'sidebar.right.tab.guide': {
      kind: 'chain'
      scope: 'session'
      hookContext: SidebarRightTabOwnerProps
      inject: SidebarRightTabSlotInject
    }
    /** 以标签定义 id 为 key 定制一个引导入口。组件收到 entryId、kind、标题、可选描述及 useTabInfo()。未注册时显示定义的图标与文字。 */
    'sidebar.right.tab.guide.entry': {
      kind: 'keyed'
      scope: 'session'
      owner: SidebarRightGuideEntryOwnerProps
      hookContext: SidebarRightTabOwnerProps
      inject: SidebarRightTabSlotInject
    }
    /** 向“更多”菜单追加操作。各组件共享入口列表、打开、固定和关闭回调，互不替换。没有注册项时隐藏菜单。 */
    'sidebar.right.tab.guide.actions': { kind: 'list'; scope: 'root'; owner: SidebarRightGuideActionsOwnerProps }
    /** 向标签右键菜单追加操作。组件收到目标标签摘要和关闭菜单的 dismiss 回调；未注册时仍可使用内置菜单。 */
    'sidebar.right.tab.menu.item': { kind: 'list'; scope: 'session'; owner: SidebarRightTabMenuOwnerProps }
    /** 第三方标签的内容座位；注册键等于定义 id。 */
    'sidebar.right.pane.tab': {
      kind: 'keyed'
      scope: 'session'
      owner: SidebarRightTabOwnerProps
      hookContext: SidebarRightTabOwnerProps
      inject: SidebarRightTabSlotInject
    }
    /** 第三方标签的标题座位；未注册时工作台使用保存的名称。 */
    'sidebar.right.pane.tab.title': {
      kind: 'keyed'
      scope: 'session'
      owner: SidebarRightTabOwnerProps
      hookContext: SidebarRightTabOwnerProps
      inject: SidebarRightTabSlotInject
    }
  }
}

/** locale、slot、布局、会话与工作区选择需要的服务。 */
export const inject = ['slots', 'locale', 'layout', 'sessions', 'workspaces', 'connection']

/**
 * 读取可以操作工作台的当前会话：包括空白会话，只有当前会话尚不可寻址时返回 undefined。
 * @param ctx - Client 根上下文。
 * @returns 可操作工作台的会话 id，或 undefined。
 */
function activeSessionId(ctx: ClientContext): SessionId | undefined {
  const state = ctx.sessions.list.getSnapshot()
  const current = state.current
  return current !== undefined && state.byId[current] !== undefined ? current : undefined
}

/**
 * 注册会话页头入口、功能工作台、保留式底栏终端与面板开关。
 * @param ctx - Client 根上下文。
 */
export function apply(ctx: ClientContext): void {
  const controller = new OpenInAppController()
  const connection = ctx.get('connection') as ConnectionHandle
  // 底栏终端按工作区共享，右栏只用会话 id。
  const workspaceKey = (sessionId: SessionId): string =>
    (ctx.get('workspaces') as { workspaceKeyOf?: (id: SessionId) => string } | undefined)
      ?.workspaceKeyOf?.(sessionId) ?? sessionId
  const sidebarRightTabs = new SidebarRightTabRegistry()
  const sidebarRight = new SidebarRightController(
    sidebarRightTabs,
    ctx.layout,
    () => activeSessionId(ctx),
    listener => ctx.sessions.list.subscribe(listener),
  )
  const workspaceFiles: WorkspaceFilesService = {
    list: (sessionId, segments, signal) => controller.listFiles(sessionId, segments, signal),
    read: (sessionId, segments, signal) => controller.readFile(sessionId, segments, signal),
    save: (sessionId, segments, baseVersion, content, signal) =>
      controller.saveFile(sessionId, segments, baseVersion, content, signal),
    rename: (sessionId, segments, name, signal) => controller.renameEntry(sessionId, segments, name, signal),
    move: (sessionId, segments, directory, signal) => controller.moveEntry(sessionId, segments, directory, signal),
    remove: (sessionId, segments, recursive, signal) => controller.deleteEntry(sessionId, segments, recursive, signal),
    locate: (sessionId, path, signal) => controller.locateFile(sessionId, path, signal),
  }
  ctx.effect(() => ctx.reflect.provide('workspaceFiles', workspaceFiles), 'open-in-app: workspace files service')
  const t = ctx.locale.bind(NS)
  // 远端工作区的 cwd 只是本地占位目录：工具路径属于远端执行世界，本机打开器打不开，
  // 由 Host 在 Session 自己的执行世界里定位成 provider 段后再进内置工作台预览。
  const openRemoteFile = async (sessionId: SessionId, path: string): Promise<void> => {
    const located = await controller.locateFile(sessionId, path).catch(() => {
      throw new Error(t('file.remoteUnavailable', { path }))
    })
    const opened = sidebarRight.openFileForSession(sessionId, {
      // 定位结果至少一段，最后一段就是预览标签的文件名。
      name: located.segments[located.segments.length - 1] as string,
      segments: located.segments,
    })
    if (!opened) throw new Error(t('file.workbenchUnavailable'))
  }
  const chatFileOpener: ChatFileOpener = {
    open: (sessionId, path) => {
      if (path === '.') return sidebarRight.openFileManagerForSession(sessionId) ? Promise.resolve() : undefined
      const cwd = ctx.sessions.list.getSnapshot().byId[sessionId]?.cwd
      // 远端工作区不能回落到 Host 的系统打开器：那些路径只存在于远端主机上。
      const remote = cwd !== undefined && isRemoteWorkspacePath(cwd)
      const segments = workspaceFileSegments(cwd, path)
      if (segments !== undefined) {
        const opened = sidebarRight.openFileForSession(sessionId, {
          name: workspaceFileName(path), segments,
        })
        if (opened) return Promise.resolve()
        return remote ? Promise.reject(new Error(t('file.workbenchUnavailable'))) : undefined
      }
      return remote ? openRemoteFile(sessionId, path) : undefined
    },
  }
  ctx.provide('chatFileOpener', chatFileOpener)
  const sidebarRightSource: HostObservable<readonly SidebarRightTabDefinition[]> = {
    getSnapshot: () => sidebarRightTabs.entries(),
    subscribe: listener => sidebarRightTabs.subscribe(listener),
  }
  ctx.effect(() => {
    const disposeTabs = ctx.reflect.provide('sidebarRightTabs', sidebarRightTabs)
    const disposeActions = ctx.reflect.provide('sidebarRight', sidebarRight)
    return () => {
      void disposeActions()
      void disposeTabs()
    }
  }, 'open-in-app: sidebar right services')
  ctx.effect(() => {
    const knownIds = new Set(sidebarRightTabs.entries().map(definition => definition.id))
    return sidebarRightTabs.subscribe(() => {
      for (const id of knownIds) {
        if (sidebarRightTabs.has(id)) continue
        sidebarRight.closeDefinitionTabs(id)
        knownIds.delete(id)
      }
      for (const definition of sidebarRightTabs.entries()) knownIds.add(definition.id)
    })
  }, 'open-in-app: close unloaded tab definitions')
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'open-in-app: dictionaries')

  ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
    name: 'conversation.session.header.utilities',
    id: 'open-in-app',
    order: -10,
    locale: NS,
    inject: (sessionId: SessionId): OpenInAppActionInjected => ({
      hooks: {
        openInAppTargets: controller.targets,
        openInAppChoice: controller.choice,
        workbenchLayout: ctx.layout.workbench(sessionId),
      },
      load: path => controller.load(path),
      launch: (appId, path) => controller.launch(appId, path),
      choose: (appId) => { controller.choose(appId) },
      iconUrl: appId => `${OPEN_IN_APP_ICON_PREFIX}/${appId}`,
      openWorkbench: () => { ctx.layout.openWorkbench(sessionId) },
    }),
  }, OpenInAppAction))

  registerWorkspaceFiles(ctx, controller, sidebarRight)
  ctx.slots.inject('workbench', () => {
    // 根级实例归本次注册持有。服务和 React 看到同一次同步提交，不通过渲染 effect 转抄标签。
    const handle = createRetainedWorkbenchStore()
    const surface = handle.create()
    const workbench = { ...handle, create: () => surface }
    const disposeWorkbench = ctx.slots.register({
      name: 'workbench',
      children: {
        'workbench.files': { kind: 'single', scope: 'session' },
        'sidebar.right.tab.guide': { kind: 'chain', scope: 'session', inject: sidebarRight.slotInject(false) },
        'sidebar.right.tab.guide.entry': { kind: 'keyed', scope: 'session', inject: sidebarRight.slotInject(false) },
        'sidebar.right.tab.guide.actions': { kind: 'list', scope: 'root' },
        'sidebar.right.tab.menu.item': { kind: 'list', scope: 'session' },
        'sidebar.right.pane.tab': { kind: 'keyed', scope: 'session', inject: sidebarRight.slotInject(false) },
        'sidebar.right.pane.tab.title': { kind: 'keyed', scope: 'session', inject: sidebarRight.slotInject(true) },
      },
      locale: NS,
      store: workbench,
      inject: (): WorkspaceWorkbenchInjected => {
        sidebarRight.attach(surface)
        return {
          hooks: {
            sidebarRightTabs: sidebarRightSource,
            guideActions: {
              getSnapshot: () => ctx.slots.entries('sidebar.right.tab.guide.actions').length > 0,
              subscribe: listener => ctx.slots.subscribe('sidebar.right.tab.guide.actions', listener),
            },
          },
          readFile: (sessionId, segments, signal) => controller.readFile(sessionId, segments, signal),
          readMedia: (sessionId, segments, signal) => controller.readMedia(sessionId, segments, signal),
          entryAction: (sessionId, segments, action, signal) =>
            controller.entryAction(sessionId, segments, action, signal),
          renameEntry: (sessionId, segments, name, signal) =>
            controller.renameEntry(sessionId, segments, name, signal),
          removeEntry: (sessionId, segments, recursive, signal) =>
            controller.deleteEntry(sessionId, segments, recursive, signal),
          gitHistory: async (sessionId, query, signal) => {
            const response = await connection.api.workspace.gitHistory({ sessionId, ...query }, signal)
            if (!response.result.ok) throw new Error(response.result.error.message)
            return response.result.value
          },
          terminalUrl: (sessionId, cols, rows) => controller.terminalUrl(sessionId, cols, rows),
          closeWorkbench: (sessionId) => { ctx.layout.closeWorkbench(sessionId) },
          openWorkbench: (sessionId) => { ctx.layout.openWorkbench(sessionId) },
          toggleWorkbenchFullscreen: (sessionId) => { ctx.layout.toggleWorkbenchFullscreen(sessionId) },
          toggleBottom: (sessionId) => { ctx.layout.toggleWorkbenchBottom(workspaceKey(sessionId)) },
          openSidebarTab: (sessionId, kind) => { sidebarRight.openTabIn(sessionId, kind) },
          closeSidebarTab: (sessionId, tabId) => { sidebarRight.closeTab(sessionId, tabId) },
          measureSidebar: (width) => { sidebarRight.measure(width) },
          refreshSidebarTab: (sessionId, tabId) => sidebarRight.refresh(sessionId, tabId),
          openCreatedSidebarTab: (sessionId, kind, address, launcherId, params) => {
            sidebarRight.openResourceForSession(sessionId, address, {
              kind, launcherId, ...(params === undefined ? {} : { params }),
            })
          },
        }
      },
    }, WorkspaceWorkbench)
    return () => {
      sidebarRight.detach()
      disposeWorkbench()
    }
  })

  ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
    name: 'conversation.session.header.utilities',
    id: 'workbench-panels',
    order: 20,
    locale: NS,
    inject: (sessionId: SessionId): WorkbenchPanelTogglesInjected => ({
      hooks: { workbenchLayout: ctx.layout.workbench(sessionId) },
      toggleWorkbench: () => { ctx.layout.toggleWorkbench(sessionId) },
      toggleBottom: () => { ctx.layout.toggleWorkbenchBottom(workspaceKey(sessionId)) },
    }),
  }, WorkbenchPanelToggles))

  let connectingHeroSession: { intent: number; target: string | undefined; promise: Promise<SessionId> } | undefined
  let latestHeroRequest = 0
  const toggleHeroPanel = async (panel: HeroPanelToggleInjected['panel']): Promise<void> => {
    const request = ++latestHeroRequest
    const intent = ctx.layout.conversationIntent
    let sessionId = activeSessionId(ctx)
    if (sessionId === undefined) {
      const target = ctx.workspaces.list.getSnapshot().recentWorkspaceId
      if (connectingHeroSession?.intent !== intent || connectingHeroSession.target !== target) {
        const promise = target === undefined
          ? ctx.workspaces.connectHome() : ctx.workspaces.connectWorkspace(target)
        const connection = { intent, target, promise }
        connectingHeroSession = connection
        void promise.finally(() => {
          if (connectingHeroSession === connection) connectingHeroSession = undefined
        }).catch(() => {})
      }
      sessionId = await connectingHeroSession.promise
      // 异步连接只能兑现同一新对话意图中最后一次有效的面板点击。
      if (request !== latestHeroRequest || intent !== ctx.layout.conversationIntent) return
      if (ctx.sessions.list.getSnapshot().current !== undefined) return
      ctx.sessions.open(sessionId)
    }
    ctx.layout.toggleHeroPanel(workspaceKey(sessionId), panel, sessionId)
  }
  ctx.slots.inject('conversation.hero.actions', () => ctx.slots.register({
    name: 'conversation.hero.actions',
    id: 'bottom-toggle',
    order: 0,
    locale: NS,
    inject: (): HeroPanelToggleInjected => ({
      panel: 'bottom',
      workbenchSource: sessionId => ctx.layout.workbench(sessionId),
      togglePanel: () => toggleHeroPanel('bottom'),
    }),
  }, HeroPanelToggle))
  ctx.slots.inject('conversation.hero.actions', () => ctx.slots.register({
    name: 'conversation.hero.actions',
    id: 'files-toggle',
    order: 10,
    locale: NS,
    inject: (): HeroPanelToggleInjected => ({
      panel: 'files',
      workbenchSource: sessionId => ctx.layout.workbench(sessionId),
      togglePanel: () => toggleHeroPanel('files'),
    }),
  }, HeroPanelToggle))

  ctx.slots.inject('workbench.bottom', () => ctx.slots.register({
    name: 'workbench.bottom',
    locale: NS,
    inject: () => ({
      terminalUrl: (sessionId: SessionId, cols: number, rows: number) => controller.terminalUrl(sessionId, cols, rows),
      workspaceKey,
      closeBottom: (sessionId: SessionId) => { ctx.layout.closeWorkbenchBottom(workspaceKey(sessionId)) },
    }),
  }, RetainedTerminalPanel))
}
