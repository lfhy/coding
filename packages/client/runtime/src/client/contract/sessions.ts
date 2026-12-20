/** 会话服务对外约定。工作区等其他模块只依赖更窄的 SessionsPort。 */
import type { Context } from '@deepseek-ai/cordis'
import type {
  JobView, RpcError, RpcResult, SessionId, SubagentAddress, SubagentCatalog, WorkspaceId,
} from 'coding-api-remotes/client'
import type { HostObservable, SessionMaybeProvideInfo } from 'coding-client-ui-slots'
import type { SessionProjectionMap } from 'coding-session-projection/types'
import type { TypertClientRemote, TypertRemoteScopeApi } from 'coding-typert-protocol'
import type { PendingInteractionStatus } from './pending.ts'
import type { SessionFace } from './session.ts'
import type { ObservableSnapshot } from './store.ts'

/** 携带 Agent 身份与对应 Remote 命名空间的客户端上下文。 */
export type AgentContext = Omit<Context, 'remote'> & {
  readonly remote: TypertClientRemote & TypertRemoteScopeApi<'agent'>
}

/** 首次成功读取前为 pending，之后刷新和重连都保持 ready。 */
export type SessionListPhase = 'pending' | 'ready'

/** 单次侧栏搜索返回的会话命中片段。 */
export interface SessionSearchResultItem {
  sessionId: SessionId
  snippet: string
}

/** 按父会话寻址的持久子会话目录及其加载状态。 */
export interface SubagentCatalogSnapshot extends SubagentCatalog {
  state: 'loading' | 'ready' | 'error'
  error: RpcError | null
}

/** Host 会话列表与实时帧共同投影出的列表项。 */
export interface SessionSummary {
  id: SessionId
  /** 日志中最新的持久标题。 */
  title?: string
  /** 展示标题优先使用持久标题，其次使用项目目录名，最后回退到会话标识。 */
  displayTitle: string
  cwd?: string
  /** 会话实际运行的预设。未装配预设时缺省。 */
  agentPreset?: string
  parentId?: SessionId
  /** 仅用于导航过滤，不能据此推断可续聊。 */
  origin?: 'subagent'
  running: boolean
  /** 当前等待的用户交互，侧栏据此显示提醒。 */
  pendingInteraction?: PendingInteractionStatus
  /** 在未选中时完成且用户尚未打开，缺省视为未触发提醒。 */
  completed?: boolean
  /** 完整列表保留空白会话，由工作区视图过滤并按目录复用。 */
  blank: boolean
  updatedAt: number
  /** 对象层保留的最新 Host 投影。 */
  projectionValues?: Readonly<Partial<SessionProjectionMap>>
}

/** 列表与选择在同一快照中发布，确保侧栏高亮和会话视图同步。 */
export interface SessionListState {
  /** 维持 Host 列表顺序，不含只出现在层级导航中的子会话。 */
  ids: SessionId[]
  /** 包含列表项和当前正在查看的子会话。 */
  byId: Record<SessionId, SessionSummary>
  current: SessionId | undefined
  phase: SessionListPhase
  subagentsByParent: Readonly<Record<SessionId, SubagentCatalogSnapshot>>
  /** 每个会话最近一次收到的后台任务，缺失表示没有任务。 */
  jobsBySession: Readonly<Record<SessionId, readonly JobView[]>>
  /** 普通会话导航没有子会话地址。 */
  currentAddress: SubagentAddress | undefined
}

/** 每个会话作用域内身份稳定的装配句柄，插件只能访问会话的公开接口。 */
export interface SessionBinding {
  readonly sessionId: SessionId
  readonly session: SessionFace
  readonly ctx: AgentContext
}

/** 插件为一个会话贡献的标准属性，订阅源由渲染器绑定为 hook。 */
export interface SessionProvideContribution {
  hooks?: Record<string, HostObservable<unknown>>
  props?: Record<string, unknown>
}

/** 预先声明贡献项名称，使没有当前会话时也能保持同一套标准属性。 */
export interface SessionProvideDescriptor {
  /** hook 基名，例如 input 会绑定为 useInput。 */
  hooks?: readonly string[]
  props?: readonly string[]
  /** 为一个确定的会话解析全部声明项。 */
  resolve(binding: SessionBinding): SessionProvideContribution
}

/** 通过 ctx.sessions 提供的会话服务。 */
export interface ISessions {
  /** The useSessions standard feed (list rows + current selection; read face — writes stay inside the domain). */
  readonly list: ObservableSnapshot<SessionListState>
  /** Atomic current-session provide projection (the renderer host's `sessions.provideInfo` feed). */
  readonly currentProvideInfo: HostObservable<SessionMaybeProvideInfo>
  /**
   * The `session.search` result bound the wire schema fixes, exposed to
   * presentation as injected data. Not per-connection state: every transport
   * (fixture included) reports the same number.
   */
  readonly searchResultLimit: number
  /**
   * Select a session as current.
   * @param id - session id (must exist in the list; unknown ids fail loud).
   */
  open(id: SessionId): void
  /**
   * Open a healthy catalog child through its exact direct-parent address.
   * @param address - catalog-derived parent and child ids.
   */
  openSubagent(address: SubagentAddress): void
  /**
   * Resolve an already discovered direct-parent address without opening it.
   * @param id - possible addressed child id.
   * @returns the retained address, when present.
   */
  subagentAddress(id: SessionId): SubagentAddress | undefined
  /**
   * Mark whether a catalog menu is consuming live membership updates.
   * @param parentSessionId - catalog owner.
   * @param open - current menu state.
   */
  setSubagentCatalogOpen(parentSessionId: SessionId, open: boolean): void
  /**
   * Refresh one direct-child catalog.
   * @param parentSessionId - catalog owner.
   * @returns completion of the current or newly started refresh.
   */
  refreshSubagents(parentSessionId: SessionId): Promise<void>

  /**
   * Record the composition one session now runs. The agent-preset seat calls
   * this after a successful blank-session switch, so the header label moves
   * with the composition instead of waiting for the next full list refresh.
   * @param sessionId - the switched session.
   * @param agentPreset - the preset id the host confirmed.
   */
  noteAgentPreset(sessionId: SessionId, agentPreset: string): void
  /** Clear the current selection into the no-session view state. */
  clear(): void
  /**
   * Search the Host's visible message-content index. Results stay
   * request-local; the list snapshot remains the metadata authority.
   * @param query - non-blank literal phrase.
   * @param signal - cancellation for a superseded search.
   * @returns bounded results, or a business/transport error.
   */
  search(
    query: string,
    signal: AbortSignal,
  ): Promise<RpcResult<{ items: SessionSearchResultItem[]; hasMore: boolean }>>
  /**
   * 由 Host 创建空白会话；成功时新会话已进入列表且可由 binding() 寻址，
   * 但不会自动打开。创建失败时 Promise 拒绝。
   * @param opts - 可选的工作区、目录和预先分配的会话 id。
   * @returns 新会话的 id。
   */
  create(opts?: { workspaceId?: WorkspaceId; cwd?: string; sessionId?: SessionId }): Promise<SessionId>
  /**
   * Fork a session from a completed-turn prefix of the source; on resolution
   * the child is in the list store and `open()` can target it.
   * @param opts - source session id, the optional event seq anchoring the
   *   cut (the boundary is the first turn/end at or after it; an in-log
   *   anchor in an open turn is unavailable rather than clipped backward),
   *   and whether to increment an inherited durable title before resolving.
   * @returns the child session id.
   * @throws when the fork fails, or when a requested child-title rename fails after creation.
   */
  fork(opts: { sessionId: SessionId; atSeq?: number; increaseTitle?: boolean }): Promise<SessionId>
  /** Retry loading the current session's history after a failed open. */
  retry(id: SessionId): Promise<void>
  /**
   * Register a per-session standard-props provider (hooks become `use<Name>`
   * selector hooks on the render side; props spread verbatim).
   * @param descriptor - static member roster plus per-session resolver.
   * @returns disposer removing the provider.
   */
  provide(descriptor: SessionProvideDescriptor): () => void
  /**
   * Resolve an Agent-scoped context view (use-and-discard).
   * @param id - session id.
   * @returns scoped ctx, or undefined for a session neither listed nor already scoped.
   */
  scope(id: SessionId): AgentContext | undefined
  /**
   * Read the Agent scope tag off a context (service-method boundary: fetch
   * bundles must reach scope resolution through ctx.sessions).
   * @param ctx - any client context.
   * @returns the session id, or undefined on root contexts.
   */
  scopeOf(ctx: Context): SessionId | undefined
  /**
   * Resolve the session face behind an Agent-scoped context.
   * @param ctx - an Agent-scoped context.
   * @returns the session face, or undefined when the ctx is untagged or its scope was pruned.
   */
  sessionOf(ctx: Context): SessionFace | undefined
  /**
   * Resolve the stable session binding (scope-addressed assembly feed).
   * @param id - session id.
   * @returns binding, or undefined for a session neither listed nor already scoped.
   */
  binding(id: SessionId): SessionBinding | undefined
}
