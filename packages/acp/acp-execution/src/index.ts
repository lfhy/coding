/**
 * 将 `coding-agent` 的 AcpExecution 契约适配到 `coding-acp-client`。
 *
 * 本包只拥有 Provider 和事件映射：连接创建、程序启动、认证、图片读取
 * 与权限决定全部由可信 Host owner 通过回调注入。连接按 Agent 和目标隔离，
 * 同一连接可顺序复用，但每次提示词都会替换当前 handler。
 * @module coding-acp-execution
 */

import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { isDeepStrictEqual } from 'node:util'
import type { SessionNotification, PromptResponse } from '@agentclientprotocol/sdk'
import type {
  AcpExecution,
  AcpExecutionChannel,
  AcpPromptInput,
  Agent,
  AcpMessageIdentity,
} from 'coding-agent'
import {
  ACP_MESSAGE_MAX_DELTAS,
  ACP_PROMPT_EVENT_MAX_COUNT,
  ACP_PROMPT_EVENT_MAX_BYTES,
  ACP_PROMPT_MAX_MESSAGES,
  ACP_PROMPT_OUTPUT_MAX_BYTES,
  parseAcpEventData,
} from 'coding-agent'
import type { SessionEvent, TurnEndReason } from 'coding-session'
import type { SessionPersistence } from 'coding-session-persistence'
import { MessageId } from 'coding-llm'
import { mapAcpPrompt } from './content.ts'
import type {
  AcpExecutionConfig,
  AcpExecutionConnection,
  AcpExecutionTarget,
  AcpPermissionHandler,
} from './types.ts'

import type {} from 'coding-agent'
import type {} from 'coding-session-persistence'

export type {
  AcpExecutionConfig,
  AcpExecutionConnection,
  AcpExecutionConnector,
  AcpExecutionTarget,
  AcpInlineImage,
  AcpPermissionHandler,
  ResolveAcpImage,
} from './types.ts'

export { mapAcpPrompt } from './content.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 可选的 ACP 外部执行提供方；缺席时核心循环不会回退到本地模型。 */
    acpExecution: AcpExecution
  }
}

/** Loader 只接受可信回调；不声明路径、凭据或可序列化安装选项。 */
export const Config: z<AcpExecutionConfig> = z.object({
  connector: z.any().required(),
  resolveImage: z.any().required(),
  requestPermission: z.any(),
})

interface PromptHandler {
  readonly onUpdate: (notification: SessionNotification) => void
  readonly requestPermission: AcpPermissionHandler
}

interface ConnectionEntry {
  readonly agent: Agent
  readonly key: string
  readonly connectionId: AcpExecutionTarget['connectionId']
  retiring: boolean
  readonly connectController: AbortController
  ready: Promise<AcpExecutionConnection>
  connection: AcpExecutionConnection | undefined
  current: PromptHandler | undefined
  closed: boolean
  closePromise: Promise<void> | undefined
}

interface QueuedGroup {
  readonly kind: 'remote' | 'unknown'
  readonly remoteMessageId?: string
  readonly texts: string[]
}

interface OutputState {
  readonly identity: AcpMessageIdentity
  deltaCount: number
}

const STOP_OUTCOME: Readonly<Record<PromptResponse['stopReason'], 'completed' | 'max-tokens' | undefined>> = {
  end_turn: 'completed',
  max_tokens: 'max-tokens',
  max_turn_requests: undefined,
  refusal: undefined,
  cancelled: undefined,
}

function keyOf(target: AcpExecutionTarget): string {
  return JSON.stringify([target.connectionId, target.modelId, target.reasoningEffort ?? null])
}

function abortError(): Error {
  return new Error('ACP 外部请求已取消')
}

function checkAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError()
}

function genericError(message: string): Error {
  return new Error(message)
}

/** 与 coding-agent 的事件预算保持相同的最坏信封估算。 */
function eventBytes(type: string, data: unknown): number {
  return Buffer.byteLength(JSON.stringify({
    type, seq: Number.MAX_SAFE_INTEGER, time: -Number.MAX_SAFE_INTEGER, data,
  }), 'utf8') + 1
}

/** 预留一条消息投影的完整包装，避免远端输出回传后才发现预算不足。 */
function messageBaseBytes(identity: AcpMessageIdentity): number {
  return Buffer.byteLength(JSON.stringify({
    ...identity,
    startSeq: Number.MAX_SAFE_INTEGER,
    endSeq: Number.MAX_SAFE_INTEGER,
    text: '',
    status: 'interrupted',
  }), 'utf8') + 1
}

/** coding-agent 的输出预算按 JSON 文本值（去掉引号）累计增量。 */
function outputDeltaBytes(text: string): number {
  return Buffer.byteLength(JSON.stringify(text), 'utf8') - 2
}

function assertConnection(value: unknown): asserts value is AcpExecutionConnection {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw genericError('ACP connector 返回了无效连接')
  }
  const session = (value as { readonly session?: unknown }).session
  if (typeof session !== 'object' || session === null || Array.isArray(session)
    || typeof (session as { readonly prompt?: unknown }).prompt !== 'function'
    || typeof (session as { readonly close?: unknown }).close !== 'function') {
    throw genericError('ACP connector 返回了无效连接')
  }
}

type TextAgentChunk = Extract<SessionNotification['update'], { sessionUpdate: 'agent_message_chunk' }> & {
  content: { type: 'text'; text: string }
}

function isTextNotification(
  notification: SessionNotification,
): notification is SessionNotification & { update: TextAgentChunk } {
  return notification.update.sessionUpdate === 'agent_message_chunk'
    && notification.update.content.type === 'text'
    && typeof notification.update.content.text === 'string'
    && notification.update.content.text.isWellFormed()
}

function localMessageId(turn: number, promptIndex: number, index: number): string {
  return `acp-local:${turn}:${promptIndex}:${index}`
}

function closeReason(stopReason: PromptResponse['stopReason']): 'completed' | 'interrupted' {
  return stopReason === 'end_turn' || stopReason === 'max_tokens' ? 'completed' : 'interrupted'
}

/**
 * 将多个取消信号合并为连接创建期信号；连接建立后解除监听，避免首个
 * 提示词的 signal 绑死可复用连接的后续提示词。
 */
function linkedSignal(signals: readonly AbortSignal[]): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController()
  const abort = (): void => { if (!controller.signal.aborted) controller.abort() }
  for (const signal of signals) {
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
  }
  return {
    signal: controller.signal,
    dispose: () => {
      for (const signal of signals) signal.removeEventListener('abort', abort)
    },
  }
}

/**
 * ACP 执行 Provider。
 *
 * 连接回调只在构造时传给 connector 一次；内部稳定转发器读取可变的
 * `current`，因此连接复用时不会捕获上一轮的输出或权限 handler。
 */
export class AcpExecutionProvider extends Service implements AcpExecution {
  static Config = Config

  /** 与连接生命周期一致的外部模型目录。 */
  get channels(): readonly AcpExecutionChannel[] { return this.config.connector.channels?.() ?? [] }

  private readonly connections = new Map<Agent, Map<string, ConnectionEntry>>()

  constructor(ctx: Context, public readonly config: AcpExecutionConfig) {
    super(ctx, 'acpExecution')
    if (typeof config.connector.connect !== 'function' || typeof config.resolveImage !== 'function') {
      throw new TypeError('ACP 执行配置必须提供 connector.connect 和 resolveImage 回调')
    }
    if (config.requestPermission !== undefined && typeof config.requestPermission !== 'function') {
      throw new TypeError('ACP 权限回调无效')
    }
    ctx.on('agent/disposed', ({ agent }) => { void this.closeAgentConnections(agent) })
    ctx.effect(() => async () => { await this.closeAll() }, 'acp-execution.connections')
  }

  /**
   * 发送一个已经由核心循环记录的 ACP 提示词。
   *
   * @param input - Agent、目标、冻结消息和取消信号。
   * @returns 仅返回 ACP `end_turn` 或 `max_tokens` 的核心轮次原因。
   * @throws 持久化、内容映射、远端协议、取消或清理失败；错误不包含底层详情。
   */
  async runPrompt(input: AcpPromptInput): Promise<Extract<TurnEndReason, { kind: 'completed' | 'max-tokens' }>> {
    checkAborted(input.signal)
    let mapped: Awaited<ReturnType<typeof mapAcpPrompt>>
    try {
      mapped = await mapAcpPrompt(input.messages, this.config.resolveImage, input.signal)
    } catch (error) {
      if (input.signal.aborted) throw abortError()
      if (error instanceof Error && error.message.startsWith('ACP ')) throw error
      throw genericError('ACP 提示词内容无效，未发送远端请求')
    }

    // 在建立外部连接前先确认会话具备真实持久化后端，避免失败请求启动
    // 外部进程或触发认证副作用。
    this.requirePersistence(input)
    const entry = await this.getConnection(input)
    if (entry.closed) throw genericError('ACP 连接已关闭')
    if (entry.current !== undefined) {
      throw genericError('ACP 连接已有提示词进行中')
    }
    const requestPermission: AcpPermissionHandler = async (request, signal) =>
      this.config.requestPermission?.(request, signal, input.agent, input.target)
    // 在任何异步持久化步骤前占用连接，避免同一 Agent/目标的并发调用
    // 同时通过 current 检查，随后交叉发送两轮提示词。
    const reservation: PromptHandler = {
      onUpdate: (notification) => {
        if (notification.update.sessionUpdate === 'agent_message_chunk') {
          throw genericError('ACP 连接已有提示词进行中')
        }
      },
      requestPermission,
    }
    entry.current = reservation

    let remoteSessionId: string
    let promptEvent: SessionEvent<'acp/prompt'>
    let promptEventBytes = 0
    try {
      remoteSessionId = this.remoteSessionId(entry)
      const promptData = parseAcpEventData('acp/prompt', {
        turn: input.turn,
        promptIndex: input.promptIndex,
        connectionId: input.target.connectionId,
        modelId: input.target.modelId,
        remoteSessionId,
        content: mapped.content,
      })
      promptEventBytes = eventBytes('acp/prompt', promptData)
      const completionBytes = eventBytes('acp/prompt-completed', {
        turn: input.turn,
        promptIndex: input.promptIndex,
        // `max-tokens` 是两个允许结果中编码长度较长的一项。
        outcome: 'max-tokens',
      })
      if (promptEventBytes + completionBytes > ACP_PROMPT_EVENT_MAX_BYTES) {
        throw new Error('ACP 提示词事件超过累计字节上限')
      }
      promptEvent = input.agent.session.append('acp/prompt', promptData)
    } catch {
      await this.dropConnection(entry)
      throw genericError('ACP 提示词无法记录，未发送远端请求')
    }

    try {
      await this.checkpointPrompt(input, promptEvent)
    } catch (error) {
      await this.dropConnection(entry)
      throw error
    }

    const queue: QueuedGroup[] = []
    let lastGroup: QueuedGroup | undefined
    let queuedOutputBytes = 2
    let queuedEventBytes = promptEventBytes + eventBytes('acp/prompt-completed', {
      turn: input.turn,
      promptIndex: input.promptIndex,
      outcome: 'max-tokens',
    })
    // 按最终事件计数（包括每条消息的 start/end），并预留完成事件，确保
    // 成功排空后不会在 core 的提示词事件总数检查处才发现超限。
    let queuedEventCount = 1
    const handler: PromptHandler = {
      onUpdate: (notification) => {
        if (notification.sessionId !== remoteSessionId) {
          throw genericError('ACP 收到不属于当前远端会话的更新')
        }
        if (!isTextNotification(notification)) {
          throw genericError('ACP 仅支持文本 agent_message_chunk 更新')
        }
        const update = notification.update
        const remoteMessageId = typeof update.messageId === 'string' && update.messageId.length > 0
          ? update.messageId
          : undefined
        if (remoteMessageId !== undefined && remoteMessageId.length > 1024) {
          throw genericError('ACP 消息身份超过长度上限')
        }
        let group: QueuedGroup
        let groupStarted = false
        if (remoteMessageId === undefined) {
          // ACP 不保证每个块都有 messageId；只把同一段连续的未知身份块
          // 合并，遇到已知身份后下一段未知块必须开启新的本地消息。
          if (lastGroup?.kind === 'unknown') {
            group = lastGroup
          } else {
            if (queue.length >= ACP_PROMPT_MAX_MESSAGES) throw genericError('ACP 输出消息数超过上限')
            group = { kind: 'unknown', texts: [] }
            groupStarted = true
          }
        } else if (lastGroup?.kind === 'remote' && lastGroup.remoteMessageId === remoteMessageId) {
          group = lastGroup
        } else {
          if (queue.length >= ACP_PROMPT_MAX_MESSAGES) throw genericError('ACP 输出消息数超过上限')
          group = { kind: 'remote', remoteMessageId, texts: [] }
          groupStarted = true
        }
        if (group.texts.length >= ACP_MESSAGE_MAX_DELTAS) {
          throw genericError('ACP 输出增量数超过上限')
        }
        const groupIndex = groupStarted ? queue.length : queue.length - 1
        const identity: AcpMessageIdentity = {
          turn: input.turn,
          promptIndex: input.promptIndex,
          messageId: MessageId(localMessageId(input.turn, input.promptIndex, groupIndex)),
        }
        const deltaIndex = group.texts.length
        const deltaData = { ...identity, index: deltaIndex, text: update.content.text }
        const additionalEvents = groupStarted ? 3 : 1
        if (queuedEventCount + additionalEvents + 1 > ACP_PROMPT_EVENT_MAX_COUNT) {
          throw genericError('ACP 输出事件数超过上限')
        }
        const additionalEventBytes = eventBytes('acp/message-delta', deltaData)
          + (groupStarted
            ? eventBytes('acp/message-start', identity) + eventBytes('acp/message-end', {
              ...identity,
              deltaCount: ACP_MESSAGE_MAX_DELTAS,
              reason: 'interrupted',
            })
            : 0)
        const outputBytes = queuedOutputBytes
          + (groupStarted ? messageBaseBytes(identity) : 0)
          + outputDeltaBytes(update.content.text)
        if (outputBytes > ACP_PROMPT_OUTPUT_MAX_BYTES) {
          throw genericError('ACP 输出超过字节上限')
        }
        if (queuedEventBytes + additionalEventBytes > ACP_PROMPT_EVENT_MAX_BYTES) {
          throw genericError('ACP 输出事件累计字节超过上限')
        }
        if (groupStarted) {
          queue.push(group)
        }
        lastGroup = group
        queuedEventCount += additionalEvents
        queuedEventBytes += additionalEventBytes
        queuedOutputBytes = outputBytes
        group.texts.push(update.content.text)
      },
      requestPermission,
    }
    entry.current = handler

    let response: PromptResponse
    let outputAttempted = false
    try {
      checkAborted(input.signal)
      const connection = entry.connection
      if (connection === undefined) throw genericError('ACP 连接不存在')
      response = await connection.session.prompt(mapped.blocks, input.signal)
      checkAborted(input.signal)
      const outcome = STOP_OUTCOME[response.stopReason]
      if (outcome === undefined) throw genericError('ACP 远端未返回可确认的完成原因')
      outputAttempted = true
      try {
        this.drainOutput(input, queue, closeReason(response.stopReason))
      } catch {
        throw genericError('ACP 输出事件无法记录，未确认远端完成')
      }
      input.agent.session.append('acp/prompt-completed', {
        turn: input.turn,
        promptIndex: input.promptIndex,
        outcome,
      })
      return { kind: outcome }
    } catch (error) {
      if (entry.current === handler) entry.current = undefined
      let outputError: Error | undefined
      if (!outputAttempted) {
        try {
          this.drainOutput(input, queue, 'interrupted')
        } catch {
          outputError = genericError('ACP 输出事件无法记录，未确认远端完成')
        }
      }
      await this.dropConnection(entry)
      if (outputError !== undefined) throw outputError
      if (input.signal.aborted) throw abortError()
      if (error instanceof Error && [
        'ACP 远端未返回可确认的完成原因',
        'ACP 输出事件无法记录，未确认远端完成',
      ].includes(error.message)) throw error
      throw genericError('ACP 外部请求失败，未确认远端完成')
    } finally {
      if (entry.current === handler) entry.current = undefined
      if (entry.retiring) await this.dropConnection(entry)
    }
  }

  private async getConnection(input: AcpPromptInput): Promise<ConnectionEntry> {
    const key = keyOf(input.target)
    let byTarget = this.connections.get(input.agent)
    if (byTarget === undefined) {
      byTarget = new Map()
      this.connections.set(input.agent, byTarget)
    }
    const existing = byTarget.get(key)
    if (existing !== undefined) {
      if (existing.closed) throw genericError('ACP 连接已关闭')
      try {
        await existing.ready
        return existing
      } catch {
        await this.dropConnection(existing)
        if (input.signal.aborted) throw abortError()
        throw genericError('ACP 连接失败，未发送远端请求')
      }
    }

    const entry: ConnectionEntry = {
      agent: input.agent,
      connectionId: input.target.connectionId,
      retiring: false,
      key,
      connectController: new AbortController(),
      ready: Promise.resolve(undefined as never),
      connection: undefined,
      current: undefined,
      closed: false,
      closePromise: undefined,
    }
    byTarget.set(key, entry)
    entry.ready = this.connect(entry, input)
    try {
      await entry.ready
      return entry
    } catch {
      await this.dropConnection(entry)
      if (input.signal.aborted) throw abortError()
      throw genericError('ACP 连接失败，未发送远端请求')
    }
  }

  private async connect(entry: ConnectionEntry, input: AcpPromptInput): Promise<AcpExecutionConnection> {
    const linked = linkedSignal([input.signal, entry.connectController.signal])
    try {
      const connection: unknown = await this.config.connector.connect({
        target: input.target,
        agent: input.agent,
        onUpdate: (notification) => {
          const current = entry.current
          // 会话建立或轮次结束后的配置、计划等生命周期通知不属于模型
          // 输出，不写入当前会话。连接尚未返回时还可能交付 session/load
          // 的历史更新，这些更新由 connector 的恢复逻辑负责，不属于当前提示词。
          if (current === undefined) {
            if (entry.connection === undefined) return
            if (notification.update.sessionUpdate === 'agent_message_chunk') {
              throw genericError('ACP 更新不属于当前提示词')
            }
            return
          }
          current.onUpdate(notification)
        },
        requestPermission: async (request, signal) => {
          const current = entry.current
          if (current === undefined) return undefined
          try {
            return await current.requestPermission(request, signal)
          } catch {
            return undefined
          }
        },
        signal: linked.signal,
      })
      assertConnection(connection)
      if (entry.closed || linked.signal.aborted) {
        await this.closeConnection(connection)
        throw linked.signal.aborted ? abortError() : genericError('ACP 连接已关闭')
      }
      entry.connection = connection
      return connection
    } catch {
      throw genericError('ACP 连接失败，未发送远端请求')
    } finally {
      linked.dispose()
    }
  }

  private remoteSessionId(entry: ConnectionEntry): string {
    try {
      const connection = entry.connection
      if (connection === undefined) throw new Error()
      const value: unknown = connection.session.info.sessionId
      if (typeof value !== 'string' || value.length === 0 || !value.isWellFormed()) throw new Error()
      return value
    } catch {
      throw genericError('ACP 连接缺少远端会话标识')
    }
  }

  private async checkpointPrompt(input: AcpPromptInput, expected: SessionEvent<'acp/prompt'>): Promise<void> {
    checkAborted(input.signal)
    const persistence = this.requirePersistence(input)
    try {
      if (!await input.agent.ctx.sessions.flush(input.agent.session)) {
        throw new Error()
      }
      checkAborted(input.signal)
      const stored = await persistence.readFrom(input.agent.session.id, expected.seq, input.signal)
      checkAborted(input.signal)
      if (stored.events.length === 0 || !isDeepStrictEqual(stored.events[0], expected)) throw new Error()
    } catch {
      if (input.signal.aborted) throw abortError()
      throw genericError('ACP 提示词未完成持久化核验，未发送远端请求')
    }
  }

  private requirePersistence(input: AcpPromptInput): SessionPersistence {
    if (input.agent.session.transient) {
      throw genericError('ACP 需要真实持久化会话，临时会话不会发送远端请求')
    }
    let persistence: SessionPersistence | undefined
    try {
      persistence = input.agent.ctx.get('sessionPersistence')
    } catch {
      persistence = undefined
    }
    if (persistence === undefined || typeof persistence.readFrom !== 'function') {
      throw genericError('ACP 需要真实持久化后端，未发送远端请求')
    }
    return persistence
  }

  private drainOutput(
    input: AcpPromptInput,
    queue: readonly QueuedGroup[],
    reason: 'completed' | 'interrupted',
  ): void {
    let current: OutputState | undefined
    let groupIndex = 0
    for (const group of queue) {
      const identity: AcpMessageIdentity = {
        turn: input.turn,
        promptIndex: input.promptIndex,
        messageId: MessageId(localMessageId(input.turn, input.promptIndex, groupIndex++)),
      }
      if (current !== undefined) {
        input.agent.session.append('acp/message-end', parseAcpEventData('acp/message-end', {
          ...current.identity, deltaCount: current.deltaCount, reason: 'completed',
        }))
      }
      input.agent.session.append('acp/message-start', parseAcpEventData('acp/message-start', identity))
      current = { identity, deltaCount: 0 }
      for (const text of group.texts) {
        input.agent.session.append('acp/message-delta', parseAcpEventData('acp/message-delta', {
          ...current.identity, index: current.deltaCount, text,
        }))
        current.deltaCount += 1
      }
    }
    if (current !== undefined) {
      input.agent.session.append('acp/message-end', parseAcpEventData('acp/message-end', {
        ...current.identity, deltaCount: current.deltaCount, reason,
      }))
    }
  }

  private async dropConnection(entry: ConnectionEntry): Promise<void> {
    if (entry.closePromise !== undefined) {
      await entry.closePromise
      return
    }
    entry.closed = true
    entry.current = undefined
    entry.connectController.abort()
    const byTarget = this.connections.get(entry.agent)
    if (byTarget?.get(entry.key) === entry) {
      byTarget.delete(entry.key)
      if (byTarget.size === 0) this.connections.delete(entry.agent)
    }
    entry.closePromise = (async () => {
      try {
        if (entry.connection !== undefined) await this.closeConnection(entry.connection)
        else await entry.ready.catch(() => {})
      } catch {
        // 清理错误不把底层异常传播到模型或会话日志。
      }
    })()
    await entry.closePromise
  }

  /**
   * 断开或更新外部程序时只清理匹配的连接，其他渠道继续复用各自的进程。
   * @param connectionId 发生变更的渠道身份。
   * @param drain 版本更新时等待已占用连接的轮次完成再关闭。
   * @returns 需要立即回收的进程均已关闭。
   */
  async closeChannel(connectionId: AcpExecutionTarget['connectionId'], drain: boolean): Promise<void> {
    const entries = [...this.connections.values()].flatMap(byTarget => [...byTarget.values()])
    await Promise.all(entries.filter(entry => entry.connectionId === connectionId).map(async (entry) => {
      if (drain && entry.current) entry.retiring = true
      else await this.dropConnection(entry)
    }))
  }

  private async closeAgentConnections(agent: Agent): Promise<void> {
    const entries = [...this.connections.get(agent)?.values() ?? []]
    await Promise.all(entries.map(entry => this.dropConnection(entry)))
  }

  private async closeConnection(connection: AcpExecutionConnection): Promise<void> {
    try {
      // 会话生命周期始终由 Provider 收敛；自定义钩子只补充 connector
      // 持有的宿主资源，不能因为存在钩子而跳过 ACP 会话关闭。
      await connection.session.close()
    } catch {
      // 连接拥有者只得到脱敏的失败结果；清理继续由连接自身负责。
    }
    if (connection.close !== undefined) {
      try { await connection.close() } catch {
        // 连接拥有者只得到脱敏的失败结果；清理继续由连接自身负责。
      }
    }
  }

  private async closeAll(): Promise<void> {
    const entries = [...this.connections.values()].flatMap(byTarget => [...byTarget.values()])
    await Promise.all(entries.map(entry => this.dropConnection(entry)))
  }
}

export default AcpExecutionProvider
