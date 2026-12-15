import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { ArchiveCleanupError, collectCleanup, retryableCleanup } from './cleanup.ts'
import { assertPrivateDirectory } from './install-lock.ts'
import { RELEASES, isReleaseVersion } from './releases.ts'
import type { CodexRelease } from './releases.ts'

/** 已校验发行包中的 OpenCode 可执行文件相对路径。 */
export const OPENCODE_EXECUTABLE = 'bin/opencode'
/** 已校验发行包中的 Codex CLI 可执行文件相对路径。 */
export const CODEX_EXECUTABLE = 'vendor/aarch64-apple-darwin/bin/codex'
const MAX_RECORD_BYTES = 4096

interface Pointer {
  format: 1
  release: string
}

interface Receipt {
  format: 1
  name: 'opencode' | 'codex'
  version: string
  integrity: string
  executableHash: string
}

function validReleaseId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{32}$/.test(value)
}

async function withFile<T>(file: FileHandle, operation: () => Promise<T>): Promise<T> {
  const cleanup = retryableCleanup([async () => { await file.close() }])
  let value: T
  try { value = await operation() } catch (error) {
    const errors: unknown[] = []
    await collectCleanup(cleanup, errors)
    if (errors.length) throw new ArchiveCleanupError(error, errors, cleanup)
    throw error
  }
  const errors: unknown[] = []
  await collectCleanup(cleanup, errors)
  if (errors.length) throw new ArchiveCleanupError(new Error('文件操作完成，但句柄未关闭'), errors, cleanup)
  return value
}

async function readRecord(path: string): Promise<unknown> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  return withFile(file, async () => {
    const stat = await file.stat()
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_RECORD_BYTES || (stat.mode & 0o077) !== 0) {
      throw new Error('受管安装记录无效')
    }
    const buffer = Buffer.alloc(MAX_RECORD_BYTES + 1)
    let used = 0
    while (used < buffer.length) {
      const { bytesRead } = await file.read(buffer, used, buffer.length - used, used)
      if (!bytesRead) break
      used += bytesRead
    }
    if (used > MAX_RECORD_BYTES) throw new Error('受管安装记录无效')
    return JSON.parse(buffer.subarray(0, used).toString('utf8')) as unknown
  })
}

/**
 * 只从私有普通文件读取活动版本标识，不接受记录中的任意路径。
 * @param app - 程序私有目录。
 * @returns 已发布版本标识；不存在活动记录时返回 undefined。
 */
export async function readPointer(app: string): Promise<string | undefined> {
  let raw: unknown
  try { raw = await readRecord(join(app, 'current.json')) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  if (!raw || typeof raw !== 'object') throw new Error('受管安装记录无效')
  const pointer = raw as Partial<Pointer>
  if (pointer.format !== 1 || !validReleaseId(pointer.release)) throw new Error('受管安装记录无效')
  return pointer.release
}

/**
 * 打开常规可执行文件并计算摘要，不跟随末级符号链接。
 * @param executable - 可信私有目录下的可执行文件路径。
 * @param signal - 可选取消信号。
 * @returns SHA-512 完整性字符串。
 */
export async function executableDigest(executable: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted()
  const file = await open(executable, constants.O_RDONLY | constants.O_NOFOLLOW)
  return withFile(file, async () => {
    const stat = await file.stat()
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024 * 1024
      || (stat.mode & 0o111) === 0 || (stat.mode & 0o077) !== 0) {
      throw new Error('受管程序文件无效')
    }
    const hash = createHash('sha512')
    const buffer = Buffer.allocUnsafe(64 * 1024)
    let position = 0
    while (true) {
      signal?.throwIfAborted()
      const { bytesRead } = await file.read(buffer, 0, buffer.length, position)
      if (!bytesRead) break
      hash.update(buffer.subarray(0, bytesRead))
      position += bytesRead
      if (position > 1024 * 1024 * 1024) throw new Error('受管程序文件过大')
    }
    signal?.throwIfAborted()
    return `sha512-${hash.digest('base64')}`
  })
}

/**
 * 复核活动记录、目录、固定发行摘要和可执行文件的落盘摘要。
 * @param app - 程序私有目录。
 * @param release - 已校验的随机版本标识。
 * @param signal - 可选取消信号。
 * @returns 通过文件复核的受管可执行文件绝对路径。
 */
export async function inspectRelease(app: string, release: string, signal?: AbortSignal): Promise<string> {
  if (!validReleaseId(release)) throw new Error('受管安装记录无效')
  const releases = join(app, 'releases')
  const directory = join(releases, release)
  const payload = join(directory, 'payload')
  const bin = join(payload, 'bin')
  for (const path of [releases, directory, payload, bin]) await assertPrivateDirectory(path)
  const raw = await readRecord(join(directory, 'receipt.json'))
  if (!raw || typeof raw !== 'object') throw new Error('受管安装记录无效')
  const receipt = raw as Partial<Receipt>
  if (receipt.format !== 1 || receipt.name !== 'opencode' || receipt.version !== RELEASES.opencode.version
    || receipt.integrity !== RELEASES.opencode.integrity || typeof receipt.executableHash !== 'string'
    || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(receipt.executableHash)) {
    throw new Error('受管安装记录无效')
  }
  const executable = join(payload, OPENCODE_EXECUTABLE)
  if (await executableDigest(executable, signal) !== receipt.executableHash) throw new Error('受管程序文件已更改')
  return executable
}

/**
 * 复核受管 Codex CLI 的活动版本；该路径不代表 codex-acp 适配器已验证。
 * @param app - Codex CLI 私有目录。
 * @param release - 已发布的随机版本标识。
 * @param codexRelease - 可选的当前发行信息；传入时额外绑定 receipt 的版本和平台摘要。
 * @param signal - 可选取消信号。
 * @returns 通过摘要和文件边界检查的 Codex 可执行文件绝对路径。
 */
export async function inspectCodexRelease(
  app: string,
  release: string,
  signal?: AbortSignal,
  codexRelease?: CodexRelease,
): Promise<{ executable: string; version: string }> {
  if (!validReleaseId(release)) throw new Error('受管安装记录无效')
  const releases = join(app, 'releases')
  const directory = join(releases, release)
  const payload = join(directory, 'payload')
  const vendor = join(payload, 'vendor')
  const platform = join(vendor, 'aarch64-apple-darwin')
  const bin = join(platform, 'bin')
  for (const path of [releases, directory, payload, vendor, platform, bin]) await assertPrivateDirectory(path)
  const raw = await readRecord(join(directory, 'receipt.json'))
  if (!raw || typeof raw !== 'object') throw new Error('受管安装记录无效')
  const receipt = raw as Partial<Receipt>
  if (receipt.format !== 1 || receipt.name !== 'codex' || !isReleaseVersion(receipt.version)
    || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(receipt.integrity ?? '')
    || (codexRelease !== undefined && (receipt.version !== codexRelease.cli.version
      || receipt.integrity !== codexRelease.platform.integrity))
    || typeof receipt.executableHash !== 'string'
    || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(receipt.executableHash)) {
    throw new Error('受管安装记录无效')
  }
  const executable = join(payload, CODEX_EXECUTABLE)
  if (await executableDigest(executable, signal) !== receipt.executableHash) throw new Error('受管程序文件已更改')
  return { executable, version: receipt.version }
}

/**
 * 以独占创建和文件同步写入小型安装记录。
 * @param path - 私有目录中的新文件路径。
 * @param value - 将要写入的记录。
 * @returns 写入并关闭后兑现。
 */
export async function writeRecord(path: string, value: Pointer | Receipt): Promise<void> {
  const file = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
  await withFile(file, async () => {
    await file.writeFile(JSON.stringify(value), 'utf8')
    await file.sync()
  })
}
