/** 维护单台 MCP 服务的连接世代、串行工具同步和有界重连。手动检测复用存活客户端。 */

import { isDeepStrictEqual } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js'
import type { Context } from '@deepseek-ai/cordis'
import { MAX_TIMER_DELAY_MS } from 'coding-timeout'
import { createTransport } from './transport.ts'
import type { McpConnectionIssue, McpConnectionStatus, McpTestResult } from 'coding-mcp-config'
import { discoverTools, syncTools, toolInfo } from './tools.ts'
import type { ToolBridgeOptions, ToolDisposers } from './tools.ts'
import type { Config } from './index.ts'

/** Automatic reconnect policy for one MCP server connection. */
export interface ReconnectConfig {
  /** Reconnect automatically after a lost connection (default true). */
  enabled?: boolean
  /** First reconnect delay in milliseconds; doubles per consecutive failed attempt (default 500). */
  initialDelayMs?: number
  /** Backoff ceiling in milliseconds; also the uptime after which the attempt budget resets (default 30000). */
  maxDelayMs?: number
  /** Consecutive failed attempts per outage before giving up for good (default 10). */
  maxAttempts?: number
}

/** Defaults shared by the Config schema and {@link resolveReconnectPolicy}. */
export const RECONNECT_DEFAULTS: Required<ReconnectConfig> = Object.freeze({
  enabled: true,
  initialDelayMs: 500,
  maxDelayMs: 30_000,
  maxAttempts: 10,
})

// The SDK's stdio transport owns two two-second termination grace periods.
// Keep one additional second for the process-close event that proves the old
// generation is gone; timing out fails closed instead of overlapping children.
const GENERATION_CLOSE_TIMEOUT_MS = 5_000

/** Fully resolved reconnect policy captured at plugin load. */
export type ResolvedReconnectPolicy = Readonly<Required<ReconnectConfig>>

/**
 * The one explicit resolve step from raw reconnect config to the policy the
 * supervisor runs. Programmatic construction may bypass Schemastery
 * normalization, so every default and bound is re-judged here — misconfiguration
 * fails the plugin instance at load.
 *
 * @param config - Raw `reconnect` config; omission uses the defaults.
 * @param path - Diagnostic prefix naming the config location in thrown messages.
 * @returns The frozen resolved policy.
 */
export function resolveReconnectPolicy(config: ReconnectConfig | undefined, path: string): ResolvedReconnectPolicy {
  if (config !== undefined) {
    for (const key of Object.keys(config)) {
      if (!Object.hasOwn(RECONNECT_DEFAULTS, key)) throw new Error(`${path}.${key} is not a reconnect option`)
    }
  }
  const enabled = config?.enabled ?? RECONNECT_DEFAULTS.enabled
  const initialDelayMs = config?.initialDelayMs ?? RECONNECT_DEFAULTS.initialDelayMs
  const maxDelayMs = config?.maxDelayMs ?? RECONNECT_DEFAULTS.maxDelayMs
  const maxAttempts = config?.maxAttempts ?? RECONNECT_DEFAULTS.maxAttempts
  /* jscpd:ignore-start — domain-specific delay validation parallels llm retry-policy; not extractable */
  if (!Number.isFinite(initialDelayMs) || initialDelayMs <= 0 || initialDelayMs > MAX_TIMER_DELAY_MS) {
    throw new Error(`${path}.initialDelayMs must be a positive finite number no greater than ${MAX_TIMER_DELAY_MS}`)
  }
  if (!Number.isFinite(maxDelayMs) || maxDelayMs <= 0 || maxDelayMs > MAX_TIMER_DELAY_MS) {
    throw new Error(`${path}.maxDelayMs must be a positive finite number no greater than ${MAX_TIMER_DELAY_MS}`)
  }
  if (initialDelayMs > maxDelayMs) {
    throw new Error(`${path}.initialDelayMs must be less than or equal to maxDelayMs`)
  }
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new Error(`${path}.maxAttempts must be a positive integer`)
  }
  /* jscpd:ignore-end */
  return Object.freeze({ enabled, initialDelayMs, maxDelayMs, maxAttempts })
}

/** 首轮连接结果供插件决定是否拒绝启动，不跨越 RPC 边界。 */
export interface ConnectionOutcome {
  /** 首轮连接或工具同步失败的原始错误。 */
  error?: unknown
}

/**
 * 从当前连接状态返回检测结果。取消或世代切换不能复用上一轮的成功。
 */
function testResult(status: McpConnectionStatus): McpTestResult {
  if (status.state === 'connected') return { ok: true, tools: status.tools }
  return { ok: false, issue: 'issue' in status ? status.issue : 'unavailable' }
}

function interrupted(signal: AbortSignal): Extract<McpTestResult, { ok: false }> {
  return { ok: false, issue: signal.reason instanceof Error && signal.reason.name === 'TimeoutError' ? 'timeout' : 'unavailable' }
}

/** 只提供资源或提示词的服务器没有 tools/list。手动检测时仍需确认现有连接能响应。 */
async function readCatalog(client: Client, serverName: string, signal?: AbortSignal): ReturnType<typeof discoverTools> {
  if (client.getServerCapabilities()?.tools) return discoverTools(client, serverName, signal)
  if (signal) await client.ping({ signal })
  return new Map()
}

/**
 * 仅供停用的配置做一次握手和工具发现，不经过注册表，也不启动重连。
 * @param config - Host 从已保存的配置解析出的传输选项。
 * @param signal - 本次检测的取消信号。
 * @returns 服务端的工具清单或不含远程错误原文的诊断。
 */
export async function probeConnection(config: Config, signal: AbortSignal): Promise<McpTestResult> {
  const client = new Client({ name: 'dsh-mcp-client', version: '0.0.1' }, { capabilities: {} })
  let issue: McpConnectionIssue = 'connect'
  try {
    signal.throwIfAborted()
    await client.connect(createTransport(config), { signal })
    if (client.getServerCapabilities()?.tools) issue = 'tools'
    const tools = await readCatalog(client, config.serverName, signal)
    return { ok: true, tools: toolInfo(tools) }
  } catch {
    return signal.aborted ? interrupted(signal) : { ok: false, issue }
  } finally {
    await client.close().catch(() => undefined)
  }
}

/** 同一实例的实时状态、显式检测和关闭入口。 */
export interface ConnectionHandle {
  /** 首次握手和同步结束，失败时带原始错误供启动流程处理。 */
  ready: Promise<ConnectionOutcome>
  /** @returns 当前世代的状态，重连期间不报告旧工具。 */
  snapshot(): McpConnectionStatus
  /**
   * 复用已建立的传输重读工具目录，退避中的连接提前重试。
   * @param signal - 取消本次检测，不关闭正常工作的连接。
   * @returns 本次读取或建连的结果。
   */
  test(signal: AbortSignal): Promise<McpTestResult>
  /** @returns 停止重连、关闭传输并清理工具后完成。 */
  dispose(): Promise<void>
}

/**
 * 启动并维护一台服务器的 MCP 客户端。
 * @param ctx - 持有工具注册表和日志的上下文。
 * @param config - 连接选项。
 * @param policy - 已校验的重连策略。
 * @param onChange - 状态或工具列表变化时通知所属管理器。
 * @returns 连接的状态与生命周期句柄。
 */
export function startConnection(
  ctx: Context, config: Config, policy: ResolvedReconnectPolicy, onChange?: () => void,
): ConnectionHandle {
  const label = `mcp-client(${config.serverName})`
  const opts: ToolBridgeOptions = {
    registrationFailure: 'contain',
    serverName: config.serverName,
    toolCallTimeoutMs: config.toolCallTimeoutMs,
  }
  // 只有启动阶段按 failOnStartupError 决定是否将注册冲突传给插件装配方。
  const startupOpts: ToolBridgeOptions = config.failOnStartupError
    ? { ...opts, registrationFailure: 'throw' }
    : opts

  let disposed = false
  let client: Client | undefined
  let initialized: Client | undefined
  let clientClosed: Promise<void> | undefined
  let disposers: ToolDisposers = new Map()
  let catalog: Awaited<ReturnType<typeof discoverTools>> | undefined
  let reconnectTimer: NodeJS.Timeout | undefined
  let failedAttempts = 0
  let connectedAt: number | undefined
  let firstAttemptError: unknown
  let restartBlocked = false
  let status: McpConnectionStatus = { state: 'connecting' }
  const isCurrent = (generation: Client): boolean => !disposed && client === generation

  function publish(next: McpConnectionStatus): void {
    if (disposed || isDeepStrictEqual(status, next)) return
    status = next
    onChange?.()
  }

  // 首轮发现、目录通知与用户测试共用队列。跨越网络读取后再次判断世代，
  // 防止刚断开的客户端把旧目录登记到已经重建的连接上。
  let syncChain: Promise<void> = Promise.resolve()
  function enqueueSync(generation: Client, syncOpts: ToolBridgeOptions = opts, signal?: AbortSignal): Promise<void> {
    const run = syncChain.then(async () => {
      if (!isCurrent(generation)) return
      const next = await readCatalog(generation, config.serverName, signal)
      if (!isCurrent(generation) || initialized !== generation || signal?.aborted) return
      if (!isDeepStrictEqual(catalog, next)) {
        disposers = await syncTools(generation, ctx, syncOpts, disposers, next)
        if (!isCurrent(generation)) return
        if (disposers.size !== next.size) {
          catalog = undefined
          publish({ state: 'failed', issue: 'conflict' })
          return
        }
        catalog = next
      }
      publish({ state: 'connected', tools: toolInfo(next) })
    })
    syncChain = run.catch(() => {})
    return run
  }

  function generationDown(generation: Client, issue: McpConnectionIssue = 'closed'): void {
    if (!isCurrent(generation)) return
    client = undefined
    initialized = undefined
    clientClosed = undefined
    catalog = undefined
    scheduleReconnect(issue)
  }

  /** 等待传输关闭，超时后禁止并行启动另一个子进程。 */
  function waitForClose(closed: Promise<void>): Promise<boolean> {
    return new Promise((resolve) => {
      const timeout = setTimeout(() => { resolve(false) }, GENERATION_CLOSE_TIMEOUT_MS)
      timeout.unref()
      void closed.then(() => {
        clearTimeout(timeout)
        resolve(true)
      })
    })
  }

  function scheduleReconnect(issue: McpConnectionIssue): void {
    const lostEstablishedConnection = connectedAt !== undefined
    if (!policy.enabled) {
      publish({ state: 'failed', issue })
      const message = lostEstablishedConnection
        ? 'connection lost and reconnect is disabled — registered tools will fail until an HMR reload or Host restart'
        : 'connection failed and reconnect is disabled — no tools were registered; reload the plugin or restart the Host to connect'
      ctx.logger.error(`${label}: ${message}`)
      return
    }
    // 一个稳定运行窗口结束后重置重试预算，避免反复崩溃的进程无限重启。
    if (connectedAt !== undefined && Date.now() - connectedAt >= policy.maxDelayMs) failedAttempts = 0
    connectedAt = undefined
    failedAttempts += 1
    if (failedAttempts > policy.maxAttempts) {
      publish({ state: 'failed', issue })
      // 放弃时在同步队列里撤销工具，避免与正在提交的新目录交错。
      syncChain = syncChain.then(() => {
        for (const dispose of disposers.values()) dispose()
        disposers = new Map()
      })
      ctx.logger.error(`${label}: giving up after ${policy.maxAttempts} consecutive failed reconnect attempts — tools unregistered; reload the plugin or restart the Host to reconnect`)
      return
    }
    publish({ state: 'reconnecting', issue })
    const delayMs = Math.min(policy.maxDelayMs, policy.initialDelayMs * 2 ** (failedAttempts - 1))
    const action = lostEstablishedConnection ? 'connection lost; reconnecting' : 'connection failed; retrying'
    ctx.logger.warn(`${label}: ${action} in ${delayMs}ms (attempt ${failedAttempts}/${policy.maxAttempts})`)
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined
      settling = connectGeneration(false)
    }, delayMs)
    // 重连等待本身不应阻止进程退出。
    reconnectTimer.unref()
  }

  /** 每轮独占一个 SDK 客户端和传输，关闭旧世代后才可以重试。 */
  async function connectGeneration(startup: boolean): Promise<void> {
    const generation = new Client(
      { name: 'dsh-mcp-client', version: '0.0.1' },
      { capabilities: {} },
    )
    const closed: PromiseWithResolvers<void> = Promise.withResolvers()
    let issue: McpConnectionIssue = 'connect'
    let attemptSettled = false
    let closeObserved = false
    const hasClosed = (): boolean => closeObserved
    client = generation
    clientClosed = closed.promise
    generation.onclose = () => {
      closeObserved = true
      if (initialized === generation) initialized = undefined
      closed.resolve()
      // 握手中的关闭由本轮建连处理，握手完成后由关闭通知决定是否重连。
      if (attemptSettled) generationDown(generation)
    }
    // 首轮同步期间收到的目录变化也要排队。
    generation.setNotificationHandler(
      ToolListChangedNotificationSchema,
      async () => {
        if (!isCurrent(generation)) return
        ctx.logger.info(`${label}: tool list changed, re-syncing`)
        try {
          await enqueueSync(generation)
        } catch (error) {
          // 旧工具仍由注册表持有，但此时无法确认服务器的最新目录。
          if (isCurrent(generation)) publish({ state: 'failed', issue: 'tools' })
          if (!disposed) ctx.logger.error(`${label}: tool re-sync failed: ${String(error)}`)
        }
      },
    )
    try {
      await generation.connect(createTransport(config))
      if (hasClosed()) {
        attemptSettled = true
        generationDown(generation)
        return
      }
      if (!isCurrent(generation)) return
      initialized = generation
      issue = 'tools'
      await enqueueSync(generation, startup ? startupOpts : opts)
    } catch (error) {
      if (firstAttemptError === undefined) firstAttemptError = error
      // 只允许仍持有连接的实例报告故障。
      if (isCurrent(generation)) ctx.logger.warn(`${label}: connection attempt failed: ${String(error)}`)
      try { await generation.close() } catch { /* 传输可能已经关闭。 */ }
      const quiesced = hasClosed() || await waitForClose(closed.promise)
      attemptSettled = true
      if (!isCurrent(generation)) return
      if (!quiesced) {
        restartBlocked = true
        publish({ state: 'failed', issue })
        client = undefined
        clientClosed = undefined
        ctx.logger.error(`${label}: failed generation did not close within ${GENERATION_CLOSE_TIMEOUT_MS}ms — reconnect stopped to avoid overlapping server processes; reload the plugin or restart the Host to retry`)
        return
      }
      generationDown(generation, issue)
      return
    }
    attemptSettled = true
    if (hasClosed()) {
      generationDown(generation)
      return
    }
    if (!isCurrent(generation)) return
    connectedAt = Date.now()
    if (failedAttempts > 0) ctx.logger.info(`${label}: reconnected and re-synced tools (attempt ${failedAttempts}/${policy.maxAttempts})`)
  }

  // 正在握手的世代由实例管理，关闭面板只能取消等待，不能打断正常启动。
  let settling = connectGeneration(true)
  const ready: Promise<ConnectionOutcome> = settling.then(() => {
    if (client !== undefined) return {}
    return { error: firstAttemptError ?? new Error(`${label}: initial connection failed`) }
  })

  async function check(signal: AbortSignal): Promise<McpTestResult> {
    if (disposed || restartBlocked) return { ok: false, issue: 'unavailable' }
    const current = client
    if (current !== undefined && connectedAt !== undefined) {
      try {
        await enqueueSync(current, opts, signal)
      } catch {
        if (signal.aborted) return interrupted(signal)
        const issue = current.getServerCapabilities()?.tools ? 'tools' : 'connect'
        if (isCurrent(current)) publish({ state: 'failed', issue })
        return { ok: false, issue }
      }
      if (!isCurrent(current)) return { ok: false, issue: 'closed' }
    } else {
      if (current === undefined) {
        clearTimeout(reconnectTimer)
        reconnectTimer = undefined
        failedAttempts = 0
        connectedAt = undefined
        publish({ state: 'connecting' })
        settling = connectGeneration(false)
      }
      await settling
    }
    return testResult(status)
  }

  return {
    ready,
    snapshot: () => disposed ? { state: 'disabled' } : status,
    async test(signal) {
      if (signal.aborted) return interrupted(signal)
      const aborted: PromiseWithResolvers<McpTestResult> = Promise.withResolvers()
      const cancel = (): void => {
        const result = interrupted(signal)
        if (result.issue === 'timeout' && status.state === 'connected') {
          publish({ state: 'failed', issue: 'timeout' })
        }
        aborted.resolve(result)
      }
      signal.addEventListener('abort', cancel, { once: true })
      try {
        return await Promise.race([check(signal), aborted.promise])
      } finally {
        signal.removeEventListener('abort', cancel)
      }
    },
    async dispose(): Promise<void> {
      disposed = true
      if (reconnectTimer !== undefined) {
        clearTimeout(reconnectTimer)
        reconnectTimer = undefined
      }
      const current = client
      const currentClosed = clientClosed
      client = undefined
      initialized = undefined
      clientClosed = undefined
      if (current !== undefined) {
        try { await current.close() } catch { /* 传输可能已经关闭。 */ }
        if (currentClosed !== undefined && !await waitForClose(currentClosed)) {
          ctx.logger.error(`${label}: generation did not close within ${GENERATION_CLOSE_TIMEOUT_MS}ms during disposal — server shutdown may be incomplete`)
        }
      }
      // 等待所有可能提交工具的任务结束，再清理最后的注册。
      await settling
      await syncChain
      for (const dispose of disposers.values()) dispose()
      disposers = new Map()
    },
  }
}
