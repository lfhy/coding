/**
 * 桌面端 SSH 主机档案的共享契约。
 *
 * 档案由桌面壳持有（含加密凭据），浏览器 Host 与 Web 端都没有这项能力：服务
 * 缺失时调用方按「只有本机」处理，不回退到工作区台账或猜测主机。
 */
import type { WorkspaceId } from 'coding-api-remotes/client'

/** 一台已保存的 SSH 主机；不含密码、私钥或任何凭据材料。 */
export interface RemoteHostProfile {
  /** 稳定档案 id，由主机、端口、用户与模式派生。 */
  id: string
  host: string
  port: number
  username: string
  /** 远端执行世界：基础模式只用 SSH，Agent 模式额外部署远端 agent。 */
  mode: 'basic' | 'agent'
  /** 上次选定的远端根目录；还没有选过目录时缺失。 */
  remoteRoot?: string | undefined
  /** 远端根目录对应的本地占位目录（工作区路径）；没有选过目录时缺失。 */
  markerPath?: string | undefined
  updatedAt: string
}

/**
 * 桌面端提供的已保存主机清单，作为可选服务 `remoteHosts` 注入。
 * 每次调用都读当前档案，不缓存过期列表。
 */
export interface RemoteHostsSource {
  hosts(): Promise<readonly RemoteHostProfile[]>
}

/**
 * 桌面端按本地占位目录恢复远端路由的能力，作为可选服务 `remoteWorkspace`
 * 注入。服务缺失表示当前端不具备 SSH，调用方不得回退到本机执行世界。
 */
export interface RemoteWorkspaceActivation {
  /** @param path - 已注册远端工作区的本地占位目录。 */
  activate(path: string): Promise<void>
}

/**
 * 终端页「新连接」流程的 owner 契约：占用方负责完整的主机连接交互，
 * 成功建立远端工作区后回传工作区 id，由终端页连接并进入终端。
 */
export interface RemoteHostFlowOwnerProps {
  /** 为真时渲染连接交互；切回 false 表示请求已撤回。 */
  open: boolean
  /** 交互已结束（取消或完成）；owner 只负责关闭流程，成功与否由 onConnected 表达。 */
  onClose: () => void
  /** 连接交互已建立远端工作区。 */
  onConnected: (workspaceId: WorkspaceId) => void
}
