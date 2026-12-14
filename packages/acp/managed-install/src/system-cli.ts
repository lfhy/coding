/** 本机 PATH 上的 Codex／OpenCode CLI 版本探测；不代表 ACP 已连接。 */
import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, mkdtemp, rm, stat } from 'node:fs/promises'
import { isSea } from 'node:sea'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, normalize } from 'node:path'
import { ProbeStillRunningError } from './probe-error.ts'

/** 可以检测的本机 CLI；不接受调用方提供任意程序名。 */
export type SystemCliProgram = 'codex' | 'opencode'

/** PATH 检测的脱敏结果；已安装不等于 ACP 连接可用。 */
export type SystemCliStatus =
  | { readonly program: SystemCliProgram; readonly state: 'installed'; readonly version: string }
  | { readonly program: SystemCliProgram; readonly state: 'not-found' | 'unsupported' | 'probe-failed' }

type ProbeResult =
  | { readonly kind: 'ok'; readonly stdout: string }
  | { readonly kind: 'failed' }
  | { readonly kind: 'cleanup-failed' }

/** 包内测试注入的进程和文件查找替身，不属于浏览器输入。 */
export interface SystemCliDetectorDependencies {
  readonly platform: NodeJS.Platform
  readonly path: string | undefined
  readonly resolveExecutable: (
    program: SystemCliProgram, directories: readonly string[], signal?: AbortSignal,
  ) => Promise<string | undefined>
  readonly probeVersion: (
    executable: string, directories: readonly string[], signal?: AbortSignal,
  ) => Promise<ProbeResult>
}

const MAX_PATH_BYTES = 32 * 1024
const MAX_PATH_ENTRIES = 256
const MAX_OUTPUT_BYTES = 16 * 1024
const DETECT_TIMEOUT_MS = 10_000
const KILL_GRACE_MS = 200
const STOP_TIMEOUT_MS = 3_000
const SEMVER = new RegExp(
  '^(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)'
  + '(?:-(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)'
  + '(?:\\.(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*))*)?'
  + '(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$',
  'u',
)

// 组长保持存活，直到 Host 结束探测组，避免直接子进程退出后组身份被复用。
const PROBE_WRAPPER = [
  "const { spawn } = require('node:child_process')",
  "process.on('SIGTERM', () => {})",
  "process.on('disconnect', () => { try { process.kill(-process.pid, 'SIGKILL') } catch {} })",
  'const { CODING_CLI_PROBE_TARGET, ...env } = process.env',
  "const target = spawn(CODING_CLI_PROBE_TARGET, ['--version'], { env, stdio: ['ignore', 'inherit', 'inherit'] })",
  "target.once('error', () => { if (process.connected) process.send({ kind: 'error' }) })",
  "target.once('close', (code) => { if (process.connected) process.send({ kind: 'exit', code }) })",
  'setInterval(() => {}, 1000)',
].join('\n')

function assertProgram(value: unknown): asserts value is SystemCliProgram {
  if (value !== 'codex' && value !== 'opencode') throw new TypeError('不支持的 CLI 程序')
}

function abortError(): DOMException {
  return new DOMException('CLI 检测已取消', 'AbortError')
}

function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError()
}

/** await 期间信号可能变化，不沿用此前的类型收窄。 */
function isAborted(signal: AbortSignal): boolean {
  return signal.aborted
}

class ProbeCleanupFailure extends Error {}

/** 只搜索 PATH 中的绝对目录，空项和相对项不隐式指向工作区。 */
function pathDirectories(value: string | undefined): readonly string[] | undefined {
  if (value === undefined || value.length === 0) return []
  if (Buffer.byteLength(value, 'utf8') > MAX_PATH_BYTES) return undefined
  const entries = value.split(':')
  if (entries.length > MAX_PATH_ENTRIES) return undefined
  return [...new Set(entries.filter(entry => entry.length > 0 && !entry.includes('\0') && isAbsolute(entry)))]
}

function parsedVersion(program: SystemCliProgram, stdout: string): string | undefined {
  if (Buffer.byteLength(stdout, 'utf8') > MAX_OUTPUT_BYTES || !stdout.isWellFormed()) return undefined
  const text = stdout.trim()
  const version = program === 'codex' ? /^codex-cli ([^\s]+)$/u.exec(text)?.[1] : text
  if (version === undefined || version.length > 128 || !SEMVER.test(version)) return undefined
  return version
}

/**
 * 建立可注入查找和进程探测的检测器；生产调用使用 {@link detectSystemCli}。
 * @param dependencies - 本机平台、PATH 和测试或 Host 持有的检测能力。
 * @returns 只接受固定程序的脱敏检测函数。
 */
export function createSystemCliDetector(dependencies: SystemCliDetectorDependencies): (
  program: SystemCliProgram, signal?: AbortSignal,
) => Promise<SystemCliStatus> {
  return async (program, signal) => {
    assertProgram(program)
    checkAborted(signal)
    if (dependencies.platform !== 'darwin' && dependencies.platform !== 'linux') {
      return { program, state: 'unsupported' }
    }
    const directories = pathDirectories(dependencies.path)
    if (directories === undefined) return { program, state: 'probe-failed' }
    const timeout = AbortSignal.timeout(DETECT_TIMEOUT_MS)
    const active = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    try {
      const executable = await dependencies.resolveExecutable(program, directories, active)
      if (active.aborted) {
        checkAborted(signal)
        return { program, state: 'probe-failed' }
      }
      if (executable === undefined) return { program, state: 'not-found' }
      if (!isAbsolute(executable)) return { program, state: 'probe-failed' }
      const result = await dependencies.probeVersion(executable, directories, active)
      if (result.kind === 'cleanup-failed') throw new ProbeCleanupFailure()
      if (isAborted(active)) {
        checkAborted(signal)
        return { program, state: 'probe-failed' }
      }
      if (result.kind === 'failed') return { program, state: 'probe-failed' }
      const version = parsedVersion(program, result.stdout)
      return version === undefined ? { program, state: 'probe-failed' } : { program, state: 'installed', version }
    } catch (error) {
      if (error instanceof ProbeCleanupFailure) throw new Error('CLI 检测未能安全清理')
      checkAborted(signal)
      return { program, state: 'probe-failed' }
    }
  }
}

/** 在固定程序名与经筛选的 PATH 目录中查找可执行文件。 */
async function resolveExecutable(
  program: SystemCliProgram, directories: readonly string[], signal?: AbortSignal,
): Promise<string | undefined> {
  for (const directory of directories) {
    checkAborted(signal)
    const candidate = join(directory, program)
    try {
      const info = await raceAbort(stat(candidate), signal)
      if (!info.isFile()) continue
      await raceAbort(access(candidate, constants.X_OK), signal)
      checkAborted(signal)
      return candidate
    } catch {
      checkAborted(signal)
    }
  }
  return undefined
}

/** 文件系统查询不支持取消；超时后不等待其只读结果。 */
async function raceAbort<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
  checkAborted(signal)
  if (signal === undefined) return operation
  let abort: (() => void) | undefined
  const cancelled = new Promise<never>((_resolve, reject) => {
    abort = () => { reject(abortError()) }
    signal.addEventListener('abort', abort, { once: true })
  })
  try {
    if (signal.aborted) throw abortError()
    return await Promise.race([operation, cancelled])
  } finally {
    if (abort !== undefined) signal.removeEventListener('abort', abort)
  }
}

/** 私有 HOME 与工作目录不复用工作区，且不继承凭据或 ACP 配置。 */
async function probeVersion(
  executable: string, directories: readonly string[], nodePath: string, signal?: AbortSignal,
): Promise<ProbeResult> {
  let home: string
  try {
    checkAborted(signal)
    home = await mkdtemp(join(tmpdir(), 'coding-acp-cli-'))
  } catch {
    return { kind: 'failed' }
  }
  let result: ProbeResult
  try {
    checkAborted(signal)
    result = { kind: 'ok', stdout: await runProbe(executable, directories, nodePath, home, signal) }
  } catch (error) {
    // 无法证明探测组已退出时保留私有目录，避免删除仍被进程使用的文件。
    if (error instanceof ProbeStillRunningError) return { kind: 'cleanup-failed' }
    result = { kind: 'failed' }
  }
  try {
    await rm(home, { recursive: true, force: true })
  } catch {
    return { kind: 'cleanup-failed' }
  }
  return result
}

/** 本机直启固定 argv；不经过 shell、工作区 marker 或远端 bridge。 */
function runProbe(
  executable: string, directories: readonly string[], nodePath: string, home: string, signal?: AbortSignal,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(nodePath, ['-e', PROBE_WRAPPER], {
      cwd: home,
      env: {
        HOME: home,
        XDG_CONFIG_HOME: join(home, 'config'),
        XDG_DATA_HOME: join(home, 'data'),
        XDG_CACHE_HOME: join(home, 'cache'),
        XDG_STATE_HOME: join(home, 'state'),
        CODEX_HOME: join(home, 'codex'),
        PATH: [...new Set([dirname(nodePath), ...directories])].join(':'),
        LANG: 'C', LC_ALL: 'C', TERM: 'dumb', NO_COLOR: '1', CI: '1',
        CODING_CLI_PROBE_TARGET: executable,
      },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      detached: true,
    })
    const stdout: Buffer[] = []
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
    const timeout = setTimeout(() => { stop(new Error('CLI 版本探测超时')) }, DETECT_TIMEOUT_MS)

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
      if (!pollTimer) pollTimer = setTimeout(() => { pollTimer = undefined; checkStopped() }, 50)
    }
    const stop = (error: unknown): void => {
      if (finished) return
      reason ??= error
      startStopping()
    }
    const abort = (): void => { stop(abortError()) }
    const finishResult = (): void => {
      if (reason !== undefined) { finish(reason); return }
      if (!targetFinished || targetCode !== 0) { finish(new Error('CLI 版本探测失败')); return }
      try { finish(undefined, new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(stdout))) } catch {
        finish(new Error('CLI 版本探测输出无效'))
      }
    }
    const finish = (error?: unknown, output?: string): void => {
      if (finished) return
      finished = true
      clearTimeout(timeout)
      clearTimeout(killTimer)
      clearTimeout(pollTimer)
      clearTimeout(finalTimer)
      signal?.removeEventListener('abort', abort)
      if (error !== undefined) reject(error instanceof Error ? error : new Error('CLI 版本探测失败'))
      else resolve(output ?? '')
    }
    const onData = (chunk: Buffer, isStdout: boolean): void => {
      if (finished) return
      bytes += chunk.length
      if (bytes > MAX_OUTPUT_BYTES) { stop(new Error('CLI 版本探测输出过大')); return }
      if (isStdout) stdout.push(chunk)
    }
    child.stdout?.on('data', (chunk: Buffer) => { onData(chunk, true) })
    child.stderr?.on('data', (chunk: Buffer) => { onData(chunk, false) })
    child.on('message', (message: unknown) => {
      if (finished || targetFinished || !message || typeof message !== 'object' || !('kind' in message)) return
      if (message.kind === 'error') {
        reason ??= new Error('无法启动 CLI 版本探测')
      } else if (message.kind === 'exit' && 'code' in message
        && (message.code === null || (typeof message.code === 'number' && Number.isInteger(message.code)))) {
        targetFinished = true
        targetCode = message.code
      } else {
        reason ??= new Error('CLI 版本探测失败')
      }
      startStopping()
    })
    child.once('error', () => { stop(new Error('无法启动 CLI 版本探测')) })
    child.once('exit', () => { anchorExited = true })
    child.once('close', () => { closed = true; checkStopped() })
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
  })
}

/**
 * 在当前 Host PATH 中检测固定 CLI，不访问远程工作区，也不暴露路径或原始输出。
 * @param program - `codex` 或 `opencode`。
 * @param signal - 可选取消信号；取消后等待进程清理。
 * @param nodePath - 可选的 Host 可信 plain Node 绝对路径；SEA Host 必须提供。
 * @returns 安装状态和严格解析的版本；不支持的平台与探测失败分别标识。
 * @throws 取消或无法安全清理进程及临时目录时拒绝。
 */
export function detectSystemCli(
  program: SystemCliProgram,
  signal?: AbortSignal,
  nodePath?: string,
): Promise<SystemCliStatus> {
  // SEA 可执行文件不是普通 Node CLI：传入 `-e` 会重新启动内嵌应用或失败。
  // 不从 PATH 或网页输入猜测替代 Node；生产 Host 应显式注入随包提供的 plain Node。
  const trustedNodePath = nodePath ?? (isSea() ? undefined : process.execPath)
  return createSystemCliDetector({
    platform: process.platform,
    path: process.env.PATH,
    ...(trustedNodePath === undefined ? {} : { nodePath: trustedNodePath }),
    resolveExecutable,
    probeVersion: (executable, directories, active) => {
      if (trustedNodePath === undefined
        || !isAbsolute(trustedNodePath)
        || normalize(trustedNodePath) !== trustedNodePath
        || trustedNodePath.includes('\0')) return Promise.resolve({ kind: 'failed' as const })
      return probeVersion(executable, directories, trustedNodePath, active)
    },
  })(program, signal)
}

/**
 * 返回已在当前 Host PATH 中找到的固定 CLI 绝对路径；路径只供 Host 启动
 * 受信适配器使用，不进入浏览器状态或会话日志。
 * @param program - `codex` 或 `opencode`。
 * @param signal - 可选取消信号。
 * @returns 可执行文件绝对路径；未找到或平台不支持时返回 undefined。
 */
export async function resolveSystemCliExecutable(
  program: SystemCliProgram,
  signal?: AbortSignal,
): Promise<string | undefined> {
  assertProgram(program)
  checkAborted(signal)
  if (process.platform !== 'darwin' && process.platform !== 'linux') return undefined
  const directories = pathDirectories(process.env.PATH)
  if (directories === undefined) return undefined
  return resolveExecutable(program, directories, signal)
}
