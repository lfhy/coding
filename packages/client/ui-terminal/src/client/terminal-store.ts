/**
 * 终端页的视图状态：按连接（本地终端或某个工作区）保存分屏树、分组标题与绑定会话。
 *
 * 实例由插件在 apply 中创建一次，经 inject 的 hooks 面交给页面：连接切换会换掉
 * 页面锚点会话，注册成会话级 store 会随会话重建，分屏与绑定会话都会丢失。
 */
import { defineStore, type EngineStoreHandle, type SessionId } from 'coding-client-runtime/client'
import {
  DEFAULT_SPLIT_RATIO,
  insertPane,
  removePane,
  setSplitRatio,
  type TerminalLayoutNode,
  type TerminalSplitOrientation,
} from './terminal-layout.ts'

/** 一个终端分组：标题只用于本页展示，不参与 Host 权限判断。 */
export interface TerminalPaneState {
  id: string
  title: string
}

/** 一个连接的终端视图：分屏树、扁平分组表与当前聚焦的分组。 */
export interface TerminalConnectionView {
  panes: TerminalPaneState[]
  layout: TerminalLayoutNode | null
  activePaneId: string | null
  nextSeq: number
}

/** 终端页整体状态；`connection` 为 null 时显示欢迎页。 */
export interface TerminalState {
  /** 当前连接键：`local` 或工作区 id。 */
  connection: string | null
  /** 每个连接各自保留的分屏与标题。 */
  views: Record<string, TerminalConnectionView>
  /** 每个连接用于终端 WebSocket 的会话 id。 */
  sessions: Record<string, SessionId>
  /** 每个连接的首个终端标题（本地终端或主机名）。 */
  labels: Record<string, string>
}

/** 组件使用的已解除 draft 的动作集合。 */
export type TerminalActionsBaked = {
  [K in keyof TerminalActions]: TerminalActions[K] extends (draft: TerminalState, ...params: infer P) => void
    ? (...params: P) => void
    : never
}

type TerminalActions = {
  /** 进入某个连接，或传 `null` 回到欢迎页。 */
  enter: (draft: TerminalState, connection: string | null) => void
  /** 记录该连接的终端会话与标题；重复连接沿用同一会话。 */
  bindSession: (draft: TerminalState, connection: string, sessionId: SessionId, label: string) => void
  /** 新建一个终端分组；`from` 为空时追加到根节点。 */
  openPane: (draft: TerminalState, connection: string,
    options?: { from?: string | null; orientation?: TerminalSplitOrientation }) => void
  /** 关闭一个终端分组；关闭最后一个分组后该连接回到空视图。 */
  closePane: (draft: TerminalState, connection: string, paneId: string) => void
  /** 聚焦某个终端分组。 */
  activatePane: (draft: TerminalState, connection: string, paneId: string) => void
  /** 拖动分隔条后的新比例；`path` 是分屏节点在树中的子树下标序列。 */
  setRatio: (draft: TerminalState, connection: string, path: readonly number[], ratio: number) => void
}

/** 空连接的初始视图。 */
function emptyView(): TerminalConnectionView {
  return { panes: [], layout: null, activePaneId: null, nextSeq: 1 }
}

/** 取某个连接的视图，缺失时就地建立。 */
function view(draft: TerminalState, connection: string): TerminalConnectionView {
  const existing = draft.views[connection]
  if (existing !== undefined) return existing
  const created = emptyView()
  draft.views[connection] = created
  return created
}

/**
 * 创建终端页状态；实例由插件持有，不随会话切换重建。
 * @returns 声明了 init 与 actions 的 store handle。
 */
export function createTerminalStore(): EngineStoreHandle<TerminalState, TerminalActions> {
  return defineStore({
    init: (): TerminalState => ({ connection: null, views: {}, sessions: {}, labels: {} }),
    actions: {
      enter: (draft, connection) => {
        draft.connection = connection
      },
      bindSession: (draft, connection, sessionId, label) => {
        draft.sessions[connection] = sessionId
        draft.labels[connection] = label
      },
      openPane: (draft, connection, options = {}) => {
        const target = view(draft, connection)
        const seq = target.nextSeq
        target.nextSeq += 1
        const label = draft.labels[connection] ?? connection
        const pane: TerminalPaneState = {
          id: `${connection}#${String(seq)}`,
          // 首个终端直接用主机名，后续分组带上序号，标签栏里可区分同一主机的多个 shell。
          title: target.panes.length === 0 ? label : `${label} ${String(seq)}`,
        }
        const from = options.from === undefined ? target.activePaneId : options.from
        target.panes.push(pane)
        target.layout = insertPane(
          target.layout,
          from !== null && target.panes.some(candidate => candidate.id === from) ? from : null,
          options.orientation ?? 'row',
          pane.id,
        )
        target.activePaneId = pane.id
      },
      closePane: (draft, connection, paneId) => {
        const target = view(draft, connection)
        if (!target.panes.some(pane => pane.id === paneId)) return
        target.panes = target.panes.filter(pane => pane.id !== paneId)
        target.layout = removePane(target.layout, paneId)
        if (target.activePaneId === paneId) {
          const remaining = target.layout === null ? undefined : firstPane(target.layout)
          target.activePaneId = remaining?.paneId ?? null
        }
      },
      activatePane: (draft, connection, paneId) => {
        const target = view(draft, connection)
        if (target.panes.some(pane => pane.id === paneId)) target.activePaneId = paneId
      },
      setRatio: (draft, connection, path, ratio) => {
        const target = view(draft, connection)
        target.layout = setSplitRatio(target.layout, path, ratio)
      },
    },
  })
}

/** 分屏树里渲染顺序最靠前的分组。 */
function firstPane(node: TerminalLayoutNode): { paneId: string } | undefined {
  return node.kind === 'pane' ? node : firstPane(node.children[0])
}

/** 默认分屏比例；界面在第一次拖拽前用它渲染两侧宽度。 */
export const INITIAL_SPLIT_RATIO = DEFAULT_SPLIT_RATIO
