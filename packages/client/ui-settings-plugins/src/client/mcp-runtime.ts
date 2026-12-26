/** 分区挂载时按 Host 通知重读连接状态。工具列表和一次性测试结果不写入设置。 */
import type { ConnectionHandle } from 'coding-api-remotes/client'
import { createSnapshotStore, type SettingsScope } from 'coding-client-runtime/client'
import type { HostObservable } from 'coding-client-ui-slots'
import {
  MCP_CONNECTION_CHANNEL, MCP_SERVER_NAME_PATTERN, type McpConnectionIssue, type McpServerStatus,
  type McpSettings, type McpTestResult, type McpToolInfo,
} from 'coding-mcp-config'

/** 连接状态由 Host 持有，用户发起的单次测试在当前分区内显示。 */
export interface McpRuntimeView {
  servers: ReadonlyMap<string, McpServerStatus>
  tests: ReadonlyMap<string, McpTestResult | 'testing'>
  unavailable: boolean
}

function emptyView(): McpRuntimeView {
  return { servers: new Map(), tests: new Map(), unavailable: false }
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('无效的 MCP 响应')
  return value as Record<string, unknown>
}

function issue(value: unknown): McpConnectionIssue {
  switch (value) {
    case 'connect': case 'closed': case 'credentials': case 'tools': case 'timeout': case 'conflict': case 'unavailable':
      return value
    default: throw new Error('未知的 MCP 连接错误')
  }
}

function tools(value: unknown): McpToolInfo[] {
  if (!Array.isArray(value)) throw new Error('无效的 MCP 工具清单')
  return value.map((entry: unknown) => {
    const { name, description } = record(entry)
    if (typeof name !== 'string' || typeof description !== 'string') throw new Error('无效的 MCP 工具说明')
    return { name, description }
  })
}

function statuses(value: unknown): Map<string, McpServerStatus> {
  if (!Array.isArray(value)) throw new Error('无效的 MCP 连接列表')
  const result = new Map<string, McpServerStatus>()
  for (const entry of value) {
    const row = record(entry)
    const { name, state } = row
    if (typeof name !== 'string' || !MCP_SERVER_NAME_PATTERN.test(name) || result.has(name)) {
      throw new Error('无效或重复的 MCP 连接名称')
    }
    switch (state) {
      case 'disabled': case 'connecting': result.set(name, { name, state }); break
      case 'connected': result.set(name, { name, state, tools: tools(row.tools) }); break
      case 'failed': case 'reconnecting': result.set(name, { name, state, issue: issue(row.issue) }); break
      default: throw new Error('未知的 MCP 连接状态')
    }
  }
  return result
}

function testResult(value: unknown): McpTestResult {
  const row = record(value)
  if (row.ok === true) return { ok: true, tools: tools(row.tools) }
  if (row.ok === false) return { ok: false, issue: issue(row.issue) }
  throw new Error('无效的 MCP 测试结果')
}

/** RPC 请求随分区、配置版本和 Host 连接失效，迟到的响应不可更新下一次打开的页面。 */
export class McpRuntime {
  private readonly store = createSnapshotStore(emptyView())
  private readonly pending = new Map<string, AbortController>()
  private reading: AbortController | undefined
  private subscriptions = 0
  private stop: (() => void) | undefined
  private disposed = false

  /**
   * @param scope - 当前设置分节，仅在可用且已有连接时读取运行状态。
   * @param connection - 页面所属的回环连接及其 RPC 载体。
   */
  constructor(
    private readonly scope: SettingsScope<McpSettings>,
    private readonly connection: Pick<ConnectionHandle, 'rpc' | 'state' | 'isLoopback'>,
  ) {}

  /** 首个渲染订阅触发读取，最后一个订阅释放时取消所有在途操作。 */
  readonly view: HostObservable<McpRuntimeView> = {
    getSnapshot: () => this.store.getSnapshot(),
    subscribe: (listener) => {
      const off = this.store.subscribe(listener)
      if (++this.subscriptions === 1) this.start()
      return () => {
        off()
        if (--this.subscriptions === 0) this.stop?.()
      }
    },
  }

  private start(): void {
    let previous = this.scope.getSnapshot()
    const reset = (): void => {
      this.clear()
      this.refresh()
    }
    const offScope = this.scope.subscribe(() => {
      const next = this.scope.getSnapshot()
      if (next.revision !== previous.revision || next.status !== previous.status) reset()
      previous = next
    })
    const offConnection = this.connection.state.subscribe(reset)
    this.stop = () => {
      offScope()
      offConnection()
      this.stop = undefined
      this.clear()
    }
    this.refresh()
  }

  private clear(): void {
    this.reading?.abort()
    this.pending.forEach((controller) => { controller.abort() })
    this.pending.clear()
    this.store.set(emptyView())
  }

  /** 仅订阅存活时处理 Host 的无载荷变更通知。 */
  refresh(): void {
    const { status, value } = this.scope.getSnapshot()
    if (this.disposed || !this.stop || status !== 'ready' || !value?.servers.some(server => server.enabled)) return
    if (!this.connection.isLoopback || this.connection.state.getSnapshot() !== 'connected') {
      this.store.set({ ...emptyView(), unavailable: true })
      return
    }
    this.reading?.abort()
    const controller = new AbortController()
    this.reading = controller
    void this.read(controller.signal)
  }

  private async read(signal: AbortSignal): Promise<void> {
    try {
      const result = await this.connection.rpc.call(MCP_CONNECTION_CHANNEL, 'status', {}, signal)
      if (signal.aborted) return
      if (!result.ok) throw new Error('无法读取 MCP 状态')
      const servers = statuses(result.value)
      const previous = this.store.getSnapshot()
      const tests = new Map(previous.tests)
      for (const [name, test] of tests) {
        // 本次测试也可能触发 Host 状态变化，不能把刚到达的成功或失败回执清掉。
        const state = servers.get(name)?.state
        if (test === 'testing' || state === 'disabled' || previous.servers.get(name)?.state === state) continue
        if (test.ok !== (state === 'connected')) tests.delete(name)
      }
      this.store.set({ servers, tests, unavailable: false })
    } catch {
      if (!signal.aborted) this.store.set({ ...this.store.getSnapshot(), servers: new Map(), unavailable: true })
    }
  }

  private setTest(name: string, result?: McpTestResult | 'testing'): void {
    const current = this.store.getSnapshot()
    const tests = new Map(current.tests)
    if (result === undefined) tests.delete(name)
    else tests.set(name, result)
    this.store.set({ ...current, tests })
  }

  /**
   * 为一个名称发起测试，再次点击只取消该次请求。
   * @param name - 已保存的连接名称。
   * @returns 测试完成或被取消后结束，结果由 view 发布。
   */
  async test(name: string): Promise<void> {
    const running = this.pending.get(name)
    if (running) {
      running.abort()
      this.pending.delete(name)
      this.setTest(name)
      return
    }
    if (this.disposed || !this.stop || !this.connection.isLoopback || this.connection.state.getSnapshot() !== 'connected') {
      this.setTest(name, { ok: false, issue: 'unavailable' })
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    this.pending.set(name, controller)
    this.setTest(name, 'testing')
    try {
      const response = await this.connection.rpc.call(MCP_CONNECTION_CHANNEL, 'test', { name }, signal)
      if (signal.aborted) return
      if (!response.ok) throw new Error('无法测试 MCP 连接')
      this.setTest(name, testResult(response.value))
      this.refresh()
    } catch {
      if (!signal.aborted) this.setTest(name, { ok: false, issue: 'unavailable' })
    } finally {
      if (this.pending.get(name) === controller) this.pending.delete(name)
    }
  }

  /** 卸载插件时取消尚未结束的请求。 */
  dispose(): void {
    this.disposed = true
    this.stop?.()
  }
}
