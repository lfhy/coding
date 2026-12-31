/**
 * Basic replay-aware compaction backend.
 *
 * @module coding-compaction-basic
 */

import { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { CompactionEngine, isCompactCheckpointSource, ManualCompactionError } from 'coding-compaction'
import type { CompactionResult, CompactionTrigger, ContextCompactionRequest } from 'coding-compaction'
import type { TokenMeter } from 'coding-token-meter'
import type { Session } from 'coding-session'
import { CONTEXT_WINDOW_EXCEEDED_CODE, LlmError, assertNever } from 'coding-llm'
import type { LlmCallConfig } from 'coding-llm'
import type { Agent, PreStepDecision } from 'coding-agent'
import type { CommandId } from 'coding-commands/brand'
// Type-only: makes the optional sibling service available to `ctx.get()`.
import type {} from 'coding-compaction-tool-result-pruner'
import {
  resolveCompactSpec,
  resolveConfig,
  resolveTargetPolicy,
  TargetPressureConfigError,
} from './config.ts'
import {
  assertNoActiveCompaction,
  compactSurfaceRegion,
  selectCompactableRange,
  TruncatedSummaryError,
} from './region.ts'
import { summarizeWithLlm } from './summarizer.ts'
import type { SummarizationInput, SummaryResult } from './summarizer.ts'
import type {
  BasicCompactionConfig,
  ModelCompactPolicyConfig,
  ResolvedConfig,
} from './types.ts'

export type {
  BasicCompactionConfig,
  CompactionPolicyConfig,
  ModelCompactPolicyConfig,
  ResolvedCompactSpec,
  ResolvedConfig,
  ResolvedRetention,
  ResolvedTargetPolicy,
} from './types.ts'

/** The region transaction's view of this service's dynamically dispatched summarizer. */
type RegionSummarize = (input: SummarizationInput, agent: Agent, signal?: AbortSignal) => Promise<SummaryResult>

/** Resolve the exact provider/model durably routed for the latest request. */
function routedTarget(
  session: Session,
): Pick<LlmCallConfig, 'provider' | 'model'> | undefined {
  const config = session.requestHeader()?.config
  if (config === undefined || config.provider.length === 0 || config.model.length === 0) {
    return undefined
  }
  return { provider: config.provider, model: config.model }
}

/** Resolve the conversation target used to select an optional policy override. */
function conversationTarget(
  agent: Agent,
): Pick<LlmCallConfig, 'provider' | 'model'> | undefined {
  const routed = routedTarget(agent.session)
  if (routed !== undefined) return routed
  if (agent.options.provider === undefined || agent.options.provider.length === 0
    || agent.options.model === undefined || agent.options.model.length === 0) return undefined
  return { provider: agent.options.provider, model: agent.options.model }
}

const thresholdRatioSchema = z.number()
const retainRatioSchema = z.number()
const retainTokensSchema = z.number().step(1).min(0)
const summarizationProviderSchema = z.string()
const summarizationModelSchema = z.string()
const maxTokensSchema = z.number().step(1).min(1)
const compactionRetriesSchema = z.number().step(1).min(0)
const maxOverflowRetriesSchema = z.number().step(1).min(0)

const modelPolicy: z<ModelCompactPolicyConfig> = z.object({
  provider: z.string().required(),
  model: z.string().required(),
  thresholdRatio: thresholdRatioSchema,
  retainRatio: retainRatioSchema,
  retainTokens: retainTokensSchema,
  summarizationProvider: summarizationProviderSchema,
  summarizationModel: summarizationModelSchema,
  maxTokens: maxTokensSchema,
  compactionRetries: compactionRetriesSchema,
  maxOverflowRetries: maxOverflowRetriesSchema,
})

/**
 * Dependency-light compaction backend using `ctx.tokenMeter` for pressure,
 * retention, cited source events, and summary-convergence pricing.
 *
 * `summarize()` is the sole subclass customization hook; the replay and durable
 * mutation strategy stays fixed so every pricing decision uses the singleton
 * token meter.
 */
export class BasicCompactionEngine extends CompactionEngine {
  static inject = ['llm', 'tokenMeter', 'sessions']

  static Config: z<BasicCompactionConfig> = z.object({
    thresholdRatio: thresholdRatioSchema,
    retainRatio: retainRatioSchema,
    retainTokens: retainTokensSchema,
    summarizationProvider: summarizationProviderSchema,
    summarizationModel: summarizationModelSchema,
    maxTokens: maxTokensSchema,
    compactionRetries: compactionRetriesSchema,
    maxOverflowRetries: maxOverflowRetriesSchema,
    modelPolicies: z.array(modelPolicy),
    auto: z.boolean(),
  })

  /** Resolved and validated compaction configuration. */
  readonly config: ResolvedConfig

  private readonly warnedPressureConfigTargets = new Set<string>()
  private readonly overflowRetries = new WeakMap<Agent, number>()
  private readonly overflowAgents = new WeakMap<Session, Agent>()

  constructor(ctx: Context, config: BasicCompactionConfig = {}) {
    super(ctx)
    this.config = resolveConfig(config)
    if (this.config.auto) this._registerAutomaticCompaction()
  }

  /** 在步骤开始前压缩历史，或在提供方确认溢出后恢复。调用时仍使用子类覆盖的压缩方法。 */
  private _registerAutomaticCompaction(): void {
    const { ctx } = this
    const logResult = (result: CompactionResult, trigger: string): void => {
      ctx.logger.info(
        `compaction (${trigger}): shadowed ${result.shadowedSeqs.length} surface nodes `
        + `(seqs ${result.shadowedRange.start}-${result.shadowedRange.end}, `
        + `~${result.shadowedTokenCount} tokens)`,
      )
    }

    ctx.on('agent/pre-step', async (
      { agent, signal },
      next,
    ): Promise<PreStepDecision> => {
      if (!signal.aborted) {
        try {
          const result = await this.compactIfNeeded(agent, 'pressure', signal)
          if (result !== null) logResult(result, 'step pressure')
        } catch (error: unknown) {
          // 抛错让驱动器归还尚未写入历史的输入。继续执行会把同一份超长历史发给每个工具步骤。
          if (error instanceof TruncatedSummaryError) {
            signal.throwIfAborted()
            throw new LlmError(
              '自动压缩的摘要达到输出上限，本轮已暂停。发送“继续”可重新尝试，已排队的输入无需重发。',
              'COMPACTION_TRUNCATED',
              { cause: error },
            )
          }
          if (error instanceof TargetPressureConfigError) {
            if (this.warnedPressureConfigTargets.has(error.targetKey)) return next()
            this.warnedPressureConfigTargets.add(error.targetKey)
          }
          const message = error instanceof Error ? error.message : String(error)
          ctx.logger.warn(`step compaction failed: ${message}; continuing the turn`)
        }
      }
      return next()
    })

    ctx.on('agent/status', ({ agent, status }) => {
      if (status === 'idle') this.overflowRetries.delete(agent)
    })

    // A successful response starts a fresh overflow-recovery sequence even
    // when tool calls continue the same turn into another request.
    ctx.on('session/event', (session, event) => {
      if (event.type !== 'assistant/message') return
      const agent = this.overflowAgents.get(session)
      if (agent !== undefined) this.overflowRetries.delete(agent)
    })

    ctx.on('agent/request-error', async (
      { agent, failure, signal },
      next,
    ) => {
      if (failure.code !== CONTEXT_WINDOW_EXCEEDED_CODE || signal.aborted) return next()
      this.overflowAgents.set(agent.session, agent)
      const target = routedTarget(agent.session)
      if (target === undefined) return next()
      const policy = resolveTargetPolicy(this.config, target)
      const retries = this.overflowRetries.get(agent) ?? 0
      if (retries >= policy.maxOverflowRetries) return next()

      const generation = agent.session.surface.replaceGeneration
      let result: CompactionResult | null
      try {
        result = await this.compactIfNeeded(agent, 'context-overflow', signal)
      } catch (recoveryError: unknown) {
        const message = recoveryError instanceof Error ? recoveryError.message : String(recoveryError)
        // A model-free prune can land before later summary work fails. That
        // durable reduction is sufficient retry proof; do not discard it just
        // because the optional second phase threw. Cancellation still wins.
        // oxlint-disable-next-line typescript/no-unnecessary-condition -- the signal can abort while recovery is awaited.
        if (!signal.aborted && agent.session.surface.replaceGeneration > generation) {
          ctx.logger.warn(
            `context-overflow compaction failed after durable surface progress: ${message}; `
            + 'retrying from the replacement surface',
          )
          this.overflowRetries.set(agent, retries + 1)
          return { kind: 'retry' }
        }
        ctx.logger.warn(
          // oxlint-disable-next-line typescript/no-unnecessary-condition -- the signal can abort while recovery is awaited.
          `context-overflow compaction failed: ${message}; ${signal.aborted
            ? 'cancellation prevents retry'
            : 'preserving the original request error'}`,
        )
        return next()
      }
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- the signal can abort while compaction is awaited.
      if (signal.aborted
        || agent.session.surface.replaceGeneration <= generation) return next()
      if (result !== null) logResult(result, 'context overflow recovery')
      this.overflowRetries.set(agent, retries + 1)
      return { kind: 'retry' }
    })
  }

  /**
   * 默认按摘要模型当前容量回放会话前缀，通过一次 `ctx.llm.stream()` 生成摘要。
   * 子类可覆盖此方法。若调用 `input.fitHistory` 缩短前缀，必须用返回的消息生成摘要。
   * @param input - 原请求的系统提示、工具和候选消息。
   * @param agent - 提供当前路由、备用模型和会话标识。
   * @param signal - 转发给摘要器的取消信号。
   * @returns 纯文本摘要及辅助调用的实际参数和输出。
   */
  protected async summarize(
    input: SummarizationInput,
    agent: Agent,
    signal?: AbortSignal,
  ): Promise<SummaryResult> {
    const target = conversationTarget(agent)
    const config = target === undefined
      ? this.config
      : resolveTargetPolicy(this.config, target)
    return summarizeWithLlm(this.ctx, config, input, agent, signal)
  }

  /**
   * 按最近请求的压力或提供方确认的溢出压缩历史。溢出时绕过压力阈值和常规保留预算，
   * 两条路径都按摘要模型的窗口限制前缀。
   * @param agent - 提供待计量会话的智能体。
   * @param trigger - 步骤边界的压力检查或溢出恢复。
   * @param signal - 转发给摘要器的轮次取消信号。
   * @returns 最后一次摘要的结果，未生成摘要时返回 `null`。
   */
  override async compactIfNeeded(
    agent: Agent,
    trigger: CompactionTrigger,
    signal: AbortSignal,
  ): Promise<CompactionResult | null> {
    const target = routedTarget(agent.session)
    if (target === undefined) return null
    const policy = resolveTargetPolicy(this.config, target)
    const meter = this.ctx.tokenMeter
    let measurement = meter.measure(agent.session)
    switch (trigger) {
      case 'context-overflow':
        break
      case 'pressure':
        break
      /* v8 ignore next -- closed-union exhaustiveness guard */
      default:
        assertNever(trigger, 'compaction trigger')
    }

    // 溢出时可直接剪枝，常规压力检查须先确认已达到该模型的阈值。
    const prune = this.ctx.get('toolResultPruner')

    if (trigger === 'context-overflow') {
      if (prune !== undefined) {
        prune.pruneSession(agent.session)
        measurement = meter.measure(agent.session)
      }
      const range = selectCompactableRange(agent.session, measurement, 0)
      if (range === null) return null
      return this.compactTurnRegion(range, 'prefix', agent, signal)
    }

    const context = (await this.ctx.llm.resolveModelInfo(target.provider, target.model, signal)).context
    assertNoActiveCompaction(agent.session, 'automatic pressure compaction')
    const targetKey = `${target.provider}/${target.model}`
    if (context === undefined) {
      throw new TargetPressureConfigError(
        targetKey,
        `compaction-basic: no context capacity for ${targetKey}; `
        + 'configure contextWindow on that adapter model',
      )
    }
    const spec = resolveCompactSpec(policy, context.contextWindow)
    if (measurement.totalTokens < spec.thresholdTokens) return null

    // 剪枝可能已释放足够空间，选择摘要范围前需重新计量。
    if (prune !== undefined) {
      prune.pruneSession(agent.session)
      measurement = meter.measure(agent.session)
    }
    if (measurement.totalTokens < spec.thresholdTokens) return null

    let result: CompactionResult | null = null
    let shorter: { start: number; end: number; failure: TruncatedSummaryError } | undefined
    for (let attempt = 0; attempt <= spec.compactionRetries; attempt += 1) {
      signal.throwIfAborted()
      const range = shorter ?? selectCompactableRange(agent.session, measurement, spec.retainTokens)
      if (range === null) {
        /* v8 ignore else -- concrete replacement preserves a compactable checkpoint; subclass hooks cannot mutate it. */
        if (result === null) return null
        /* v8 ignore next -- paired with the defensive post-success branch above. */
        break
      }
      // 请求仍在窗口内，且即使移除唯一可选的旧检查点也达不到阈值时，等待更多历史可供合并。
      const first = measurement.nodes[0]
      if (first && range.start === range.end && measurement.totalTokens < spec.contextWindow
        && measurement.totalTokens - first.tokens >= spec.thresholdTokens) {
        const head = agent.session.events[range.start]
        if (head?.type === 'user/message' && isCompactCheckpointSource(head.data.source)) {
          if (shorter !== undefined) throw shorter.failure
          return result
        }
      }
      try {
        result = await this.compactTurnRegion(range, 'prefix', agent, signal)
      } catch (error) {
        if (!(error instanceof TruncatedSummaryError) || error.shorterEnd === undefined
          || attempt >= spec.compactionRetries) throw error
        // 截断重试和成功后继续缩减共用次数上限，每次只提交已经完整摘要的那段历史。
        shorter = { start: range.start, end: error.shorterEnd, failure: error }
        continue
      }
      shorter = undefined
      measurement = meter.measure(agent.session)
      if (measurement.totalTokens < spec.thresholdTokens) return result
    }

    throw new Error(
      `compaction still above threshold after ${spec.compactionRetries + 1} compaction attempts `
      + `(${measurement.totalTokens} estimated tokens >= threshold ${spec.thresholdTokens})`,
    )
  }

  /**
   * 压缩指定的完整范围，摘要窗口不足时不会自行缩短范围。
   * @param start - 起始节点的日志序号，包含该节点。
   * @param end - 末尾节点的日志序号，包含该节点。
   * @param agent - 拥有目标会话的智能体。
   * @param signal - 可选的摘要取消信号。
   * @returns 已提交的压缩结果。
   */
  override async compactRegion(
    start: number,
    end: number,
    agent: Agent,
    signal?: AbortSignal,
  ): Promise<CompactionResult> {
    return this.compactTurnRegion({ start, end }, 'exact', agent, signal)
  }

  private compactTurnRegion(
    { start, end }: { start: number; end: number },
    range: 'prefix' | 'exact',
    agent: Agent,
    signal?: AbortSignal,
  ): Promise<CompactionResult> {
    return compactSurfaceRegion(
      this.regionDependencies(),
      agent.session,
      start,
      end,
      agent,
      { range, owner: 'current-turn', stability: 'whole-surface', failure: 'raw' },
      signal,
    )
  }

  /**
   * 响应模型的轮内压缩请求，保留正在执行的步骤。只要求实际替换的范围保持稳定，
   * 摘要期间追加的工具结果仍会保留。
   * @param agent - 拥有当前轮次的智能体。
   * @param request - 模型请求及可选的保留重点。
   * @param signal - 发起调用的工具的取消信号。
   * @returns 已提交的压缩结果，没有安全范围时返回 `null`。
   */
  override async compactContext(
    agent: Agent,
    request: ContextCompactionRequest,
    signal: AbortSignal,
  ): Promise<CompactionResult | null> {
    signal.throwIfAborted()
    const range = selectCompactableRange(
      agent.session,
      this.ctx.tokenMeter.measure(agent.session),
      0,
    )
    if (range === null) return null
    return compactSurfaceRegion(
      this.regionDependencies(),
      agent.session,
      range.start,
      range.end,
      agent,
      {
        range: 'prefix',
        owner: 'current-turn',
        stability: 'selected-span',
        failure: 'classified',
        ...request.focus === undefined ? {} : { focus: request.focus },
      },
      signal,
    )
  }

  /**
   * 在空闲会话中压缩一次较早历史，不受自动阈值限制。等待独立事务持久化后才释放下一轮。
   * @param agent - 将下一轮推迟到压缩结束的空闲智能体。
   * @param signal - 本次压缩的取消信号。
   * @param sourceCommandId - 用于关联命令与摘要的发起方标识。
   * @returns 已提交的压缩结果，没有安全范围时返回 `null`。
   */
  override compactNow(
    agent: Agent,
    signal: AbortSignal,
    sourceCommandId?: CommandId,
  ): Promise<CompactionResult | null> {
    signal.throwIfAborted()
    try {
      return agent.runMaintenance(async (agentSignal) => {
        const operationSignal = AbortSignal.any([agentSignal, signal])
        try {
          operationSignal.throwIfAborted()
          const range = selectCompactableRange(
            agent.session,
            this.ctx.tokenMeter.measure(agent.session),
            0,
          )
          if (range === null) return null
          return await compactSurfaceRegion(
            this.regionDependencies(),
            agent.session,
            range.start,
            range.end,
            agent,
            {
              range: 'prefix',
              owner: null,
              stability: 'selected-span',
              failure: 'classified',
              ...sourceCommandId === undefined ? {} : { sourceCommandId },
              flush: async () => {
                await this.ctx.sessions.flush(agent.session)
              },
            },
            operationSignal,
          )
        } catch (error: unknown) {
          if (agentSignal.aborted && operationSignal.reason === agentSignal.reason) {
            throw new ManualCompactionError(
              'cancelled',
              'manual compaction was cancelled',
              { cause: error },
            )
          }
          operationSignal.throwIfAborted()
          throw error
        }
      })
    } catch (error: unknown) {
      throw new ManualCompactionError(
        'busy',
        'manual compaction requires an idle agent with no waking queued work',
        { cause: error },
      )
    }
  }

  /** Bind the effective token meter and dynamically dispatched summarizer hook. */
  private regionDependencies(): { meter: TokenMeter; summarize: RegionSummarize } {
    return {
      meter: this.ctx.tokenMeter,
      summarize: (input, owner, abort) => this.summarize(input, owner, abort),
    }
  }
}

export default BasicCompactionEngine
