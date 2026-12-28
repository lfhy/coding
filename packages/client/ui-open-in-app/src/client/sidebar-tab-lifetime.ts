/** 按会话和标签身份保留命令与取消信号。标题、正文、隐藏和移动共用同一份。 */
import { createSnapshotStore, type ObservableSnapshot } from 'coding-client-runtime/client'
import type { SessionId } from 'coding-session/types'
import { findTabPane, type PaneId, type TabId, type TabRecord } from './dock.ts'
import type { SidebarRightTabActions, SidebarRightTabCommands, SidebarRightTabPlacement } from './sidebar-tab-contract.ts'
import type { SidebarRightOpenOptions } from './sidebar-tab-service.ts'
import type { RetainedWorkbenchState } from './store.ts'

/** 只投影打开的资源身份，避免把标签内容和回调广播给其它插件。 */
export interface SidebarRightOpenTab {
  readonly sessionId: SessionId
  readonly tabId: TabId
  readonly kind: string
  readonly contentId: string
}

interface Navigator {
  openResourceIn(sessionId: SessionId, address: string, options: SidebarRightOpenOptions): void
  openTabIn(sessionId: SessionId, kind: string, options: SidebarRightOpenOptions): TabId | undefined
  closeIn(sessionId: SessionId, tabId: TabId): void
}

interface Ticket {
  readonly controller: AbortController
  readonly tabActions: SidebarRightTabActions
  readonly commands: Map<() => void, SidebarRightTabCommands>
  paneId: PaneId
}

function createTicket(navigator: Navigator, sessionId: SessionId, tabId: TabId, paneId: PaneId): Ticket {
  const controller = new AbortController()
  const { signal } = controller
  const commands = new Map<() => void, SidebarRightTabCommands>()
  const place = (input: SidebarRightTabPlacement): SidebarRightOpenOptions => ({
    ...input.replaceTab ? { replaceTab: tabId } : { paneId: input.paneId ?? ticket.paneId },
    ...input.openMode === undefined ? {} : { openMode: input.openMode },
    ...input.preferNewPane === undefined ? {} : { preferNewPane: input.preferNewPane },
    ...input.revealIfOpened === undefined ? {} : { revealIfOpened: input.revealIfOpened },
  })
  const ticket: Ticket = {
    controller, commands, paneId,
    tabActions: {
      bindCommands: (next) => {
        const release = () => { commands.delete(release) }
        if (!signal.aborted) commands.set(release, next)
        return release
      },
      openResource: (address, options = {}) => {
        if (signal.aborted) return
        navigator.openResourceIn(sessionId, address, {
          ...place(options),
          ...options.destination === undefined ? {} : { destination: options.destination },
          ...options.params === undefined ? {} : { params: options.params },
        })
      },
      openTab: (kind, options = {}) => {
        if (signal.aborted) return
        navigator.openTabIn(sessionId, kind, {
          ...place(options), ...options.params === undefined ? {} : { params: options.params },
        })
      },
      close: () => { if (!signal.aborted) navigator.closeIn(sessionId, tabId) },
    },
  }
  return ticket
}

/** 以 store 的同步提交作为存活边界，独立于 React 是否渲染正文。 */
export class SidebarTabLifetimes {
  private readonly inventory = createSnapshotStore<readonly SidebarRightOpenTab[]>([])
  private readonly sessions = new Map<SessionId, Map<TabId, Ticket>>()
  readonly openTabs: ObservableSnapshot<readonly SidebarRightOpenTab[]> = this.inventory

  constructor(private readonly navigator: Navigator) {}

  /** 先发布新目录，再通知旧实例释放资源，回调能立即区分隐藏与真正关闭。 */
  sync(state: RetainedWorkbenchState): void {
    const next: SidebarRightOpenTab[] = []
    const expired: Ticket[] = []
    for (const [sessionId, tickets] of this.sessions) {
      const layout = state.sessions[sessionId]?.dock
      for (const [id, ticket] of tickets) {
        if (layout?.tabs[id]) continue
        tickets.delete(id)
        expired.push(ticket)
      }
      if (!layout) this.sessions.delete(sessionId)
    }
    for (const [key, value] of Object.entries(state.sessions)) {
      const sessionId = key as SessionId
      const tickets = this.sessions.get(sessionId) ?? new Map<TabId, Ticket>()
      this.sessions.set(sessionId, tickets)
      for (const { id, kind, contentId } of Object.values(value.dock.tabs)) {
        const paneId = findTabPane(value.dock, id).id
        const ticket = tickets.get(id)
        if (ticket) ticket.paneId = paneId
        else tickets.set(id, createTicket(this.navigator, sessionId, id, paneId))
        next.push({ sessionId, tabId: id, kind, contentId })
      }
    }
    const prior = this.inventory.getSnapshot()
    if (prior.length !== next.length || next.some((entry, index) => {
      const old = prior[index]
      return old?.sessionId !== entry.sessionId || old.tabId !== entry.tabId
        || old.kind !== entry.kind || old.contentId !== entry.contentId
    })) this.inventory.set(next)
    for (const ticket of expired) {
      ticket.commands.clear()
      ticket.controller.abort()
    }
  }

  /** @returns 同一标签的信号和动作。未提交的标签没有实例。 */
  occurrence(sessionId: SessionId, tab: Pick<TabRecord, 'id'>) {
    const held = this.sessions.get(sessionId)?.get(tab.id)
    if (!held) throw new Error(`sidebarRight: tab "${tab.id}" is not committed in session "${sessionId}"`)
    return {
      tabActions: held.tabActions, signal: held.controller.signal,
      commands: [...held.commands.values()].at(-1) ?? {},
    }
  }
}
