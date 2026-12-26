/** MCP 连接只从设置镜像读取，明文凭据仅在用户提交时交给凭据服务。 */
import type { ConnectionHandle } from 'coding-api-remotes/client'
import { McpRuntime, type McpRuntimeView } from './mcp-runtime.ts'
import { createSnapshotStore, shallowEqual, type SettingsScope, type SettingsScopeSnapshot } from 'coding-client-runtime/client'
import type { HostObservable } from 'coding-client-ui-slots'
import {
  credentialRefFor, parseMcpJson, validateMcpServer,
  type McpImportResult, type McpServerConfig, type McpSettings,
} from 'coding-mcp-config'

/** 编辑器只接收已保存的引用，新值留在弹窗中直至提交。 */
export interface McpCredentialField {
  key: string
  ref?: string
  value: string
}

/** 操作失败时由发起操作的页面或弹窗显示本地化说明。 */
export type McpWriteError = 'mcpSaveFailed' | 'mcpCredentialFailed' | 'mcpCredentialConflict' | 'mcpInvalidJson'

/** 设置分区的只读快照和写入操作。成功返回 undefined，失败返回供界面翻译的错误键。 */
export interface McpSettingsFace {
  hooks: {
    mcp: HostObservable<SettingsScopeSnapshot<McpSettings>>
    mcpBusy: HostObservable<boolean>
    mcpRuntime: HostObservable<McpRuntimeView>
  }
  testConnection: (name: string) => Promise<void>
  refreshStatus: () => void
  save: (server: McpServerConfig, fields?: McpCredentialField[]) => Promise<McpWriteError | undefined>
  remove: (name: string) => Promise<McpWriteError | undefined>
  importJson: (text: string) => Promise<McpWriteError | undefined>
}

/** Host 按 schema 顺序重建脱敏字段。逐项比较标量、参数数组和凭据引用表，忽略对象键顺序。 */
function matchesSavedServers(user: unknown, servers: McpServerConfig[]): boolean {
  if (typeof user !== 'object' || user === null || !('servers' in user)) return false
  const saved = user.servers
  return Array.isArray(saved) && saved.length === servers.length && servers.every((server, index) => {
    const row: unknown = saved[index]
    return typeof row === 'object' && row !== null && Object.keys(row).length === Object.keys(server).length
      && Object.entries(server).every(([key, value]) => shallowEqual(value, (row as Record<string, unknown>)[key]))
  })
}

function serverUpdate(server: McpServerConfig, fields: McpCredentialField[]): McpImportResult {
  const kind = server.transport === 'stdio' ? 'env' : 'header'
  const secrets: McpImportResult['secrets'] = []
  const refs = Object.fromEntries(fields.map(({ key, ref, value }) => {
    const reference = ref && value === '' ? ref : credentialRefFor(server.name, kind, key)
    if (value !== '') secrets.push({ ref: reference, value })
    return [key, reference]
  }))
  const next = kind === 'env' ? { ...server, env: refs } : { ...server, headers: refs }
  return { servers: [next], secrets }
}

/** 只清理此连接生成且没有被其他连接共用的凭据，外部引用由其所有者管理。 */
function managedRefs(server: McpServerConfig): string[] {
  const refs: string[] = []
  for (const [key, ref] of Object.entries(server.headers ?? {})) {
    if (ref === credentialRefFor(server.name, 'header', key)) refs.push(ref)
  }
  for (const [key, ref] of Object.entries(server.env ?? {})) {
    if (ref === credentialRefFor(server.name, 'env', key)) refs.push(ref)
  }
  return refs
}

/** 连接列表、单条编辑和批量导入共享同一个写入状态。 */
export class McpSettingsController {
  private readonly busy = createSnapshotStore(false)
  private disposed = false
  private readonly runtime: McpRuntime

  /**
   * @param scope - 由设置插件持有的 MCP 分节。
   * @param connection - 连接凭据、运行状态与测试使用的 Host 通道。
   */
  constructor(
    private readonly scope: SettingsScope<McpSettings>,
    private readonly connection: ConnectionHandle,
  ) {
    this.runtime = new McpRuntime(scope, connection)
  }

  /** 处理 Host 的状态和工具列表失效通知。 */
  refreshStatus(): void { this.runtime.refresh() }

  /**
   * 在分区挂载期间订阅共享设置，避免复制连接列表。
   * @returns 供设置分区绑定的快照与操作。
   */
  inject(): McpSettingsFace {
    return {
      hooks: {
        mcp: {
          getSnapshot: () => this.scope.getSnapshot(),
          subscribe: (listener: () => void) => this.scope.subscribe(listener),
        },
        mcpBusy: this.busy,
        mcpRuntime: this.runtime.view,
      },
      testConnection: name => this.runtime.test(name),
      refreshStatus: () => { this.refreshStatus() },
      save: (server, fields) => {
        const update = fields === undefined ? { servers: [server], secrets: [] } : serverUpdate(server, fields)
        return this.commit(update)
      },
      remove: name => this.commit({ remove: name }),
      importJson: async (text) => {
        let update: McpImportResult
        try {
          update = parseMcpJson(text)
          for (const server of update.servers) validateMcpServer(server)
          if (new Set(update.servers.map(server => server.name)).size !== update.servers.length) return 'mcpInvalidJson'
        } catch {
          // JSON 解析错误可能包含用户粘贴的密钥片段。
          return 'mcpInvalidJson'
        }
        return this.commit(update)
      },
    }
  }

  /** 组件所属插件卸载后，未完成的凭据请求不得继续提交设置。 */
  dispose(): void {
    this.disposed = true
    this.runtime.dispose()
  }

  private canWrite(revision: number | undefined): boolean {
    const snapshot = this.scope.getSnapshot()
    return !this.disposed && snapshot.writable && snapshot.status === 'ready' && snapshot.revision === revision
  }

  private async commit(update: McpImportResult | { remove: string }): Promise<McpWriteError | undefined> {
    const current = this.scope.getSnapshot()
    if (this.busy.getSnapshot() || !current.value || !this.canWrite(current.revision)) return 'mcpSaveFailed'
    const byName = new Map(current.value.servers.map(server => [server.name, server]))
    if ('remove' in update) {
      byName.delete(update.remove)
    } else {
      for (const server of update.servers) byName.set(server.name, server)
    }

    // 凭据名会归一化大小写和标点，两个不同的字段可能生成同一引用。
    const servers = [...byName.values()]
    const references = new Map<string, number>()
    for (const server of servers) {
      for (const ref of [...Object.values(server.headers ?? {}), ...Object.values(server.env ?? {})]) {
        references.set(ref, (references.get(ref) ?? 0) + 1)
      }
    }
    const secrets = 'remove' in update ? [] : update.secrets
    if (secrets.some(secret => references.get(secret.ref) !== 1)) return 'mcpCredentialConflict'

    this.busy.set(true)
    try {
      for (const secret of secrets) {
        if (!this.canWrite(current.revision)) return 'mcpSaveFailed'
        const response = await this.connection.api.credentials.set(secret)
        if (!response.result.ok) return 'mcpCredentialFailed'
      }
      if (!this.canWrite(current.revision)) return 'mcpSaveFailed'
      await this.scope.set('servers', servers)
      // scope 在写入被拒时重读文档，Promise 完成并不表示保存成功。
      const saved = this.scope.getSnapshot()
      if (this.disposed || !matchesSavedServers(saved.user, servers)) return 'mcpSaveFailed'

      for (const ref of current.value.servers.flatMap(managedRefs)) {
        if (!this.canWrite(saved.revision) || references.has(ref)) continue
        await this.connection.api.credentials.unset({ ref }).catch(() => undefined)
      }
      return undefined
    } catch {
      return 'mcpSaveFailed'
    } finally {
      this.busy.set(false)
    }
  }
}
