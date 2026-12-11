import { chmod, mkdtemp, mkdir, rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ArchiveCleanupError } from '../src/cleanup.ts'
import { withInstallLock } from '../src/install-lock.ts'

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(process.cwd(), 'packages/acp/managed-install/.lock-test-'))
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

describe('安装锁', () => {
  it('同一程序冲突，不同程序可并发', async () => {
    const entered = deferred()
    const release = deferred()
    const first = withInstallLock(root, 'opencode', async () => {
      entered.resolve()
      await release.promise
      return '完成'
    })
    await entered.promise
    await expect(withInstallLock(root, 'opencode', async () => '重复')).rejects.toThrow('安装操作')
    await expect(withInstallLock(root, 'codex-acp', async () => '独立')).resolves.toBe('独立')
    release.resolve()
    await expect(first).resolves.toBe('完成')
    await expect(withInstallLock(root, 'opencode', async () => '重试')).resolves.toBe('重试')
  })

  it('残留锁不会被自动抢占', async () => {
    await mkdir(join(root, 'locks'), { mode: 0o700 })
    await mkdir(join(root, 'locks', 'opencode'), { mode: 0o700 })
    await expect(withInstallLock(root, 'opencode', async () => '不应执行')).rejects.toThrow('需要恢复')
  })

  it('失败后释放自身的锁', async () => {
    await expect(withInstallLock(root, 'opencode', async () => { throw new Error('操作失败') })).rejects.toThrow('操作失败')
    await expect(withInstallLock(root, 'opencode', async () => '可重试')).resolves.toBe('可重试')
  })

  it('嵌套清理失败时保留可重试的清理链', async () => {
    const retry = vi.fn().mockRejectedValueOnce(new Error('清理失败')).mockResolvedValue(undefined)
    const nested = new ArchiveCleanupError(new Error('安装失败'), [new Error('清理失败')], retry)
    let failure: unknown
    try { await withInstallLock(root, 'opencode', async () => { throw nested }) } catch (error) { failure = error }
    expect(failure).toBeInstanceOf(ArchiveCleanupError)
    const cleanupError = failure as ArchiveCleanupError
    expect(cleanupError.cause).toBe(nested)
    await cleanupError.retryCleanup()
    expect(retry).toHaveBeenCalledTimes(2)
    await expect(withInstallLock(root, 'opencode', async () => '可重试')).resolves.toBe('可重试')
  })

  it('拒绝宽松权限、符号链接和非法标识', async () => {
    await expect(withInstallLock(root, '../outside', async () => '不应执行')).rejects.toThrow('标识')
    await chmod(root, 0o755)
    await expect(withInstallLock(root, 'opencode', async () => '不应执行')).rejects.toThrow('私有')
    await chmod(root, 0o700)
    await symlink(root, join(root, 'locks'))
    await expect(withInstallLock(root, 'opencode', async () => '不应执行')).rejects.toThrow('私有')
  })

  it('拒绝通过祖先符号链接或非规范路径指向的安装根', async () => {
    const parent = join(root, 'real')
    await mkdir(parent, { mode: 0o700 })
    await mkdir(join(parent, 'private'), { mode: 0o700 })
    await symlink(parent, join(root, 'alias'))
    await expect(withInstallLock(join(root, 'alias', 'private'), 'opencode', async () => '不应执行'))
      .rejects.toThrow('私有')
    await expect(withInstallLock(`${root}/./real/private`, 'opencode', async () => '不应执行'))
      .rejects.toThrow('规范')
  })
})
