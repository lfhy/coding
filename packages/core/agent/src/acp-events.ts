/** ACP 日志事实的严格解析与纯回放；不会产生本地模型或工具事件。 */
import { isDeepStrictEqual } from 'node:util'
import { deepFreeze } from 'coding-llm'
import { snapshotJsonValue } from 'coding-session'
import type { SessionEvent, SessionEventMap } from 'coding-session/types'
import { parseAgentExecutionTarget } from './execution-target.ts'
import type { AcpMessageIdentity, AcpPromptCompleted, AcpPromptEvent } from './types.ts'

/** 单条 ACP 事件完整 JSON 信封的 UTF-8 字节上限。 */
export const ACP_EVENT_MAX_BYTES = 1024 * 1024
/** 一次提示词所有消息投影的累计 JSON 字节预算，包含消息身份及状态。 */
export const ACP_PROMPT_OUTPUT_MAX_BYTES = 4 * 1024 * 1024
/** 单次提示词记录的 ACP 事件总数上限，包含意图和完成事件。 */
export const ACP_PROMPT_EVENT_MAX_COUNT = 65_536
/** 单次提示词所有 ACP 事件 JSON 信封及每条换行分隔符的累计 UTF-8 字节上限。 */
export const ACP_PROMPT_EVENT_MAX_BYTES = 16 * 1024 * 1024
/** 单次提示词最多记录的文本或图片输入块数。 */
export const ACP_PROMPT_MAX_BLOCKS = 128
/** 单次提示词最多记录的外部消息数。 */
export const ACP_PROMPT_MAX_MESSAGES = 256
/** 一条外部消息最多记录的增量数，包括空增量。 */
export const ACP_MESSAGE_MAX_DELTAS = 16_384
/** 单个会话最多保存的外部消息身份数，用于有界去重。 */
export const ACP_SESSION_MAX_MESSAGES = 4096

/** 本包拥有的日志事件类型；均不属于 Session surface。 */
export type AcpEventType =
  | 'acp/prompt' | 'acp/prompt-completed'
  | 'acp/message-start' | 'acp/message-delta' | 'acp/message-end'
/** 已校验的 ACP 事件。 */
export type AcpLogEvent = SessionEvent<AcpEventType>

/** 根据日志还原的一条外部消息；open 表示当前前缀尚未记下结束事实。 */
export interface AcpMessageProjection extends AcpMessageIdentity {
  readonly startSeq: number
  readonly endSeq?: number
  readonly text: string
  readonly status: 'open' | 'completed' | 'interrupted'
}

/** 一次真实提示词及其按开始顺序排列的外部回答。 */
export interface AcpPromptProjection {
  readonly seq: number
  readonly prompt: AcpPromptEvent
  /** 仅匹配并校验了远端成功响应后存在；缺席不代表远端未执行。 */
  readonly completion?: { readonly seq: number; readonly outcome: AcpPromptCompleted['outcome'] }
  readonly messages: readonly AcpMessageProjection[]
}

const EVENT_TYPES = new Set<string>([
  'acp/prompt', 'acp/prompt-completed', 'acp/message-start', 'acp/message-delta', 'acp/message-end',
])
const CONTROL = /[\u0000-\u001f\u007f]/u
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const MAX_ID_BYTES = 1024

function fail(message: string): never {
  throw new TypeError(`ACP 事件无效：${message}`)
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return fail(`${label}须为对象`)
  return value as Record<string, unknown>
}

function keys(value: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): void {
  if (required.some(key => !Object.hasOwn(value, key))
    || Object.keys(value).some(key => !required.includes(key) && !optional.includes(key))) {
    fail('字段缺失或包含未允许的字段')
  }
}

function integer(value: unknown, minimum: number, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || Object.is(value, -0)) {
    return fail(`${label}须为不小于 ${minimum} 的安全整数`)
  }
  return value
}

function identifier(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim() || !value.isWellFormed()
    || CONTROL.test(value) || /[{}\[\]"\\?#]/u.test(value) || value.includes('://')
    || Buffer.byteLength(value, 'utf8') > MAX_ID_BYTES) {
    return fail(`${label}无效`)
  }
  return value
}

function text(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.isWellFormed()) return fail(`${label}须为完整 Unicode 文本`)
  return value
}

function validateImage(value: unknown): void {
  const image = record(value, '图片引用')
  keys(image, ['attachmentId', 'mediaType', 'bytes', 'width', 'height'], ['name'])
  const attachmentId = identifier(image.attachmentId, '附件标识')
  if (/[\\/]/u.test(attachmentId)) fail('附件标识不能是路径或 URL')
  if (typeof image.mediaType !== 'string' || !IMAGE_TYPES.has(image.mediaType)) fail('图片类型无效')
  integer(image.bytes, 1, '图片字节数')
  const width = integer(image.width, 1, '图片宽度')
  const height = integer(image.height, 1, '图片高度')
  if (!Number.isSafeInteger(width * height)) fail('图片尺寸无效')
  if (Object.hasOwn(image, 'name')) {
    const name = text(image.name, '图片名称')
    if (CONTROL.test(name) || /[\\/]/u.test(name) || Buffer.byteLength(name, 'utf8') > MAX_ID_BYTES) {
      fail('图片名称无效')
    }
  }
}

function validateIdentity(data: Record<string, unknown>): void {
  integer(data.turn, 1, '轮次')
  integer(data.promptIndex, 1, '提示词序号')
  identifier(data.messageId, '消息标识')
}

/** 以最大长度的时间和序号预留信封，避免准入后补齐包装时超限。 */
function eventBytes(type: AcpEventType, data: unknown): number {
  return Buffer.byteLength(JSON.stringify({ type, seq: Number.MAX_SAFE_INTEGER, time: -Number.MAX_SAFE_INTEGER, data }), 'utf8')
}

function validateData(type: AcpEventType, value: unknown): void {
  const data = record(value, '事件数据')
  if (type === 'acp/prompt') {
    keys(data, ['turn', 'promptIndex', 'connectionId', 'modelId', 'remoteSessionId', 'content'])
    integer(data.turn, 1, '轮次')
    integer(data.promptIndex, 1, '提示词序号')
    identifier(data.modelId, '模型标识')
    parseAgentExecutionTarget({ kind: 'acp', connectionId: data.connectionId, modelId: data.modelId })
    identifier(data.remoteSessionId, '远端会话标识')
    if (!Array.isArray(data.content) || data.content.length === 0 || data.content.length > ACP_PROMPT_MAX_BLOCKS) {
      fail('提示词内容块数量无效')
    }
    for (const value of data.content) {
      const block = record(value, '提示词内容块')
      if (block.type === 'text') {
        keys(block, ['type', 'text'])
        text(block.text, '提示词文本')
      } else if (block.type === 'image') {
        keys(block, ['type', 'attachment'])
        validateImage(block.attachment)
      } else {
        fail('提示词仅支持文本和图片引用')
      }
    }
  } else if (type === 'acp/prompt-completed') {
    keys(data, ['turn', 'promptIndex', 'outcome'])
    integer(data.turn, 1, '轮次')
    integer(data.promptIndex, 1, '提示词序号')
    if (data.outcome !== 'completed' && data.outcome !== 'max-tokens') fail('提示词完成结果无效')
  } else if (type === 'acp/message-start') {
    keys(data, ['turn', 'promptIndex', 'messageId'])
    validateIdentity(data)
  } else if (type === 'acp/message-delta') {
    keys(data, ['turn', 'promptIndex', 'messageId', 'index', 'text'])
    validateIdentity(data)
    integer(data.index, 0, '增量序号')
    text(data.text, '增量文本')
  } else {
    keys(data, ['turn', 'promptIndex', 'messageId', 'deltaCount', 'reason'])
    validateIdentity(data)
    integer(data.deltaCount, 0, '增量数量')
    if (data.reason !== 'completed' && data.reason !== 'interrupted') fail('消息结束原因无效')
  }
  if (eventBytes(type, data) > ACP_EVENT_MAX_BYTES) fail('事件超过字节上限')
}

/**
 * 校验并分离一个准备写入的 ACP 事件数据，拒绝未知字段及非 JSON 值。
 * @param type - 本包拥有的事件类型。
 * @param value - 未受信任的事件数据。
 * @returns 不可变、与输入分离的已校验数据。
 * @throws 形状、内容、身份或完整信封预算无效时抛出。
 */
export function parseAcpEventData<T extends AcpEventType>(type: T, value: unknown): SessionEventMap[T] {
  if (!EVENT_TYPES.has(type)) return fail('未知事件类型')
  const snapshot = snapshotJsonValue(value)
  if (snapshot === undefined) return fail('数据不是无损 JSON')
  validateData(type, snapshot)
  return deepFreeze(snapshot as SessionEventMap[T])
}

/**
 * 校验持久化 ACP 事件信封及数据；不允许 surface 元数据或 ignorable 标记。
 * @param value - 未受信任的完整会话事件。
 * @returns 不可变、与输入分离的事件。
 * @throws 信封或数据无效时抛出。
 */
export function parseAcpEvent(value: unknown): AcpLogEvent {
  const snapshot = snapshotJsonValue(value)
  if (snapshot === undefined) return fail('信封不是无损 JSON')
  const event = record(snapshot, '事件信封')
  keys(event, ['type', 'seq', 'time', 'data'])
  if (typeof event.type !== 'string' || !EVENT_TYPES.has(event.type)) return fail('未知事件类型')
  integer(event.seq, 0, '事件序号')
  if (typeof event.time !== 'number' || !Number.isSafeInteger(event.time)) return fail('事件时间无效')
  const type = event.type as AcpEventType
  const data = parseAcpEventData(type, event.data)
  return deepFreeze({ type, seq: event.seq, time: event.time, data } as AcpLogEvent)
}

interface MessageBuilder extends AcpMessageIdentity {
  startSeq: number
  endSeq?: number
  status: AcpMessageProjection['status']
  parts: string[]
}

interface PromptBuilder {
  seq: number
  prompt: AcpPromptEvent
  completion?: { seq: number; outcome: AcpPromptCompleted['outcome'] }
  messages: MessageBuilder[]
  current?: MessageBuilder
}

/** 将最长结束状态与最大序号预留在预算中，保证最终消息包装也有界。 */
function messageBaseBytes(identity: AcpMessageIdentity): number {
  return Buffer.byteLength(JSON.stringify({
    ...identity, startSeq: Number.MAX_SAFE_INTEGER, endSeq: Number.MAX_SAFE_INTEGER,
    text: '', status: 'interrupted',
  }), 'utf8') + 1
}

interface ValidationPrompt {
  readonly turn: number
  readonly promptIndex: number
  readonly connectionId: string
  readonly modelId: string
  readonly remoteSessionId: string
  readonly completed: boolean
  readonly eventCount: number
  readonly eventBytes: number
  readonly messageCount: number
  readonly outputBytes: number
  readonly current: { readonly messageId: string; readonly count: number } | null
}

/** 有界增量校验状态；不保存回复正文，旧状态可继续用于回滚。 */
export interface AcpValidationState {
  readonly nextSeq: number
  readonly lastTurn: number
  readonly openTurn: number | null
  readonly nextPrompt: number
  readonly prompt: ValidationPrompt | null
  readonly messageIds: readonly string[]
}

/** 一个尚未提交的校验结果；只能在相同状态和匹配的实际事件上提交。 */
export interface AcpEventTransition {
  readonly previous: AcpValidationState
  readonly next: AcpValidationState
  readonly candidate: Readonly<Record<string, unknown>>
  readonly acp?: AcpLogEvent
}

function requirePrompt(state: AcpValidationState, turn: number, promptIndex: number): ValidationPrompt {
  const prompt = state.prompt
  if (prompt === null || prompt.turn !== turn || prompt.promptIndex !== promptIndex || prompt.completed) {
    return fail('事件不属于当前提示词或提示词已经完成')
  }
  return prompt
}

function requireMessage(prompt: ValidationPrompt, identity: AcpMessageIdentity): NonNullable<ValidationPrompt['current']> {
  if (prompt.current === null || prompt.current.messageId !== identity.messageId) {
    return fail('消息不属于当前提示词或尚未开始')
  }
  return prompt.current
}

/** 将每条 ACP 事件连同完整信封计入当前提示词；仅返回候选状态。 */
function countPromptEvent(prompt: ValidationPrompt, event: AcpLogEvent): ValidationPrompt {
  const eventCount = prompt.eventCount + 1
  const totalBytes = prompt.eventBytes + eventBytes(event.type, event.data) + 1
  if (eventCount > ACP_PROMPT_EVENT_MAX_COUNT) fail('提示词事件数量超过上限')
  if (totalBytes > ACP_PROMPT_EVENT_MAX_BYTES) fail('提示词事件累计字节超过上限')
  return { ...prompt, eventCount, eventBytes: totalBytes }
}

/** 只复制当前状态和事件；增量正文不进入长期状态。 */
function advanceValidation(
  state: AcpValidationState,
  entry: Record<string, unknown>,
  acp: AcpLogEvent | undefined,
): AcpValidationState {
  const next = { ...state, nextSeq: state.nextSeq + 1 }
  if (entry.type === 'turn/start') {
    const data = record(entry.data, '轮次开始')
    const turn = integer(data.turn, 1, '轮次')
    if (state.openTurn !== null || turn !== state.lastTurn + 1) fail('轮次开始顺序无效')
    return Object.freeze({ ...next, openTurn: turn, nextPrompt: 1, prompt: null })
  }
  if (entry.type === 'turn/end') {
    const data = record(entry.data, '轮次结束')
    if (integer(data.turn, 1, '轮次') !== state.openTurn) fail('轮次结束不匹配')
    const reason = record(data.reason, '轮次结束原因')
    if (typeof reason.kind !== 'string' || reason.kind.length === 0) fail('轮次结束原因无效')
    if (state.prompt !== null && (reason.kind === 'completed' || reason.kind === 'max-tokens')) {
      if (state.prompt.current !== null) fail('成功轮次包含未结束的外部消息')
      if (!state.prompt.completed) fail('成功轮次缺少远端完成响应')
    }
    return Object.freeze({ ...next, lastTurn: state.openTurn, openTurn: null, prompt: null })
  }
  if (acp === undefined) return Object.freeze(next)
  if (acp.data.turn !== state.openTurn) fail('ACP 事件不属于当前打开的轮次')
  if (acp.type === 'acp/prompt') {
    const prior = state.prompt
    if (prior !== null && (!prior.completed || prior.current !== null)) fail('上一次提示词尚未确认完成')
    if (acp.data.promptIndex !== state.nextPrompt) fail('提示词顺序无效')
    if (prior !== null && (prior.connectionId !== acp.data.connectionId || prior.modelId !== acp.data.modelId
      || prior.remoteSessionId !== acp.data.remoteSessionId)) fail('同一轮次不能切换外部执行身份')
    const prompt: ValidationPrompt = Object.freeze({
      turn: acp.data.turn, promptIndex: acp.data.promptIndex, connectionId: acp.data.connectionId,
      modelId: acp.data.modelId, remoteSessionId: acp.data.remoteSessionId,
      completed: false, eventCount: 1, eventBytes: eventBytes(acp.type, acp.data) + 1,
      messageCount: 0, outputBytes: 2, current: null,
    })
    return Object.freeze({ ...next, nextPrompt: state.nextPrompt + 1, prompt })
  }
  const prompt = countPromptEvent(requirePrompt(state, acp.data.turn, acp.data.promptIndex), acp)
  if (acp.type === 'acp/prompt-completed') {
    if (prompt.current !== null) fail('提示词完成前须结束消息')
    return Object.freeze({ ...next, prompt: Object.freeze({ ...prompt, completed: true }) })
  }
  if (acp.type === 'acp/message-start') {
    if (prompt.current !== null) fail('当前消息尚未结束')
    if (state.messageIds.includes(acp.data.messageId)) fail('消息标识重复')
    if (state.messageIds.length >= ACP_SESSION_MAX_MESSAGES) fail('会话消息身份数量超过上限')
    if (prompt.messageCount >= ACP_PROMPT_MAX_MESSAGES) fail('消息数量超过上限')
    const outputBytes = prompt.outputBytes + messageBaseBytes(acp.data)
    if (outputBytes > ACP_PROMPT_OUTPUT_MAX_BYTES) fail('提示词输出超过字节上限')
    const current = Object.freeze({ messageId: acp.data.messageId, count: 0 })
    return Object.freeze({
      ...next,
      messageIds: Object.freeze([...state.messageIds, acp.data.messageId]),
      prompt: Object.freeze({ ...prompt, current, outputBytes, messageCount: prompt.messageCount + 1 }),
    })
  }
  const current = requireMessage(prompt, acp.data)
  if (acp.type === 'acp/message-delta') {
    if (acp.data.index !== current.count) fail('消息增量顺序无效')
    if (current.count >= ACP_MESSAGE_MAX_DELTAS) fail('消息增量数量超过上限')
    const outputBytes = prompt.outputBytes + Buffer.byteLength(JSON.stringify(acp.data.text), 'utf8') - 2
    if (outputBytes > ACP_PROMPT_OUTPUT_MAX_BYTES) fail('提示词输出超过字节上限')
    return Object.freeze({
      ...next,
      prompt: Object.freeze({ ...prompt, outputBytes, current: Object.freeze({ ...current, count: current.count + 1 }) }),
    })
  }
  if (acp.data.deltaCount !== current.count) fail('消息结束的增量数量不匹配')
  return Object.freeze({ ...next, prompt: Object.freeze({ ...prompt, current: null }) })
}

/**
 * 以完整日志初始化有界增量校验状态；只需在恢复或重新接管时调用一次。
 * @param events - 从 seq 0 开始的完整日志前缀。
 * @returns 不可变状态；不保留历史正文。
 * @throws 历史事件损坏或违反 ACP 顺序与预算时抛出。
 */
export function createAcpValidationState(events: readonly unknown[] = []): AcpValidationState {
  let state: AcpValidationState = Object.freeze({
    nextSeq: 0, lastTurn: 0, openTurn: null, nextPrompt: 1, prompt: null, messageIds: Object.freeze([]),
  })
  for (const event of events) state = prepareAcpEvent(state, event).next
  return state
}

/**
 * 在不修改当前状态的前提下校验单个候选，供调用方在 append 前执行。
 * @param state - 上一次成功提交后的状态。
 * @param value - 预期会追加的完整事件信封；seq 必须为下一个位置。
 * @returns 不可变的待提交转换；其计算不扫描或复制历史。
 * @throws 事件或状态关系无效时抛出。
 */
export function prepareAcpEvent(state: AcpValidationState, value: unknown): AcpEventTransition {
  const snapshot = snapshotJsonValue(value)
  if (snapshot === undefined) return fail('候选事件不是无损 JSON')
  const candidate = record(snapshot, '事件信封')
  if (candidate.seq !== state.nextSeq || typeof candidate.type !== 'string') fail('事件序号不连续')
  if (typeof candidate.time !== 'number' || !Number.isSafeInteger(candidate.time)) fail('事件时间无效')
  const acp = candidate.type.startsWith('acp/') ? parseAcpEvent(candidate) : undefined
  const next = advanceValidation(state, candidate, acp)
  return Object.freeze({
    previous: state, next, candidate: deepFreeze(candidate),
    ...(acp === undefined ? {} : { acp }),
  })
}

/**
 * 验证实际追加结果并提交已准备的转换；失败时调用方继续持有原状态。
 * @param state - 尚未改变的上一次提交状态。
 * @param transition - 由该状态准备的转换。
 * @param appended - Session.append 成功返回的真实事件；时间可由 Session 重设。
 * @returns 已提交的新状态。
 * @throws 状态已过期或真实事件与候选不一致时抛出。
 */
export function commitAcpEvent(
  state: AcpValidationState,
  transition: AcpEventTransition,
  appended: unknown,
): AcpValidationState {
  if (transition.previous !== state) return fail('待提交状态已过期')
  const snapshot = snapshotJsonValue(appended)
  if (snapshot === undefined) return fail('追加结果不是无损 JSON')
  const actual = record(snapshot, '追加结果')
  if (typeof actual.time !== 'number' || !Number.isSafeInteger(actual.time)) return fail('追加结果时间无效')
  const { time: _actualTime, ...actualFacts } = actual
  const { time: _candidateTime, ...candidateFacts } = transition.candidate
  if (!isDeepStrictEqual(actualFacts, candidateFacts)) return fail('追加结果与候选不一致')
  return transition.next
}

/**
 * 从连续完整会话日志回放 ACP 事实；不会更改输入或构造 Session surface。
 * @param events - 从 seq 0 开始的完整事件前缀，可停在进行中的轮次。
 * @returns 不可变的提示词与消息；尚未关闭的前缀保留为 open，中断轮次中的前缀标记为 interrupted。
 * @throws 事件损坏、顺序或身份不匹配、累计输出超限时抛出。
 */
export function foldAcpEvents(events: readonly unknown[]): readonly AcpPromptProjection[] {
  const prompts: PromptBuilder[] = []
  let state = createAcpValidationState()
  let prompt: PromptBuilder | undefined
  for (const value of events) {
    const transition = prepareAcpEvent(state, value)
    state = transition.next
    if (transition.candidate.type === 'turn/end') {
      if (prompt?.current !== undefined) {
        prompt.current.status = 'interrupted'
        delete prompt.current
      }
      prompt = undefined
      continue
    }
    const event = transition.acp
    if (event === undefined) continue
    if (event.type === 'acp/prompt') {
      prompt = { seq: event.seq, prompt: event.data, messages: [] }
      prompts.push(prompt)
    } else if (event.type === 'acp/prompt-completed') {
      if (prompt === undefined) return fail('完成事件缺少提示词')
      prompt.completion = { seq: event.seq, outcome: event.data.outcome }
    } else if (event.type === 'acp/message-start') {
      if (prompt === undefined) return fail('消息缺少提示词')
      const message: MessageBuilder = { ...event.data, startSeq: event.seq, status: 'open', parts: [] }
      prompt.messages.push(message)
      prompt.current = message
    } else if (event.type === 'acp/message-delta') {
      if (prompt?.current === undefined) return fail('增量缺少消息')
      prompt.current.parts.push(event.data.text)
    } else {
      if (prompt?.current === undefined) return fail('结束事件缺少消息')
      prompt.current.status = event.data.reason
      prompt.current.endSeq = event.seq
      delete prompt.current
    }
  }
  return deepFreeze(prompts.map(({ seq, prompt, completion, messages }) => ({
    seq,
    prompt,
    ...(completion === undefined ? {} : { completion }),
    messages: messages.map(({ parts, ...message }) => ({ ...message, text: parts.join('') })),
  })))
}
