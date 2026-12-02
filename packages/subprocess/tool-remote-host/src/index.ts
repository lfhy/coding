/**
 * 两个跨主机模型工具：`remote_host_list` 列出本机与桌面端保存的 SSH 主机，
 * `remote_host_exec` 在选定的主机上执行一条有界命令。
 *
 * 主机清单与终端页左栏取自同一份档案（`$DSH_HOME/ssh_config.yaml`），因此两边
 * 看到的是同样的本机与 `user@host[:port]` 条目。执行世界由 `ctx.shell` 按工作
 * 目录决定：SSH 主机用其 marker 占位目录，执行器会把命令交给远端而不是 Node
 * Host；本包不判断远端模式，也不保存连接凭据。
 * @module coding-tool-remote-host
 */

import { homedir } from 'node:os'
import { isAbsolute, relative, resolve as resolvePath } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { SandboxExecutionPolicy } from 'coding-sandbox'
import type { SandboxPolicyService } from 'coding-sandbox-policy'
import {
  isRemoteAbsolutePath, remoteWorkspaceLocalPath, remoteWorkspacePathSync, resolveRemotePathAgainst,
} from 'coding-subprocess'
import { defineTool } from 'coding-tools'
import type { ToolExecution } from 'coding-tools'
import type {} from 'coding-shell'
import { readSshProfiles, type SshProfile } from './profiles.ts'

/** Cordis 插件名。 */
export const name = 'tool-remote-host'
/** 工具注册表与 shell 执行器。 */
export const inject = ['tools', 'shell']

/** 默认的单次结果上限；与终端工具同量级，避免一条命令撑爆上下文。 */
export const DEFAULT_MAX_RESULT_BYTES = 256 * 1024
/** 默认超时；超过执行器自己的上限时由实现夹紧。 */
export const DEFAULT_TIMEOUT_MS = 120_000

/** 模型可见的配置。 */
export interface Config {
  /** 单次 `remote_host_exec` 结果（stdout、stderr 与状态行）的 UTF-8 上限。 */
  maxResultBytes?: number
  /** 未给出 `timeoutMs` 时的默认超时。 */
  defaultTimeoutMs?: number
}

/** Schemastery 配置。 */
export const Config: z<Config> = z.object({
  maxResultBytes: z.number().step(1).min(64).max(Number.MAX_SAFE_INTEGER).default(DEFAULT_MAX_RESULT_BYTES),
  defaultTimeoutMs: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(DEFAULT_TIMEOUT_MS),
})

/** 一台可执行命令的主机。 */
export interface HostRow {
  /**
   * 主机地址，同时是 `remote_host_exec` 的身份：本机固定 `local`，
   * SSH 主机是终端页同样的 `user@host[:port]`，因此对话里显示的是主机地址而不是内部档案 id。
   */
  id: string
  /** 主机根目录：本机主目录，或 SSH 主机的远端根；还没有选过目录时为空串。 */
  path: string
  kind: 'local' | 'ssh'
}

/** 主机行加上只供执行路由使用的本地 marker；它不是模型可见字段。 */
interface HostEntry extends HostRow {
  /** SSH 主机的本地 marker 目录，执行时用它把命令路由到远端；本机与未选目录的档案没有。 */
  markerPath?: string
}

/** 主机行的模型可读投影；一台主机一行，列顺序固定。 */
const HOST_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    path: { type: 'string', required: true },
    kind: { type: 'string', required: true, enum: ['local', 'ssh'] },
  },
} as const

/** 一次跨主机命令的结果。 */
interface ExecResult {
  output: string
  exitCode: number | null
  signal: string | null
  timedOut: boolean
  aborted: boolean
}

const EXEC_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    output: { type: 'string', required: true },
    exitCode: { required: true, oneOf: [{ type: 'integer' }, { type: 'null' }] },
    signal: { required: true, oneOf: [{ type: 'string' }, { type: 'null' }] },
    timedOut: { type: 'boolean', required: true },
    aborted: { type: 'boolean', required: true },
  },
} as const

/**
 * 把主机列表渲染成模型与界面共用的一份主机清单：先给数量，再一行一台主机。
 * 还没有选过目录的 SSH 主机把路径列写成 `-`，模型据此先让用户连接一次。
 * @param hosts - 本机与已保存的 SSH 主机。
 * @returns 逐行主机清单。
 */
function renderHosts(hosts: readonly HostRow[]): string {
  const local = hosts.filter(host => host.kind === 'local').length
  const ssh = hosts.length - local
  return [
    `${hosts.length} ${hosts.length === 1 ? 'host' : 'hosts'} (${local} local, ${ssh} ssh)`,
    ...hosts.map(host => `${host.id} · ${host.kind} · ${host.path === '' ? '-' : host.path}`),
  ].join('\n')
}

/** 把一次执行结果渲染成带状态行的文本。 */
function renderExec(result: ExecResult): string {
  const status = result.exitCode === null
    ? `signal ${result.signal ?? 'unknown'}`
    : `exit ${String(result.exitCode)}`
  return [result.output, result.timedOut ? 'timed out' : '', result.aborted ? 'aborted' : '', status]
    .filter(part => part !== '')
    .join('\n')
}

/** 按 UTF-8 字节上限保留输出尾部，并注明被截断。 */
export function boundText(text: string, maxBytes: number): string {
  const bytes = Buffer.from(text, 'utf8')
  if (bytes.byteLength <= maxBytes) return text
  const marker = '[output truncated]\n'
  const budget = Math.max(0, maxBytes - Buffer.byteLength(marker, 'utf8'))
  // 从尾部取整字节再解码；切到多字节字符中间时丢掉开头的替换字符。
  return marker + bytes.subarray(bytes.byteLength - budget).toString('utf8').replace(/^\uFFFD/u, '')
}

/**
 * 主机清单：本机固定第一，其后是终端页左栏同一份 SSH 主机档案。
 * @returns 本机加每条已保存的 SSH 主机；没有档案时只有本机。
 * @throws 档案存在但不可读或不符合格式时，消息点名具体字段。
 */
async function hostRows(): Promise<HostEntry[]> {
  const local: HostEntry = { id: 'local', path: homedir(), kind: 'local' }
  const profiles = await readSshProfiles()
  return [local, ...profiles.map(sshHostRow)]
}

/**
 * 档案到主机行的投影：地址与终端页左栏一致（`user@host[:port]`），并直接作为
 * `remote_host_exec` 的身份，模型与界面都不必看到内部档案 id。同一地址存在多条
 * 档案时按最近更新取第一条（列表已按更新时间倒序）。
 */
function sshHostRow(profile: SshProfile): HostEntry {
  const port = profile.port === 22 ? '' : `:${String(profile.port)}`
  return {
    id: `${profile.username}@${profile.host}${port}`,
    path: profile.remoteRoot ?? '',
    kind: 'ssh',
    ...profile.markerPath === undefined ? {} : { markerPath: profile.markerPath },
  }
}

/** 本机工作目录；目录必须留在本机主目录内。 */
function resolveLocalWorkdir(host: HostRow, cwd: string | undefined): string {
  if (cwd === undefined || cwd === '') return host.path
  const target = isAbsolute(cwd) ? cwd : resolvePath(host.path, cwd)
  const fromRoot = relative(host.path, target)
  if (fromRoot.startsWith('..') || isAbsolute(fromRoot)) {
    throw new Error(`cwd must stay inside host '${host.id}' (${host.path})`)
  }
  return target
}

/**
 * SSH 主机的工作目录：先把模型路径解析成远端路径，再映射回 marker 占位目录，
 * 由执行器识别 marker 并把命令送到远端。尚未选过目录或 marker 已失效时失败，
 * 不用本机目录替代。
 * @param host - 已保存 SSH 主机对应的主机行。
 * @param cwd - 模型给出的工作目录；省略表示远端根。
 * @returns 交给执行器的本地占位路径。
 */
function resolveSshWorkdir(host: HostEntry, cwd: string | undefined): string {
  if (host.markerPath === undefined) {
    throw new Error(`host '${host.id}' has no remote directory yet; connect it once from the terminal page`)
  }
  const remote = remoteWorkspacePathSync('.', host.markerPath)
  if (remote === undefined) {
    throw new Error(`host '${host.id}' has no usable remote directory; reconnect it from the terminal page`)
  }
  if (cwd === undefined || cwd === '') return remote.markerRoot
  // 模型可能抄回系统提示里的会话工作区（本地占位路径）；属于同一 marker 时直接沿用。
  if (isAbsolute(cwd)) {
    const placeholder = remoteWorkspacePathSync(cwd)
    if (placeholder !== undefined && placeholder.markerRoot === remote.markerRoot) {
      return remoteWorkspaceLocalPath(remote, placeholder.remotePath)
    }
  }
  const remotePath = isRemoteAbsolutePath(cwd) ? cwd : resolveRemotePathAgainst(remote.remoteRoot, cwd)
  return remoteWorkspaceLocalPath(remote, remotePath)
}

/**
 * 注册主机列表与跨主机命令工具。
 * @param ctx - 携带工具注册表与 shell 执行器的 Context。
 * @param config - 结果上限与默认超时。
 */
export function apply(ctx: Context, config: Config = {}): void {
  const maxResultBytes = config.maxResultBytes ?? DEFAULT_MAX_RESULT_BYTES
  const defaultTimeoutMs = config.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS
  // 受限执行器把逐次调用策略当作强制事实：必须转交调用方会话解析出的策略，
  // 否则远端 marker 目录会按部署默认档被拒（remote SSH 只有 danger-full-access 能执行）。
  const sandboxPolicy: SandboxPolicyService | undefined = ctx.shell.sandboxMode === undefined
    ? undefined
    : ctx.get('sandboxPolicy')
  if (ctx.shell.sandboxMode !== undefined && sandboxPolicy === undefined) {
    throw new Error('tool-remote-host: the mounted shell executor confines but ctx.sandboxPolicy is missing')
  }
  const resolveSandboxPolicy = (exec: ToolExecution): SandboxExecutionPolicy | undefined =>
    sandboxPolicy?.resolve(exec.agent === undefined ? {} : { session: exec.agent.session })

  ctx.tools.register(defineTool({
    name: 'remote_host_list',
    description: 'List the hosts this deployment can run commands on: the local host plus every SSH host saved in the desktop terminal page, each addressed the way the terminal page shows it (user@host[:port]). Use an id with remote_host_exec. A host whose path is "-" has no remote directory yet and cannot run commands until it is connected once from the terminal page.',
    parameters: {},
    output: {
      schema: { type: 'array', items: HOST_SCHEMA },
      render: (_args, value) => [{ type: 'text', text: renderHosts(value) }],
    },
    async execute() {
      // marker 只是执行路由信息，不下发给模型，也不进工具结果。
      return (await hostRows()).map(({ markerPath: _markerPath, ...row }) => row)
    },
    presentCall: () => ({ card: 'generic', title: 'List remote hosts', kind: 'read' }),
  }))

  ctx.tools.register(defineTool({
    name: 'remote_host_exec',
    description: 'Run one command on a chosen host and return its bounded output. The command runs through the deployment shell of that host; call remote_host_list first to get a host id. On an SSH host, cwd is a path on that host under its remote directory.',
    parameters: {
      host: { type: 'string', required: true, description: 'Host from remote_host_list: "local" or the address shown there, e.g. "me@build.example.com:2222".' },
      command: { type: 'string', required: true, description: 'Command line to run through the host shell.' },
      cwd: { type: 'string', description: 'Working directory inside the host root; relative paths resolve against it.' },
      timeoutMs: { type: 'number', description: 'Timeout in milliseconds; the executor caps it.' },
    },
    output: {
      schema: EXEC_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: boundText(renderExec(value), maxResultBytes) }],
    },
    async execute(args: { host: string; command: string; cwd?: string; timeoutMs?: number }, exec) {
      const host = (await hostRows()).find(row => row.id === args.host)
      if (host === undefined) throw new Error(`unknown host '${args.host}'; call remote_host_list first`)
      const policy = resolveSandboxPolicy(exec)
      const spec = ctx.shell.resolve({
        command: args.command,
        workdir: host.kind === 'ssh' ? resolveSshWorkdir(host, args.cwd) : resolveLocalWorkdir(host, args.cwd),
        timeoutMs: args.timeoutMs ?? defaultTimeoutMs,
        signal: exec.signal,
        ...policy === undefined ? {} : { sandboxPolicy: policy },
      })
      const result = await ctx.shell.run(spec)
      const stdout = result.stdout.text
      const stderr = result.stderr.text
      return {
        output: stderr === '' ? stdout : `${stdout}\nstderr:\n${stderr}`,
        exitCode: result.exitCode,
        signal: result.signal,
        timedOut: result.timedOut,
        aborted: result.aborted,
      }
    },
    presentCall: args => ({ card: 'generic', title: `Run on ${args.host}`, kind: 'execute' }),
  }))
}
