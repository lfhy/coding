/** Coding 保留原日志序号。传给新版内核的插件记录不占模型消息位置。 */
import { isDeepStrictEqual } from 'node:util'
import { createAcpValidationState, parseAcpEvent, parseAgentExecutionTarget } from 'coding-agent'
import type { SessionEvent } from 'coding-session'
import type { SessionFormatEvent, SessionFormatJsonObject, SessionFormatJsonValue } from '@deepseek-ai/dsh-session-format'

/** 由 Coding 拥有语义、官方 v0 清单中尚未登记的日志事实。 */
export const CODING_EVENTS = [
  'acp/prompt', 'acp/prompt-completed', 'acp/message-start', 'acp/message-delta', 'acp/message-end',
  'agent/execution-target', 'fast-mode/change', 'image-gen/created', 'image-gen/canvas',
  'ppt/project-opened', 'status/set', 'vision/request', 'vision/description',
] as const
type CodingEventType = typeof CODING_EVENTS[number]
const codingTypes = new Set<string>(CODING_EVENTS)
const isCodingType = (value: unknown): value is CodingEventType => typeof value === 'string' && codingTypes.has(value)

/** 插件自有引用始终指向原始 Coding 序号，不能解释为新版内核重编号后的 seq。 */
interface CodingRecord extends SessionFormatJsonObject {
  readonly version: 1
  readonly type: CodingEventType
  readonly sourceSeq: number
  readonly value: SessionFormatJsonObject
}

function record(value: unknown): value is SessionFormatJsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function count(value: unknown, minimum = 0): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && !value.includes('\0')
}

function attachment(value: unknown): boolean {
  return record(value) && text(value.attachmentId) && !/[\\/]/u.test(value.attachmentId)
    && typeof value.mediaType === 'string' && /^image\/(png|jpeg|webp|gif)$/u.test(value.mediaType)
    && count(value.bytes, 1) && count(value.width, 1) && count(value.height, 1)
    && (value.name === undefined || typeof value.name === 'string')
}

/** 这里检查记录边界和引用，执行目标及 ACP 顺序、计数与内容限额由原拥有者校验。 */
function check(recorded: CodingRecord, time: number): void {
  const { type, value, sourceSeq } = recorded
  let valid: boolean
  switch (type) {
    case 'acp/prompt':
    case 'acp/prompt-completed':
    case 'acp/message-start':
    case 'acp/message-delta':
    case 'acp/message-end':
      parseAcpEvent({ type, seq: sourceSeq, time, data: value })
      return
    case 'agent/execution-target':
      parseAgentExecutionTarget(value.target)
      valid = Object.keys(value).length === 1
      break
    case 'fast-mode/change':
      valid = typeof value.enabled === 'boolean' && Object.keys(value).length === 1
      break
    case 'status/set':
      valid = count(value.turn) && (value.text === null || typeof value.text === 'string')
      break
    case 'ppt/project-opened':
      valid = text(value.sessionId) && typeof value.dir === 'string' && !value.dir.includes('\0')
      break
    case 'image-gen/created': {
      const item = value.item
      valid = record(item) && attachment(item) && text(item.id) && typeof item.prompt === 'string'
        && text(item.model) && count(item.createdAt)
        && [item.sourceImageId, item.size, item.quality].every(field => field === undefined || text(field))
      break
    }
    case 'image-gen/canvas':
      valid = count(value.revision) && record(value.state) && value.state.version === 1
        && Array.isArray(value.state.nodes) && value.state.nodes.every(node => record(node)
          && text(node.id) && (node.type === 'image' ? text(node.imageId) : node.type === 'stroke' && Array.isArray(node.points)))
      break
    case 'vision/request':
    case 'vision/description':
      valid = count(value.sourceSeq) && value.sourceSeq < sourceSeq
        && text(value.provider) && text(value.model) && count(value.promptVersion, 1)
      if (type === 'vision/request') {
        valid &&= attachment(value.attachment) && text(value.system) && count(value.maxTokens, 1)
          && (value.reasoningEffort === undefined || text(value.reasoningEffort))
      } else {
        valid &&= text(value.prompt) && Array.isArray(value.attachments) && value.attachments.length > 0
          && value.attachments.every(attachment) && Array.isArray(value.requestSeqs)
          && value.requestSeqs.length === value.attachments.length
          && value.requestSeqs.every(seq => count(seq) && seq < sourceSeq)
          && Array.isArray(value.descriptions) && value.descriptions.length === value.attachments.length
          && value.descriptions.every(text)
      }
      break
  }
  if (!valid) throw new TypeError(`Coding 会话事件 ${type}（seq ${sourceSeq}）的数据无效`)
}

/**
 * 封装 Coding 日志，不把原始序号覆盖为内核序号。非扩展事件仍走官方严格校验。
 * @param event - 由 Coding 持有的不可变事件。
 * @returns 对应的插件记录，普通事件返回 undefined。
 */
export function codingRecord(event: SessionEvent): CodingRecord | undefined {
  // 不在核心包中导入每个插件的声明合并。运行时按写入方登记的固定清单判别。
  const { type, data, seq, time }: { type: string; data: unknown; seq: number; time: number } = event
  if (!isCodingType(type)) return undefined
  if (!record(data) || Object.keys(event).some(key => !['type', 'data', 'seq', 'time'].includes(key))) {
    throw new TypeError(`Coding 会话事件 ${type}（seq ${seq}）的信封无效`)
  }
  const item: CodingRecord = { version: 1, type, sourceSeq: seq, value: data }
  check(item, time)
  return item
}

/**
 * 从 v4 插件记录取回原始事实，拒绝未知版本或其他插件伪装的记录。
 * @param event - 已通过内核校验的逻辑事件。
 * @returns 原日志中的事件。其他命名空间的记录不参与 Coding 回放。
 */
export function readCodingRecord(event: SessionFormatEvent): {
  type: CodingEventType
  seq: number
  time: number
  data: SessionFormatJsonObject
} | undefined {
  if (event.type !== 'plugin:coding/record') return undefined
  const data = event.data
  if (!record(data) || event.ignorable !== true || data.version !== 1 || !isCodingType(data.type)
    || !count(data.sourceSeq) || !record(data.value) || Object.keys(data).length !== 4) {
    throw new TypeError(`Coding v4 插件记录（seq ${event.seq}）的信封无效`)
  }
  const original = { type: data.type, seq: data.sourceSeq, time: event.time, data: data.value }
  check({ version: 1, type: data.type, sourceSeq: data.sourceSeq, value: data.value }, event.time)
  return original
}

/**
 * 与原始日志逐条核对，确保重编号、流合并和分支边界均未改变扩展事实。
 * @param source - 完整原始前缀。
 * @param restored - 新版内核读取的记录。
 * @returns 校验成功时正常返回，丢失、重排、篡改或引用损坏时抛出。
 */
export function verifyCodingRecords(source: readonly SessionEvent[], restored: readonly SessionFormatEvent[]): void {
  const originals = source.filter(event => isCodingType(event.type))
  let offset = 0
  for (const event of restored) {
    const decoded = readCodingRecord(event)
    if (decoded === undefined) continue
    if (!isDeepStrictEqual(decoded, originals[offset])) throw new Error(`Coding v4 会话记录不一致（seq ${event.seq}）`)
    offset++
    const value = decoded.data
    if (decoded.type === 'vision/request' || decoded.type === 'vision/description') {
      const input = source[value.sourceSeq as number]
      if (input?.type !== 'user/message' && input?.type !== 'tool/result') {
        throw new Error(`${decoded.type}（seq ${decoded.seq}）没有对应的图片来源`)
      }
      if (decoded.type === 'vision/description') {
        const refs = value.requestSeqs as readonly number[]
        const attachments = value.attachments as readonly SessionFormatJsonValue[]
        for (const [index, seq] of refs.entries()) {
          const target = source[seq]
          const request = target === undefined ? undefined : codingRecord(target)
          if (request?.type !== 'vision/request' || request.value.sourceSeq !== value.sourceSeq
            || !isDeepStrictEqual(request.value.attachment, attachments[index])) {
            throw new Error(`vision/description（seq ${decoded.seq}）请求引用 ${seq} 无效`)
          }
        }
      }
    }
  }
  if (offset !== originals.length) throw new Error('Coding 会话记录缺失')
  if (originals.some(event => event.type.startsWith('acp/'))) createAcpValidationState(source)
}
