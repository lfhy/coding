import { randomBytes } from 'node:crypto'
import { renameSync } from 'node:fs'
import { mkdir, rename, rm } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { ArchiveCleanupError, collectCleanup, retryableCleanup } from './cleanup.ts'
import { downloadVerifiedArchive } from './download.ts'
import type { VerifiedArchive } from './download.ts'
import { extractVerifiedArchive } from './extract.ts'
import type { ExtractedArchive } from './extract.ts'
import { assertPrivateDirectory, ensurePrivateDirectory, withInstallLock } from './install-lock.ts'
import {
  CODEX_EXECUTABLE,
  executableDigest,
  inspectCodexRelease,
  inspectRelease,
  OPENCODE_EXECUTABLE,
  readPointer,
  writeRecord,
} from './managed-files.ts'
import { probeManagedExecutable } from './managed-probe.ts'
import { isSupportedPlatform } from './platform.ts'
import { ProbeStillRunningError } from './probe-error.ts'
import { RELEASES, createReleaseResolver } from './releases.ts'
import type { CodexRelease, ReleaseResolver } from './releases.ts'

/** 当前可由 Host 选择的受管程序。 */
export type ManagedProgram = 'opencode' | 'codex' | 'codex-acp'

/** 受管安装向设置页报告的阶段与可选字节进度。 */
export type ManagedInstallProgress = {
  readonly phase: 'preparing' | 'downloading' | 'extracting' | 'checking' | 'finalizing'
  readonly percent: number
  readonly downloadedBytes?: number
  readonly totalBytes?: number
}

export type ManagedInstallProgressListener = (progress: ManagedInstallProgress) => void

/** 状态只在磁盘记录、文件摘要和隔离版本探测均通过时报告 ready。 */
export type ManagedInstallStatus =
  | { program: 'opencode'; state: 'ready'; version: string; executable: string }
  | { program: 'codex'; state: 'ready'; version: string; executable: string }
  | { program: ManagedProgram; state: 'not-installed' | 'invalid' | 'unsupported' }
  | { program: 'codex-acp'; state: 'blocked'; reason: 'unverified-runtime-closure' }

/** Host 提供已存在的私有根、受管 Node 绝对路径和可选网络出站。 */
export interface ManagedInstallerOptions {
  root: string
  nodePath: string
  fetch?: typeof globalThis.fetch
  /** Host 生命周期内共享的动态 Codex 发行解析器；省略时按 fetch 创建。 */
  releaseResolver?: ReleaseResolver
}

/** 当前可下载发行包的程序标识。 */
export type ManagedInstallableProgram = 'opencode' | 'codex'

/** Host 对受管安装生命周期的访问接口。 */
export interface ManagedInstaller {
  availableVersions(program: ManagedInstallableProgram, signal?: AbortSignal): Promise<readonly string[]>
  install(program: ManagedProgram, signal?: AbortSignal, onProgress?: ManagedInstallProgressListener): Promise<ManagedInstallStatus>
  status(program: ManagedProgram, signal?: AbortSignal): Promise<ManagedInstallStatus>
}

function assertProgram(program: unknown): asserts program is ManagedProgram {
  if (program !== 'opencode' && program !== 'codex' && program !== 'codex-acp') throw new Error('受管程序标识无效')
}

function assertInstallableProgram(program: unknown): asserts program is ManagedInstallableProgram {
  if (program !== 'opencode' && program !== 'codex') throw new Error('受管程序标识无效')
}

async function appDirectories(root: string, program: 'opencode' | 'codex-cli'): Promise<string> {
  const apps = join(root, 'apps')
  const app = join(apps, program)
  await ensurePrivateDirectory(apps)
  await ensurePrivateDirectory(app)
  await ensurePrivateDirectory(join(app, 'releases'))
  return app
}

async function currentStatus(root: string, nodePath: string, program: ManagedProgram, signal?: AbortSignal): Promise<ManagedInstallStatus> {
  assertProgram(program)
  await assertPrivateDirectory(root)
  signal?.throwIfAborted()
  if (!isSupportedPlatform()) return { program, state: 'unsupported' }
  if (program === 'codex-acp') return { program, state: 'blocked', reason: 'unverified-runtime-closure' }
  const apps = join(root, 'apps')
  const app = join(apps, program === 'codex' ? 'codex-cli' : 'opencode')
  try {
    await assertPrivateDirectory(apps)
    await assertPrivateDirectory(app)
  } catch (error) {
    signal?.throwIfAborted()
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { program, state: 'not-installed' }
    return { program, state: 'invalid' }
  }
  let pointer: string | undefined
  try { pointer = await readPointer(app) } catch (error) {
    if (error instanceof ArchiveCleanupError) throw error
    signal?.throwIfAborted()
    return { program, state: 'invalid' }
  }
  if (!pointer) return { program, state: 'not-installed' }
  try {
    if (program === 'codex') {
      const inspected = await inspectCodexRelease(app, pointer, signal)
      await probeManagedExecutable(inspected.executable, `codex-cli ${inspected.version}`, app, nodePath, signal)
      await inspectCodexRelease(app, pointer, signal)
      return { program: 'codex', state: 'ready', version: inspected.version, executable: inspected.executable }
    }
    const executable = await inspectRelease(app, pointer, signal)
    await probeManagedExecutable(executable, RELEASES.opencode.version, app, nodePath, signal)
    await inspectRelease(app, pointer, signal)
    return { program, state: 'ready', version: RELEASES.opencode.version, executable }
  } catch (error) {
    if (error instanceof ArchiveCleanupError || error instanceof ProbeStillRunningError) throw error
    signal?.throwIfAborted()
    return { program, state: 'invalid' }
  }
}

async function installOpenCode(
  root: string,
  nodePath: string,
  network: typeof globalThis.fetch | undefined,
  signal?: AbortSignal,
  onProgress?: ManagedInstallProgressListener,
): Promise<ManagedInstallStatus> {
  return withInstallLock(root, 'opencode', async () => {
    signal?.throwIfAborted()
    onProgress?.({ phase: 'preparing', percent: 5 })
    const app = await appDirectories(root, 'opencode')
    const release = randomBytes(16).toString('hex')
    const directory = join(app, 'releases', release)
    const pointer = join(directory, 'current.json')
    let created = false
    let committed = false
    let archive: VerifiedArchive | undefined
    let extracted: ExtractedArchive | undefined
    let nestedCleanup: (() => Promise<void>) | undefined
    const cleanup = retryableCleanup([
      async () => { await nestedCleanup?.() },
      async () => { await archive?.dispose() },
      async () => { await extracted?.dispose() },
      async () => { if (created && !committed) await rm(directory, { recursive: true, force: true }) },
    ])
    try {
      await mkdir(directory, { mode: 0o700 })
      created = true
      onProgress?.({ phase: 'downloading', percent: 10 })
      archive = await downloadVerifiedArchive(RELEASES.opencode, {
        directory,
        maxBytes: 512 * 1024 * 1024,
        ...(network ? { fetch: network } : {}),
        ...(signal ? { signal } : {}),
        onProgress: (progress) => {
          const percent = progress.totalBytes === undefined || progress.totalBytes === 0
            ? 10 : 10 + Math.round(progress.downloadedBytes / progress.totalBytes * 45)
          onProgress?.({ phase: 'downloading', percent, ...progress })
        },
      })
      onProgress?.({ phase: 'extracting', percent: 55 })
      extracted = await extractVerifiedArchive(archive, {
        directory,
        maxUnpackedBytes: 1024 * 1024 * 1024,
        maxEntries: 20_000,
        ...(signal ? { signal } : {}),
        onProgress: (progress) => {
          onProgress?.({
            phase: 'extracting',
            percent: Math.min(80, 55 + Math.floor(progress.unpackedBytes / (1024 * 1024 * 1024) * 25)),
          })
        },
      })
      const payload = join(directory, 'payload')
      await rename(extracted.directory, payload)
      await extracted.dispose()
      extracted = undefined
      await archive.dispose()
      archive = undefined
      const executable = join(payload, OPENCODE_EXECUTABLE)
      onProgress?.({ phase: 'checking', percent: 85 })
      const executableHash = await executableDigest(executable, signal)
      await probeManagedExecutable(executable, RELEASES.opencode.version, directory, nodePath, signal)
      if (await executableDigest(executable, signal) !== executableHash) throw new Error('受管程序探测时发生更改')
      await writeRecord(join(directory, 'receipt.json'), {
        format: 1,
        name: 'opencode',
        version: RELEASES.opencode.version,
        integrity: RELEASES.opencode.integrity,
        executableHash,
      })
      await writeRecord(pointer, { format: 1, release })
      signal?.throwIfAborted()
      onProgress?.({ phase: 'finalizing', percent: 95 })
      // 检查与同步重命名之间不让出事件循环，提交一经开始即不可取消。
      renameSync(pointer, join(app, 'current.json'))
      committed = true
      return { program: 'opencode', state: 'ready', version: RELEASES.opencode.version, executable }
    } catch (error) {
      if (error instanceof ProbeStillRunningError) throw error
      const errors: unknown[] = []
      if (error instanceof ArchiveCleanupError) nestedCleanup = error.retryCleanup
      await collectCleanup(cleanup, errors)
      if (errors.length) throw new ArchiveCleanupError(error, errors, cleanup)
      throw error
    }
  })
}

/** 安装运行时解析的 Codex CLI；该事务不改变 codex-acp 的安全阻止状态。 */
async function installCodexCli(
  root: string,
  nodePath: string,
  network: typeof globalThis.fetch | undefined,
  codexRelease: CodexRelease,
  signal?: AbortSignal,
  onProgress?: ManagedInstallProgressListener,
): Promise<ManagedInstallStatus> {
  return withInstallLock(root, 'codex-cli', async () => {
    signal?.throwIfAborted()
    onProgress?.({ phase: 'preparing', percent: 5 })
    const app = await appDirectories(root, 'codex-cli')
    const release = randomBytes(16).toString('hex')
    const directory = join(app, 'releases', release)
    const pointer = join(directory, 'current.json')
    let created = false
    let committed = false
    let archive: VerifiedArchive | undefined
    let extracted: ExtractedArchive | undefined
    let nestedCleanup: (() => Promise<void>) | undefined
    const cleanup = retryableCleanup([
      async () => { await nestedCleanup?.() },
      async () => { await archive?.dispose() },
      async () => { await extracted?.dispose() },
      async () => { if (created && !committed) await rm(directory, { recursive: true, force: true }) },
    ])
    try {
      await mkdir(directory, { mode: 0o700 })
      created = true
      onProgress?.({ phase: 'downloading', percent: 10 })
      archive = await downloadVerifiedArchive(codexRelease.platform, {
        directory,
        maxBytes: 512 * 1024 * 1024,
        ...(network ? { fetch: network } : {}),
        ...(signal ? { signal } : {}),
        onProgress: (progress) => {
          const percent = progress.totalBytes === undefined || progress.totalBytes === 0
            ? 10 : 10 + Math.round(progress.downloadedBytes / progress.totalBytes * 45)
          onProgress?.({ phase: 'downloading', percent, ...progress })
        },
      })
      onProgress?.({ phase: 'extracting', percent: 55 })
      extracted = await extractVerifiedArchive(archive, {
        directory,
        maxUnpackedBytes: 1024 * 1024 * 1024,
        maxEntries: 20_000,
        ...(signal ? { signal } : {}),
        onProgress: (progress) => {
          onProgress?.({
            phase: 'extracting',
            percent: Math.min(80, 55 + Math.floor(progress.unpackedBytes / (1024 * 1024 * 1024) * 25)),
          })
        },
      })
      const payload = join(directory, 'payload')
      await rename(extracted.directory, payload)
      await extracted.dispose()
      extracted = undefined
      await archive.dispose()
      archive = undefined
      const executable = join(payload, CODEX_EXECUTABLE)
      onProgress?.({ phase: 'checking', percent: 85 })
      const executableHash = await executableDigest(executable, signal)
      await probeManagedExecutable(executable, `codex-cli ${codexRelease.cli.version}`, directory, nodePath, signal)
      if (await executableDigest(executable, signal) !== executableHash) throw new Error('受管程序探测时发生更改')
      await writeRecord(join(directory, 'receipt.json'), {
        format: 1,
        name: 'codex',
        version: codexRelease.cli.version,
        integrity: codexRelease.platform.integrity,
        executableHash,
      })
      await writeRecord(pointer, { format: 1, release })
      signal?.throwIfAborted()
      onProgress?.({ phase: 'finalizing', percent: 95 })
      renameSync(pointer, join(app, 'current.json'))
      committed = true
      return { program: 'codex', state: 'ready', version: codexRelease.cli.version, executable }
    } catch (error) {
      if (error instanceof ProbeStillRunningError) throw error
      const errors: unknown[] = []
      if (error instanceof ArchiveCleanupError) nestedCleanup = error.retryCleanup
      await collectCleanup(cleanup, errors)
      if (errors.length) throw new ArchiveCleanupError(error, errors, cleanup)
      throw error
    }
  })
}

/**
 * 创建 Host 持有的受管安装器；不搜索 PATH，也不运行安装脚本。
 * @param options - 已存在的私有根、受管 Node 路径及可选的网络出站。
 * @returns 动态发行解析、安装与状态接口。
 */
export function createManagedInstaller(options: ManagedInstallerOptions): ManagedInstaller {
  const { root, nodePath, fetch: network } = options
  if (!isAbsolute(root) || !isAbsolute(nodePath)) throw new Error('受管根与 Node 路径必须是绝对路径')
  const releaseResolver = options.releaseResolver ?? createReleaseResolver(network ?? globalThis.fetch)
  return {
    async availableVersions(program, signal) {
      assertInstallableProgram(program)
      if (program === 'opencode') return [RELEASES.opencode.version]
      return [(await releaseResolver.latest(signal)).cli.version]
    },
    async install(program, signal, onProgress) {
      assertProgram(program)
      await assertPrivateDirectory(root)
      signal?.throwIfAborted()
      if (!isSupportedPlatform()) throw new Error('当前平台不支持受管程序安装')
      if (program === 'codex-acp') throw new Error('Codex ACP 运行依赖闭包尚未验证，无法安全安装')
      if (program === 'codex') {
        const codexRelease = await releaseResolver.latest(signal)
        return installCodexCli(root, nodePath, network, codexRelease, signal, onProgress)
      }
      return installOpenCode(root, nodePath, network, signal, onProgress)
    },
    status: (program, signal) => currentStatus(root, nodePath, program, signal),
  }
}
