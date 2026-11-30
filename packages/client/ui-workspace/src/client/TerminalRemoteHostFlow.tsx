/**
 * 终端页「新连接」的远端 SSH 连接流程。
 *
 * 复用侧栏同一份三步向导（配置 → 连接 → 选择远端目录），只是把结束动作从
 * 「在对话页打开工作区」换成「交回终端页连接」。向导自身持有连接、主机密钥
 * 确认与错误展示，本组件只做 owner 契约与注入面之间的适配。
 */
import type { InjectFace, PropsLocale } from 'coding-client-ui-slots'
import type { RemoteHostFlowOwnerProps, WorkspaceView } from 'coding-client-runtime/client'
import { RemoteSshWizard } from './WorkspacePicker.tsx'

/** 终端页连接流程可用的工作区动作。 */
export interface TerminalRemoteHostFlowFace {
  /** 注册向导选定的远端占位目录；返回已注册的工作区。 */
  createWorkspace: (input: { path: string; title?: string }) => Promise<WorkspaceView>
}

/** 组件属性：终端页 owner 契约、注入面与工作区文案。 */
export type TerminalRemoteHostFlowProps = RemoteHostFlowOwnerProps
  & InjectFace<TerminalRemoteHostFlowFace>
  & PropsLocale<'workspace'>

/**
 * 把远端 SSH 向导接进终端页的「新连接」入口。
 * @param props - 流程开关、结束回调与创建动作。
 * @returns 远端主机连接对话框。
 */
export function TerminalRemoteHostFlow({
  open, onClose, onConnected, createWorkspace, t,
}: TerminalRemoteHostFlowProps) {
  // 终端页只需要一个能跑的远端 shell，连上就能在远端主目录开工，不必先挑目录。
  return <RemoteSshWizard open={open} onClose={onClose} t={t} quickStart
    createWorkspace={createWorkspace} onPick={onConnected} />
}
