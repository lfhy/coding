/**
 * `SandboxedFileSystem`: the sandbox-enforcing implementation of the
 * `coding-fs` Service Definition. It extends `LocalFileSystem` so all
 * text-storage mechanics — resolve, stat, read/stream, list, the atomic
 * write and the read-match-write edit critical section — are the local
 * implementation's, verbatim; this package adds only the per-call POLICY fence
 * on the two mutations. Reads pass through untouched: every mode permits
 * reading.
 *
 * The fence is a policy check in TRUSTED code over a MODEL-CONTROLLED path,
 * NOT a kernel boundary — the operations are the seam's own (open, rename),
 * and only the target path is untrusted, so canonicalize-then-contain is the
 * complete answer to this surface. Kernel-grade isolation of untrusted CODE
 * stays `ctx.shell`'s job (`coding-bash-sandbox`). This mirrors the
 * `code-runtime` stance: containment, not a security boundary. The residual
 * TOCTOU (an ancestor symlink swapped between the containment re-check and the
 * syscall) is narrowed by re-canonicalizing immediately before delegating and
 * is accepted for this threat model.
 *
 * Per-call policy: `read-only` denies every mutation; `workspace-write` allows
 * a mutation only when the target canonicalizes under the policy's workspace
 * root or a platform temp area (the SAME writable-root set Seatbelt grants,
 * derived from the one `writableRoots` function so bash and fs cannot drift);
 * `danger-full-access` delegates unfenced. A denial throws the structured
 * `FS_SANDBOX_DENIED` — no text inference is needed (unlike bash's kernel
 * stderr), because an in-process fence knows exactly what it refused. The
 * escalation retry lives in the tool layer (`coding-tool-fs`),
 * exactly as bash's does.
 *
 * @module coding-fs-sandbox
 */

import { Context } from '@deepseek-ai/cordis'
import { LocalFileSystem } from 'coding-fs-local'
import type { Config as LocalConfig } from 'coding-fs-local'
import type {
  FsEditOutcome,
  FsEditRequest,
  FsMoveOutcome,
  FsMoveRequest,
  FsRemoveOptions,
  FsRemoveOutcome,
  FsTarget,
  FsVersion,
  FsWriteIntent,
  FsWriteOutcome,
} from 'coding-fs'
import type { SandboxExecutionPolicy, SandboxMode } from 'coding-sandbox'
import type {} from 'coding-sandbox-policy'
import { fencedTarget } from './backend.ts'

export { SandboxedBackend, fencedTarget } from './backend.ts'

/**
 * Plugin config: the local backend's knobs verbatim (`cwd` resolution default
 * and `diffBasisMaxBytes` overwrite-presentation bound). The sandbox default
 * (mode + `workspace-write` fallback root) is NOT here — `ctx.sandboxPolicy`
 * resolves each calling session for every enforcing capability.
 */
export type Config = LocalConfig

/**
 * Sandbox-enforcing filesystem backend. Registers as `ctx.fs` (loading it
 * INSTEAD OF `dsh-fs-local`, together with a `ctx.sandboxPolicy`, is the whole
 * swap — the model-facing tools are untouched). Its configured default mode is
 * the capability fact exposed by {@link sandboxMode}; `dsh-tool-fs` resolves
 * each session's mode and cwd into a policy for every mutation, while an
 * approved escalation may stamp a strictly wider mode for one call.
 */
export class SandboxedFileSystem extends LocalFileSystem {
  static inject = ['sandboxPolicy']

  private readonly defaultMode: SandboxMode
  constructor(ctx: Context, config: Config) {
    super(ctx, config)
    this.defaultMode = ctx.sandboxPolicy.defaultMode
  }

  /** The deployment default mode — the capability fact the tool layer reads to advertise escalation. */
  override get sandboxMode(): SandboxMode {
    return this.defaultMode
  }

  /**
   * Fence the write by the per-call policy, then delegate to the inherited
   * atomic write. See {@link checkedTarget}.
   * @param target - the resolved target to write.
   * @param content - the full new file content.
   * @param expected - the write intent guarding the write; omit for unconditional.
   * @param signal - aborts before atomic publication takes effect.
   * @param sandboxPolicy - the per-call mode and workspace root; omit to use
   *   the deployment fallback.
   * @returns the write outcome from the inherited backend.
   */
  override async writeText(
    target: FsTarget,
    content: string,
    expected?: FsWriteIntent,
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsWriteOutcome> {
    return super.writeText(await this.checkedTarget(target, sandboxPolicy), content, expected, signal)
  }

  /**
   * Fence the edit by the per-call policy, then delegate to the inherited
   * atomic edit. See {@link checkedTarget}.
   * @param target - the resolved target to edit.
   * @param edit - the literal search/replace request.
   * @param expected - the version guard; omit for an unconditional edit.
   * @param signal - aborts before atomic publication takes effect.
   * @param sandboxPolicy - the per-call mode and workspace root; omit to use
   *   the deployment fallback.
   * @returns the edit outcome from the inherited backend.
   */
  override async editText(
    target: FsTarget,
    edit: FsEditRequest,
    expected?: { version: FsVersion },
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsEditOutcome> {
    return super.editText(await this.checkedTarget(target, sandboxPolicy), edit, expected, signal)
  }

  /**
   * 按调用策略围栏删除，再委托本地后端的删除原语。递归删除同样先围栏目标本身：
   * 围栏之后删除的整棵子树都在允许范围内。
   * @param target - 已解析的待删除目标。
   * @param options - `recursive` 控制目录子树。
   * @param signal - 在进入删除前中止。
   * @param sandboxPolicy - 本次调用的模式与工作区根；省略时用部署默认值。
   * @returns 被删除条目的类型。
   */
  override async remove(
    target: FsTarget,
    options?: FsRemoveOptions,
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsRemoveOutcome> {
    return super.remove(await this.checkedTarget(target, sandboxPolicy), options, signal)
  }

  /**
   * 按调用策略围栏移动的两端：源条目与目标目录都必须可写，否则跨目录移动会把内容
   * 搬出允许范围。
   * @param target - 已解析的待移动条目。
   * @param request - 目标目录与可选新名称。
   * @param signal - 在进入移动前中止。
   * @param sandboxPolicy - 本次调用的模式与工作区根；省略时用部署默认值。
   * @returns 移动前后的目标身份与被移动条目类型。
   */
  override async move(
    target: FsTarget,
    request: FsMoveRequest,
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsMoveOutcome> {
    return super.move(
      await this.checkedTarget(target, sandboxPolicy),
      { ...request, directory: await this.checkedTarget(request.directory, sandboxPolicy) },
      signal,
    )
  }

  /**
   * 按调用策略围栏目标；实现与多后端装饰器共用 {@link fencedTarget}。
   * @param target - 待变更的目标。
   * @param sandboxPolicy - 本次调用的策略；省略时用部署默认值。
   * @returns 允许变更时应使用的目标。
   */
  private async checkedTarget(target: FsTarget, sandboxPolicy?: SandboxExecutionPolicy): Promise<FsTarget> {
    return await fencedTarget({
      ctx: this.ctx, resolve: path => this.resolve(path), target, policy: sandboxPolicy,
    })
  }
}

export default SandboxedFileSystem
