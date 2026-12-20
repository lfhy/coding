/** 会话与工作区共用的远端占位路径识别、展示和发送准备。 */
import type { Context } from '@deepseek-ai/cordis'
import type { RemoteWorkspaceActivation } from './contract/remote-hosts.ts'

/** 命中远端占位目录本身或其内部路径：捕获远端目录名与相对剩余部分。 */
const REMOTE_WORKSPACE_SEGMENT = /(?:^|[\\/])remote-workspaces[\\/][a-f0-9]{20}[\\/]([A-Za-z0-9_-]+)-[a-f0-9]{20}((?:[\\/].*)?)$/u

/**
 * 把远端工作区的本地占位路径换成可展示的名字。
 *
 * marker 目录名是 `<远端目录名>-<20 位哈希>`，哈希只是本地路由身份；界面里显示它等于
 * 把内部标识当成路径给用户看。占位目录本身显示成远端目录名，目录内部显示成
 * `<远端目录名>/<相对路径>`。非远端路径返回 `undefined`，调用方据此保留原路径。
 * @param path - 会话 cwd 或工具调用的工作目录。
 * @returns 可展示的名字；不是远端占位路径时为 undefined。
 */
export function remoteWorkspaceDisplayPath(path: string): string | undefined {
  const matched = REMOTE_WORKSPACE_SEGMENT.exec(path)
  const label = matched?.[1]
  if (label === undefined) return undefined
  const rest = (matched?.[2] ?? '').replace(/^[\\/]+/u, '')
  return rest === '' ? label : `${label}/${rest}`
}

const MARKER_ROOT = /(?:^|[\\/])remote-workspaces[\\/][a-f0-9]{20}[\\/][A-Za-z0-9_-]+-[a-f0-9]{20}$/u

/**
 * 判断工作区路径是否是桌面端生成的远端占位目录。
 * @param path - 工作区的本地路径。
 * @returns 是否为远端占位目录。
 */
export function isRemoteWorkspacePath(path: string): boolean {
  return MARKER_ROOT.test(path)
}

/**
 * 为一个 Client 复用同一路径在途的连接准备；失败不缓存，便于重试。
 * @param ctx - 桌面端按需注册 SSH 能力的根上下文。
 * @returns 准备远端路由的函数；取消发送不影响其他发送共享的连接。本地路径返回 undefined。
 */
export function createRemoteWorkspacePreparation(ctx: Context): (cwd: string, signal?: AbortSignal) => Promise<void> | undefined {
  const pending = new Map<string, Promise<void>>()
  return (cwd, signal) => {
    if (!isRemoteWorkspacePath(cwd)) return undefined
    let attempt = pending.get(cwd)
    if (attempt === undefined) {
      const activation = ctx.get('remoteWorkspace') as RemoteWorkspaceActivation | undefined
      if (activation === undefined) return Promise.reject(new Error('remote workspace activation is unavailable'))
      attempt = Promise.resolve().then(() => activation.activate(cwd)).finally(() => { pending.delete(cwd) })
      pending.set(cwd, attempt)
    }
    return signal === undefined ? attempt : waitForPreparation(attempt, signal)
  }
}

/** 只中止当前发送的等待；共享的桌面调用继续结算。 */
async function waitForPreparation(attempt: Promise<void>, signal: AbortSignal): Promise<void> {
  const cancelled = Promise.withResolvers<never>()
  const abort = () => { cancelled.reject(signal.reason) }
  signal.addEventListener('abort', abort, { once: true })
  try {
    if (signal.aborted) abort()
    await Promise.race([attempt, cancelled.promise])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}
