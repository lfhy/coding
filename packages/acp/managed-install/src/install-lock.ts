import { lstat, mkdir, realpath, rmdir } from 'node:fs/promises'
import { isAbsolute, join, normalize } from 'node:path'
import { ArchiveCleanupError, collectCleanup, retryableCleanup } from './cleanup.ts'
import { ProbeStillRunningError } from './probe-error.ts'

/** 受管安装根与锁目录必须是调用方独占的真实目录。 */
export async function assertPrivateDirectory(path: string): Promise<void> {
  if (!isAbsolute(path) || normalize(path) !== path) throw new Error('受管目录必须是规范的绝对路径')
  const stat = await lstat(path)
  if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0 || await realpath(path) !== path) {
    throw new Error('受管目录必须是私有的真实目录')
  }
  if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) throw new Error('受管目录所有者不匹配')
}

/** 创建或复核受管子目录；拒绝符号链接和宽松权限。 */
export async function ensurePrivateDirectory(path: string): Promise<void> {
  try { await mkdir(path, { mode: 0o700 }) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  await assertPrivateDirectory(path)
}

/**
 * 使用独占目录防止不同 Host 进程同时修改同一受管程序。
 * 进程崩溃后的锁不会自动移除，避免错误地抢占仍在运行的操作。
 * @param root - 已存在的私有绝对根目录。
 * @param id - 固定程序标识，不接受外部路径。
 * @param operation - 锁持有期间执行的安装事务。
 * @returns 操作结果；释放锁失败时保留原始结果或错误的清理诊断。
 */
export async function withInstallLock<T>(root: string, id: string, operation: () => Promise<T>): Promise<T> {
  if (id !== 'opencode' && id !== 'codex-acp' && id !== 'codex-cli') throw new Error('受管程序标识无效')
  await assertPrivateDirectory(root)
  const locks = join(root, 'locks')
  await ensurePrivateDirectory(locks)
  const lock = join(locks, id)
  try { await mkdir(lock, { mode: 0o700 }) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('该程序的安装操作已在进行或需要恢复')
    throw error
  }
  let nestedCleanup: (() => Promise<void>) | undefined
  const cleanup = retryableCleanup([
    async () => { await nestedCleanup?.() },
    async () => { await rmdir(lock) },
  ])
  let result: T
  try {
    result = await operation()
  } catch (error) {
    if (error instanceof ProbeStillRunningError) throw error
    const errors: unknown[] = []
    if (error instanceof ArchiveCleanupError) nestedCleanup = error.retryCleanup
    await collectCleanup(cleanup, errors)
    if (errors.length) throw new ArchiveCleanupError(error, errors, cleanup)
    throw error
  }
  const errors: unknown[] = []
  await collectCleanup(cleanup, errors)
  if (errors.length) throw new ArchiveCleanupError(new Error('操作已完成，但安装锁未释放'), errors, cleanup)
  return result
}
