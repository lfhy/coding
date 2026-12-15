/** ACP 程序状态、受管安装与安全握手的 Host 服务。 @module coding-acp-manager */

import { randomUUID } from 'node:crypto'
import { lstat, mkdir, realpath } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, normalize } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { connectAcpSession } from 'coding-acp-client'
import type { AcpSession } from 'coding-acp-client'
import { trusted } from 'coding-browser-ego-host'
import { createManagedInstaller } from 'coding-acp-managed-install'
import type { ManagedInstallStatus, ManagedInstaller } from 'coding-acp-managed-install'
import { detectSystemCli, resolveSystemCliExecutable } from 'coding-acp-managed-install'
import type {} from 'coding-host-webserver'
import type { SubprocessRuntime, SubprocessSpawnSpec } from 'coding-subprocess'
import { isSupportedPlatform } from './platform.ts'
import type {
  AcpConnectionInfo,
  AcpConnectionModel,
  AcpConnectionStatus,
  AcpInstallProgress,
  AcpManagedProgram,
  AcpManagerError,
  AcpProgramStatus,
  AcpStatusResponse,
  ManagedProgramStatus,
  SystemCliStatus,
} from './types.ts'

export type {
  AcpConnectionInfo,
  AcpConnectionModel,
  AcpConnectionStatus,
  AcpInstallProgress,
  AcpManagedProgram,
  AcpManagerError,
  AcpProgramStatus,
  AcpStatusResponse,
  ManagedProgramStatus,
  SystemCliStatus,
} from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** ACP 程序状态与受管安装服务。 */
    acpManager: AcpManager
  }
}

/** ACP 管理服务配置；路径只能由可信 Host 组合注入。 */
export interface Config {
  /** 应用私有 ACP 安装根；不接受浏览器传入的路径。 */
  readonly root: string
  /** 可信 Host 提供的 plain Node 绝对路径；不能来自浏览器。 */
  readonly nodePath: string
  /** 单次下载、解包和探测操作的 Host 上限（毫秒）。 */
  readonly installTimeoutMs: number
}

export const Config: z<Config> = z.object({
  root: z.string().required(),
  nodePath: z.string().required(),
  installTimeoutMs: z.number().step(1).min(1_000).max(1_800_000).default(120_000),
})

const PROGRAMS: readonly AcpManagedProgram[] = ['codex', 'opencode']
const MAX_BODY_BYTES = 16 * 1024
const require = createRequire(import.meta.url)
type ConnectionSource = 'system' | 'managed'

interface LiveConnection {
  readonly session: AcpSession
  readonly program: AcpManagedProgram
  readonly source: ConnectionSource
  readonly version: string
}

/** 请求体超过控制面上限；调用方应在响应后关闭输入连接。 */
class RequestBodyTooLarge extends Error {}

type JsonRecord = Record<string, unknown>

function record(value: unknown): JsonRecord | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : undefined
}

function codexAcpPath(): string | undefined {
  try {
    const path = require.resolve('@agentclientprotocol/codex-acp')
    return isAbsolute(path) ? path : undefined
  } catch {
    return undefined
  }
}

function modelDirectory(session: AcpSession): {
  readonly models: readonly AcpConnectionModel[]
  readonly currentModel?: string
} {
  const option = session.info.configOptions.find(item => item.id === 'model')
  if (option === undefined || option.type !== 'select') return { models: [] }
  const choices = option.options.flatMap(item => 'options' in item ? item.options : [item])
  const models = choices
    .filter(item => typeof item.value === 'string' && typeof item.name === 'string')
    .map(item => ({
      id: item.value,
      name: item.name,
      ...(typeof item.description === 'string' && item.description.length > 0 ? { description: item.description } : {}),
    }))
  return {
    models,
    ...(typeof option.currentValue === 'string' ? { currentModel: option.currentValue } : {}),
  }
}

function send(res: ServerResponse, status: number, payload: unknown): void {
  if (res.headersSent || res.destroyed || res.writableEnded) return
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(payload))
}

function errorResponse(error: AcpManagerError): { ok: false; error: AcpManagerError } {
  return { ok: false, error }
}

function strictSameOrigin(req: IncomingMessage): boolean {
  const fetchSite = req.headers['sec-fetch-site']
  return fetchSite === undefined || fetchSite === 'same-origin'
}

function requestAllowed(ctx: Context, req: IncomingMessage, res: ServerResponse): boolean {
  if (!trusted(ctx, req, res)) return false
  if (!strictSameOrigin(req)) {
    send(res, 403, errorResponse('invalid-request'))
    return false
  }
  return true
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const header: unknown = req.headers['content-type']
  const value = typeof header === 'string' ? header
    : Array.isArray(header) && typeof header[0] === 'string' ? header[0] : ''
  const contentType = value.split(';')[0]?.trim().toLowerCase()
  if (contentType !== 'application/json') return undefined
  const declaredLength = req.headers['content-length']
  if (declaredLength !== undefined) {
    const length = Number(declaredLength)
    if (Number.isSafeInteger(length) && length >= 0 && length > MAX_BODY_BYTES) {
      throw new RequestBodyTooLarge('请求体超过 ACP 控制面上限')
    }
  }
  let bytes = 0
  const chunks: Buffer[] = []
  try {
    for await (const chunk of req) {
      const data = Buffer.from(chunk as Uint8Array)
      bytes += data.byteLength
      if (bytes > MAX_BODY_BYTES) {
        req.resume()
        throw new RequestBodyTooLarge('请求体超过 ACP 控制面上限')
      }
      chunks.push(data)
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } catch (error) {
    if (error instanceof RequestBodyTooLarge) throw error
    return undefined
  }
}

function pathIsSafe(path: string): boolean {
  return isAbsolute(path) && normalize(path) === path && path !== dirname(path)
}

async function privateDirectory(path: string, parentWriteCheck = false): Promise<void> {
  const stat = await lstat(path)
  if (!stat.isDirectory() || stat.isSymbolicLink() || await realpath(path) !== path) {
    throw new Error('directory invalid')
  }
  if (parentWriteCheck ? (stat.mode & 0o022) !== 0 : (stat.mode & 0o077) !== 0) {
    throw new Error('directory permissions invalid')
  }
  if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) throw new Error('directory owner invalid')
}

/** 仅在用户显式安装时创建最后一级目录；不会递归创建未知祖先。 */
async function ensureInstallRoot(root: string): Promise<void> {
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

async function rootExists(root: string): Promise<'ready' | 'missing' | 'invalid'> {
  try { await privateDirectory(root); return 'ready' } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing'
    return 'invalid'
  }
}

function mapManaged(program: AcpManagedProgram, status: ManagedInstallStatus): ManagedProgramStatus {
  const expected = program === 'codex' ? 'codex' : 'opencode'
  if (status.state === 'blocked') return { state: 'blocked', reason: status.reason }
  if (status.program !== expected) return { state: 'invalid' }
  if (status.state === 'ready') return { state: 'ready', version: status.version }
  return { state: status.state }
}

function canInstall(): boolean {
  return isSupportedPlatform()
}

function operation(program: AcpManagedProgram, busy: ReadonlySet<AcpManagedProgram>): 'idle' | 'installing' {
  return busy.has(program) ? 'installing' : 'idle'
}

function timeoutSignal(parent: AbortSignal, timeoutMs: number): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController()
  const abort = (): void => { if (!controller.signal.aborted) controller.abort(parent.reason) }
  const timer = setTimeout(() => { if (!controller.signal.aborted) controller.abort(new Error('ACP 安装超时')) }, timeoutMs)
  parent.addEventListener('abort', abort, { once: true })
  return { signal: controller.signal, dispose: () => { clearTimeout(timer); parent.removeEventListener('abort', abort) } }
}

function linkedSignal(signals: readonly AbortSignal[]): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController()
  const abort = (): void => { if (!controller.signal.aborted) controller.abort() }
  for (const signal of signals) {
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
  }
  return {
    signal: controller.signal,
    dispose: () => { for (const signal of signals) signal.removeEventListener('abort', abort) },
  }
}

function requestSignal(req: IncomingMessage, res: ServerResponse): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController()
  const abort = (): void => { if (!res.writableEnded && !controller.signal.aborted) controller.abort() }
  req.once('aborted', abort)
  res.once('close', abort)
  return { signal: controller.signal, dispose: () => { req.off('aborted', abort); res.off('close', abort) } }
}

function parseInstallBody(value: unknown): { program: AcpManagedProgram; version: string } | undefined {
  const body = record(value)
  if (body === undefined || Object.keys(body).some(key => key !== 'program' && key !== 'version')) return undefined
  if (!PROGRAMS.includes(body.program as AcpManagedProgram)
    || typeof body.version !== 'string' || body.version.length === 0 || body.version.length > 64) return undefined
  return { program: body.program as AcpManagedProgram, version: body.version }
}

function parseConnectBody(value: unknown): { program: 'codex'; source: ConnectionSource } | undefined {
  const body = record(value)
  if (body === undefined || Object.keys(body).some(key => key !== 'program' && key !== 'source')
    || body.program !== 'codex' || (body.source !== 'system' && body.source !== 'managed')) return undefined
  return { program: 'codex', source: body.source }
}

function parseDisconnectBody(value: unknown): { program: AcpManagedProgram } | undefined {
  const body = record(value)
  if (body === undefined || Object.keys(body).some(key => key !== 'program')
    || !PROGRAMS.includes(body.program as AcpManagedProgram)) return undefined
  return { program: body.program as AcpManagedProgram }
}

/**
 * ACP 管理 Host 服务；拥有本机状态、受管安装和 Codex ACP 连接生命周期。
 */
export class AcpManager extends Service {
  static Config = Config
  static inject = ['webServer', 'connection']

  private readonly config: Config
  private readonly installer: ManagedInstaller
  private readonly busy = new Set<AcpManagedProgram>()
  private readonly progress = new Map<AcpManagedProgram, AcpInstallProgress>()
  private readonly active = new Set<Promise<unknown>>()
  private readonly connections = new Map<string, LiveConnection>()
  private readonly disposeController = new AbortController()
  private readonly context: Context
  private subprocess: SubprocessRuntime | undefined

  constructor(ctx: Context, config: Config) {
    super(ctx, 'acpManager')
    this.context = ctx
    this.config = Config(config)
    if (!pathIsSafe(this.config.root) || !isAbsolute(this.config.nodePath) || normalize(this.config.nodePath) !== this.config.nodePath) {
      throw new TypeError('ACP 管理路径必须是规范的绝对路径')
    }
    this.installer = createManagedInstaller({ root: this.config.root, nodePath: this.config.nodePath })
    try { this.subprocess = ctx.get('subprocess') }
    catch { this.subprocess = undefined }
    ctx.inject(['webServer', 'connection'], (webCtx) => {
      const register = (path: string, handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>): void => {
        webCtx.effect(() => webCtx.webServer.register({ kind: 'exact', path, handler: (req: IncomingMessage, res: ServerResponse) => {
          if (requestAllowed(webCtx, req, res)) void handler(req, res)
        } }), `acp-manager: ${path}`)
      }
      register('/api/acp/status', (req, res) => this.handleStatus(webCtx, req, res))
      register('/api/acp/install', (req, res) => this.handleInstall(webCtx, req, res))
      register('/api/acp/connect', (req, res) => this.handleConnect(webCtx, req, res))
      register('/api/acp/disconnect', (req, res) => this.handleDisconnect(webCtx, req, res))
    })
    ctx.effect(() => async () => {
      this.disposeController.abort()
      await Promise.allSettled([
        ...this.active,
        ...[...this.connections.values()].map(async ({ session }) => { await session.close() }),
      ])
      this.busy.clear()
      this.connections.clear()
    }, 'acp-manager: lifecycle')
  }

  /**
   * 读取两个程序的系统 CLI、受管安装和连接能力。
   * @param signal - 可选的取消信号；取消会终止探测并拒绝调用。
   * @returns 脱敏的程序状态与受信发行版本。
   */
  async status(signal?: AbortSignal): Promise<AcpStatusResponse> {
    const programs = await Promise.all(PROGRAMS.map(program => this.statusOne(program, signal)))
    return { programs }
  }

  private async statusOne(program: AcpManagedProgram, signal?: AbortSignal): Promise<AcpProgramStatus> {
    // SEA Host 不能把 process.execPath 当作可执行 `node -e` 的普通 Node；
    // 由受信组合显式提供的 nodePath 才能用于隔离探测包装器。
    const detected = await detectSystemCli(program, signal, this.config.nodePath).catch(() => {
      signal?.throwIfAborted()
      return { state: 'probe-failed' as const }
    })
    const system: SystemCliStatus = detected.state === 'installed'
      ? { state: 'installed', version: detected.version }
      : { state: detected.state }
    let managed: ManagedProgramStatus
    const rootState = await rootExists(this.config.root)
    if (!isSupportedPlatform()) {
      managed = { state: 'unsupported' }
    } else if (rootState === 'missing') {
      managed = { state: 'not-installed' }
    } else if (rootState === 'invalid') {
      managed = { state: 'invalid' }
    } else {
      try { managed = mapManaged(program, await this.installer.status(program, signal)) }
      catch { signal?.throwIfAborted(); managed = { state: 'invalid' } }
    }
    let versions: readonly string[] = []
    if (isSupportedPlatform()) {
      try { versions = await this.installer.availableVersions(program, signal) }
      catch { signal?.throwIfAborted() }
    }
    return {
      program,
      system,
      managed,
      availableVersions: versions,
      // 损坏或被替换的安装根必须先由 Host 修复；继续显示安装按钮只会让每次请求
      // 在写盘前失败，而且无法从浏览器区分路径权限问题。
      canInstall: canInstall() && versions.length > 0 && rootState !== 'invalid' && !this.busy.has(program),
      canUpgrade: canInstall() && versions.length > 0 && managed.state === 'ready' && !this.busy.has(program)
        && versions.some(version => version !== managed.version),
      operation: operation(program, this.busy),
      progress: this.progress.get(program) ?? null,
      connection: this.connection(program, system, managed),
    }
  }

  private connection(
    program: AcpManagedProgram,
    system: SystemCliStatus,
    managed: ManagedProgramStatus,
  ): AcpConnectionStatus {
    const live = [...this.connections.values()].find(item => item.program === program)
    if (live !== undefined) return { state: 'connected', source: live.source, version: live.version }
    if (program !== 'codex' || codexAcpPath() === undefined) {
      return program === 'codex'
        ? { state: 'blocked', reason: 'codex-adapter-unverified' }
        : { state: 'blocked', reason: 'opencode-runtime-unverified' }
    }
    if (system.state === 'installed') return { state: 'available', source: 'system', version: system.version }
    if (managed.state === 'ready') return { state: 'available', source: 'managed', version: managed.version }
    return { state: 'blocked', reason: 'codex-adapter-unverified' }
  }

  private async handleStatus(_ctx: Context, req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'GET') { send(res, 405, errorResponse('method-not-allowed')); return }
    const request = requestSignal(req, res)
    const linked = linkedSignal([request.signal, this.disposeController.signal])
    try { send(res, 200, { ok: true, value: await this.status(linked.signal) }) }
    catch { if (!linked.signal.aborted) send(res, 500, errorResponse('unavailable')) }
    finally { linked.dispose(); request.dispose() }
  }

  private async handleInstall(_ctx: Context, req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'POST') { send(res, 405, errorResponse('method-not-allowed')); return }
    const request = requestSignal(req, res)
    let body: ReturnType<typeof parseInstallBody>
    try {
      body = parseInstallBody(await readJson(req))
    } catch (error) {
      request.dispose()
      if (error instanceof RequestBodyTooLarge) {
        send(res, 413, errorResponse('invalid-request'))
        req.destroy()
      } else if (!request.signal.aborted) {
        send(res, 400, errorResponse('invalid-request'))
      }
      return
    }
    if (body === undefined) { request.dispose(); if (!request.signal.aborted) send(res, 400, errorResponse('invalid-request')); return }
    if (this.busy.has(body.program)) { request.dispose(); send(res, 409, errorResponse('busy')); return }
    if (!canInstall()) { request.dispose(); send(res, 409, errorResponse('blocked')); return }
    let versions: readonly string[]
    try { versions = await this.installer.availableVersions(body.program, request.signal) }
    catch { request.dispose(); if (!request.signal.aborted) send(res, 503, errorResponse('unavailable')); return }
    if (!versions.includes(body.version)) { request.dispose(); send(res, 409, errorResponse('unsupported')); return }
    const linked = linkedSignal([request.signal, this.disposeController.signal])
    const timed = timeoutSignal(linked.signal, this.config.installTimeoutMs)
    this.busy.add(body.program)
    this.progress.set(body.program, { phase: 'preparing', percent: 0 })
    const operation = (async (): Promise<void> => {
      await ensureInstallRoot(this.config.root)
      const status = mapManaged(body.program, await this.installer.install(body.program, timed.signal, (value) => {
        this.progress.set(body.program, value)
      }))
      send(res, 200, { ok: true, value: { program: body.program, managed: status } })
    })()
    this.active.add(operation)
    try { await operation } catch {
      if (request.signal.aborted || timed.signal.aborted || this.disposeController.signal.aborted) send(res, 409, errorResponse('cancelled'))
      else send(res, 500, errorResponse('failed'))
    } finally {
      this.active.delete(operation)
      this.busy.delete(body.program)
      this.progress.delete(body.program)
      timed.dispose()
      linked.dispose()
      request.dispose()
    }
  }

  private async handleConnect(_ctx: Context, req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'POST') { send(res, 405, errorResponse('method-not-allowed')); return }
    const request = requestSignal(req, res)
    let body: ReturnType<typeof parseConnectBody>
    try {
      body = parseConnectBody(await readJson(req))
    } catch (error) {
      request.dispose()
      if (error instanceof RequestBodyTooLarge) {
        send(res, 413, errorResponse('invalid-request'))
        req.destroy()
      } else if (!request.signal.aborted) {
        send(res, 400, errorResponse('invalid-request'))
      }
      return
    }
    if (body === undefined) {
      request.dispose()
      if (!request.signal.aborted) send(res, 400, errorResponse('invalid-request'))
      return
    }
    const linked = linkedSignal([request.signal, this.disposeController.signal])
    const operation = this.connectCodex(body.source, linked.signal)
    this.active.add(operation)
    try {
      const value = await operation
      if (!request.signal.aborted) send(res, 200, { ok: true, value })
    } catch {
      if (!request.signal.aborted && !this.disposeController.signal.aborted) send(res, 500, errorResponse('failed'))
    } finally {
      this.active.delete(operation)
      linked.dispose()
      request.dispose()
    }
  }

  private async handleDisconnect(_ctx: Context, req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'POST') { send(res, 405, errorResponse('method-not-allowed')); return }
    const request = requestSignal(req, res)
    let body: ReturnType<typeof parseDisconnectBody>
    try { body = parseDisconnectBody(await readJson(req)) }
    catch { body = undefined }
    if (body === undefined) {
      request.dispose()
      if (!request.signal.aborted) send(res, 400, errorResponse('invalid-request'))
      return
    }
    const connections = [...this.connections.entries()].filter(([, connection]) => connection.program === body.program)
    for (const [connectionId, connection] of connections) {
      this.connections.delete(connectionId)
      await connection.session.close().catch(() => {})
    }
    if (!request.signal.aborted) send(res, 200, { ok: true, value: { disconnected: true } })
    request.dispose()
  }

  private async connectCodex(source: ConnectionSource, signal: AbortSignal): Promise<AcpConnectionInfo> {
    const existing = [...this.connections.entries()].find(([, value]) => value.program === 'codex' && value.source === source)
    if (existing !== undefined) {
      const [connectionId, connection] = existing
      const models = modelDirectory(connection.session)
      return {
        connectionId,
        program: 'codex',
        source,
        version: connection.version,
        models: models.models,
        ...models.currentModel === undefined ? {} : { currentModel: models.currentModel },
      }
    }
    let subprocess = this.subprocess
    if (subprocess === undefined) {
      try { subprocess = this.context.get('subprocess') }
      catch { subprocess = undefined }
    }
    const adapter = codexAcpPath()
    if (subprocess === undefined || adapter === undefined) throw new Error('ACP connector unavailable')
    const cli = source === 'system'
      ? await this.systemCli(signal)
      : await this.managedCli(signal)
    if (cli === undefined) throw new Error('selected Codex CLI unavailable')
    const spec: SubprocessSpawnSpec = {
      argv: [this.config.nodePath, adapter],
      cwd: process.cwd(),
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: 16 * 1024 } },
      graceMs: 10_000,
      signal,
      env: { CODEX_PATH: cli.executable, NO_BROWSER: '1' },
    }
    const session = await connectAcpSession({
      spawn: spawnSpec => subprocess.spawn(spawnSpec),
      spawnSpec: spec,
      clientCapabilities: { auth: { _meta: { gateway: true } } },
    })
    const connectionId = randomUUID()
    this.connections.set(connectionId, { session, program: 'codex', source, version: cli.version })
    const models = modelDirectory(session)
    return {
      connectionId,
      program: 'codex',
      source,
      version: cli.version,
      models: models.models,
      ...models.currentModel === undefined ? {} : { currentModel: models.currentModel },
    }
  }

  private async systemCli(signal: AbortSignal): Promise<{ executable: string; version: string } | undefined> {
    const status = await detectSystemCli('codex', signal, this.config.nodePath)
    if (status.state !== 'installed') return undefined
    const executable = await resolveSystemCliExecutable('codex', signal)
    return executable === undefined ? undefined : { executable, version: status.version }
  }

  private async managedCli(signal: AbortSignal): Promise<{ executable: string; version: string } | undefined> {
    const status = await this.installer.status('codex', signal)
    return status.state === 'ready' ? { executable: status.executable, version: status.version } : undefined
  }
}

export default AcpManager
