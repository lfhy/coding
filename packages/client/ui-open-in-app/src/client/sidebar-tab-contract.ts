/** dsh 右侧栏插件读取的标签契约，以及 Coding 原有的标签组件属性。 */
import type { SlotHookFactory } from 'coding-client-ui-slots'
import type { PaneId, TabOpenMode, TabRecord } from './dock.ts'
import type { WorkbenchExternalParams, WorkbenchExternalTab } from './store.ts'

/** 内容与标题共享的组件属性，保留既有插件使用的 DOM 关联与操作。 */
export interface SidebarRightTabOwnerProps {
  tab: WorkbenchExternalTab
  shown: boolean
  /** 桌面 WebContentsView 必须让位于会话浮层、标签菜单或拖动反馈。 */
  covered?: boolean
  /** 原生网页宿主只接收两个停靠位置之一，不接受插件自造的窗口。 */
  secondary?: boolean
  tabDomId: string
  panelDomId: string
  selectTab: () => void
  closeTab: () => void
}

/** 插件可按 kind 声明导航参数。未声明的 Coding 扩展继续使用 JSON 值。 */
export interface SidebarRightTabParamsMap {}
/** 资源提供方可按资源类型声明附加参数。 */
export interface SidebarRightResourceParamsMap {}
export type SidebarRightTabParamsFor<K extends string> =
  K extends keyof SidebarRightTabParamsMap ? SidebarRightTabParamsMap[K] : WorkbenchExternalParams
type ResourceParams<T> = T[keyof T] | WorkbenchExternalParams
export type SidebarRightResourceParams = ResourceParams<SidebarRightResourceParamsMap>
export type SidebarRightNavigationParams = WorkbenchExternalParams | undefined
export type SidebarRightDestination = 'sidebar' | 'float'

export interface SidebarRightTabNavigation {
  readonly address: string
  readonly params: SidebarRightNavigationParams
  readonly revision: number
  readonly openMode?: TabOpenMode
}

export interface SidebarRightTabPlacement {
  readonly paneId?: PaneId
  readonly preferNewPane?: boolean
  readonly revealIfOpened?: boolean
  readonly openMode?: TabOpenMode
  readonly replaceTab?: boolean
}

export interface SidebarRightTabCommands {
  readonly refresh?: () => void
}

/** 操作绑定到标签创建时的会话；关闭后即使异步请求才结束也不会影响其它标签。 */
export interface SidebarRightTabActions {
  bindCommands(commands: SidebarRightTabCommands): () => void
  openResource(address: string, options?: SidebarRightTabPlacement & {
    readonly params?: SidebarRightResourceParams
    readonly destination?: SidebarRightDestination
  }): void
  openTab<K extends string>(kind: K, options?: SidebarRightTabPlacement & {
    readonly params?: SidebarRightTabParamsFor<K>
  }): void
  close(): void
}

export interface SidebarRightTabInfo extends SidebarRightTabOwnerProps {
  readonly sidebar: { readonly expanded: boolean; readonly fullscreen: boolean }
  readonly panel: { readonly id: PaneId; readonly isFloating: boolean }
  readonly tab: WorkbenchExternalTab & TabRecord & {
    readonly visible: boolean
    readonly navigation: SidebarRightTabNavigation
    readonly signal: AbortSignal
    readonly actions: SidebarRightTabActions
    readonly refreshShortcut?: { readonly id: string; readonly label: string }
  }
}

export type UseSidebarRightTabInfo = () => SidebarRightTabInfo
export interface SidebarRightTabSlotInject {
  hooks: { tabInfo: SlotHookFactory<'sidebar.right.pane.tab', UseSidebarRightTabInfo> }
}
export type SidebarRightTabInjected = SidebarRightTabSlotInject
export interface SidebarRightTabMenuOwnerProps {
  readonly tab: TabRecord
  readonly dismiss: () => void
}

export interface SidebarRightGuideEntryOwnerProps {
  readonly entryId: string
  readonly kind: string
  readonly title: string
  readonly description?: string
}

export interface SidebarRightGuideActionEntry {
  readonly id: string
  readonly label: string
  readonly pinned: boolean
}

export interface SidebarRightGuideActionsOwnerProps {
  readonly entries: readonly SidebarRightGuideActionEntry[]
  readonly onOpen: (id: string) => void
  readonly onPinnedChange: (id: string, pinned: boolean) => void
  readonly onDismiss: () => void
}
