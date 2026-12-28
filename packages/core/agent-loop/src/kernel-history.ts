/** Coding v0 是磁盘与界面契约。只为已打开的会话构造 dsh v4 内存视图，不改写原日志。 */
import { createSessionFormatCatalogWithChildren, sessionFormatCatalog } from '@deepseek-ai/dsh-session-format-catalog'
import type {
  SessionFormatArtifact, SessionFormatEvent, SessionFormatHeader, SessionFormatJsonObject, SessionFormatJsonValue,
} from '@deepseek-ai/dsh-session-format'
import type { SessionEvent, SessionHeader } from 'coding-session'
import { deepFreeze } from 'coding-llm'
import { codingRecord, verifyCodingRecords } from './kernel-records.ts'

const strict = { recovery: 'strict', validation: 'current' } as const
const legacy = createSessionFormatCatalogWithChildren([])

/** 新版使用消息生产方作为来源类型，旧版保留 plugin 字段。 */
function currentSource(input: SessionFormatJsonValue): SessionFormatJsonValue {
  if (!isRecord(input)) throw new TypeError('消息格式无效')
  const source = input.source
  if (!isRecord(source) || source.kind !== 'plugin') return input
  const { plugin, ...other } = source
  if (typeof plugin !== 'string' || !plugin) throw new TypeError('消息缺少插件来源')
  return { ...input, source: { ...other, kind: `plugin:${plugin}` } }
}

function isRecord(value: SessionFormatJsonValue | undefined): value is SessionFormatJsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** ACP 没有本地模型步骤。v4 允许独立的用户输入，不能在旧格式迁移中伪造 step/start。 */
function externalEvent(event: SessionEvent): SessionFormatEvent {
  const extra = codingRecord(event)
  if (extra !== undefined) {
    return { type: 'plugin:coding/record', seq: event.seq, time: event.time, data: extra, ignorable: true }
  }
  const raw = event as unknown as SessionFormatEvent
  let data = raw.data
  if (raw.type === 'user/message') data = currentSource(data)
  if (raw.type === 'agent/inbox/spliced' && isRecord(data) && Array.isArray(data.inserted)) {
    data = { ...data, inserted: data.inserted.map(currentSource) }
  }
  const op = 'surfaceOp' in event ? event.surfaceOp : undefined
  return {
    ...raw, data,
    ...typeof op === 'object' ? { surfaceOp: { op: 'replace', startSeq: op.start, endSeq: op.end } } : {},
  }
}

/**
 * 经过当前物理编码与严格解码校验完整的 v4 投影，不提交任何存储写操作。
 * @param artifact - 包含精确继承边界的逻辑日志。
 * @returns 可由当前 dsh Session Store 接纳的独立日志。
 */
export function readKernelArtifact(artifact: SessionFormatArtifact): SessionFormatArtifact {
  const header = sessionFormatCatalog.encodeCurrentHeader(artifact.header, artifact.inheritedEventCount)
  const reader = sessionFormatCatalog.createRestore(header, strict)
  for (const event of artifact.events) reader.decodeRow(sessionFormatCatalog.encodeCurrentEvent(event))
  return reader.finish()
}

/** 早期 Coding 将首条输入记在首个步骤之前。仅在同一轮内前移已有步骤，不制造任何模型调用。 */
function orderInitialInput(events: readonly SessionEvent[]): readonly SessionEvent[] {
  const first = events.findIndex(row => row.type === 'user/message' || row.type === 'step/start')
  const step = events[first + 1]
  const input = events[first]
  if (input?.type !== 'user/message' || step?.type !== 'step/start') return events
  const previous = events[first - 1]
  if (previous?.type !== 'turn/start' || previous.data.turn !== step.data.turn) return events
  const move = (seq: number) => seq === first ? first + 1 : seq
  return events.map((event, index) => {
    if (index === first) return { ...step, seq: first }
    if (index === first + 1) return { ...input, seq: first + 1 }
    if (index < first) return event
    const raw = event as unknown as SessionFormatEvent
    const { data } = raw
    if (isRecord(data)) {
      if ((raw.type === 'session/title' || raw.type === 'session/title-llm-request') && Array.isArray(data.messageSeqs)) {
        return { ...raw, data: { ...data, messageSeqs: data.messageSeqs.map(move) } }
      }
      if (raw.type === 'command/done' && typeof data.sourceEventSeq === 'number') {
        return { ...raw, data: { ...data, sourceEventSeq: move(data.sourceEventSeq) } }
      }
      if ((raw.type === 'compaction/summary' || raw.type === 'compaction/prune') && isRecord(data.shadowedRange)
        && typeof data.shadowedRange.start === 'number' && typeof data.shadowedRange.end === 'number'
        && Array.isArray(data.shadowedSeqs)) {
        const { start, end } = data.shadowedRange
        return {
          ...raw, data: { ...data, shadowedSeqs: data.shadowedSeqs.map(move), shadowedRange: { start: move(start), end: move(end) } },
        }
      }
    }
    if (!('surfaceOp' in event)) return event
    const op = event.surfaceOp
    return {
      ...event,
      ...event.sourceEventSeqs === undefined ? {} : { sourceEventSeqs: event.sourceEventSeqs.map(move) },
      ...typeof op === 'object' ? { surfaceOp: { ...op, start: move(op.start), end: move(op.end) } } : {},
    }
  }) as SessionEvent[]
}

/**
 * 仅转换调用者提供的完整 Coding 日志。旧引用随原始记录保留，原生事件由官方迁移链重编号。
 * @param header - 已由原后端验证的 Coding 头部。
 * @param events - 从零连续的不可变逻辑事件，包含解包后的流式分片。
 * @returns 分离的当前内核视图。遇到不支持的格式或损坏的扩展时拒绝采用。
 */
export function restoreKernelHistory(header: SessionHeader, events: readonly SessionEvent[]): SessionFormatArtifact {
  if (header.version !== 0) throw new TypeError(`无法转换 Coding 会话格式 v${header.version}`)
  const { seedLength, ...metadata } = header
  const delegationDepth = header.delegationDepth ?? 0
  let artifact: SessionFormatArtifact
  if (events.some(event => event.type === 'user/message') && !events.some(event => event.type === 'step/start')) {
    const current: SessionFormatHeader = {
      ...metadata, version: sessionFormatCatalog.currentVersion, delegationDepth, isSeeded: seedLength !== undefined,
    }
    const rows = events.map(externalEvent)
    if (seedLength !== undefined) {
      const cut = rows[seedLength]
      if (cut?.type !== 'session/end-seed') throw new TypeError('会话继承边界缺少结束标记')
      rows[seedLength] = { ...cut, data: { inherited: true } }
    }
    artifact = readKernelArtifact({ header: current, inheritedEventCount: seedLength ?? 0, events: rows })
  } else {
    const reader = legacy.createRestore({ type: 'session', ...header, delegationDepth }, strict)
    for (const event of orderInitialInput(events)) {
      const data = codingRecord(event)
      reader.decodeRow(data === undefined ? event : {
        type: 'coding/record', time: event.time, seq: event.seq, data, ignorable: true,
      })
    }
    artifact = reader.finish()
  }
  verifyCodingRecords(events, artifact.events)
  return deepFreeze(artifact)
}

/**
 * 在 Agent 发布前恢复已提交的轮次位置，不在启动阶段遍历未打开的会话。
 * @param header - Coding 会话头。
 * @param events - 已验证和修复的完整日志。
 * @returns 最近启动过的轮次，无历史时为零。
 */
export function restoreKernelTurn(header: SessionHeader, events: readonly SessionEvent[]): number {
  if (!events.length) return 0
  const kernel = restoreKernelHistory(header, events)
  const last = kernel.events.findLast(row => row.type === 'turn/start')
  if (last === undefined) return 0
  if (!isRecord(last.data) || typeof last.data.turn !== 'number' || !Number.isSafeInteger(last.data.turn)) {
    throw new TypeError(`dsh 内核无法恢复会话 ${header.id} 的轮次`)
  }
  return last.data.turn
}
