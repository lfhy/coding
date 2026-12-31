/**
 * 为轮内和空闲会话压缩选择可安全替换的历史范围，并在会话日志中记录完整事务。
 *
 * @module coding-compaction-basic/region
 */

import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  CompactionId,
  ManualCompactionError,
  compactCheckpointSource,
  toolPairingBalancedAfter,
  toolPairingBalancedBefore,
} from 'coding-compaction'
import type { CompactionResult } from 'coding-compaction'
import type { CommandId } from 'coding-commands/brand'
import { CONTEXT_WINDOW_EXCEEDED_CODE, createUserMessage, errorChain, LlmError } from 'coding-llm'
import type { Message, UserMessage } from 'coding-llm'
import type { TokenMeasurement, TokenMeter } from 'coding-token-meter'
import type { Session, SessionEvent } from 'coding-session'
import type { Agent } from 'coding-agent'
import { frameSummary } from './summarizer.ts'
import type { SummarizationInput, SummaryResult } from './summarizer.ts'

interface RegionDependencies {
  readonly meter: TokenMeter
  summarize(input: SummarizationInput, agent: Agent, signal?: AbortSignal): Promise<SummaryResult>
}

/** One validated inclusive span of current surface positions. */
interface SurfaceSelection {
  readonly start: number
  readonly end: number
  readonly startIdx: number
  readonly endIdx: number
  readonly shadowedSeqs: readonly number[]
}

/** A selection with its priced snapshot and the replay input built from it. */
interface PreparedCompaction extends SurfaceSelection {
  readonly measurement: TokenMeasurement
  readonly selectedNodes: TokenMeasurement['nodes']
  readonly shadowedTokenCount: number
  readonly input: SummarizationInput
}

type SummarizedCompaction = PreparedCompaction & SummaryResult & {
  readonly checkpointMessage: UserMessage
}

interface CompactionTransactionOptions {
  /** 策略选中的历史前缀可以按摘要窗口缩短，调用方指定的范围必须原样处理。 */
  readonly range: 'prefix' | 'exact'
  /** `current-turn` 归属当前轮次，`null` 表示轮次之间的独立事务。 */
  readonly owner: 'current-turn' | null
  /** 摘要期间必须保持不变的范围。 */
  readonly stability: 'whole-surface' | 'selected-span'
  /** 显式请求检查取消并将失败分类为 {@link ManualCompactionError}，自动策略保留原始错误。 */
  readonly failure: 'raw' | 'classified'
  /** 调用方指定的摘要保留重点。 */
  readonly focus?: string
  /** 事务闭合后执行的持久化检查点。 */
  readonly flush?: () => Promise<void>
  /** 发起本次压缩的命令标识。 */
  readonly sourceCommandId?: CommandId
}

interface CompactionEntryState {
  readonly openTurn: number | null
  readonly unmatchedCompactionStart: SessionEvent<'compaction/start'> | undefined
  readonly latestEndSeedSeq: number | undefined
}

/**
 * Rejects a summary whose replacement boundaries are no longer the ones it was
 * built from, distinguished from summarizer and shrink failures so a manual
 * caller can report the two causes differently.
 */
class SurfaceChangedError extends Error {}

/** 仅供自动压缩重试。切分点来自真正送给摘要模型的前缀，不能用窗口裁剪前的候选范围。 */
export class TruncatedSummaryError extends LlmError {
  constructor(error: LlmError, readonly shorterEnd: number | undefined) {
    super(error.message, error.code, error.failure)
  }
}

/** Whether the summary may still replace the span it was built from. */
type StabilityCheck = (
  dependencies: RegionDependencies,
  session: Session,
  prepared: PreparedCompaction,
) => void

/** Failure captured after `compaction/start` has committed. */
interface TransactionFailure {
  readonly error: unknown
  readonly stage: 'summary' | 'commit'
}

/**
 * 按近期历史保留预算选择前缀，确保切分点不拆开工具调用和结果。
 * @param session - 提供当前表层顺序的会话。
 * @param measurement - 本次选择使用的计量快照。
 * @param retainTokens - 至少逐字保留的尾部 token 数。
 * @returns 包含两端的候选范围，无安全切分点时返回 `null`。
 */
export function selectCompactableRange(
  session: Session,
  measurement: TokenMeasurement,
  retainTokens: number,
): { start: number; end: number } | null {
  const pricedNodes = measurement.nodes
  if (pricedNodes.length === 0) return null

  const surfaceNodes = session.surface.nodes
  if (surfaceNodes.length !== pricedNodes.length
    || surfaceNodes.some((seq, index) => seq !== pricedNodes[index]?.seq)) {
    throw new Error('compaction: token-meter surface does not match the current session surface')
  }

  const length = prefixLength(session, pricedNodes, retainTokens)
  const first = pricedNodes[0]
  const last = pricedNodes[length - 1]
  return first && last ? { start: first.seq, end: last.seq } : null
}

/** 从尾部至少保留一个节点，满足预算后再向前避开尚未配对的工具调用。 */
function prefixLength(session: Session, nodes: TokenMeasurement['nodes'], retainTokens: number): number {
  let retained = 0
  for (let index = nodes.length - 1; index > 0; index -= 1) {
    // oxlint-disable-next-line typescript/no-non-null-assertion
    const node = nodes[index]!
    retained += node.tokens
    if (retained >= retainTokens && toolPairingBalancedBefore(session, node.seq)) return index
  }
  return 0
}

/**
 * 检查会话后同步追加 `compaction/start`，在异步查询窗口和生成摘要之前取得锁。
 * 此后只尝试闭合一次，闭合失败会留下可检测的未配对标记。
 * @param dependencies - 会话计量器和摘要器。
 * @param session - 持有待替换历史的会话。
 * @param start - 首个候选节点序号。
 * @param end - 最后一个候选节点序号。
 * @param agent - 发起摘要请求的智能体。
 * @param options - 范围、归属、稳定性、错误分类与持久化策略。
 * @param signal - 可选的摘要取消信号。
 * @returns 已提交的摘要及实际替换范围。
 */
export async function compactSurfaceRegion(
  dependencies: RegionDependencies,
  session: Session,
  start: number,
  end: number,
  agent: Agent,
  options: CompactionTransactionOptions,
  signal?: AbortSignal,
): Promise<CompactionResult> {
  if (options.failure === 'classified') signal?.throwIfAborted()
  const selection = validateSurfaceRegion(session, start, end)
  const entryState = inspectCompactionEntryState(session.events)
  assertCompactionInactive(
    entryState.unmatchedCompactionStart,
    entryState.latestEndSeedSeq,
    'compaction',
  )

  let owner: number | null
  if (options.owner === null) {
    if (entryState.openTurn !== null) {
      throw new ManualCompactionError('busy', 'compaction requires an idle session: this session already has an open turn')
    }
    owner = null
  } else {
    if (entryState.openTurn === null) {
      throw new Error('compactRegion: no open turn — automatic compaction events must be enclosed in a turn')
    }
    owner = entryState.openTurn
  }

  const compactionId = CompactionId(randomUUID())
  const lifecycle = {
    compactionId,
    ...options.sourceCommandId === undefined ? {} : { sourceCommandId: options.sourceCommandId },
    turn: owner,
  }
  const startEvent = session.append('compaction/start', lifecycle)
  const assertStable: StabilityCheck = options.stability === 'whole-surface'
    ? assertWholeSurfaceUnchanged
    : assertSelectedSpanStable
  let failure: TransactionFailure | undefined
  let flushFailure: unknown
  let result: CompactionResult | undefined
  let closed = false
  let closing = false
  let stage: TransactionFailure['stage'] = 'summary'

  try {
    const prepared = prepareCompaction(dependencies, session, selection, options.focus)
    const summarized = await summarizeCompaction(
      dependencies,
      session,
      prepared,
      agent,
      compactionId,
      options,
      signal,
    )
    if (options.failure === 'classified') signal?.throwIfAborted()
    assertStable(dependencies, session, summarized)
    stage = 'commit'
    const pending = commitCompactionBody(session, startEvent, summarized)
    closing = true
    const endEvent = session.append('compaction/end', lifecycle)
    closed = true
    result = completeCompaction(pending, endEvent)
  } catch (error: unknown) {
    failure = { error, stage: closing ? 'commit' : stage }
    if (!closing) {
      closing = true
      try {
        session.append('compaction/end', { ...lifecycle, error: errorChain(error) })
        closed = true
      } catch (closeError: unknown) {
        failure = { error: closeError, stage: 'commit' }
      }
    }
  }

  if (closed && options.flush !== undefined) {
    try {
      await options.flush()
    } catch (error: unknown) {
      flushFailure = error
    }
  }

  if (options.failure === 'classified') signal?.throwIfAborted()
  if (failure !== undefined) {
    if (options.failure === 'classified') throwClassifiedFailure(failure)
    throw failure.error
  }
  if (flushFailure !== undefined) {
    throw new ManualCompactionError(
      'persistence',
      'explicit compaction durability checkpoint failed',
      { cause: flushFailure },
    )
  }
  /* v8 ignore next -- every path without a result records and throws a failure above. */
  if (result === undefined) throw new Error('compaction committed without a result')
  return result
}

/** Classify one closed explicit attempt without weakening cancellation precedence. */
function throwClassifiedFailure(failure: TransactionFailure): never {
  if (failure.stage === 'commit') {
    throw new ManualCompactionError(
      'commit',
      'explicit compaction did not commit cleanly',
      { cause: failure.error },
    )
  }
  if (failure.error instanceof SurfaceChangedError) {
    throw new ManualCompactionError(
      'changed',
      'the compacted history changed during compaction',
      { cause: failure.error },
    )
  }
  throw new ManualCompactionError(
    'summary',
    'compaction could not produce a smaller summary',
    { cause: failure.error },
  )
}

/**
 * Reject a durable unmatched compaction marker unless a later constructor-seed
 * boundary proves that its owner belongs to an earlier session lifecycle.
 * @param unmatchedCompactionStart - latest unmatched opening marker, if any.
 * @param latestEndSeedSeq - newest constructor-seed boundary, if any.
 * @param stage - operation label included in the busy diagnostic.
 */
function assertCompactionInactive(
  unmatchedCompactionStart: SessionEvent<'compaction/start'> | undefined,
  latestEndSeedSeq: number | undefined,
  stage: string,
): void {
  if (unmatchedCompactionStart === undefined
    || (latestEndSeedSeq !== undefined
      && latestEndSeedSeq > unmatchedCompactionStart.seq)) return
  throw new ManualCompactionError(
    'busy',
    `${stage}: compaction already in progress; the session compaction lock is already active`,
  )
}

/**
 * Recheck the durable compaction lock after an asynchronous policy decision.
 * @param session - session whose latest marker state is inspected.
 * @param stage - operation label included in the busy diagnostic.
 */
export function assertNoActiveCompaction(session: Session, stage: string): void {
  const entryState = inspectCompactionEntryState(session.events)
  assertCompactionInactive(
    entryState.unmatchedCompactionStart,
    entryState.latestEndSeedSeq,
    stage,
  )
}

/** Validate one requested surface-position span before asynchronous work begins. */
function validateSurfaceRegion(session: Session, start: number, end: number): SurfaceSelection {
  const nodes = session.surface.nodes
  const startIdx = nodes.indexOf(start)
  const endIdx = nodes.indexOf(end)
  if (startIdx === -1) throw new Error(`compactRegion: start seq ${start} not found in surface`)
  if (endIdx === -1) throw new Error(`compactRegion: end seq ${end} not found in surface`)
  if (startIdx > endIdx) {
    throw new Error(
      `compactRegion: start seq ${start} (position ${startIdx}) is after end seq ${end} (position ${endIdx}) on the surface`,
    )
  }
  // oxlint-disable-next-line typescript/no-non-null-assertion
  if (!toolPairingBalancedBefore(session, nodes[startIdx]!)) {
    throw new Error(`compactRegion: start seq ${start} is not a balanced boundary (would split a step's tool-call/result pair)`)
  }
  // oxlint-disable-next-line typescript/no-non-null-assertion
  if (!toolPairingBalancedAfter(session, nodes[endIdx]!)) {
    throw new Error(`compactRegion: end seq ${end} is not a balanced boundary (would split a step, or the step is still open)`)
  }

  return { start, end, startIdx, endIdx, shadowedSeqs: nodes.slice(startIdx, endIdx + 1) }
}

/** Snapshot pricing and replay input for a validated surface range. */
function prepareCompaction(
  dependencies: RegionDependencies,
  session: Session,
  selection: SurfaceSelection,
  focus?: string,
): PreparedCompaction {
  const measurement = dependencies.meter.measure(session)
  const selectedNodes = measurement.nodes.slice(selection.startIdx, selection.endIdx + 1)
  if (selectedNodes.length !== selection.shadowedSeqs.length
    || selectedNodes.some((node, index) => node.seq !== selection.shadowedSeqs[index])) {
    throw new SurfaceChangedError('compaction: selected surface changed before summarization began')
  }
  return {
    ...selection,
    measurement,
    selectedNodes,
    shadowedTokenCount: selectedNodes.reduce((total, node) => total + node.tokens, 0),
    input: buildSummarizationInput(session, selection.shadowedSeqs, focus),
  }
}

/** 缩短范围时只取原快照的前缀，避免把窗口查询期间追加的消息纳入摘要。 */
function fitPrefix(session: Session, prepared: PreparedCompaction, historyBudget: number): PreparedCompaction {
  const { selectedNodes, shadowedTokenCount } = prepared
  const excess = shadowedTokenCount - historyBudget
  if (excess <= 0) return prepared
  const length = prefixLength(session, selectedNodes, excess)
  const last = selectedNodes[length - 1]
  if (!last) {
    throw new LlmError('no balanced history prefix fits the summarization context window', CONTEXT_WINDOW_EXCEEDED_CODE)
  }
  const nodes = selectedNodes.slice(0, length)
  const shadowedSeqs = prepared.shadowedSeqs.slice(0, length)
  return {
    ...prepared,
    end: last.seq,
    endIdx: prepared.startIdx + length - 1,
    shadowedSeqs,
    selectedNodes: nodes,
    shadowedTokenCount: nodes.reduce((total, node) => total + node.tokens, 0),
    input: { ...prepared.input, messages: regionMessages(session, shadowedSeqs) },
  }
}

/** 只在选择历史前缀时为摘要留出空间，不能把预留量写进请求或回放日志。 */
const SUMMARY_OUTPUT_RESERVE = 8_192

/** 摘要、缩减检查、提交和回放都使用实际送入摘要模型的同一段历史。 */
async function summarizeCompaction(
  dependencies: RegionDependencies,
  session: Session,
  initial: PreparedCompaction,
  agent: Agent,
  compactionId: CompactionResult['compactionId'],
  options: CompactionTransactionOptions,
  signal?: AbortSignal,
): Promise<SummarizedCompaction> {
  let prepared = initial
  const input = options.range === 'exact' ? initial.input : {
    ...initial.input,
    fitHistory: (capacity: number, maxTokens?: number) => {
      // 扣除系统提示、工具和提供方实测用量高于估算的差额。小窗口至少留一半给待压缩的原文。
      const { totalTokens, surfaceTokens } = initial.measurement
      const remaining = capacity - (totalTokens - surfaceTokens)
      const reserve = Math.min(maxTokens ?? SUMMARY_OUTPUT_RESERVE, Math.max(1, Math.floor(remaining / 2)))
      prepared = fitPrefix(session, initial, remaining - reserve)
      return { messages: prepared.input.messages, ...maxTokens === undefined ? {} : { maxTokens: reserve } }
    },
  }
  let summaryResult: SummaryResult
  try {
    summaryResult = await dependencies.summarize(input, agent, signal)
  } catch (error) {
    if (!(error instanceof LlmError) || error.code !== 'MAX_TOKENS'
      || options.range !== 'prefix' || options.stability !== 'whole-surface') throw error
    signal?.throwIfAborted()
    assertWholeSurfaceUnchanged(dependencies, session, prepared)
    const { selectedNodes, shadowedTokenCount } = prepared
    const length = prefixLength(session, selectedNodes, Math.ceil(shadowedTokenCount / 2))
    throw new TruncatedSummaryError(error, selectedNodes[length - 1]?.seq)
  }
  const checkpointMessage = createUserMessage({
    content: frameSummary(summaryResult.summary),
    source: compactCheckpointSource(compactionId, options.sourceCommandId),
  })
  const framedSummaryTokenCount = dependencies.meter.estimateMessage(checkpointMessage)
  if (framedSummaryTokenCount >= prepared.shadowedTokenCount) {
    throw new Error(
      `summary is not smaller than the shadowed content (${framedSummaryTokenCount} estimated framed tokens >= ${prepared.shadowedTokenCount})`,
    )
  }
  return {
    ...prepared,
    ...summaryResult,
    checkpointMessage,
  }
}

/** Reject a summary prepared against any earlier surface generation. */
function assertWholeSurfaceUnchanged(
  dependencies: RegionDependencies,
  session: Session,
  prepared: PreparedCompaction,
): void {
  const current = dependencies.meter.measure(session)
  if (!isDeepStrictEqual(current.nodes, prepared.measurement.nodes)) {
    throw new SurfaceChangedError('compaction: session surface changed during summarization')
  }
}

/**
 * Require only that the selected span remain the same present, contiguous,
 * equally priced, balanced replacement target. Nodes added outside it remain
 * visible and do not invalidate the summary.
 */
function assertSelectedSpanStable(
  dependencies: RegionDependencies,
  session: Session,
  prepared: PreparedCompaction,
): void {
  let current: SurfaceSelection
  try {
    current = validateSurfaceRegion(session, prepared.start, prepared.end)
  } catch (error: unknown) {
    throw new SurfaceChangedError(
      'compaction: the selected span is no longer a valid replacement target',
      { cause: error },
    )
  }
  if (!isDeepStrictEqual([...current.shadowedSeqs], [...prepared.shadowedSeqs])) {
    throw new SurfaceChangedError('compaction: the selected span changed during summarization')
  }
  const measured = dependencies.meter.measure(session).nodes.slice(current.startIdx, current.endIdx + 1)
  if (!isDeepStrictEqual(measured, prepared.selectedNodes)) {
    throw new SurfaceChangedError('compaction: the selected span was rewritten during summarization')
  }
}

/** 连续追加摘要及其替换消息，确保计量事件与替换操作相邻。 */
function commitCompactionBody(
  session: Session,
  startEvent: SessionEvent<'compaction/start'>,
  summarized: SummarizedCompaction,
): Omit<CompactionResult, 'endSeq'> {
  const {
    start,
    end,
    shadowedSeqs,
    shadowedTokenCount,
    summary,
    provider,
    model,
    reasoningEffort,
    maxTokens,
    usage,
    checkpointMessage,
  } = summarized
  const callProvenance = summarized.llmStreamCall === true
    ? { rawOutput: summarized.rawOutput, llmStreamCall: true as const }
    : summarized.rawOutput === undefined ? {} : { rawOutput: summarized.rawOutput }
  const summaryEvent = session.append('compaction/summary', {
    compactionId: startEvent.data.compactionId,
    ...startEvent.data.sourceCommandId === undefined
      ? {}
      : { sourceCommandId: startEvent.data.sourceCommandId },
    summary,
    ...summarized.input.focus === undefined ? {} : { focus: summarized.input.focus },
    ...callProvenance,
    shadowedRange: { start, end },
    shadowedSeqs: [...shadowedSeqs],
    shadowedTokenCount,
    provider,
    model,
    ...reasoningEffort === undefined ? {} : { reasoningEffort },
    ...maxTokens === undefined ? {} : { maxTokens },
    ...usage === undefined ? {} : { usage },
  })
  session.append('user/message', checkpointMessage, {
    surfaceOp: { op: 'replace', start, end },
    sourceEventSeqs: [startEvent.seq, summaryEvent.seq, ...shadowedSeqs],
  })
  return {
    compactionId: startEvent.data.compactionId,
    ...startEvent.data.sourceCommandId === undefined
      ? {}
      : { sourceCommandId: startEvent.data.sourceCommandId },
    startSeq: startEvent.seq,
    summarySeq: summaryEvent.seq,
    summary,
    shadowedRange: { start, end },
    shadowedSeqs: [...shadowedSeqs],
    shadowedTokenCount,
  }
}

/** Attach the successfully appended close event to a pending result. */
function completeCompaction(
  pending: Omit<CompactionResult, 'endSeq'>,
  endEvent: SessionEvent<'compaction/end'>,
): CompactionResult {
  return { ...pending, endSeq: endEvent.seq }
}

/**
 * 以最近请求的系统提示和工具定义重建历史前缀，摘要指令由摘要器单独追加。
 */
function buildSummarizationInput(
  session: Session,
  shadowedSeqs: readonly number[],
  focus?: string,
): SummarizationInput {
  const header = session.requestHeader()
  return {
    ...header?.system === undefined ? {} : { system: header.system },
    ...header?.tools === undefined ? {} : { tools: header.tools },
    messages: regionMessages(session, shadowedSeqs),
    ...focus === undefined ? {} : { focus },
  }
}

function regionMessages(session: Session, shadowedSeqs: readonly number[]): Message[] {
  const events = session.events
  return shadowedSeqs
    // oxlint-disable-next-line typescript/no-non-null-assertion -- 已校验的表层序号对应不可变日志项。
    .map(seq => session.deriveEventMessage(events[seq]!))
    .filter((message): message is Message => message !== null)
}

/** Inspect open-turn, unmatched-compaction, and latest seed-boundary state independently. */
function inspectCompactionEntryState(events: readonly SessionEvent[]): CompactionEntryState {
  let openTurn: number | null = null
  let openTurnStateKnown = false
  let unmatchedCompactionStart: SessionEvent<'compaction/start'> | undefined
  let compactionEntryStateKnown = false
  let latestEndSeedSeq: number | undefined
  for (let index = events.length - 1; index >= 0; index -= 1) {
    // oxlint-disable-next-line typescript/no-non-null-assertion
    const event = events[index]!
    if (latestEndSeedSeq === undefined && event.type === 'session/end-seed') {
      latestEndSeedSeq = event.seq
    }
    if (!compactionEntryStateKnown) {
      if (event.type === 'compaction/start') {
        unmatchedCompactionStart = event
        compactionEntryStateKnown = true
      } else if (event.type === 'compaction/end') {
        compactionEntryStateKnown = true
      }
    }
    if (!openTurnStateKnown) {
      if (event.type === 'turn/start') {
        openTurn = event.data.turn
        openTurnStateKnown = true
      } else if (event.type === 'turn/end') {
        openTurnStateKnown = true
      }
    }
    if (openTurnStateKnown
      && compactionEntryStateKnown
      && latestEndSeedSeq !== undefined) break
  }
  return { openTurn, unmatchedCompactionStart, latestEndSeedSeq }
}
