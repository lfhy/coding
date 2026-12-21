/** ACP 程序状态、受管安装与安全握手的 Host 服务。 @module coding-acp-manager */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { isAbsolute, normalize } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { SavedChannel } from './channel.ts'
import { AcpChannels, codexAcpPath } from './connections.ts'
import { AcpLoginGateway } from './login.ts'
import { parseChannelOptions, parseProfile, profilePaths } from './profile.ts'
import { ensureInstallRoot, pathIsSafe, rootExists } from './storage.ts'
import { trusted } from 'coding-browser-ego-host'
import { createManagedInstaller, detectSystemCli } from 'coding-acp-managed-install'
import type { ManagedInstallStatus, ManagedInstaller } from 'coding-acp-managed-install'
import type {} from 'coding-host-webserver'
import { isSupportedPlatform } from './platform.ts'
import type {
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
  AcpChannelOptions,
  AcpProfile,
  AcpConnectionInfo,
  AcpConnectionModel,
  AcpConnectionStatus,
  AcpInstallProgress,
  AcpLoginState,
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
  /** 建立 ACP 协议会话、确认模型或查询登录状态的上限（毫秒）。 */
  readonly connectTimeoutMs: number
  /** 用户在连接弹窗完成交互式登录的上限（毫秒）。 */
  readonly loginTimeoutMs: number
  /** 查询官方版本的等待上限（毫秒）。 */
  readonly metadataTimeoutMs: number
}

export const Config: z<Config> = z.object({
  root: z.string().required(),
  nodePath: z.string().required(),
  installTimeoutMs: z.number().step(1).min(1_000).max(1_800_000).default(600_000),
  connectTimeoutMs: z.number().step(1).min(1_000).max(1_800_000).default(120_000),
  loginTimeoutMs: z.number().step(1).min(1_000).max(1_800_000).default(600_000),
  metadataTimeoutMs: z.number().step(1).min(1_000).max(120_000).default(10_000),
})

const PROGRAMS: readonly AcpManagedProgram[] = ['codex', 'opencode']
const MAX_BODY_BYTES = 16 * 1024
/** 请求体超过控制面上限；调用方应在响应后关闭输入连接。 */
class RequestBodyTooLarge extends Error {}

type JsonRecord = Record<string, unknown>

function record(value: unknown): JsonRecord | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : undefined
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

function mapManaged(program: AcpManagedProgram, status: ManagedInstallStatus): ManagedProgramStatus {
  if (status.state === 'blocked') return { state: 'blocked', reason: status.reason }
  if (status.program !== program) return { state: 'invalid' }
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

function parseInstallBody(value: unknown): { program: AcpManagedProgram; version: string; exact: boolean } | undefined {
  const body = record(value)
  if (!body || Object.keys(body).some(key => !['program', 'version', 'exact'].includes(key))) return undefined
  if (!PROGRAMS.includes(body.program as AcpManagedProgram)
    || typeof body.version !== 'string' || body.version.length === 0 || body.version.length > 64
    || (body.exact !== undefined && typeof body.exact !== 'boolean')) return undefined
  return { program: body.program as AcpManagedProgram, version: body.version, exact: body.exact === true }
}

function parseProfileBody(value: unknown) {
  const body = record(value)
  if (!body || Object.keys(body).some(key => key !== 'program' && key !== 'profile')
    || !PROGRAMS.includes(body.program as AcpManagedProgram)) return undefined
  const profile = parseProfile(body.profile === undefined ? { kind: 'isolated' } : body.profile)
  return profile && profile.kind !== 'default' ? { program: body.program as AcpManagedProgram, profile } : undefined
}

function parseProgramBody(value: unknown): { program: AcpManagedProgram; disconnect: true } | undefined {
  const body = record(value)
  if (body === undefined || Object.keys(body).some(key => key !== 'program')
    || !PROGRAMS.includes(body.program as AcpManagedProgram)) return undefined
  return { program: body.program as AcpManagedProgram, disconnect: true }
}

/**
 * ACP 管理 Host 服务；拥有本机状态、受管安装和 ACP 连接生命周期。
 */
export class AcpManager extends Service {
  static Config = Config
  static inject = ['webServer', 'connection']

  private readonly config: Config
  private readonly installer: ManagedInstaller
  private readonly busy = new Set<AcpManagedProgram>()
  private readonly progress = new Map<AcpManagedProgram, AcpInstallProgress>()
  private readonly active = new Set<Promise<unknown>>()
  private readonly channels: AcpChannels
  private readonly changing = new Set<AcpManagedProgram>()
  private readonly disposeController = new AbortController()

  constructor(ctx: Context, config: Config) {
    super(ctx, 'acpManager')
    this.config = Config(config)
    if (!pathIsSafe(this.config.root) || !isAbsolute(this.config.nodePath) || normalize(this.config.nodePath) !== this.config.nodePath) {
      throw new TypeError('ACP 管理路径必须是规范的绝对路径')
    }
    this.installer = createManagedInstaller({ root: this.config.root, nodePath: this.config.nodePath })
    this.channels = new AcpChannels(ctx, this.config, this.installer, this.disposeController.signal, PROGRAMS)
    ctx.inject(['webServer', 'connection'], (webCtx) => {
      const login = new AcpLoginGateway(webCtx, this.config, this.channels, this.disposeController.signal, (program) => {
        if (this.busy.has(program) || this.changing.has(program)) return undefined
        this.changing.add(program)
        return () => { this.changing.delete(program) }
      })
      const register = (path: string, handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>): void => {
        webCtx.effect(() => webCtx.webServer.register({ kind: 'exact', path, handler: (req: IncomingMessage, res: ServerResponse) => {
          if (requestAllowed(webCtx, req, res)) void handler(req, res)
        } }), `acp-manager: ${path}`)
      }
      register('/api/acp/status', (req, res) => this.handleStatus(req, res))
      register('/api/acp/versions', (req, res) => this.handleVersions(req, res))
      register('/api/acp/install', (req, res) => this.handleInstall(webCtx, req, res))
      register('/api/acp/login-status', (req, res) => this.handleLoginStatus(login, req, res))
      webCtx.effect(() => {
        const unregister = webCtx.webServer.registerUpgrade({ path: '/api/acp/login', handler: (req, socket, head) => {
          login.handle(req, socket, head)
        } })
        return async () => { unregister(); await login.close() }
      }, 'acp-manager: login')
      for (const action of ['profile', 'connect', 'disconnect'] as const) {
        register('/api/acp/' + action, (req, res) => this.handleChange(action, req, res))
      }
    })
    ctx.effect(() => async () => {
      this.disposeController.abort()
      await Promise.allSettled([this.channels.restored, ...this.active])
      this.channels.saved.clear()
      this.busy.clear()
    }, 'acp-manager: lifecycle')
  }

  /**
   * 读取两个程序的系统 CLI、受管安装和连接能力。
   * @param signal - 可选的取消信号；取消会终止探测并拒绝调用。
   * @param lookup 只读本机、使用缓存或刷新发行元数据。
   * @returns 脱敏的程序状态与受信发行版本。
   */
  async status(signal?: AbortSignal, lookup: 'local' | 'cached' | 'refresh' = 'cached'): Promise<AcpStatusResponse> {
    await this.channels.restored
    const programs = await Promise.all(PROGRAMS.map(program => this.statusOne(program, lookup, signal)))
    return { programs }
  }

  private async versions(program: AcpManagedProgram, refresh: boolean, signal?: AbortSignal): Promise<readonly string[]> {
    if (!isSupportedPlatform()) return []
    const deadline = AbortSignal.timeout(this.config.metadataTimeoutMs)
    const lookup = signal ? AbortSignal.any([deadline, signal]) : deadline
    return this.installer.availableVersions(program, lookup, refresh).catch(() => [])
  }

  private async statusOne(
    program: AcpManagedProgram, lookup: 'local' | 'cached' | 'refresh', signal?: AbortSignal,
  ): Promise<AcpProgramStatus> {
    const versionsRequest = lookup === 'local' ? [] : this.versions(program, lookup === 'refresh', signal)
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
    const versions = await versionsRequest
    signal?.throwIfAborted()
    return {
      program,
      system,
      managed,
      availableVersions: versions,
      // 损坏或被替换的安装根必须先由 Host 修复；继续显示安装按钮只会让每次请求
      // 在写盘前失败，而且无法从浏览器区分路径权限问题。
      canInstall: canInstall() && (lookup === 'local' || versions.length > 0) && rootState !== 'invalid' && !this.busy.has(program),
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
    const saved = this.channels.saved.get(program)
    if (saved) return { state: 'connected', source: saved.info.source, version: saved.info.version,
      modelCount: saved.info.models.length, profile: saved.profile }
    if (program === 'codex' && codexAcpPath() === undefined) {
      return { state: 'blocked', reason: 'codex-adapter-unverified' }
    }
    if (system.state === 'installed') return { state: 'available', source: 'system', version: system.version }
    if (managed.state === 'ready') return { state: 'available', source: 'managed', version: managed.version }
    return { state: 'blocked', reason: 'cli-unavailable' }
  }

  private async handleVersions(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'GET') { send(res, 405, errorResponse('method-not-allowed')); return }
    const params = new URL(req.url ?? '/', 'http://localhost').searchParams
    const program = params.get('program')
    if (program !== 'codex' && program !== 'opencode') { send(res, 400, errorResponse('invalid-request')); return }
    const request = requestSignal(req, res)
    const signal = AbortSignal.any([request.signal, this.disposeController.signal])
    try {
      const availableVersions = await this.versions(program, params.get('refresh') === '1', signal)
      if (!signal.aborted) send(res, 200, { ok: true, value: { program, availableVersions } })
    } catch {
      if (!signal.aborted) send(res, 503, errorResponse('unavailable'))
    } finally {
      request.dispose()
    }
  }

  private async handleStatus(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'GET') { send(res, 405, errorResponse('method-not-allowed')); return }
    const request = requestSignal(req, res)
    const linked = linkedSignal([request.signal, this.disposeController.signal])
    const params = new URL(req.url ?? '/', 'http://localhost').searchParams
    const lookup = params.get('local') === '1' ? 'local' : params.get('refresh') === '1' ? 'refresh' : 'cached'
    try { send(res, 200, { ok: true, value: await this.status(linked.signal, lookup) }) }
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
    if (this.busy.has(body.program) || this.changing.has(body.program)) { request.dispose(); send(res, 409, errorResponse('busy')); return }
    if (!canInstall()) { request.dispose(); send(res, 409, errorResponse('blocked')); return }
    const linked = linkedSignal([request.signal, this.disposeController.signal])
    const timed = timeoutSignal(linked.signal, this.config.installTimeoutMs)
    this.busy.add(body.program)
    this.progress.set(body.program, { phase: 'preparing', percent: 0 })
    const operation = (async (): Promise<void> => {
      await this.channels.restored
      const { program, version, exact } = body
      if (!exact) {
        const versions = await this.installer.availableVersions(program, timed.signal)
        if (!versions.includes(version)) { send(res, 409, errorResponse('unsupported')); return }
      }
      await ensureInstallRoot(this.config.root)
      const old = this.channels.saved.get(program)
      let refreshed: SavedChannel | undefined
      const status = mapManaged(program, await this.installer.install(program, timed.signal, (value) => {
        this.progress.set(program, value)
      }, {
        version, exact,
        ...old?.info.source === 'managed' ? {
          verify: async (candidate) => {
            refreshed = await this.channels.discover({ program, source: 'managed', profile: old.profile }, timed.signal, candidate)
          },
        } : {},
      }))
      if (refreshed) await this.channels.publish(refreshed)
      send(res, 200, { ok: true, value: { program, managed: status } })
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

  private async handleChange(
    action: 'profile' | 'connect' | 'disconnect', req: IncomingMessage, res: ServerResponse,
  ): Promise<void> {
    if (req.method !== 'POST') { send(res, 405, errorResponse('method-not-allowed')); return }
    const request = requestSignal(req, res)
    const linked = linkedSignal([request.signal, this.disposeController.signal])
    try {
      const value = await readJson(req)
      const body = action === 'connect' ? parseChannelOptions(value)
        : action === 'profile' ? parseProfileBody(value) : parseProgramBody(value)
      if (!body) { send(res, 400, errorResponse('invalid-request')); return }
      const { program } = body
      if (this.changing.has(program) || this.busy.has(program)) { send(res, 409, errorResponse('busy')); return }
      this.changing.add(program)
      const operation = (async () => {
        linked.signal.throwIfAborted()
        if ('source' in body) {
          const saved = await this.channels.discover(body, linked.signal)
          linked.signal.throwIfAborted()
          await this.channels.publish(saved)
          return saved.info
        }
        if ('disconnect' in body) {
          await this.channels.disconnect(program)
          return { disconnected: true }
        }
        await ensureInstallRoot(this.config.root)
        return profilePaths(this.config.root, program, body.profile)
      })()
      this.active.add(operation)
      try {
        const result = await operation
        if (!linked.signal.aborted) send(res, 200, { ok: true, value: result })
      } finally {
        this.active.delete(operation)
        this.changing.delete(program)
      }
    } catch (error) {
      if (error instanceof RequestBodyTooLarge) {
        send(res, 413, errorResponse('invalid-request'))
        req.destroy()
      } else if (!linked.signal.aborted) send(res, 500, errorResponse('failed'))
    } finally {
      linked.dispose()
      request.dispose()
    }
  }

  private async handleLoginStatus(login: AcpLoginGateway, req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'POST') { send(res, 405, errorResponse('method-not-allowed')); return }
    const request = requestSignal(req, res)
    const signal = AbortSignal.any([request.signal, this.disposeController.signal, AbortSignal.timeout(this.config.connectTimeoutMs)])
    try {
      const options = parseChannelOptions(await readJson(req))
      if (!options) { send(res, 400, errorResponse('invalid-request')); return }
      if (this.busy.has(options.program) || this.changing.has(options.program)) { send(res, 409, errorResponse('busy')); return }
      const operation = login.status(options, signal)
      this.active.add(operation)
      try {
        const state = await operation
        send(res, 200, { ok: true, value: { program: options.program, state } })
      } finally { this.active.delete(operation) }
    } catch (error) {
      if (error instanceof RequestBodyTooLarge) {
        send(res, 413, errorResponse('invalid-request'))
        req.destroy()
      } else if (!request.signal.aborted) send(res, 500, errorResponse('failed'))
    } finally { request.dispose() }
  }
}

export default AcpManager
