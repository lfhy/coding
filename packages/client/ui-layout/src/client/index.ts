/**
 * 布局插件的浏览器入口。一次 root 注册同时声明子 slot、创建布局 store，
 * 并将绑定 actions 接到 `ctx.layout`；独立 effect 负责主题 DOM 投影。
 */
import type { ClientContext } from 'coding-client-runtime/client'
import type { SessionId } from 'coding-session/types'
import type { HostObservable } from 'coding-client-ui-slots'
import type { ThemeSnapshot } from 'coding-client-ui-theme/client'
import type {} from 'coding-client-locale/client'
import type {} from 'coding-client-ui-settings/client'
import type { AppFrameInjected } from './AppFrame.tsx'
import type { PanelActions } from './service.ts'
import { WindowShell } from './WindowShell.tsx'
import { createLayoutStore } from './stores.ts'
import { LayoutController } from './service.ts'
import { ThemePresenter } from './theme-presenter.ts'
import { en, zh, type LayoutKey } from './locales.ts'

declare module 'coding-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** 窗口导航与布局壳悬浮对话控件文案。 */
    layout: LayoutKey
  }
}

const NS = 'layout'

export { LayoutController } from './service.ts'
export type { ILayout, WorkbenchLayoutSnapshot } from './service.ts'
export type { PageRoute } from './stores.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 客户端布局的跨插件动作。 */
    layout: import('./service.ts').ILayout
  }
}

declare module 'coding-client-ui-slots' {
  interface SlotMap {
    /** 整个左侧导航栏；占用者负责展开态和紧凑 rail。 */
    'sidebar': { kind: 'single'; scope: 'root'; owner: SidebarOwnerProps }
    /** 对话主区域；无当前会话时仍保持同一个 `session-maybe` entry。 */
    'conversation': { kind: 'single'; scope: 'session-maybe'; owner: ConvOwnerProps }
    /** 既有会话详情栏；工作台打开时保持挂载但不参与布局。 */
    'details': { kind: 'single'; scope: 'session'; owner: DetailsOwnerProps }
    /**
     * 根级固定工作台右栏；占用者按会话保留标签与终端树，关闭与会话切换时 entry 保持挂载。
     */
    'workbench': { kind: 'single'; scope: 'root'; owner: WorkbenchOwnerProps }
    /** 根布局持有的终端底栏；会话切换时保留各会话的终端树。 */
    'workbench.bottom': { kind: 'single'; scope: 'root'; owner: WorkbenchBottomOwnerProps }
    /** 全框架浮层；容器透传指针事件，由各 entry 自行恢复。 */
    'shell.overlay': { kind: 'list'; scope: 'root' }
    /** 主内容区的独立会话页面；由根布局保持侧栏与背景会话的挂载。 */
    'shell.page': { kind: 'keyed'; scope: 'session'; owner: ShellPageOwnerProps }
    /** 外层窄导航中部的图标入口；排在主页图标之后、底部设置之前。 */
    'shell.navigation.entry': { kind: 'list'; scope: 'root'; owner: ShellNavigationEntryOwnerProps }
    /** 外层窄导航底部的主题外观入口；不随内层侧栏折叠或卸载。 */
    /** 外层窄导航底部的设置入口；不随内层侧栏折叠或卸载。 */
    'shell.settings': { kind: 'single'; scope: 'root'; owner: ShellSettingsOwnerProps }
  }
}

/** 导航栏 owner share。 */
export interface SidebarOwnerProps {
  /** 是否显示紧凑 rail。 */
  collapsed: boolean
  /** 实际渲染宽度。 */
  width: number
  /** 欢迎页右上角可操作时，新对话行只隐藏重复的工作台面板按钮。 */
  welcomeActionsVisible: boolean
}

/** 对话区域需要知道侧边栏的实际收起状态，以呈现欢迎页入口。 */
export interface ConvOwnerProps {
  /** 响应式折叠后的实际状态，而非用户保存的宽度偏好。 */
  sidebarCollapsed: boolean
  /** 作为独立页面的上下文助手时，隐藏完整对话页才需要的入口。 */
  inPageAssistant?: boolean | undefined
  /** 底栏打开时，对话可上报保留页头、消息和输入区所需的最低高度。没有面板时传 0。 */
  onMinimumHeightChange?: (height: number) => void
}

/** 详情栏没有额外 owner 数据；会话 id 由框架提供。 */
export interface DetailsOwnerProps {}

/** 工作台右栏 owner share。 */
export interface WorkbenchOwnerProps {
  /** 当前会话的工作台是否可见。 */
  shown: boolean
  /** 是否由用户显式最大化。 */
  fullscreen: boolean
  /** 对话和工作台无法并排时，右栏覆盖对话。 */
  drawer?: boolean
  /** 底栏是否实际可见。 */
  bottomOpen: boolean
}

/** 工作台底栏 owner share。 */
export interface WorkbenchBottomOwnerProps {
  /** 当前会话；无选择时底栏仍保留其他会话的终端。 */
  sessionId: SessionId | undefined
  /** 当前会话的底栏是否实际可见。 */
  shown: boolean
}

/** 独立页面接收返回动作与内层侧栏的当前事实；会话身份由框架标准 seat 注入。 */
export interface ShellPageOwnerProps {
  closePage: () => void
  /** 与对话侧栏相同的响应式折叠状态，页面切换时不重置。 */
  sidebarCollapsed: boolean
  /** 与对话侧栏相同的实际宽度，包含窄屏的 56px 图标轨。 */
  sidebarWidth: number
  /** 助手的实际显隐；自动模式下由主内容可用宽度决定。 */
  assistantOpen: boolean
  /** 供页头开关通过 aria-controls 关联同一会话区域。 */
  assistantPanelId: string
  /** 切换当前页面的助手，不切换会话。 */
  toggleAssistant: () => void
}

/** 设置触发器的呈现约定；外层导航固定使用紧凑图标。 */
export interface ShellSettingsOwnerProps {
  wide: boolean
}

/** 外层窄导航入口没有 owner 数据；注册者渲染自己的 36×36 图标按钮。 */
export interface ShellNavigationEntryOwnerProps {}

/** Cordis fiber 所需服务。 */
export const inject = ['slots', 'theme', 'locale', 'sessions']

/**
 * 注册窗口外壳、`ctx.layout` 和主题呈现器。
 * @param ctx - 客户端根 Context。
 * @returns 无返回值；生命周期由 `ctx.effect` 管理。
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-layout: dictionaries')
  const layout = new LayoutController(() => ctx.sessions.list.getSnapshot())
  const theme = ctx.theme
  const themeSource: HostObservable<ThemeSnapshot> = {
    getSnapshot: () => theme.getTheme(),
    subscribe: listener => ctx.on('theme/change', () => { listener() }),
  }
  ctx.effect(() => {
    const disposeService = ctx.reflect.provide('layout', layout)
    const disposeRegistration = ctx.slots.register({
      name: 'root',
      locale: NS,
      children: {
        'sidebar': { kind: 'single', scope: 'root' },
        'conversation': { kind: 'single', scope: 'session-maybe' },
        'details': { kind: 'single', scope: 'session' },
        'workbench': { kind: 'single', scope: 'root' },
        'workbench.bottom': { kind: 'single', scope: 'root' },
        'shell.overlay': { kind: 'list', scope: 'root' },
        'shell.page': { kind: 'keyed', scope: 'session' },
        'shell.navigation.entry': { kind: 'list', scope: 'root' },
        'shell.settings': { kind: 'single', scope: 'root' },
      },
      store: createLayoutStore,
      inject: (actions: PanelActions): AppFrameInjected => {
        layout.attachPanels(actions)
        // 工作台尺寸与底栏按工作区保存；没有 workspaces 服务的部署退回会话 id。
        const workspaces = ctx.get('workspaces') as { workspaceKeyOf?: (id: SessionId) => string } | undefined
        return {
          workspaceKeyOf: sessionId => workspaces?.workspaceKeyOf?.(sessionId) ?? sessionId,
          restoreConversation: (sessionId) => { ctx.get('sessions')?.open(sessionId) },
          publishWorkbench: (sessionId, state) => { layout.publishWorkbench(sessionId, state) },
          retainWorkbenchViews: (ids) => { layout.retainWorkbenchViews(ids) },
          publishPage: (page) => { layout.publishPage(page) },
          startPageConversation: () => { layout.startPageConversation() },
          hooks: { theme: themeSource, pageConversation: layout.pageConversation },
          setTheme: (id) => { theme.setTheme(id) },
          openThemeAppearance: () => { ctx.get('settingsPanel')?.open('appearance') },
        }
      },
    }, WindowShell)
    return () => {
      layout.detachPanels()
      disposeRegistration()
      void disposeService()
    }
  }, 'ui-layout: service + root registration')

  ctx.effect(() => {
    const presenter = new ThemePresenter()
    presenter.apply(theme.getTheme())
    const off = ctx.on('theme/change', (snapshot) => { presenter.apply(snapshot) })
    return () => {
      off()
      presenter.dispose()
    }
  }, 'ui-layout: theme presenter')
}
