/**
 * 两个跨主机模型工具：`remote_host_list` 列出本机与已注册工作区，
 * `remote_host_exec` 在选定的主机上执行一条有界命令。
 *
 * 执行世界由 `ctx.shell` 按工作目录决定：工作区目录若是 Remote-SSH 的本地 marker，
 * 执行器会把命令交给远端而不是 Node Host；本包不判断远端模式，也不保存连接凭据。
 * @module coding-tool-remote-host
 */

import { homedir } from 'node:os'
import { isAbsolute, relative, resolve as resolvePath } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { defineTool } from 'coding-tools'
import type {} from 'coding-shell'
import type {} from 'coding-workspace'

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
  /** 传给 `remote_host_exec` 的稳定身份；本机固定为 `local`。 */
  id: string
  title: string
  /** 主机根目录：本机主目录或工作区的本地路径（远端工作区为 marker 占位目录）。 */
  path: string
  kind: 'local' | 'workspace'
}

/** 主机行的模型可读投影；一台主机一行，列顺序固定。 */
const HOST_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    title: { type: 'string', required: true },
    path: { type: 'string', required: true },
    kind: { type: 'string', required: true, enum: ['local', 'workspace'] },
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

/** 把主机列表渲染成模型与界面共用的一份主机清单：先给数量，再一行一台主机。 */
function renderHosts(hosts: readonly HostRow[]): string {
  const local = hosts.filter(host => host.kind === 'local').length
  const workspaces = hosts.length - local
  return [
    `${hosts.length} ${hosts.length === 1 ? 'host' : 'hosts'} (${local} local, ${workspaces} ${workspaces === 1 ? 'workspace' : 'workspaces'})`,
    ...hosts.map(host => `${host.id} · ${host.kind} · ${host.title} · ${host.path}`),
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

/** 主机列表：本机固定第一，其后是工作区台账；台账未装配时只有本机。 */
function hostRows(ctx: Context): HostRow[] {
  const local: HostRow = { id: 'local', title: 'Local host', path: homedir(), kind: 'local' }
  const registry = ctx.get('workspaceRegistry')
  if (registry === undefined) return [local]
  return [local, ...registry.list().map(workspace => ({
    id: String(workspace.id), title: workspace.title, path: workspace.path, kind: 'workspace' as const,
  }))]
}

/** 解析主机与工作目录；目录必须留在该主机的根目录内。 */
function resolveWorkdir(host: HostRow, cwd: string | undefined): string {
  if (cwd === undefined || cwd === '') return host.path
  const target = isAbsolute(cwd) ? cwd : resolvePath(host.path, cwd)
  const fromRoot = relative(host.path, target)
  if (fromRoot.startsWith('..') || isAbsolute(fromRoot)) {
    throw new Error(`cwd must stay inside host '${host.id}' (${host.path})`)
  }
  return target
}

/**
 * 注册主机列表与跨主机命令工具。
 * @param ctx - 携带工具注册表与 shell 执行器的 Context。
 * @param config - 结果上限与默认超时。
 */
export function apply(ctx: Context, config: Config = {}): void {
  const maxResultBytes = config.maxResultBytes ?? DEFAULT_MAX_RESULT_BYTES
  const defaultTimeoutMs = config.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS

  ctx.tools.register(defineTool({
    name: 'remote_host_list',
    description: 'List the hosts this deployment can run commands on: the local host plus every registered workspace. Use an id with remote_host_exec.',
    parameters: {},
    output: {
      schema: { type: 'array', items: HOST_SCHEMA },
      render: (_args, value) => [{ type: 'text', text: renderHosts(value) }],
    },
    execute() {
      return Promise.resolve(hostRows(ctx))
    },
    presentCall: () => ({ card: 'generic', title: 'List remote hosts', kind: 'read' }),
  }))

  ctx.tools.register(defineTool({
    name: 'remote_host_exec',
    description: 'Run one command on a chosen host and return its bounded output. The command runs through the deployment shell of that host; call remote_host_list first to get a host id.',
    parameters: {
      host: { type: 'string', required: true, description: 'Host id from remote_host_list, e.g. "local" or a workspace id.' },
      command: { type: 'string', required: true, description: 'Command line to run through the host shell.' },
      cwd: { type: 'string', description: 'Working directory inside the host root; relative paths resolve against it.' },
      timeoutMs: { type: 'number', description: 'Timeout in milliseconds; the executor caps it.' },
    },
    output: {
      schema: EXEC_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: boundText(renderExec(value), maxResultBytes) }],
    },
    async execute(args: { host: string; command: string; cwd?: string; timeoutMs?: number }, exec) {
      const host = hostRows(ctx).find(row => row.id === args.host)
      if (host === undefined) throw new Error(`unknown host '${args.host}'; call remote_host_list first`)
      const spec = ctx.shell.resolve({
        command: args.command,
        workdir: resolveWorkdir(host, args.cwd),
        timeoutMs: args.timeoutMs ?? defaultTimeoutMs,
        signal: exec.signal,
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
