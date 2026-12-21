/** ACP 登录只启动选中 CLI 的登录命令。交互数据归当前回环连接所有。 */
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { stripVTControlCharacters, TextDecoder } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import type {} from 'coding-client-connection'
import type {} from 'coding-host-webserver'
import { remoteWorkspacePathSync, type SubprocessTerminalHandle } from 'coding-subprocess'
import WebSocket, { type RawData, WebSocketServer } from 'ws'
import type { AcpChannels } from './connections.ts'
import type { Config } from './index.ts'
import { parseChannelOptions, profileEnvironment } from './profile.ts'
import { ensureInstallRoot } from './storage.ts'
import type { AcpChannelOptions, AcpLoginState, AcpManagedProgram } from './types.ts'

const MAX_FRAME_BYTES = 16 * 1024
const MAX_LOGIN_OUTPUT = 2 * 1024 * 1024
const MAX_PENDING_CONTROLS = 64
const TERMINATE_GRACE_MS = 1_000

type Size = { cols: number; rows: number }
type LoginRequest = AcpChannelOptions & Size
type LoginResult = 'completed' | 'cancelled' | 'timeout' | 'failed' | 'busy'
type LoginFrame = { type: 'ready' } | { type: 'output'; data: string } | { type: 'result'; state: LoginResult }

function sizeOf(cols: unknown, rows: unknown): Size | undefined {
  if (typeof cols !== 'number' || !Number.isSafeInteger(cols) || cols < 2 || cols > 500
    || typeof rows !== 'number' || !Number.isSafeInteger(rows) || rows < 1 || rows > 200) return undefined
  return { cols, rows }
}

function loginRequest(rawUrl: string | undefined): LoginRequest | undefined {
  try {
    const params = new URL(rawUrl ?? '/', 'http://localhost').searchParams
    if (params.size !== 3 || !['selection', 'cols', 'rows'].every(key => params.getAll(key).length === 1)) return undefined
    const options = parseChannelOptions(JSON.parse(params.get('selection') ?? '') as unknown)
    const size = sizeOf(Number(params.get('cols')), Number(params.get('rows')))
    return options && size ? { ...options, ...size } : undefined
  } catch { return undefined }
}

function trustedUpgrade(ctx: Context, req: IncomingMessage): boolean {
  const authority = req.headers.host
  const port = ctx.webServer.port
  return ctx.connection.requestRejection(req) === undefined && ctx.webServer.host === '127.0.0.1'
    && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')
    && [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`].includes(authority ?? '')
    && req.headers.origin === `http://${authority}`
    && (req.headers['sec-fetch-site'] === undefined || req.headers['sec-fetch-site'] === 'same-origin')
}

function send(socket: WebSocket, frame: LoginFrame): Promise<void> {
  return new Promise((resolve, reject) => {
    if (socket.readyState !== WebSocket.OPEN) { reject(new Error('ACP 登录连接已关闭')); return }
    socket.send(JSON.stringify(frame), (error) => { if (error) reject(error); else resolve() })
  })
}

function controlOf(data: RawData, binary: boolean): { type: 'cancel' } | { type: 'input'; data: string }
  | ({ type: 'resize' } & Size) | undefined {
  if (binary) return undefined
  try {
    const bytes = Array.isArray(data) ? Buffer.concat(data) : data instanceof ArrayBuffer ? Buffer.from(data) : data
    if (bytes.byteLength > MAX_FRAME_BYTES) return undefined
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
    const frame = value as Record<string, unknown>
    const keys = Object.keys(frame)
    if (frame.type === 'cancel' && keys.length === 1) return { type: 'cancel' }
    if (frame.type === 'input' && keys.length === 2 && typeof frame.data === 'string' && frame.data.isWellFormed()) {
      return { type: 'input', data: frame.data }
    }
    if (frame.type === 'resize' && keys.length === 3) {
      const size = sizeOf(frame.cols, frame.rows)
      if (size) return { type: 'resize', ...size }
    }
  } catch { /* 错误回执不包含用户输入。 */ }
  return undefined
}

function loginState(program: AcpManagedProgram, exitCode: number | null, stdout: string, stderr: string, json: boolean): AcpLoginState {
  const text = stripVTControlCharacters(stdout + '\n' + stderr)
  if (program === 'codex') {
    if (exitCode === 0) return 'configured'
    return exitCode === 1 && /^Not logged in\s*$/mu.test(text) ? 'missing' : 'unknown'
  }
  if (exitCode !== 0) return 'unknown'
  if (json) {
    try {
      const integrations = JSON.parse(stdout) as unknown
      if (!Array.isArray(integrations) || integrations.some(item => !item || typeof item !== 'object'
        || !Array.isArray((item as Record<string, unknown>).connections))) return 'unknown'
      return integrations.some(item => (item as { connections: unknown[] }).connections.length > 0) ? 'configured' : 'missing'
    } catch { return 'unknown' }
  }
  // OpenCode 1.x 的凭据及环境变量数量。未知版本的输出不会被误判为未登录。
  const counts = [...text.matchAll(/^\s*└\s+(\d+)\s+(?:credentials?|environment variables?)\s*$/gmu)]
  if (counts.length) return counts.some(match => Number(match[1]) > 0) ? 'configured' : 'missing'
  return /^No authenticated integrations\s*$/mu.test(text) ? 'missing' : 'unknown'
}

/** 本机登录网关，每个交互连接独占一个登录进程和一个程序的管理操作。 */
export class AcpLoginGateway {
  private readonly server = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES, perMessageDeflate: false })
  private readonly sessions = new Set<Promise<void>>()
  private closing = false

  constructor(
    private readonly ctx: Context,
    private readonly config: Config,
    private readonly channels: AcpChannels,
    private readonly lifetime: AbortSignal,
    private readonly reserve: (program: AcpManagedProgram) => (() => void) | undefined,
  ) {}

  private async prepare(options: AcpChannelOptions, signal: AbortSignal, createProfile = true) {
    const subprocess = this.ctx.get('subprocess')
    if (!subprocess || remoteWorkspacePathSync(this.config.root, process.cwd())) throw new Error('ACP 登录需要本机进程')
    await ensureInstallRoot(this.config.root)
    const cli = await this.channels.resolveCli(options, signal)
    const env = await profileEnvironment(this.config.root, options, createProfile)
    signal.throwIfAborted()
    return { subprocess, ...cli, env }
  }

  /**
   * 让所选程序查询本机登录，只返回安全状态，不解析凭据文件或转发输出。
   * @param options 程序、CLI 来源和配置选择。
   * @param signal 调用方取消或超时信号。
   * @returns CLI 报告的本机登录状态，无法识别或探测失败时为 unknown。
   */
  async status(options: AcpChannelOptions, signal: AbortSignal): Promise<AcpLoginState> {
    try {
      const { subprocess, executable, env, version } = await this.prepare(options, signal, false)
      const json = options.program === 'opencode' && version.startsWith('2.')
      const args = options.program === 'codex' ? ['login', 'status'] : ['auth', 'list', ...json ? ['--format', 'json'] : []]
      const handle = subprocess.spawn({ argv: [executable, ...args], env, cwd: this.config.root, signal,
        graceMs: TERMINATE_GRACE_MS, stdio: { stdin: 'ignore', stdout: { maxBytes: MAX_FRAME_BYTES }, stderr: { maxBytes: MAX_FRAME_BYTES } } })
      try {
        const outcome = await handle.done
        signal.throwIfAborted()
        const stdout = handle.collected.stdout?.readFrom(0)
        const stderr = handle.collected.stderr?.readFrom(0)
        if (!stdout || !stderr || stdout.lossy || stderr.lossy) return 'unknown'
        return loginState(options.program, outcome.exitCode, stdout.text, stderr.text, json)
      } finally { handle.terminate(); await handle.waitForExit() }
    } catch { return 'unknown' }
  }

  /**
   * 仅同源回环页面可以建立登录终端，URL 只接受已校验的配置选择及终端尺寸。
   * @param req 升级请求。
   * @param socket HTTP 尚未升级的连接。
   * @param head 已读取的首段数据。
   */
  handle(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    if (this.closing || this.lifetime.aborted || !trustedUpgrade(this.ctx, req)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      return
    }
    const request = loginRequest(req.url)
    if (!request) {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      return
    }
    this.server.handleUpgrade(req, socket, head, (websocket) => {
      const operation = this.run(websocket, request)
      this.sessions.add(operation)
      void operation.finally(() => { this.sessions.delete(operation) }).catch(() => {})
    })
  }

  /**
   * 关闭登录连接并等待所有登录进程停稳。
   * @returns 网关与活动登录均完成清理。
   */
  async close(): Promise<void> {
    if (this.closing) { await Promise.allSettled([...this.sessions]); return }
    this.closing = true
    for (const socket of this.server.clients) socket.terminate()
    await Promise.allSettled([...this.sessions])
    await new Promise<void>((resolve) => { this.server.close(() => { resolve() }) })
  }

  private async spawn(request: LoginRequest, signal: AbortSignal): Promise<SubprocessTerminalHandle> {
    const { cols, rows, ...options } = request
    const { subprocess, executable, env } = await this.prepare(options, signal)
    // 认证允许 CLI 打开授权浏览器。使用 env 的 -u 保留本机配置隔离中的删除语义，PTY 环境只接收字符串。
    const unset: string[] = []
    const terminalEnv: Record<string, string> = { TERM: 'xterm-256color' }
    env.NO_BROWSER = undefined
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) unset.push('-u', key)
      else terminalEnv[key] = value
    }
    const args = request.program === 'codex' ? ['login'] : ['auth', 'login']
    return subprocess.spawnTerminal({ argv: ['/usr/bin/env', ...unset, executable, ...args], cwd: this.config.root,
      env: terminalEnv, cols, rows, graceMs: TERMINATE_GRACE_MS, signal })
  }

  private async pump(socket: WebSocket, terminal: SubprocessTerminalHandle, signal: AbortSignal): Promise<LoginResult> {
    const decoder = new TextDecoder()
    let bytes = 0
    for await (const chunk of terminal.output) {
      signal.throwIfAborted()
      const buffer = Buffer.from(chunk as Uint8Array)
      bytes += buffer.byteLength
      if (bytes > MAX_LOGIN_OUTPUT) throw new Error('ACP 登录输出过大')
      const data = decoder.decode(buffer, { stream: true })
      if (data) await send(socket, { type: 'output', data })
    }
    const tail = decoder.decode()
    if (tail) await send(socket, { type: 'output', data: tail })
    return (await terminal.done).exitCode === 0 ? 'completed' : 'failed'
  }

  private async run(socket: WebSocket, request: LoginRequest): Promise<void> {
    // ws 的错误事件必须拥有监听器，即使程序已被另一项管理操作占用。
    socket.on('error', () => {})
    const release = this.reserve(request.program)
    if (!release) {
      await send(socket, { type: 'result', state: 'busy' }).catch(() => {})
      socket.close()
      return
    }
    const controller = new AbortController()
    const timeout = AbortSignal.timeout(this.config.loginTimeoutMs)
    const signal = AbortSignal.any([controller.signal, timeout, this.lifetime])
    const stopped = Promise.withResolvers<LoginResult>()
    let result: LoginResult = 'failed'
    let terminal: SubprocessTerminalHandle | undefined
    let output: Promise<LoginResult> | undefined
    let controls = Promise.resolve()
    let pending = 0
    const abort = (): void => { controller.abort() }
    const stop = (): void => { stopped.resolve(timeout.aborted ? 'timeout' : 'cancelled') }
    signal.addEventListener('abort', stop, { once: true })
    if (signal.aborted) stop()
    socket.once('close', abort)
    socket.once('error', abort)
    socket.on('message', (data, binary) => {
      if (signal.aborted) return
      const control = controlOf(data, binary)
      if (control?.type === 'cancel') { abort(); return }
      if (!control || !terminal || pending >= MAX_PENDING_CONTROLS) { stopped.resolve('failed'); abort(); return }
      const handle = terminal
      pending += 1
      controls = controls.then(async () => {
        if (signal.aborted) return
        if (control.type === 'input') await handle.write(control.data)
        else await handle.resize(control.cols, control.rows)
      }).catch(() => { stopped.resolve('failed'); abort() }).finally(() => { pending -= 1 })
    })
    try {
      terminal = await this.spawn(request, signal)
      signal.throwIfAborted()
      await send(socket, { type: 'ready' })
      output = this.pump(socket, terminal, signal)
      result = await Promise.race([output, stopped.promise])
    } catch {
      if (signal.aborted) result = await stopped.promise
    } finally {
      abort()
      const cleanup = await Promise.allSettled([terminal?.terminate(), controls, output?.catch(() => {})])
      if (cleanup[0].status === 'rejected') {
        result = 'failed'
        this.ctx.logger.warn('ACP 登录进程无法确认退出，请重启 Host')
      } else { release() }
      signal.removeEventListener('abort', stop)
    }
    // 登录进程已回收，连接按钮可立即使用同一程序与配置。
    await send(socket, { type: 'result', state: result }).catch(() => {})
    socket.close()
  }
}
