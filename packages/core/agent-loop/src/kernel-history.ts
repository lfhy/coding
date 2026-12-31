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

/** 重跑标记供 Coding 认领输入时定位替换目标。内核只接收原生消息来源，替换关系由 surfaceOp 保留。 */
function kernelMessage(input: SessionFormatJsonValue, seq: number, events: readonly SessionEvent[]): SessionFormatJsonValue {
  if (!isRecord(input) || !isRecord(input.source) || input.source.kind !== 'user' || input.source.retry === undefined) {
    return input
  }
  const { retry, ...source } = input.source
  if (!isRecord(retry) || Object.keys(retry).length !== 2
    || typeof retry.turn !== 'number' || !Number.isSafeInteger(retry.turn) || retry.turn < 1
    || typeof retry.replaceSeq !== 'number' || !Number.isSafeInteger(retry.replaceSeq)
    || retry.replaceSeq < 0 || retry.replaceSeq >= seq) {
    throw new TypeError(`用户消息（seq ${seq}）的重跑标记无效`)
  }
  const previous = events[retry.replaceSeq]
  if (previous?.type !== 'user/message' || previous.data.source.kind !== 'user') {
    throw new TypeError(`用户消息（seq ${seq}）的重跑目标无效`)
  }
  return { ...input, source }
}

/** 队列和已写入历史的消息共享来源投影，原始会话仍供驱动器和界面使用。 */
function kernelRow(event: SessionEvent, events: readonly SessionEvent[]): SessionFormatEvent {
  const row = event as unknown as SessionFormatEvent
  const { data, seq } = row
  // 官方 v0 的摘要事件不接受这两个辅助调用参数。仅在内核视图中省略，轨迹仍读 Coding 原日志。
  if (row.type === 'compaction/summary' && isRecord(data)) {
    const { reasoningEffort, focus, ...summary } = data
    if (reasoningEffort !== undefined && (typeof reasoningEffort !== 'string' || !reasoningEffort.trim())) {
      throw new TypeError(`压缩摘要（seq ${seq}）的推理档位无效`)
    }
    if (focus !== undefined && typeof focus !== 'string') throw new TypeError(`压缩摘要（seq ${seq}）的保留重点无效`)
    return { ...row, data: summary }
  }
  if (row.type === 'user/message') return { ...row, data: kernelMessage(data, seq, events) }
  if (row.type === 'agent/inbox/spliced' && isRecord(data) && Array.isArray(data.inserted)) {
    const inserted = data.inserted.map((message: SessionFormatJsonValue) => kernelMessage(message, seq, events))
    return { ...row, data: { ...data, inserted } }
  }
  return row
}

/** ACP 没有本地模型步骤。v4 允许独立的用户输入，不能在旧格式迁移中伪造 step/start。 */
function externalEvent(event: SessionEvent, events: readonly SessionEvent[]): SessionFormatEvent {
  const extra = codingRecord(event)
  if (extra !== undefined) {
    return { type: 'plugin:coding/record', seq: event.seq, time: event.time, data: extra, ignorable: true }
  }
  const raw = kernelRow(event, events)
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

/**
 * 旧版允许在首次本地步骤以前提交用户输入和标题，dsh 要求先建立系统提示词头。
 * 仅在内核投影中将这段输入作为首个本地步骤的历史，保持输入相对顺序并重映射引用。
 * 不跨越继承边界，不修改用户磁盘上的投递、轮次和消息归属。
 */
function legacyRows(events: readonly SessionEvent[], cut: number | undefined): readonly SessionFormatEvent[] {
  const rows = events.map((event): SessionFormatEvent => {
    const data = codingRecord(event)
    if (data === undefined) return kernelRow(event, events)
    return { type: 'coding/record', time: event.time, seq: event.seq, data, ignorable: true }
  })
  const step = rows.findIndex(row => row.type === 'step/start')
  if (step < 0) return rows
  const prefix = rows.slice(0, step + 1)
  const inputs = prefix.filter(row => row.type === 'user/message')
  if (inputs.length === 0) return rows
  const moved = new Set(inputs.map(row => row.seq))
  for (const row of prefix) {
    if (!isRecord(row.data)) continue
    if ((row.type === 'session/title' || row.type === 'session/title-llm-request') && Array.isArray(row.data.messageSeqs)
      && row.data.messageSeqs.some(seq => typeof seq === 'number' && moved.has(seq))) moved.add(row.seq)
  }
  if (cut !== undefined && cut <= step && inputs.some(input => input.seq < cut)) {
    throw new Error('不能将继承的会话输入移动到新分支')
  }
  const ordered = [...prefix.filter(row => !moved.has(row.seq)), ...prefix.filter(row => moved.has(row.seq)), ...rows.slice(step + 1)]
  const mapping = new Map(ordered.map((row, index) => [row.seq, index]))
  const remap = (value: SessionFormatJsonValue | undefined): number => {
    const mapped = typeof value === 'number' ? mapping.get(value) : undefined
    if (mapped === undefined) throw new TypeError('会话序号引用不存在')
    return mapped
  }
  return ordered.map((row, seq) => {
    const { type, surfaceOp, sourceEventSeqs } = row
    let data = row.data
    if (isRecord(data)) {
      if ((type === 'session/title' || type === 'session/title-llm-request') && Array.isArray(data.messageSeqs)) {
        data = { ...data, messageSeqs: data.messageSeqs.map(remap) }
      } else if (type === 'command/done' && data.sourceEventSeq !== undefined) {
        data = { ...data, sourceEventSeq: remap(data.sourceEventSeq) }
      } else if ((type === 'compaction/summary' || type === 'compaction/prune') && isRecord(data.shadowedRange)
        && Array.isArray(data.shadowedSeqs)) {
        data = {
          ...data, shadowedSeqs: data.shadowedSeqs.map(remap),
          shadowedRange: { start: remap(data.shadowedRange.start), end: remap(data.shadowedRange.end) },
        }
      }
    }
    return {
      ...row, seq, data,
      ...Array.isArray(sourceEventSeqs) ? { sourceEventSeqs: sourceEventSeqs.map(remap) } : {},
      ...isRecord(surfaceOp) ? { surfaceOp: { ...surfaceOp, start: remap(surfaceOp.start), end: remap(surfaceOp.end) } } : {},
    }
  })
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
    const rows = events.map(event => externalEvent(event, events))
    if (seedLength !== undefined) {
      const cut = rows[seedLength]
      if (cut?.type !== 'session/end-seed') throw new TypeError('会话继承边界缺少结束标记')
      rows[seedLength] = { ...cut, data: { inherited: true } }
    }
    artifact = readKernelArtifact({ header: current, inheritedEventCount: seedLength ?? 0, events: rows })
  } else {
    const reader = legacy.createRestore({ type: 'session', ...header, delegationDepth }, strict)
    for (const row of legacyRows(events, seedLength)) reader.decodeRow(row)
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
