import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { ArchiveCleanupError, collectCleanup, retryableCleanup } from './cleanup.ts'
import { ProbeStillRunningError } from './probe-error.ts'

const PROBE_TIMEOUT_MS = 10_000
const KILL_GRACE_MS = 200
const STOP_TIMEOUT_MS = 3_000
const MAX_OUTPUT_BYTES = 16 * 1024
const PROBE_WRAPPER = [
  "const { spawn } = require('node:child_process')",
  "process.on('SIGTERM', () => {})",
  "process.on('disconnect', () => { try { process.kill(-process.pid, 'SIGKILL') } catch {} })",
  'const { CODING_PROBE_TARGET, ...env } = process.env',
  "const target = spawn(CODING_PROBE_TARGET, ['--version'], { env, stdio: ['ignore', 'inherit', 'inherit'] })",
  "target.once('error', () => { if (process.connected) process.send({ kind: 'error' }) })",
  "target.once('close', (code) => { if (process.connected) process.send({ kind: 'exit', code }) })",
  'setInterval(() => {}, 1000)',
].join('\n')

/**
 * 只执行已经校验的受管绝对路径，以隔离环境探测版本；不继承凭据或系统 PATH。
 * @param executable - 已校验的绝对可执行文件路径。
 * @param version - 必须完全匹配的版本号。
 * @param directory - 用于临时探测 HOME 的私有目录。
 * @param nodePath - 调用方提供的受管 Node 绝对路径。
 * @param signal - 可选取消信号。
 * @returns 进程成功退出且版本匹配时兑现；不会返回子进程输出。
 */
export async function probeManagedExecutable(
  executable: string,
  version: string,
  directory: string,
  nodePath: string,
  signal?: AbortSignal,
): Promise<void> {
  if (!isAbsolute(executable) || !isAbsolute(nodePath)) throw new Error('探测程序路径必须是绝对路径')
  signal?.throwIfAborted()
  const home = await mkdtemp(join(directory, '.probe-'))
  const cleanup = retryableCleanup([async () => { await rm(home, { recursive: true, force: true }) }])
  try {
    signal?.throwIfAborted()
    await runProbe(executable, version, home, nodePath, signal)
  } catch (error) {
    if (error instanceof ProbeStillRunningError) throw error
    const errors: unknown[] = []
    await collectCleanup(cleanup, errors)
    if (errors.length) throw new ArchiveCleanupError(error, errors, cleanup)
    throw error
  }
  const errors: unknown[] = []
  await collectCleanup(cleanup, errors)
  if (errors.length) throw new ArchiveCleanupError(new Error('探测完成，但临时目录未清理'), errors, cleanup)
}

function runProbe(executable: string, version: string, home: string, nodePath: string, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(nodePath, ['-e', PROBE_WRAPPER], {
      cwd: home,
      env: { HOME: home, PATH: '', LANG: 'C', TERM: 'dumb', CODING_PROBE_TARGET: executable },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      detached: true,
    })
    let output = ''
    let bytes = 0
    let reason: unknown
    let finished = false
    let anchorExited = false
    let closed = false
    let stopping = false
    let killSent = false
    let targetFinished = false
    let targetCode: number | null = null
    let killTimer: ReturnType<typeof setTimeout> | undefined
    let pollTimer: ReturnType<typeof setTimeout> | undefined
    let finalTimer: ReturnType<typeof setTimeout> | undefined
    const timeout = setTimeout(() => { stop(new Error('程序版本探测超时')) }, PROBE_TIMEOUT_MS)

    const groupExists = (): boolean => {
      if (child.pid === undefined) return false
      try { process.kill(-child.pid, 0); return true } catch (error) {
        return (error as NodeJS.ErrnoException).code !== 'ESRCH'
      }
    }
    const terminate = (kind: NodeJS.Signals): boolean => {
      if (child.pid === undefined) return false
      try { process.kill(-child.pid, kind); return true } catch { return false }
    }
    const startStopping = (): void => {
      if (finished || stopping) return
      stopping = true
      if (!anchorExited) terminate('SIGTERM')
      // 在受管 Node 组长仍存活时发送 SIGKILL，避免进程组编号被复用。
      killTimer = setTimeout(() => {
        if (finished) return
        if (!anchorExited) killSent = terminate('SIGKILL')
        checkStopped()
      }, KILL_GRACE_MS)
      finalTimer = setTimeout(() => {
        if (finished) return
        if (!closed || groupExists()) finish(new ProbeStillRunningError(child.pid, reason))
        else finishResult()
      }, STOP_TIMEOUT_MS)
    }
    const checkStopped = (): void => {
      if (finished || !closed) return
      if (!groupExists()) { finishResult(); return }
      if (!killSent) { finish(new ProbeStillRunningError(child.pid, reason)); return }
      if (!pollTimer) {
        pollTimer = setTimeout(() => { pollTimer = undefined; checkStopped() }, 50)
      }
    }
    const stop = (error: unknown): void => {
      if (finished) return
      if (reason === undefined) reason = error
      startStopping()
    }
    const abort = (): void => { stop(signal?.reason ?? new Error('程序版本探测已取消')) }
    const finishResult = (): void => {
      if (reason !== undefined) { finish(reason); return }
      if (!targetFinished || targetCode !== 0 || output.trim() !== version) {
        finish(new Error('受管程序版本探测失败'))
        return
      }
      finish()
    }
    const finish = (error?: unknown): void => {
      if (finished) return
      finished = true
      clearTimeout(timeout)
      clearTimeout(killTimer)
      clearTimeout(pollTimer)
      clearTimeout(finalTimer)
      signal?.removeEventListener('abort', abort)
      if (error !== undefined) reject(error instanceof Error ? error : new Error('程序版本探测失败', { cause: error }))
      else resolve()
    }
    const onData = (chunk: Buffer, stdout: boolean): void => {
      if (finished) return
      bytes += chunk.length
      if (bytes > MAX_OUTPUT_BYTES) { stop(new Error('程序版本探测输出过大')); return }
      if (stdout) output += chunk.toString('utf8')
    }
    child.stdout?.on('data', (chunk: Buffer) => { onData(chunk, true) })
    child.stderr?.on('data', (chunk: Buffer) => { onData(chunk, false) })
    child.on('message', (message: unknown) => {
      if (finished || targetFinished || !message || typeof message !== 'object' || !('kind' in message)) return
      if (message.kind === 'error') {
        reason ??= new Error('无法启动受管程序进行版本探测')
      } else if (message.kind === 'exit' && 'code' in message
        && (message.code === null || (typeof message.code === 'number' && Number.isInteger(message.code)))) {
        targetFinished = true
        targetCode = message.code
      } else {
        reason ??= new Error('受管程序版本探测失败')
      }
      startStopping()
    })
    child.once('error', () => { stop(new Error('无法启动受管程序进行版本探测')) })
    child.once('exit', () => { anchorExited = true })
    child.once('close', () => {
      closed = true
      checkStopped()
    })
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
  })
}
