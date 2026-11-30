/**
 * 只通过事件参与的文件系统观测策略；它不注册任何服务。以所有者为弱键的映射记录每一次
 * 权威的存在/缺失观测，单 slot 的意图监听器据此推导防护，原子性的新鲜度与防覆盖检查由
 * 提供方执行。没有这个插件时，工具保持裸提供方的无条件变更行为，组合规则见包 README。
 *
 * 观测有两个来源：工具在 `fs/observed` 上声明的观测，以及成功执行后仍把文件内容打印给模型的
 * shell 读命令（`cat`、`head`、`tail`）。后者只在 `tools` 与 `fs` 都存在时生效，识别不了就
 * 当作没读过。
 * @module coding-fs-observation-policy
 */

import { isAbsolute, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { FsError } from 'coding-fs'
import type { FsObservation, FsTarget, FsVersion, FsWriteIntent } from 'coding-fs'
import type { ToolExecution, ToolExecutionResult } from 'coding-tools'
import { parseReadCommandPaths } from './shell-reads.ts'
import type { FsObservationActor, ShellReadArguments } from './types.ts'

export type { FsObservationActor } from './types.ts'

/**
 * Per-context observed-file state and the three `fs/*` decisions over it. One
 * instance is created per `apply()` so disposal can drop all state for HMR.
 */
class ObservedStateGate {
  /**
   * Observed-file state, keyed first by the owner object (weakly held, so a
   * collected session frees its state), then by {@link FsTarget.targetKey}. An
   * entry's presence is the prior-observation record; its discriminant keeps
   * confirmed absence distinct from an unseen target.
   */
  private observed = new WeakMap<object, Map<string, FsObservation>>()

  /**
   * Derive the observed-state owner from the opaque event actor — normally the
   * active agent session. `undefined` when no owner can be derived (e.g. a
   * direct tool call with no agent); such calls read freely but cannot satisfy
   * the write/edit prior-observation policy.
   */
  private owner(actor: object | undefined): object | undefined {
    // tsgolint treats object as assignable to weak FsObservationActor, while tsc still requires the structural cast for property access.
    // See the analyzer-divergence consequence in
    // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- The analyzers disagree on this weak type.
    return (actor as FsObservationActor | undefined)?.agent?.session
  }

  private get(owner: object, targetKey: string): FsObservation | undefined {
    return this.observed.get(owner)?.get(targetKey)
  }

  private set(owner: object, targetKey: string, observation: FsObservation): void {
    let byTarget = this.observed.get(owner)
    if (!byTarget) {
      byTarget = new Map()
      this.observed.set(owner, byTarget)
    }
    byTarget.set(targetKey, observation)
  }

  /** Drop all recorded state (HMR safety / disposal). */
  clear(): void {
    this.observed = new WeakMap()
  }

  /**
   * Decide the write intent: unseen or confirmed absent ⇒ `createIfAbsent`;
   * confirmed present ⇒ `replaceIfVersion` at the observed version.
   */
  writeIntent(target: FsTarget, actor: object | undefined): FsWriteIntent {
    const owner = this.owner(actor)
    const prior = owner ? this.get(owner, target.targetKey) : undefined
    return prior?.kind === 'present'
      ? { kind: 'replaceIfVersion', version: prior.version }
      : { kind: 'createIfAbsent' }
  }

  /**
   * Decide the edit version guard.
   *
   * 没有先读过的目标不再被拒绝：编辑本身就是字面量匹配，匹配不上会以
   * `FS_EDIT_NOT_FOUND` 明确失败，并在那里提示先读文件。这里只拒绝已确认不存在
   * 的目标，其余情况——见过就是 CAS 基准，从没见过就无条件编辑（返回 undefined，
   * 与没有策略插件时的默认一致）。
   * @param target - 已解析的目标。
   * @param actor - 本次执行的 actor，用于找到观测所有者。
   * @returns 观测到的版本作为 CAS 基准；没有观测时为 undefined。
   */
  editIntent(target: FsTarget, actor: object | undefined): { version: FsVersion } | undefined {
    const owner = this.owner(actor)
    const prior = owner ? this.get(owner, target.targetKey) : undefined
    if (prior === undefined) return undefined
    if (prior.kind === 'absent') {
      throw new FsError(`cannot edit "${target.displayPath}": not found`, 'FS_NOT_FOUND')
    }
    return { version: prior.version }
  }

  /** Record an authoritative present or absent observation for this owner and target. */
  observe(target: FsTarget, observation: FsObservation, actor: object | undefined): void {
    const owner = this.owner(actor)
    if (owner) this.set(owner, target.targetKey, observation)
  }
}

/**
 * 被当作 shell 工具的模型可见名字：`coding-tool-bash` 默认叫 `bash`，Codex 预设把它改名为
 * `exec_command`。两者的参数与「输出就地返回」语义相同，因此都参与读命令识别。
 */
const SHELL_TOOL_NAMES = new Set(['bash', 'exec_command'])

/**
 * 命令的工作目录。显式 `workdir` 优先；相对路径以调用会话的工作区为基准，
 * 与 `read`/`write` 解析相对路径的规则一致。
 * @param exec - 刚结束的调用，提供调用方会话。
 * @param workdir - 模型给出的工作目录。
 * @returns 绝对工作目录；没有会话工作区而 `workdir` 又是相对路径时返回 undefined。
 */
function shellCwd(exec: ToolExecution, workdir: string | undefined): string | undefined {
  const sessionCwd = exec.agent?.session.header.cwd
  if (workdir === undefined || workdir === '') return sessionCwd
  if (isAbsolute(workdir)) return workdir
  return sessionCwd === undefined ? undefined : join(sessionCwd, workdir)
}

/**
 * 把一条成功的 shell 读命令记为「模型已看过这个文件」，命令结束时的版本作为后续带防护
 * 写入/编辑的 CAS 基准。
 *
 * 只处理认得出的读命令：失败的命令、后台与交互式终端的调用（输出不在本次结果里）、以及
 * 解析不了的命令都不记录。单个路径解析或元数据探测失败只丢这一条观测，绝不影响工具结果。
 * @param ctx - 注册了 `fs/*` 事件的上下文；`ctx.fs` 缺失时直接跳过。
 * @param exec - 刚结束的调用；它同时是该观测的归属 actor。
 * @param result - 该调用的最终结果，用于排除执行失败的命令。
 */
async function observeShellReads(ctx: Context, exec: ToolExecution, result: ToolExecutionResult): Promise<void> {
  if (result.isError || exec.signal.aborted || exec.agent === undefined) return
  if (!SHELL_TOOL_NAMES.has(exec.name)) return
  const args = exec.arguments as Partial<ShellReadArguments> | undefined
  if (typeof args?.command !== 'string') return
  if (args.run_in_background === true || args.tty === true) return
  const fs = ctx.get('fs')
  if (fs === undefined) return
  const paths = parseReadCommandPaths(args.command)
  if (paths.length === 0) return
  const cwd = shellCwd(exec, args.workdir)
  if (cwd === undefined) return
  for (const path of paths) {
    let target: FsTarget
    try {
      target = await fs.resolve(path, { cwd })
    } catch {
      // 解析不了（不存在、越出后端范围、后端不支持）就当作没读过。
      continue
    }
    const info = await fs.stat(target).catch(() => undefined)
    if (info === undefined || info.type !== 'file') continue
    ctx.emit('fs/observed', target, { kind: 'present', version: info.version }, exec)
  }
}

/** Cordis 加载器的诊断用插件名。 */
export const name = 'fs-observation-policy'

/**
 * 注册三个 `fs/*` 监听器，以及（当部署里同时有 `tools` 与 `fs` 时）shell 读命令这一观测来源。
 *
 * 本插件不注入任何必需服务：没有 `tools` 或 `fs` 的部署照样有 `fs/*` 门禁，只是少了
 * 「模型用 `cat` 看过也算读过」这条来源。`fs/*` 瀑布是不绑定 `this` 的，因此监听器直接接收
 * 原始 `(target, actor, next)` 参数。
 * @param ctx - 插件上下文；所有注册都是它的 effect。
 */
export function apply(ctx: Context): void {
  const gate = new ObservedStateGate()

  ctx.effect(() => () => {
    // Dispose 时丢弃全部状态，重载后的插件从零开始（HMR 安全）。WeakMap 本身会被回收，
    // 但替换它能让释放动作可见、可测。
    gate.clear()
  }, 'fs-observation-policy observed-state teardown')

  // fs/write-intent：占满唯一的决策 slot —— 绝不调用 next()。用 Promise.resolve().then
  // 延后执行，让声明里的 Promise 返回类型成立（抛出变成 reject，不会同步穿透瀑布）。
  ctx.on('fs/write-intent', (target, actor) => Promise.resolve().then(() => gate.writeIntent(target, actor)))

  // fs/edit-intent：同样占满唯一的决策 slot，不调用 next()。
  ctx.on('fs/edit-intent', (target, actor) => Promise.resolve().then(() => gate.editIntent(target, actor)))

  // fs/observed 必须保持同步且不抛：emit 不会等待 Promise，而成功的变更已经落盘。
  // WeakMap.set 对存在与缺失两种观测都满足这个约定。
  ctx.on('fs/observed', (target, observation, actor) => {
    gate.observe(target, observation, actor)
  })

  // shell 读命令是第二个观测来源。`tools/result` 是发后即忘的通知，因此这里启动异步补齐：
  // 观测记录只影响之后的写入/编辑判断，不影响本次工具结果，失败也只丢这一条观测。
  // 不声明 inject：没有 fs 的部署只是少了这条来源，`fs/*` 门禁照常工作。
  ctx.on('tools/result', (exec, result) => {
    void observeShellReads(ctx, exec, result).catch(() => undefined)
  })
}
