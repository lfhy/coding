/** ACP 管理服务向设置页投影的脱敏状态与固定操作结果。 @module coding-acp-manager/types */

import type { AcpConnectionId } from 'coding-agent'

/** 支持管理的 ACP 程序标识。 */
export type AcpManagedProgram = 'codex' | 'opencode'

/** 配置选择独立于可执行文件来源。已有目录仅用于本机 CLI，不进入会话日志。 */
export type AcpProfile =
  | { readonly kind: 'default' }
  | { readonly kind: 'isolated' }
  | { readonly kind: 'directory'; readonly directory: string }

/** 提交连接时一次确认的完整选择。 */
export interface AcpChannelOptions {
  readonly program: AcpManagedProgram
  readonly source: 'system' | 'managed'
  readonly profile: AcpProfile
}

/** 所选配置的本机登录情况；不代表远端凭据在线有效。 */
export type AcpLoginState = 'configured' | 'missing' | 'unknown'

/** 当前 Host PATH 中系统 CLI 的版本事实。 */
export type SystemCliStatus =
  | { readonly state: 'installed'; readonly version: string }
  | { readonly state: 'not-found' | 'unsupported' | 'probe-failed' }

/** 应用私有受管版本的状态事实。 */
export type ManagedProgramStatus =
  | { readonly state: 'ready'; readonly version: string }
  | { readonly state: 'not-installed' | 'invalid' | 'unsupported' }
  | { readonly state: 'blocked'; readonly reason: 'unverified-runtime-closure' }

/** 受管安装向设置页报告的阶段进度。 */
export interface AcpInstallProgress {
  readonly phase: 'preparing' | 'downloading' | 'extracting' | 'checking' | 'finalizing'
  readonly percent: number
  readonly downloadedBytes?: number
  readonly totalBytes?: number
}

/** ACP 连接能力；安装或 CLI 版本通过不代表连接可用。 */
export type AcpConnectionStatus =
  | { readonly state: 'available'; readonly source: 'system' | 'managed'; readonly version: string }
  | {
    readonly state: 'connected'
    readonly source: 'system' | 'managed'
    readonly version: string
    readonly profile: AcpProfile
    readonly modelCount: number
  }
  | { readonly state: 'blocked'; readonly reason: 'codex-adapter-unverified' | 'cli-unavailable' }

/** 已完成握手的 ACP 模型目录项；只保留远端声明的公开配置。 */
export interface AcpConnectionModel {
  readonly id: string
  readonly name: string
  readonly description?: string
}

/** `/api/acp/connect` 返回的脱敏目录；连接 ID 在同一 CLI 来源的重连和重启间保持稳定。 */
export interface AcpConnectionInfo {
  readonly connectionId: AcpConnectionId
  readonly program: AcpManagedProgram
  readonly source: 'system' | 'managed'
  readonly version: string
  readonly models: readonly AcpConnectionModel[]
  readonly currentModel?: string
}

/** 一个程序在设置页的完整脱敏投影。 */
export interface AcpProgramStatus {
  readonly program: AcpManagedProgram
  readonly system: SystemCliStatus
  readonly managed: ManagedProgramStatus
  readonly availableVersions: readonly string[]
  readonly canInstall: boolean
  readonly canUpgrade: boolean
  readonly operation: 'idle' | 'installing'
  readonly progress: AcpInstallProgress | null
  readonly connection: AcpConnectionStatus
}

/** ACP 管理状态响应。 */
export interface AcpStatusResponse {
  readonly programs: readonly AcpProgramStatus[]
}

/** 固定 ACP 管理错误；不向浏览器透传底层异常。 */
export type AcpManagerError =
  | 'invalid-request'
  | 'method-not-allowed'
  | 'unavailable'
  | 'unsupported'
  | 'blocked'
  | 'busy'
  | 'cancelled'
  | 'failed'
