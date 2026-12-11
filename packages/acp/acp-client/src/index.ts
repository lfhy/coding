/**
 * 一个进程对应一个远端 ACP 会话的通信客户端。
 * @module coding-acp-client
 */

import { isAbsolute } from 'node:path'
import { PROTOCOL_VERSION, type InitializeResponse, type PromptResponse, type SessionConfigOption, type SessionNotification } from '@agentclientprotocol/sdk'
import type { SubprocessHandle } from 'coding-subprocess'
import { authenticationMethods, authenticationRequest, authenticationResponse, clientCapabilities } from './auth.ts'
import { AuthStatusTracker, MAX_AUTH_STATUS_BYTES } from './auth-status.ts'
import { RpcTransport, isId } from './transport.ts'
import { configResponse, initializeResponse, notification, permissionRequest, promptResponse, sessionId, sessionResponse } from './validate.ts'
import type { AcpAuthStatus, AcpConnectOptions, AcpPromptBlock, AcpSessionId, AcpSessionInfo } from './types.ts'

export type { AcpAuthState, AcpAuthStatus, AcpClientCapabilities, AcpConnectOptions, AcpPromptBlock, AcpSessionId, AcpSessionInfo } from './types.ts'

const DEFAULT_MESSAGE_BYTES = 16 * 1024 * 1024
const MAX_MESSAGE_BYTES = 64 * 1024 * 1024
const DEFAULT_EOF_GRACE_MS = 6000
const MAX_TIMER_MS = 2_147_483_647
const MAX_PERMISSION_REQUESTS = 16
const MAX_PERMISSION_IDS = 4096

/** 一个已建立会话的通信与进程所有者；不执行远端报告的工具。 */
export class AcpSession {
  private readonly rpc: RpcTransport
  private readonly authTracker: AuthStatusTracker
  private readonly closeController = new AbortController()
  private readonly permissionControllers = new Map<AbortController, string | number | null>()
  private readonly permissionIds = new Set<string | number | null>()
  private readonly earlyUpdates: SessionNotification[] = []
  private earlyBytes = 0
  private remoteId: AcpSessionId | undefined
  private initialization: InitializeResponse | undefined
  private currentOptions: SessionConfigOption[] = []
  private busy = false
  private prompting = false
  private authQuery = false
  private disposal: Promise<void> | undefined
  private readonly lifetimeSignal: AbortSignal | undefined
  private readonly onLifetimeAbort = (): void => { void this.close().catch(() => {}) }
  private resolveClosed!: () => void
  private rejectClosed!: (error: unknown) => void

  /** 在进程树已退出后兑现；清理失败时拒绝。 */
  readonly closed = new Promise<void>((resolve, reject) => {
    this.resolveClosed = resolve
    this.rejectClosed = reject
  })

  private constructor(
    private readonly child: SubprocessHandle,
    private readonly options: AcpConnectOptions,
    private readonly maxBytes: number,
    private readonly eofGraceMs: number,
  ) {
    this.closed.catch(() => {})
    this.lifetimeSignal = options.spawnSpec.signal
    if (!child.stdin || !child.stdout) throw new Error('ACP 子进程缺少协议管道')
    this.authTracker = new AuthStatusTracker(options.onAuthStatus)
    this.rpc = new RpcTransport(child.stdout, child.stdin, maxBytes,
      (message, bytes) => { this.handleMessage(message, bytes) },
      () => { void this.close().catch(() => {}) },
    )
    void child.done.catch(() => { this.rpc.fail(new Error('ACP 子进程启动或运行失败')) })
    this.lifetimeSignal?.addEventListener('abort', this.onLifetimeAbort, { once: true })
    if (this.lifetimeSignal?.aborted) this.onLifetimeAbort()
  }

  /**
   * 启动受管进程并完成握手和会话创建或恢复；失败只在清理后拒绝。
   * @param options - spawn、工作目录、可选恢复 ID 与回调。
   * @returns 可重复发送轮次的独立会话。
   */
  static async connect(options: AcpConnectOptions): Promise<AcpSession> {
    const maxBytes = options.maxMessageBytes ?? DEFAULT_MESSAGE_BYTES
    const eofGraceMs = options.eofGraceMs ?? DEFAULT_EOF_GRACE_MS
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_MESSAGE_BYTES) throw new Error('ACP 消息字节上限无效')
    if (!Number.isSafeInteger(eofGraceMs) || eofGraceMs < 1 || eofGraceMs > MAX_TIMER_MS) throw new Error('ACP EOF 等待时间无效')
    if (!isAbsolute(options.spawnSpec.cwd)) throw new Error('ACP 工作目录必须为绝对路径')
    if (options.spawnSpec.signal?.aborted) throw new Error('ACP 会话已取消')
    const resumeId = options.sessionId === undefined ? undefined : sessionId(options.sessionId)
    const capabilities = clientCapabilities(options.clientCapabilities)
    const { signal: _signal, ...spec } = options.spawnSpec
    const child = options.spawn({ ...spec, stdio: { stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: 16384 } } })
    void child.done.catch(() => {})
    if (!child.stdin || !child.stdout) {
      await disposeChild(child, eofGraceMs)
      throw new Error('ACP 子进程缺少协议管道')
    }
    const client = new AcpSession(child, options, maxBytes, eofGraceMs)
    try {
      const rawInit = await client.rpc.request('initialize', {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: capabilities,
      })
      const init = initializeResponse(rawInit)
      if (init.protocolVersion !== PROTOCOL_VERSION) throw new Error('ACP 协议版本不受支持')
      client.initialization = init
      client.authTracker.initialize(rawInit)
      await client.authenticate(rawInit, init)
      const base = { cwd: spec.cwd, mcpServers: [] }
      if (resumeId !== undefined) {
        const method = init.agentCapabilities?.loadSession
          ? 'session/load'
          : init.agentCapabilities?.sessionCapabilities?.resume != null ? 'session/resume' : undefined
        if (!method) throw new Error('ACP 远端不支持恢复会话')
        client.remoteId = resumeId
        const response = await client.rpc.request(method, { ...base, sessionId: resumeId })
        const result = sessionResponse(method === 'session/load' ? response ?? {} : response, true)
        if (result.configOptions != null) client.currentOptions = result.configOptions
      } else {
        const result = sessionResponse(await client.rpc.request('session/new', base), false)
        if (!('sessionId' in result)) throw new Error('ACP 创建响应缺少会话标识')
        client.remoteId = sessionId(result.sessionId)
        for (const update of client.earlyUpdates) client.publishUpdate(update)
        // 响应晚于缓存的通知；若包含完整配置，以响应为准。
        if (result.configOptions != null) client.currentOptions = result.configOptions
        client.earlyUpdates.length = 0
        client.earlyBytes = 0
      }
      if (client.disposal) throw new Error('ACP 会话已关闭')
      return client
    } catch (error) {
      await client.close()
      throw error
    }
  }

  private async authenticate(rawInit: unknown, init: InitializeResponse): Promise<void> {
    const select = this.options.selectAuthentication
    if (!select) return
    const methods = authenticationMethods(rawInit)
    const ids = new Set(methods.map(method => method.id))
    const signal = this.closeController.signal
    const isClosed = (): boolean => signal.aborted
    const onAbort = Promise.withResolvers<never>()
    const abort = (): void => { onAbort.reject(new Error('ACP 会话已关闭')) }
    signal.addEventListener('abort', abort, { once: true })
    if (isClosed()) abort()
    let selected
    try {
      selected = await Promise.race([
        Promise.resolve().then(() => {
          if (isClosed()) throw new Error('ACP 会话已关闭')
          return select(structuredClone({ ...init, authMethods: methods }), signal)
        }),
        onAbort.promise,
      ])
    } catch {
      throw new Error(isClosed() ? 'ACP 会话已关闭' : 'ACP 认证选择失败')
    } finally {
      signal.removeEventListener('abort', abort)
    }
    if (isClosed()) throw new Error('ACP 会话已关闭')
    if (selected === undefined) return
    let request
    try { request = authenticationRequest(structuredClone(selected), ids) } catch { throw new Error('ACP 认证请求无效') }
    let response
    try {
      response = await this.rpc.request('authenticate', request)
    } catch {
      throw new Error(isClosed() ? 'ACP 会话已关闭' : 'ACP 认证请求失败')
    }
    if (isClosed()) throw new Error('ACP 会话已关闭')
    authenticationResponse(response)
  }

  /** 返回当前配置快照；标识只在本连接的远端命名空间内有效。 */
  get info(): AcpSessionInfo {
    if (!this.remoteId || !this.initialization) throw new Error('ACP 会话尚未就绪')
    return structuredClone({ sessionId: this.remoteId, initialize: this.initialization, configOptions: this.currentOptions })
  }

  /** 当前连接的能力与最近观察；关闭后始终恢复为不支持和未知。 */
  get authStatus(): AcpAuthStatus {
    return this.authTracker.snapshot()
  }

  /**
   * 显式查询连接级认证状态；回执和通知都不证明登录完成或凭据有效。
   * @param signal - 查询发出后中止会关闭连接并等待进程树退出。
   * @returns 最近的安全状态；查询期间的新通知优先于迟到回执。
   */
  async refreshAuthStatus(signal?: AbortSignal): Promise<AcpAuthStatus> {
    if (this.closeController.signal.aborted) throw new Error('ACP 会话已关闭')
    if (!this.authStatus.supported) throw new Error('ACP 远端不支持认证状态查询')
    if (this.authQuery) throw new Error('ACP 认证状态查询已在进行')
    if (signal?.aborted) throw new Error('ACP 认证状态查询已取消')
    this.authQuery = true
    const revision = this.authTracker.revision()
    const onAbort = (): void => { void this.close().catch(() => {}) }
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      let result: unknown
      try {
        result = await this.rpc.request('auth/status', {}, MAX_AUTH_STATUS_BYTES)
      } catch {
        if (this.disposal) await this.awaitAuthDisposal(this.disposal)
        if (signal?.aborted) throw new Error('ACP 认证状态查询已取消')
        if (this.disposal) throw new Error('ACP 会话已关闭')
        await this.publishAuthResponse(null, revision)
        throw new Error('ACP 认证状态查询失败')
      }
      if (this.disposal) {
        await this.awaitAuthDisposal(this.disposal)
        throw new Error(signal?.aborted ? 'ACP 认证状态查询已取消' : 'ACP 会话已关闭')
      }
      await this.publishAuthResponse(result, revision)
      const disposal = this.currentDisposal()
      if (disposal) {
        await this.awaitAuthDisposal(disposal)
        throw new Error(signal?.aborted ? 'ACP 认证状态查询已取消' : 'ACP 会话已关闭')
      }
      return this.authStatus
    } finally {
      signal?.removeEventListener('abort', onAbort)
      this.authQuery = false
    }
  }

  /** 异步回调期间连接可能已关闭，不能沿用 await 前的收窄。 */
  private currentDisposal(): Promise<void> | undefined { return this.disposal }

  /** 清理错误不回显底层进程提供方的原始异常。 */
  private async awaitAuthDisposal(disposal: Promise<void>): Promise<void> {
    try { await disposal } catch { throw new Error('ACP 认证状态清理失败') }
  }

  /** 回调失败时仍须完成进程清理，不传播外部异常。 */
  private async publishAuthResponse(value: unknown, revision: number): Promise<void> {
    try {
      this.authTracker.response(value, revision)
    } catch {
      await this.awaitAuthDisposal(this.close())
      throw new Error('ACP 认证状态接收方失败')
    }
  }

  private handleMessage(message: Record<string, unknown>, bytes: number): void {
    if ('id' in message) {
      if (!isId(message.id)) throw new Error('ACP 请求标识无效')
      if (message.method === 'session/request_permission') this.handlePermission(message.id, message.params)
      else this.rpc.rejectMethod(message.id)
      return
    }
    if (message.method === 'auth/status_update') {
      this.authTracker.update(message.params, bytes)
      return
    }
    if (message.method !== 'session/update') return
    const update = notification(message.params)
    if (this.remoteId === undefined) {
      const size = Buffer.byteLength(JSON.stringify(update))
      if (this.earlyBytes + size > this.maxBytes) throw new Error('ACP 初始会话更新超过字节上限')
      this.earlyBytes += size
      this.earlyUpdates.push(update)
    } else {
      this.publishUpdate(update)
    }
  }

  private publishUpdate(update: SessionNotification): void {
    if (update.sessionId !== this.remoteId || this.disposal) return
    if (update.update.sessionUpdate === 'config_option_update') this.currentOptions = structuredClone(update.update.configOptions)
    try {
      const result: unknown = this.options.onUpdate?.(structuredClone(update))
      if (result && typeof result === 'object' && 'then' in result) {
        void Promise.resolve(result).catch(() => {})
        throw new Error('会话更新回调必须同步')
      }
    } catch { throw new Error('ACP 会话更新接收方失败') }
  }

  private handlePermission(id: string | number | null, value: unknown): void {
    const cancelled = { outcome: { outcome: 'cancelled' } }
    if (this.prompting) {
      // 同一轮不能重用权限请求 ID；断开连接并撤销待审批，避免同一 ID 先拒绝又允许。
      if (this.permissionIds.has(id) || this.permissionIds.size >= MAX_PERMISSION_IDS) {
        void this.close().catch(() => {})
        return
      }
      this.permissionIds.add(id)
    }
    let request
    try { request = permissionRequest(value) } catch { this.rpc.respond(id, cancelled); return }
    const handler = this.options.requestPermission
    if (this.disposal || request.sessionId !== this.remoteId || !this.prompting
      || !handler || this.permissionControllers.size >= MAX_PERMISSION_REQUESTS) {
      this.rpc.respond(id, cancelled)
      return
    }
    const safeOptions = request.options.filter(option => option.kind === 'allow_once' || option.kind === 'reject_once')
    if (safeOptions.length === 0) { this.rpc.respond(id, cancelled); return }
    const allowedIds = new Set(safeOptions.map(option => option.optionId))
    const safeRequest = { ...request, options: safeOptions.map(option => ({ ...option })) }
    const controller = new AbortController()
    this.permissionControllers.set(controller, id)
    const onCancel = new Promise<undefined>((resolve) => {
      controller.signal.addEventListener('abort', () => { resolve(undefined) }, { once: true })
    })
    const decision = Promise.resolve().then(() => controller.signal.aborted ? undefined : handler(safeRequest, controller.signal))
    void Promise.race([decision, onCancel]).catch(() => undefined).then((optionId) => {
      if (!this.permissionControllers.delete(controller)) return
      const result = !controller.signal.aborted && optionId !== undefined && allowedIds.has(optionId)
        ? { outcome: { outcome: 'selected', optionId } }
        : cancelled
      try { this.rpc.respond(id, result) } catch { this.rpc.fail(new Error('ACP 权限回应发送失败')) }
    })
  }

  private cancelPermissions(): void {
    for (const [controller, id] of this.permissionControllers) {
      this.permissionControllers.delete(controller)
      controller.abort()
      try { this.rpc.respond(id, { outcome: { outcome: 'cancelled' } }) } catch { /* 对端已关闭。 */ }
    }
  }

  /**
   * 设置模型配置并核对完整回执；只接受已公布的模型值。
   * @param configId - 模型 select 配置的 ID。
   * @param value - 已公布的模型选项值。
   * @returns 确认后的完整配置列表。
   */
  async setModel(configId: string, value: string): Promise<readonly SessionConfigOption[]> {
    this.assertAvailable()
    const option = this.currentOptions.find(item => item.id === configId)
    if (!option || option.type !== 'select'
      || (option.category !== 'model' && !(option.category == null && option.id === 'model'))) {
      throw new Error('ACP 模型配置不存在')
    }
    const choices = option.options.flatMap(item => 'options' in item ? item.options : [item])
    if (!choices.some(item => item.value === value)) throw new Error('ACP 模型选项不存在')
    this.busy = true
    try {
      const result = configResponse(await this.rpc.request('session/set_config_option', { sessionId: this.info.sessionId, configId, value }))
      const confirmed = result.configOptions.find(item => item.id === configId)
      if (!confirmed || confirmed.type !== 'select' || confirmed.currentValue !== value
        || (confirmed.category !== 'model' && !(confirmed.category == null && confirmed.id === 'model'))) {
        throw new Error('ACP 模型切换未获确认')
      }
      this.currentOptions = result.configOptions
      return structuredClone(this.currentOptions)
    } catch (error) {
      if (this.disposal) await this.disposal
      throw error
    } finally {
      this.busy = false
    }
  }

  /**
   * 发送一轮文本或图片；同一会话同时只允许一轮。
   * @param blocks - 按顺序发送的文本及 ACP 内联图片。
   * @param signal - 中止时先发送取消，再关闭并等待进程树退出。
   * @returns 远端返回的结束原因。
   */
  async prompt(blocks: readonly AcpPromptBlock[], signal?: AbortSignal): Promise<PromptResponse> {
    this.assertAvailable()
    if (signal?.aborted) {
      await this.close()
      throw new Error('ACP 轮次已取消')
    }
    if (blocks.some(block => block.type === 'image') && !this.info.initialize.agentCapabilities?.promptCapabilities?.image) {
      throw new Error('ACP 远端不支持图片输入')
    }
    this.permissionIds.clear()
    this.busy = true
    this.prompting = true
    const onAbort = (): void => { void this.close().catch(() => {}) }
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      return promptResponse(await this.rpc.request('session/prompt', { sessionId: this.info.sessionId, prompt: blocks }))
    } catch (error) {
      if (this.disposal) await this.disposal
      if (signal?.aborted) throw new Error('ACP 轮次已取消')
      throw error
    } finally {
      signal?.removeEventListener('abort', onAbort)
      this.prompting = false
      this.busy = false
      this.cancelPermissions()
      this.permissionIds.clear()
    }
  }

  private assertAvailable(): void {
    if (this.disposal) throw new Error('ACP 会话已关闭')
    if (this.busy) throw new Error('ACP 会话已有操作进行中')
  }

  /**
   * 取消进行中的轮次、关闭标准输入并等待整棵进程树退出；可重复调用。
   * @returns 清理完成的 Promise，无法证明树退出时拒绝。
   */
  close(): Promise<void> {
    if (this.disposal) return this.disposal
    const deferred = Promise.withResolvers<void>()
    this.disposal = deferred.promise
    this.disposal.then(this.resolveClosed, this.rejectClosed)
    this.closeController.abort()
    this.authTracker.reset()
    if (this.prompting && this.remoteId) {
      try { this.rpc.notify('session/cancel', { sessionId: this.remoteId }) } catch { /* 对端已关闭。 */ }
    }
    this.cancelPermissions()
    this.lifetimeSignal?.removeEventListener('abort', this.onLifetimeAbort)
    this.rpc.fail(new Error('ACP 会话已关闭'))
    void disposeChild(this.child, this.eofGraceMs).then(deferred.resolve, deferred.reject)
    return this.disposal
  }
}

/** EOF 优先，超时后交给子进程提供方终止并证明整棵树退出。 */
async function disposeChild(child: SubprocessHandle, graceMs: number): Promise<void> {
  child.stdin?.end()
  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort() }, graceMs)
  let exited: boolean
  try {
    exited = await child.waitForExit(controller.signal)
  } catch (error) {
    child.terminate()
    throw error
  } finally {
    clearTimeout(timer)
  }
  if (!exited) {
    child.terminate()
    if (!await child.waitForExit()) throw new Error('ACP 无法确认进程树已退出')
  }
}

/**
 * 创建一个拥有独立子进程的 ACP 会话。
 * @param options - 受管进程与会话参数。
 * @returns 完成握手和创建或恢复后的会话。
 */
export function connectAcpSession(options: AcpConnectOptions): Promise<AcpSession> {
  return AcpSession.connect(options)
}
