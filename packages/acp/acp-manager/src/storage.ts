/** 管理目录的权限与真实路径检查。 */
import { lstat, mkdir, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, normalize } from 'node:path'

/** 排除相对路径、根目录和未规范化路径。
 * @param path 待检查的本地路径。
 * @returns 是否为规范的绝对路径。
 */
export function pathIsSafe(path: string): boolean {
  return isAbsolute(path) && normalize(path) === path && path !== dirname(path)
}

/**
 * 校验目录的所有者、真实路径与访问权限。
 * @param path 已规范化的绝对路径。
 * @param parentWriteCheck 为真时只要求父目录不可由其他用户写入。
 * @returns 目录通过校验后兑现。
 */
export async function privateDirectory(path: string, parentWriteCheck = false): Promise<void> {
  const stat = await lstat(path)
  if (!stat.isDirectory() || stat.isSymbolicLink() || await realpath(path) !== path) {
    throw new Error('directory invalid')
  }
  if (parentWriteCheck ? (stat.mode & 0o022) !== 0 : (stat.mode & 0o077) !== 0) {
    throw new Error('directory permissions invalid')
  }
  if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) throw new Error('directory owner invalid')
}

/**
 * 仅在用户显式操作时创建最后一级目录，不递归创建未知祖先。
 * @param root 待准备的应用私有目录。
 * @returns 私有目录就绪后兑现。
 */
export async function ensureInstallRoot(root: string): Promise<void> {
  try {
    await privateDirectory(root)
    return
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const parent = dirname(root)
  await privateDirectory(parent, true)
  try { await mkdir(root, { mode: 0o700 }) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  await privateDirectory(root)
}

/**
 * 只读检查目录以区分首次使用与目录损坏。
 * @param root 应用私有目录。
 * @returns 目录的可用状态。
 */
export async function rootExists(root: string): Promise<'ready' | 'missing' | 'invalid'> {
  try { await privateDirectory(root); return 'ready' } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing'
    return 'invalid'
  }
}
