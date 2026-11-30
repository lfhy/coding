/**
 * 终端页的视图状态：全页一套分屏树，每个分组记录它属于哪台主机。
 *
 * 分组可以来自不同主机——把左栏的另一台主机拖进终端区域就能并排看两台机器的
 * shell。会话与显示名按主机保存，同主机的多个分组共用一条会话，因此切换分组
 * 不会重开连接；分屏几何与已绑定会话在切换主机、离开页面后重新进来时保留。
 *
 * 实例由插件在 apply 中创建一次，经 inject 的 hooks 面交给页面：注册成会话级
 * store 会随锚点会话重建，分屏与绑定会话都会丢失。
 */
import { defineStore, type EngineStoreHandle, type SessionId } from 'coding-client-runtime/client'
import {
  DEFAULT_SPLIT_RATIO,
  insertPane,
  removePane,
  setSplitRatio,
  swapPaneIds,
  type TerminalLayoutNode,
  type TerminalPlacement,
  type TerminalSplitOrientation,
} from './terminal-layout.ts'

/** 一个终端分组：标题只用于本页展示，不参与 Host 权限判断。 */
export interface TerminalPaneState {
  id: string
  title: string
  /** 该分组所属的主机连接键；决定终端在哪个执行世界里运行。 */
  host: string
}

/** 全页唯一的分屏视图：跨主机的分组共用一套布局。 */
export interface TerminalViewState {
  panes: TerminalPaneState[]
  layout: TerminalLayoutNode | null
  activePaneId: string | null
  nextSeq: number
}

/** 终端页整体状态；`connection` 为 null 时显示欢迎页。 */
export interface TerminalState {
  /** 当前聚焦分组所属的主机连接键。 */
  connection: string | null
  /** 分屏树与分组表。 */
  view: TerminalViewState
  /** 每台主机用于终端 WebSocket 的会话。 */
  sessions: Record<string, SessionId>
  /** 每台主机的显示名（本地终端或 `user@host`）。 */
  labels: Record<string, string>
}

/** 新分组的并排位置。 */
export interface TerminalOpenOptions {
  /** 与哪个分组并排；省略时沿用当前聚焦分组。 */
  from?: string | null
  orientation?: TerminalSplitOrientation
  placement?: TerminalPlacement
}

/** 组件使用的已解除 draft 的动作集合。 */
export type TerminalActionsBaked = {
  [K in keyof TerminalActions]: TerminalActions[K] extends (draft: TerminalState, ...params: infer P) => void
    ? (...params: P) => void
    : never
}

type TerminalActions = {
  /** 进入某台主机：已有它的分组就聚焦，否则新开一个。 */
  enter: (draft: TerminalState, host: string) => void
  /** 记录该主机的终端会话与标题；重复连接沿用同一会话。 */
  bindSession: (draft: TerminalState, host: string, sessionId: SessionId, label: string) => void
  /** 新开一个分组；`host` 决定执行世界，位置由选项决定。 */
  openPane: (draft: TerminalState, host: string, options?: TerminalOpenOptions) => void
  /** 关闭一个分组；关掉最后一个分组后回到欢迎页。 */
  closePane: (draft: TerminalState, paneId: string) => void
  /** 聚焦某个分组。 */
  activatePane: (draft: TerminalState, paneId: string) => void
  /** 拖动分隔条后的新比例；`path` 是分屏节点在树中的子树下标序列。 */
  setRatio: (draft: TerminalState, path: readonly number[], ratio: number) => void
  /** 把某个分组拖到另一个分组的位置：交换两个分组的身份，标签顺序跟着布局走。 */
  swapPanes: (draft: TerminalState, from: string, to: string) => void
  /** 回到欢迎页；已有分组保留，重新进入主机时继续用。 */
  leave: (draft: TerminalState) => void
}

/** 空视图。 */
function emptyView(): TerminalViewState {
  return { panes: [], layout: null, activePaneId: null, nextSeq: 1 }
}

/** 让状态里的聚焦主机跟随分组。 */
function syncConnection(draft: TerminalState): void {
  const active = draft.view.panes.find(pane => pane.id === draft.view.activePaneId)
  draft.connection = active?.host ?? null
}

/**
 * 创建终端页状态；实例由插件持有，不随会话切换重建。
 * @returns 声明了 init 与 actions 的 store handle。
 */
export function createTerminalStore(): EngineStoreHandle<TerminalState, TerminalActions> {
  return defineStore({
    init: (): TerminalState => ({
      connection: null, view: emptyView(), sessions: {}, labels: {},
    }),
    actions: {
      enter: (draft, host) => {
        const existing = draft.view.panes.find(pane => pane.host === host)
        if (existing !== undefined) {
          draft.view.activePaneId = existing.id
          draft.connection = host
          return
        }
        draft.labels[host] ??= host
        openPane(draft, host, {})
      },
      bindSession: (draft, host, sessionId, label) => {
        draft.sessions[host] = sessionId
        draft.labels[host] = label
      },
      openPane: (draft, host, options = {}) => {
        openPane(draft, host, options)
      },
      closePane: (draft, paneId) => {
        const view = draft.view
        if (!view.panes.some(pane => pane.id === paneId)) return
        view.panes = view.panes.filter(pane => pane.id !== paneId)
        view.layout = removePane(view.layout, paneId)
        if (view.activePaneId === paneId) {
          view.activePaneId = view.layout === null ? null : firstPane(view.layout).paneId
        }
        syncConnection(draft)
      },
      activatePane: (draft, paneId) => {
        const pane = draft.view.panes.find(candidate => candidate.id === paneId)
        if (pane === undefined) return
        draft.view.activePaneId = pane.id
        draft.connection = pane.host
      },
      setRatio: (draft, path, ratio) => {
        draft.view.layout = setSplitRatio(draft.view.layout, path, ratio)
      },
      swapPanes: (draft, from, to) => {
        draft.view.layout = swapPaneIds(draft.view.layout, from, to)
      },
      leave: (draft) => {
        draft.connection = null
      },
    },
  })
}

/** 在分屏树里插入一个新分组并聚焦它。 */
function openPane(draft: TerminalState, host: string, options: TerminalOpenOptions): void {
  const view = draft.view
  const seq = view.nextSeq
  view.nextSeq += 1
  const label = draft.labels[host] ?? host
  // 第一台主机的第一个分组直接用主机名，后续分组带上序号，标签栏里可以区分。
  const first = !view.panes.some(pane => pane.host === host)
  const pane: TerminalPaneState = {
    id: `${host}#${String(seq)}`,
    host,
    title: first ? label : `${label} ${String(seq)}`,
  }
  const from = options.from === undefined ? view.activePaneId : options.from
  view.panes.push(pane)
  view.layout = insertPane(
    view.layout,
    from !== null && view.panes.some(candidate => candidate.id === from) ? from : null,
    options.orientation ?? 'row',
    pane.id,
    options.placement ?? 'after',
  )
  view.activePaneId = pane.id
  draft.connection = host
}

/** 分屏树里渲染顺序最靠前的分组。 */
function firstPane(node: TerminalLayoutNode): { paneId: string } {
  return node.kind === 'pane' ? node : firstPane(node.children[0])
}

/** 默认分屏比例；界面在第一次拖拽前用它渲染两侧宽度。 */
export const INITIAL_SPLIT_RATIO = DEFAULT_SPLIT_RATIO
