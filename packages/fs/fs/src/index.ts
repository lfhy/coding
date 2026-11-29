/**
 * Filesystem Service Definition for one execution world. Backends own stable target
 * identity, process paths and file URIs, containment, text reads, decoding,
 * binary rejection, and atomic mutations. Read windows and
 * observed-state policy stay in consumer and policy plugins; `editText`
 * remains here so version check, literal match, and rewrite share one critical
 * section.
 * @module coding-fs
 */

import { join } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import { FsError } from './types.ts'
import type { SandboxExecutionPolicy, SandboxMode } from 'coding-sandbox'
import type {
  FsDirEntry,
  FsEditOutcome,
  FsEditRequest,
  FsInfo,
  FsMoveOutcome,
  FsMoveRequest,
  FsPathAliasExpansion,
  FsPathInfo,
  FsObservation,
  FsRemoveOptions,
  FsRemoveOutcome,
  FsTarget,
  FsVersion,
  FsWriteIntent,
  FsWriteOutcome,
} from './types.ts'

export {
  FsError,
  FsTargetKey,
  FsVersion,
} from './types.ts'
export type {
  FsEditOutcome,
  FsEditRequest,
  FsDirEntry,
  FsErrorCode,
  FsInfo,
  FsMoveOutcome,
  FsMoveRequest,
  FsObservation,
  FsPathAlias,
  FsPathAliasExpansion,
  FsPathInfo,
  FsRemoveOptions,
  FsRemoveOutcome,
  FsTarget,
  FsWriteIntent,
  FsWriteOutcome,
} from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    fs: FileSystem
  }

  interface Events {
    /**
     * Single-slot decision for the next {@link FileSystem.writeText}. Calling
     * `next()` yields the bare provider's unconditional write; the first listener
     * that returns an intent owns the decision rather than composing with peers.
     * @param target - the resolved target about to be written.
     * @param actor - the opaque tool-execution context the decider keys off.
     * @mode waterfall
     */
    'fs/write-intent'(target: FsTarget, actor: object | undefined, next: () => FsWriteIntent | undefined | Promise<FsWriteIntent | undefined>): Promise<FsWriteIntent | undefined>
    /**
     * Single-slot decision for the next {@link FileSystem.editText}. Calling
     * `next()` yields an unconditional edit; the first returned guard wins.
     * @param target - the resolved target about to be edited.
     * @param actor - the opaque tool-execution context the decider keys off.
     * @mode waterfall
     */
    'fs/edit-intent'(target: FsTarget, actor: object | undefined, next: () => { version: FsVersion } | undefined | Promise<{ version: FsVersion } | undefined>): Promise<{ version: FsVersion } | undefined>
    /**
     * Record an authoritative positive or negative observation. Listeners must
     * be synchronous recorders: throws fail the tool call and returned promises
     * are not awaited.
     * @param target - the target whose presence or absence was observed.
     * @param observation - present with its version, or confirmed absent.
     * @param actor - the observing tool-execution context; undefined records nothing useful.
     * @mode emit
     */
    'fs/observed'(target: FsTarget, observation: FsObservation, actor: object | undefined): void
  }
}

/**
 * Abstract filesystem provider. Targets must preserve identity across aliases;
 * reads expose regular UTF-8 text or typed errors, listings are stable and
 * content-free, and mutations are atomic. Optional guards add stale protection
 * without changing the unguarded provider contract.
 */
export abstract class FileSystem extends Service {
  /** 虚拟前缀到真实目录的映射；匹配按最长前缀，而不按插入顺序。 */
  private readonly pathAliases = new Map<string, { directory: string; holds: number }>()

  constructor(ctx: Context) {
    super(ctx, 'fs')
  }

  /**
   * The sandbox mode this backend enforces on mutations BY DEFAULT, or
   * `undefined` when it does not confine at all — the capability fact the tool
   * layer reads to advertise the escalation fields honestly (mirrors
   * `ShellExecutor.sandboxMode`). The base class and the bare local backend
   * report `undefined`; a sandboxing backend (`coding-fs-sandbox`)
   * overrides it with the deployment default. A session override may make the
   * effective mode narrower or wider, so strict escalation widening is checked
   * per call rather than encoded in this default-relative fact.
   * @returns the configured default mode of a sandboxing backend; `undefined`
   *   for a backend that never confines.
   */
  get sandboxMode(): SandboxMode | undefined {
    return undefined
  }

  /**
   * 注册一个虚拟路径前缀，把调用方看到的稳定前缀映射到本执行世界里的真实目录。
   *
   * 只有 opt-in 的后端（多后端注册表、裸本地后端）在 `resolve()`／`lstat()` 里展开这些前缀；
   * 展开后的目标沿用注册目录所在的真实身份，`displayPath` 则保持注册时的虚拟前缀，
   * 因此模型读到的路径与界面展示的路径都不暴露安装位置。前缀按最长匹配生效。
   * 同一前缀允许同一目录重复注册（多个模式预设会各挂一份同一个内置技能提供方），
   * 每次注册各持有一份计数，全部撤销后映射才消失。
   * @param prefix - 稳定前缀，允许带尾部路径分隔符，注册时会去掉。
   * @param directory - 该前缀对应的真实目录。
   * @returns 撤销本次注册的 disposer；调用多次无副作用。
   * @throws {FsError} 同一前缀已被另一个目录占用时。
   */
  registerPathAlias(prefix: string, directory: string): () => void {
    const normalized = trimTrailingSeparators(prefix)
    if (normalized === '') throw new FsError('a filesystem path alias prefix must be non-empty', 'FS_IO_ERROR')
    if (directory.trim().length === 0) throw new FsError('a filesystem path alias directory must be non-empty', 'FS_IO_ERROR')
    const existing = this.pathAliases.get(normalized)
    if (existing !== undefined && existing.directory !== directory) {
      throw new FsError(`filesystem path alias "${normalized}" is already registered for another directory`, 'FS_IO_ERROR')
    }
    if (existing === undefined) {
      this.pathAliases.set(normalized, { directory, holds: 1 })
    } else {
      existing.holds += 1
    }
    let released = false
    return () => {
      if (released) return
      released = true
      const current = this.pathAliases.get(normalized)
      if (current === undefined) return
      current.holds -= 1
      if (current.holds <= 0) this.pathAliases.delete(normalized)
    }
  }

  /**
   * 展开一条可能带虚拟前缀的路径。只有理解虚拟前缀的后端应调用它，并把结果交给自己的
   * 真实解析流程；未命中任何前缀时返回 `undefined`，调用方走原有逻辑。
   * @param path - 调用方给出的原始路径。
   * @returns 命中前缀时的真实目标与规范化显示路径。
   */
  protected expandPathAlias(path: string): FsPathAliasExpansion | undefined {
    const match = this.matchPathAlias(path)
    if (match === undefined) return undefined
    const { prefix, directory, rest } = match
    if (rest === '') return { directory, target: directory, displayPath: prefix }
    return {
      directory,
      target: join(directory, rest),
      displayPath: `${prefix}/${rest}`,
    }
  }

  /** 最长前缀匹配；分隔符同时接受 `/` 与 `\`，相对部分原样保留。 */
  private matchPathAlias(path: string): { prefix: string; directory: string; rest: string } | undefined {
    let best: { prefix: string; directory: string; rest: string } | undefined
    for (const [prefix, entry] of this.pathAliases) {
      if (best !== undefined && prefix.length <= best.prefix.length) continue
      if (!path.startsWith(prefix)) continue
      const boundary = path.charAt(prefix.length)
      if (boundary !== '' && boundary !== '/' && boundary !== '\\') continue
      best = { prefix, directory: entry.directory, rest: path.slice(prefix.length + (boundary === '' ? 0 : 1)) }
    }
    return best
  }

  /** 已注册的虚拟前缀，按注册顺序返回；测试与诊断用。 */
  get pathAliasPrefixes(): readonly string[] {
    return [...this.pathAliases.keys()]
  }

  /**
   * Resolve a model/plugin-supplied path into a stable {@link FsTarget}. May perform I/O (a
   * remote/sandboxed backend may need a round-trip to map a path to a stable identity), hence
   * async even though the local backend only normalizes + realpaths.
   *
   * @param path - the path to resolve; relative paths resolve against `opts.cwd`.
   * @param opts - optional cwd override and cancellation signal.
   * @returns the stable target; the same file yields the same `targetKey`.
   */
  abstract resolve(path: string, opts?: { cwd?: string; signal?: AbortSignal }): Promise<FsTarget>

  /**
   * Return the canonical absolute path a subprocess in this filesystem's
   * execution world can open. The path is deliberately separate from
   * {@link FsTarget.targetKey}: consumers may pass this value to another OS
   * capability, but must continue treating the target key as opaque.
   * @param target - the resolved target whose process path is required.
   * @returns an absolute path in the backend's execution world.
   */
  abstract processPath(target: FsTarget): string

  /**
   * Return the canonical `file:` URI for a target in this filesystem's
   * execution world. Backends own URI encoding because the host platform may
   * differ from the execution platform.
   * @param target - the resolved target to encode.
   * @returns the target's canonical file URI.
   */
  abstract fileUrl(target: FsTarget): string

  /**
   * 在不暴露或解析后端 target key 的前提下判断规范化包含关系；两个目标必须来自
   * 同一提供方。对远端后端，包含关系仍以工作区根为界：后端可以访问根外路径
   * （例如 Remote-SSH 的整台远端主机），但可写围栏与工作区归属仍按根判断。
   * @param parent - 规范化目录目标。
   * @param child - 待判断的规范化目标。
   * @returns `child` 等于 `parent` 或是其后代时为 true。
   */
  abstract contains(parent: FsTarget, child: FsTarget): boolean

  /**
   * Return target metadata, or `undefined` when the target does not exist.
   * @param target - the resolved target to stat.
   * @param signal - aborts the metadata round-trip.
   * @returns metadata only, never content; undefined for an absent target.
   */
  abstract stat(target: FsTarget, signal?: AbortSignal): Promise<FsInfo | undefined>

  /**
   * 只读探测：返回元数据，但版本不保证能通过条件写守卫。
   *
   * 远端 basic 实现把内容绑进版本，因此 `stat` 会读取整份文件；只想确认“存在与大小”
   * 的调用方用这个方法，远端就不必为一次探测传输内容。默认实现与 {@link stat} 相同。
   * @param target - 已解析的目标。
   * @param signal - 取消元数据往返。
   * @returns 元数据；目标不存在时 `undefined`。
   */
  statMetadata(target: FsTarget, signal?: AbortSignal): Promise<FsInfo | undefined> {
    return this.stat(target, signal)
  }

  /**
   * Return path metadata without following the final path component when it is a
   * symbolic link. This is intentionally path-shaped, not target-shaped:
   * {@link resolve} follows symlinks to produce the stable identity used by
   * normal reads/writes, while `lstat` lets a consumer reject the path itself
   * before that follow happens.
   *
   * `opts.cwd` follows {@link resolve}'s cwd rules. `undefined` means the path is
   * absent.
   * @param path - the path to inspect; relative paths resolve against `opts.cwd`.
   * @param opts - `cwd` overrides the backend's default base for relative paths.
   * @param signal - aborts the metadata round-trip.
   * @returns metadata only, never content; undefined for an absent path.
   */
  abstract lstat(path: string, opts?: { cwd?: string }, signal?: AbortSignal): Promise<FsPathInfo | undefined>

  /**
   * Read the whole regular text file as a single decoded string.
   * @param target - the resolved target to read.
   * @param signal - aborts the read.
   * @returns the full decoded UTF-8 content.
   */
  abstract readText(target: FsTarget, signal?: AbortSignal): Promise<string>

  /**
   * Stream the whole regular text file as decoded text chunks (same text
   * semantics as {@link readText}, for large files). The backend owns
   * cross-chunk UTF-8 decoding and binary rejection so the policy layer never
   * touches raw bytes.
   * @param target - the resolved target to read.
   * @param signal - aborts the stream, including between chunks.
   * @returns the chunk iterable, decoded and validated like {@link readText}.
   */
  abstract streamText(target: FsTarget, signal?: AbortSignal): Promise<AsyncIterable<string>>

  /**
   * Read the whole regular file as raw bytes with no decoding or binary
   * rejection. The bound lives at this seam so a backend can never buffer an
   * unbounded file: a target known or discovered to exceed `maxBytes` fails
   * with `FS_TOO_LARGE` instead of returning a truncated result.
   * @param target - the resolved target to read.
   * @param signal - aborts the read.
   * @param maxBytes - inclusive byte cap on the complete content.
   * @returns the full raw content, at most `maxBytes` long.
   */
  abstract readBytes(target: FsTarget, signal: AbortSignal | undefined, maxBytes: number): Promise<Uint8Array>

  /**
   * List direct children of a directory in stable name order. Returns resolved
   * child targets plus cheap metadata only; never reads file contents.
   * @param target - the resolved directory target.
   * @param signal - aborts the listing.
   * @returns one entry per direct child, in stable name order.
   */
  abstract listDir(target: FsTarget, signal?: AbortSignal): Promise<FsDirEntry[]>

  /**
   * Atomically create or replace UTF-8 text. `expected` guards intent and
   * staleness; omission allows unconditional overwrite.
   * @param target - the resolved target to write.
   * @param content - the full new file content.
   * @param expected - the write intent guarding the write; omit for unconditional.
   * @param signal - aborts before atomic publication takes effect.
   * @param sandboxPolicy - the per-call mode and workspace root this write
   *   runs under; a sandboxing backend fences the write by it, the bare backend
   *   ignores it. Omit to leave the backend its own default.
   * @returns the outcome, including the version the write produced.
   */
  abstract writeText(
    target: FsTarget,
    content: string,
    expected?: FsWriteIntent,
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsWriteOutcome>

  /**
   * Atomically edit literal text. When supplied, the version guard is checked
   * before matching so stale content reports `FS_STALE_VERSION`; omission edits
   * the current content without a freshness precondition.
   * @param target - the resolved target to edit.
   * @param edit - the literal search/replace request.
   * @param expected - the version guard; omit for an unconditional edit.
   * @param signal - aborts before atomic publication takes effect.
   * @param sandboxPolicy - the per-call mode and workspace root this edit runs
   *   under; a sandboxing backend fences the edit by it, the bare backend
   *   ignores it. Omit to leave the backend its own default.
   * @returns the outcome, including the version the edit produced.
   */
  abstract editText(
    target: FsTarget,
    edit: FsEditRequest,
    expected?: { version: FsVersion },
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsEditOutcome>

  /**
   * 删除一个已解析目标：普通文件删除自身，目录只有在 `recursive` 为 true 时连同后代
   * 一起删除，否则以 `FS_IS_DIRECTORY` 拒绝。目标缺失报 `FS_NOT_FOUND`。
   *
   * 删除落在解析后的目标上，与写入/编辑一致：经符号链接到达的文件删除的是链接目标。
   * 因此面向模型的工具在调用前用 `lstat` 拒绝链接本身，避免一次删除连带抹掉链接目标。
   * @param target - 已解析的待删除目标。
   * @param options - `recursive` 控制目录子树；省略时只接受文件与其它条目。
   * @param signal - 在进入删除临界区前中止。
   * @param sandboxPolicy - 本次调用的模式与工作区根；施加沙箱的后端按它围栏，裸后端忽略。
   * @returns 被删除目标的类型。
   */
  abstract remove(
    target: FsTarget,
    options?: FsRemoveOptions,
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsRemoveOutcome>

  /**
   * 把一个已解析条目移动或改名到目标目录下的另一个名称。文件与目录（连同整棵子树）
   * 都按同一语义移动；`name` 省略时保留原名，因此跨目录移动与同目录改名是同一个操作。
   *
   * 目标已存在时以 `FS_IO_ERROR` 拒绝：本原语绝不静默覆盖已有条目，需要覆盖的调用方
   * 先删除或改名旧条目。目标目录必须属于同一执行世界，且必须在移动前就存在。
   * @param target - 已解析的待移动目标。
   * @param request - 目标目录与可选的新名称。
   * @param signal - 在进入移动临界区前中止。
   * @param sandboxPolicy - 本次调用的模式与工作区根；施加沙箱的后端按它围栏两端，裸后端忽略。
   * @returns 移动前后的目标身份与被移动条目的类型。
   */
  abstract move(
    target: FsTarget,
    request: FsMoveRequest,
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsMoveOutcome>
}

/**
 * 一个执行世界的文件系统后端。十三个原语与 `FileSystem` 相同；额外三项只用于
 * 分派：`id` 是稳定标识，`matches` 在缺少显式绑定时按工作区路径选择后端，
 * `owns` 让同步方法按不透明 target key 找回后端而不做 I/O。
 */
export interface FsProvider {
  /** 后端标识；同一注册表内唯一，用于显式绑定与诊断。 */
  readonly id: string
  /** 该后端默认强制的沙箱模式；`undefined` 表示不做任何围栏。 */
  readonly sandboxMode: SandboxMode | undefined
  /**
   * 判断该后端是否负责这个工作区路径。
   * @param cwd - 会话工作区（绝对路径）。
   * @returns 负责该工作区时为 true。
   */
  matches(cwd: string): boolean | Promise<boolean>
  /**
   * 判断一个不透明 target key 是否由该后端产生。
   * @param targetKey - 后端在 `resolve()` 时写入的身份。
   * @returns 属于该后端时为 true。
   */
  owns(targetKey: string): boolean

  resolve(path: string, opts?: { cwd?: string; signal?: AbortSignal }): Promise<FsTarget>
  processPath(target: FsTarget): string
  fileUrl(target: FsTarget): string
  contains(parent: FsTarget, child: FsTarget): boolean
  stat(target: FsTarget, signal?: AbortSignal): Promise<FsInfo | undefined>
  /**
   * 只读探测的可选实现：提供方覆盖它来跳过内容版本；缺省时调用方回退 {@link stat}。
   */
  statMetadata?(target: FsTarget, signal?: AbortSignal): Promise<FsInfo | undefined>
  lstat(path: string, opts?: { cwd?: string }, signal?: AbortSignal): Promise<FsPathInfo | undefined>
  readText(target: FsTarget, signal?: AbortSignal): Promise<string>
  streamText(target: FsTarget, signal?: AbortSignal): Promise<AsyncIterable<string>>
  readBytes(target: FsTarget, signal: AbortSignal | undefined, maxBytes: number): Promise<Uint8Array>
  listDir(target: FsTarget, signal?: AbortSignal): Promise<FsDirEntry[]>
  writeText(
    target: FsTarget,
    content: string,
    expected?: FsWriteIntent,
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsWriteOutcome>
  editText(
    target: FsTarget,
    edit: FsEditRequest,
    expected?: { version: FsVersion },
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsEditOutcome>
  remove(
    target: FsTarget,
    options?: FsRemoveOptions,
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsRemoveOutcome>
  move(
    target: FsTarget,
    request: FsMoveRequest,
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsMoveOutcome>
}

/** 已注册后端；dispose 后注册表不再选择它。 */
interface Registration {
  provider: FsProvider
  /** 无可选后端时优先选择的默认后端。 */
  fallback: boolean
  dispose(): void
}

/**
 * `ctx.fs` 的分派实现。异步原语按 `opts.cwd` 选择后端：显式工作区绑定优先，
 * 其次是后端自己的 `matches(cwd)`，最后使用显式标记的回退后端，再回退到最近注册的后端；
 * 同步原语按 `owns(targetKey)` 找回后端。
 * 后端注册是 effect：注册返回 disposer，随宿主 fiber 卸载撤销。
 */
export class FsRegistry extends FileSystem {
  private readonly registrations: Registration[] = []
  private readonly bindings = new Map<string, string>()

  /**
   * 注册一个后端。
   * @param provider - 后端实现。
   * @param options - `fallback: true` 把该后端标记为无 cwd 或无匹配时的默认后端；
   *   同一注册表最多只能有一个回退后端。
   * @returns 撤销该注册的 disposer；重复调用无副作用。
   * @throws {FsError} 当同一 id 已注册、或第二个后端要求默认身份时。
   */
  register(provider: FsProvider, options: { fallback?: boolean } = {}): () => void {
    if (provider.id === '') throw new FsError('filesystem backend id must be non-empty', 'FS_IO_ERROR')
    if (this.registrations.some(registration => registration.provider.id === provider.id)) {
      throw new FsError(`filesystem backend "${provider.id}" is already registered`, 'FS_IO_ERROR')
    }
    if (options.fallback === true && this.registrations.some(registration => registration.fallback)) {
      throw new FsError('a filesystem backend is already marked as the fallback', 'FS_IO_ERROR')
    }
    const registration: Registration = {
      provider,
      fallback: options.fallback === true,
      dispose: () => {
        const index = this.registrations.indexOf(registration)
        if (index >= 0) this.registrations.splice(index, 1)
        for (const [cwd, id] of this.bindings) {
          if (id === provider.id) this.bindings.delete(cwd)
        }
      },
    }
    this.registrations.push(registration)
    return () => { registration.dispose() }
  }

  /**
   * 记录一个工作区到后端的显式绑定；工作区创建与恢复时写入。
   * @param cwd - 工作区绝对路径。
   * @param backendId - 已注册的后端 id。
   * @returns 撤销该绑定的 disposer。
   * @throws {FsError} 当后端尚未注册时。
   */
  bind(cwd: string, backendId: string): () => void {
    if (!this.registrations.some(registration => registration.provider.id === backendId)) {
      throw new FsError(`filesystem backend "${backendId}" is not registered`, 'FS_IO_ERROR')
    }
    this.bindings.set(cwd, backendId)
    return () => {
      if (this.bindings.get(cwd) === backendId) this.bindings.delete(cwd)
    }
  }

  /** 当前已注册的后端 id，按注册顺序返回。 */
  get backends(): readonly string[] {
    return this.registrations.map(registration => registration.provider.id)
  }

  /**
   * 部署级沙箱模式：取第一个声明了模式的后端（后注册优先）。普通后端不围栏、
   * 返回 `undefined`，因此包了沙箱装饰器的后端总会胜出，分派本身不改变这个事实。
   */
  override get sandboxMode(): SandboxMode | undefined {
    for (const registration of [...this.registrations].reverse()) {
      const mode = registration.provider.sandboxMode
      if (mode !== undefined) return mode
    }
    return undefined
  }

  /**
   * 按工作区选择后端。
   * @param cwd - 会话工作区；缺省时使用显式标记的回退后端（若已注册），否则使用最近注册的后端。
   * @returns 负责该工作区的后端。
   * @throws {FsError} 没有注册任何后端时。
   */
  private async backendForWorkspace(cwd: string | undefined): Promise<FsProvider> {
    if (cwd !== undefined) {
      const bound = this.bindings.get(cwd)
      if (bound !== undefined) {
        const provider = this.registrations.find(registration => registration.provider.id === bound)
        if (provider !== undefined) return provider.provider
      }
      // 后注册的后端优先参与匹配，便于在通用后端之后追加专用后端（远端、只读视图）。
      for (const registration of [...this.registrations].reverse()) {
        if (await registration.provider.matches(cwd)) return registration.provider
      }
    }
    const fallback = this.registrations.find(registration => registration.fallback) ?? this.registrations.at(-1)
    if (fallback === undefined) throw new FsError('no filesystem backend is registered', 'FS_IO_ERROR')
    return fallback.provider
  }

  /**
   * 按不透明 target key 选择后端；同步方法只走这一步。
   * @param targetKey - 后端在 resolve 时写入的身份。
   * @returns 产生该目标的后端；若没有后端拥有该 key，则优先返回显式标记的回退后端，再回退到最近注册的后端。
   * @throws {FsError} 没有注册任何后端时。
   */
  private backendForTarget(targetKey: string): FsProvider {
    const owner = [...this.registrations].reverse().find(registration => registration.provider.owns(targetKey))
    if (owner !== undefined) return owner.provider
    const fallback = this.registrations.find(registration => registration.fallback) ?? this.registrations.at(-1)
    if (fallback === undefined) throw new FsError('no filesystem backend is registered', 'FS_IO_ERROR')
    return fallback.provider
  }

  override async resolve(path: string, opts?: { cwd?: string; signal?: AbortSignal }): Promise<FsTarget> {
    const alias = this.expandPathAlias(path)
    if (alias === undefined) return await (await this.backendForWorkspace(opts?.cwd)).resolve(path, opts)
    // 虚拟前缀属于注册它的执行世界：按真实目录挑选后端，展示路径仍用虚拟前缀。
    const backend = await this.backendForWorkspace(alias.directory)
    const resolved = await backend.resolve(alias.target, opts)
    return { targetKey: resolved.targetKey, displayPath: alias.displayPath }
  }

  override processPath(target: FsTarget): string {
    return this.backendForTarget(String(target.targetKey)).processPath(target)
  }

  override fileUrl(target: FsTarget): string {
    return this.backendForTarget(String(target.targetKey)).fileUrl(target)
  }

  override contains(parent: FsTarget, child: FsTarget): boolean {
    return this.backendForTarget(String(parent.targetKey)).contains(parent, child)
  }

  override stat(target: FsTarget, signal?: AbortSignal): Promise<FsInfo | undefined> {
    return this.backendForTarget(String(target.targetKey)).stat(target, signal)
  }

  /** 分派只读探测：后端提供 `statMetadata` 时用它，否则退回普通 stat。 */
  override statMetadata(target: FsTarget, signal?: AbortSignal): Promise<FsInfo | undefined> {
    const backend = this.backendForTarget(String(target.targetKey))
    return backend.statMetadata === undefined ? backend.stat(target, signal) : backend.statMetadata(target, signal)
  }

  override async lstat(path: string, opts?: { cwd?: string }, signal?: AbortSignal): Promise<FsPathInfo | undefined> {
    const alias = this.expandPathAlias(path)
    if (alias === undefined) {
      return await (await this.backendForWorkspace(opts?.cwd)).lstat(path, opts, signal)
    }
    const backend = await this.backendForWorkspace(alias.directory)
    return await backend.lstat(alias.target, opts, signal)
  }

  override readText(target: FsTarget, signal?: AbortSignal): Promise<string> {
    return this.backendForTarget(String(target.targetKey)).readText(target, signal)
  }

  override streamText(target: FsTarget, signal?: AbortSignal): Promise<AsyncIterable<string>> {
    return this.backendForTarget(String(target.targetKey)).streamText(target, signal)
  }

  override readBytes(target: FsTarget, signal: AbortSignal | undefined, maxBytes: number): Promise<Uint8Array> {
    return this.backendForTarget(String(target.targetKey)).readBytes(target, signal, maxBytes)
  }

  override listDir(target: FsTarget, signal?: AbortSignal): Promise<FsDirEntry[]> {
    return this.backendForTarget(String(target.targetKey)).listDir(target, signal)
  }

  override writeText(
    target: FsTarget,
    content: string,
    expected?: FsWriteIntent,
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsWriteOutcome> {
    return this.backendForTarget(String(target.targetKey))
      .writeText(target, content, expected, signal, sandboxPolicy)
  }

  override editText(
    target: FsTarget,
    edit: FsEditRequest,
    expected?: { version: FsVersion },
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsEditOutcome> {
    return this.backendForTarget(String(target.targetKey)).editText(target, edit, expected, signal, sandboxPolicy)
  }

  override remove(
    target: FsTarget,
    options?: FsRemoveOptions,
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsRemoveOutcome> {
    return this.backendForTarget(String(target.targetKey)).remove(target, options, signal, sandboxPolicy)
  }

  /** 移动按源目标归属分派；目标目录由同一后端解析，跨执行世界的移动不是本原语的语义。 */
  override move(
    target: FsTarget,
    request: FsMoveRequest,
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsMoveOutcome> {
    return this.backendForTarget(String(target.targetKey)).move(target, request, signal, sandboxPolicy)
  }
}


/** 去掉前缀尾部的路径分隔符，使 `/a/b/` 与 `/a/b` 注册成同一个前缀。 */
function trimTrailingSeparators(prefix: string): string {
  let end = prefix.length
  while (end > 0) {
    const character = prefix.charAt(end - 1)
    if (character !== '/' && character !== '\\') break
    end -= 1
  }
  return prefix.slice(0, end)
}

export default FileSystem
