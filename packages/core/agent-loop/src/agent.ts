/**
 * dsh 负责驱动轮次、队列、流式响应、重试和工具中断恢复。
 * Coding 在同一 Agent 上提供现有的模型选择、预设、审批、ACP 和持久化边界。
 * @module coding-agent-loop/agent
 */
import type { Context } from '@deepseek-ai/cordis'
import { ReactLoopAgent as DshDriver, inboxProjectionDefinition, type InboxState } from '@deepseek-ai/dsh-agent-loop/host'
import type {
  Agent, AgentEventDispatch, AgentOptions, PreStepDecision, RequestFinish, RequestFinishAction,
} from 'coding-agent'
import { agentEvents, assembleContextFor, assertExecutionHistoryCompatible } from 'coding-agent'
import type { GenerateOptions, LlmCallConfig, LlmFailure, PreparedLlmCall, StreamChunk, ToolCallBlock } from 'coding-llm'
import { LlmError, deepFreeze, errorChain, markAgentLoopRequest } from 'coding-llm'
import type { Scope } from 'coding-scope'
import { createScope } from 'coding-scope'
import type {
  EpochHeader, RequestContext, Session, SessionEventMap, SessionId, TurnEndReason, UserMessage,
} from 'coding-session'
import { canonicalHeader, headerEquals } from 'coding-session'
import { joinContextSections, renderContextSections, renderPrompt } from 'coding-system-prompt'
import type { PromptAssembly } from 'coding-system-prompt'
import { restoreKernelTurn } from './kernel-history.ts'
import { runAcpTurn } from './acp-turn.ts'
import { claimedSurfaceIntent } from './claimed-surface.ts'
import { ExecutionTargetProjection } from './execution-target.ts'
import { RuntimeContextProjection } from './runtime-context.ts'
import { executeToolCalls } from './tool-calls.ts'

type StepEndReason = Extract<TurnEndReason, { kind: 'completed' | 'max-tokens' }>
type EnterStep = { kind: 'enter'; messages: UserMessage[]; assembly: PromptAssembly }

/** 只在此处适配 dsh 的带品牌序号和 Coding 的数字序号。队列状态转换由官方投影实现。 */
function projectInbox(session: Session): () => InboxState<UserMessage> {
  let state = inboxProjectionDefinition.init<UserMessage>()
  let cursor = session.header.seedLength ?? 0
  const read = (): InboxState<UserMessage> => {
    if (cursor === session.seq) return state
    const events = session.events
    while (cursor < events.length) {
      const event = events[cursor]
      if (!event) throw new Error(`会话队列缺少序号 ${cursor}`)
      if (event.type === 'agent/inbox/spliced' || event.type === 'step/start'
        || event.type === 'turn/end' || event.type === 'session/end-seed') {
        state = inboxProjectionDefinition.apply(state, event)
      } else if (event.type === 'user/message' && state.claim.pending.length !== 0) {
        // ACP 不产生 step/start。已写入会话的输入不能在远端失败后自动再次投递。
        state = { ...state, claim: { ...state.claim, pending: [] } }
      }
      cursor++
    }
    return state
  }
  read()
  return read
}

type HostedAgent = Agent & {
  readonly scope: Scope
  readonly inbox: Agent['inbox'] & { restoreInterrupted(): void }
  wake(): void
}

interface HostBinding {
  inbox(): InboxState<UserMessage>
  bindHost(agent: Agent): CodingHost
}

// 上游发行包只公开插件工厂。仓库的版本补丁暴露同一驱动器，并允许注入现有的 Host 协议。
const KernelDriver = DshDriver as new (
  context: Context, id: SessionId, options: AgentOptions, session: Session,
  binding: HostBinding, lastTurn: number, lifetime: AbortSignal,
) => HostedAgent

/** 由官方 ReactLoopAgent 实例直接持有作用域、队列、取消信号和唯一的调度循环。 */
export class ReactLoopAgent extends KernelDriver {
  constructor(loopCtx: Context, id: SessionId, options: AgentOptions, session: Session, lifetime = new AbortController().signal) {
    const inbox = projectInbox(session)
    const lastTurn = restoreKernelTurn(session.header, session.events)
    super(loopCtx, id, options, session, {
      inbox, bindHost: agent => new CodingHost(loopCtx, agent),
    }, lastTurn, lifetime)
  }
}

/** 新的请求不得沿用上一次模型适配器补出的参数。 */
function requestProposal(header: EpochHeader): LlmCallConfig {
  if (header.adapterDefaults === undefined) return header.config
  const proposal = { ...header.config }
  if (header.adapterDefaults.reasoningEffort === true) delete proposal.reasoningEffort
  if (header.adapterDefaults.maxTokens === true) delete proposal.maxTokens
  return proposal
}

/** 只承接 Coding 与上游约定不同的服务，不持有另一个驱动器或消息队列。 */
class CodingHost {
  readonly scope: Scope
  readonly ctx: Context
  readonly dispatch: AgentEventDispatch
  private readonly runtimeContext: RuntimeContextProjection
  private readonly executionTarget: ExecutionTargetProjection
  private requestHeaderLogged = false
  private chunkSeqs: number[] = []
  private position: { turn: number; step: number } | undefined

  constructor(private readonly loopCtx: Context, private readonly agent: Agent) {
    this.dispatch = agentEvents(loopCtx, agent)
    this.scope = createScope(loopCtx, agent)
    this.ctx = this.scope.ctx.extend({ agent })
    this.runtimeContext = new RuntimeContextProjection(this.ctx, agent.session)
    this.executionTarget = new ExecutionTargetProjection(this.ctx, agent.session)
  }

  /** 只有当前执行目标指向 ACP 时才接管轮次，不允许不兼容的外部历史回退到本地模型。 */
  externalTurn(turn: number, signal: AbortSignal): Promise<StepEndReason> | undefined {
    const execution = this.executionTarget.current()
    if (execution.kind === 'acp' || this.executionTarget.hasExternalHistory()) {
      assertExecutionHistoryCompatible(this.agent.session, execution)
    }
    if (execution.kind === 'acp') return runAcpTurn(this.loopCtx, this.agent, this.dispatch, execution, turn, signal)
    return undefined
  }

  /** 官方队列已经认领本批输入，插件仍可在步骤开始前改写或拒绝它。 */
  async preStep(
    claimed: UserMessage[], position: { turn: number; step: number }, signal: AbortSignal,
  ): Promise<{ kind: 'reject' } | EnterStep> {
    const assembly = await this.loopCtx.systemPrompt.assemble(assembleContextFor(this.agent, signal))
    signal.throwIfAborted()
    const sections = renderContextSections(assembly)
    const context = this.runtimeContext.project(joinContextSections(sections), sections)
    const decision = await this.dispatch.waterfall(
      'agent/pre-step', { messages: claimed, ...position, signal },
      (): Promise<PreStepDecision> => Promise.resolve<PreStepDecision>({
        kind: 'enter',
        messages: context === undefined ? claimed : [...claimed, context],
      }),
    )
    signal.throwIfAborted()
    return decision.kind === 'reject' ? decision : { ...decision, assembly }
  }

  /** 原有流式卡片和存储后端只消费 Coding 分片。尝试重发时不重复写入用户输入。 */
  async request(turn: number, step: number, decision: EnterStep, firstAttempt: boolean, signal: AbortSignal) {
    if (firstAttempt) {
      const { session } = this.agent
      for (const message of decision.messages) {
        const intent = claimedSurfaceIntent(message)
        // 认领重试消息后，pre-step 可能已将原提问并入检查点。保留这次唤醒，不能再替换已隐藏的节点。
        if (intent.surfaceOp !== 'append') {
          const original = session.events[intent.surfaceOp.start]
          if (original?.type === 'user/message' && original.data.source.kind === 'user'
            && !session.surface.nodes.includes(original.seq)) continue
        }
        session.append('user/message', message, intent)
      }
    }
    const { assembly } = decision
    return this.buildRequest(turn, step, assembly.tools, renderPrompt(assembly), signal)
  }

  /** dsh 的流式分片已完成单次快照，按原日志协议同步交付，避免向客户端重复广播。 */
  stream(frame: { type: 'start'; turn: number; step: number } | { type: 'chunk'; chunk: StreamChunk } | { type: 'end' }): void {
    if (frame.type === 'start') {
      this.position = { turn: frame.turn, step: frame.step }
      this.chunkSeqs = []
    } else if (frame.type === 'chunk') {
      if (!this.position) throw new Error('助手分片缺少尝试起点')
      this.chunkSeqs.push(this.agent.session.append('assistant/chunk', { ...this.position, chunk: frame.chunk }).seq)
    } else {
      this.position = undefined
    }
  }

  /** v4 单次尝试的流在原日志中已经按分片保存，成功或被打断时才追加最终助手消息。 */
  append(...entry:
    | ['assistant/message', SessionEventMap['assistant/message']]
    | ['assistant/attempt', { turn: number; step: number }]
  ): { seq: number | undefined } {
    const { session } = this.agent
    if (entry[0] === 'assistant/attempt') return { seq: this.chunkSeqs.at(-1) }
    const { turn, step, message, usage, interrupted } = entry[1]
    return session.append('assistant/message', {
      turn, step, message,
      ...usage === undefined ? {} : { usage },
      ...interrupted === undefined ? {} : { interrupted },
    }, { surfaceOp: 'append', sourceEventSeqs: this.chunkSeqs })
  }

  /** 保留失败重试和压缩策略，同时允许 dsh 的结束事件在重发前执行异步操作。 */
  finish(payload: RequestFinish): Promise<RequestFinishAction> {
    return this.dispatch.waterfall('agent/request-finish', payload, () => {
      const { turn, step, config, reason, retryPolicy, signal } = payload
      if (reason.kind !== 'error' && reason.kind !== 'aborted') return Promise.resolve(undefined)
      return this.dispatch.waterfall('agent/request-error', {
        turn, step, provider: config.provider, failure: reason.failure, retryPolicy, signal,
      }, () => Promise.resolve(undefined))
    })
  }

  error(failure: LlmFailure): LlmError {
    return new LlmError(failure.message, failure.code, failure)
  }

  failure(error: unknown): LlmFailure {
    return error instanceof LlmError ? error.failure : { message: errorChain(error), code: 'UNKNOWN' }
  }

  /** 沿用同一 Agent 的权限、审批和并行调度策略，保留远程执行环境。 */
  async tools(turn: number, step: number, calls: ToolCallBlock[], signal: AbortSignal): Promise<StepEndReason | null> {
    const { inbox } = this.agent
    const { concluded } = await executeToolCalls(
      this.loopCtx, turn, step, calls, signal,
      context => inbox.splice('next-step', inbox.nextStep.length, 0, [context]),
    )
    return concluded ? { kind: 'completed' } : null
  }

  /** 组装冻结请求，并绑定解析其确切模型默认值的适配器注册。 */
  private async buildRequest(
    turn: number,
    step: number,
    tools: GenerateOptions['tools'] & object,
    system: string,
    signal: AbortSignal,
  ): Promise<{ request: GenerateOptions; config: LlmCallConfig; preparedCall?: PreparedLlmCall }> {
    const { session, options, id } = this.agent

    // 只继承同一模型上明确设置的推理档位，避免把旧适配器默认值传给新的路由。
    const persistedHeader = session.requestHeader()
    const persistedConfig = persistedHeader?.config
    const route = { provider: options.provider ?? '', model: options.model ?? '' }
    const reasoningEffort = persistedConfig?.provider === route.provider
      && persistedConfig.model === route.model
      && persistedHeader?.adapterDefaults?.reasoningEffort !== true
      ? persistedConfig.reasoningEffort
      : undefined
    const maxTokens = options.maxTokens
    const seedConfig = deepFreeze(structuredClone(
      this.requestHeaderLogged && persistedHeader !== undefined
        ? requestProposal(persistedHeader)
        : {
          ...route,
          ...reasoningEffort === undefined ? {} : { reasoningEffort },
          ...maxTokens === undefined ? {} : { maxTokens },
        },
    ))
    const proposedConfig = await this.dispatch.waterfall(
      'agent/request', { turn, step, signal },
      () => Promise.resolve(seedConfig),
    )
    signal.throwIfAborted()
    if (!proposedConfig.provider || !proposedConfig.model) {
      throw new Error(`agent "${id}" has no provider/model: set AgentOptions.provider and AgentOptions.model or supply both via the agent/request waterfall`)
    }
    let config: LlmCallConfig
    let preparedCall: PreparedLlmCall | undefined
    try {
      preparedCall = await this.loopCtx.llm.prepareCall(proposedConfig, signal)
      config = preparedCall.config
    } catch (error: unknown) {
      // 中间件仍可处理未注册的路由，真正的模型调用必须有对应的适配器。
      if (!(error instanceof LlmError) || error.code !== 'NO_ADAPTER') throw error
      config = proposedConfig
    }
    signal.throwIfAborted()

    let delegatedHistory = 0
    await this.dispatch.waterfall(
      'agent/request-history', {
        session,
        config: preparedCall?.config ?? deepFreeze(structuredClone(config)),
        ...preparedCall?.inputModalities === undefined
          ? {}
          : { inputModalities: preparedCall.inputModalities },
        turn,
        step,
        signal,
      },
      () => {
        delegatedHistory += 1
        return Promise.resolve()
      },
    )
    if (delegatedHistory === 0) throw new Error('agent/request-history listener must call next()')
    signal.throwIfAborted()

    const header = canonicalHeader({
      config,
      ...preparedCall === undefined ? {} : { adapterDefaults: preparedCall.adapterDefaults },
      ...system ? { system } : {},
      ...tools.length > 0 ? { tools } : {},
    })
    const baseline = session.requestHeader()
    if (!this.requestHeaderLogged) {
      session.append('request/header', { header, reason: baseline === undefined ? 'initial' : 'resume' })
      this.requestHeaderLogged = true
    } else if (baseline === undefined || !headerEquals(baseline, header)) {
      session.append('request/header', { header, reason: 'change' })
    }

    const contextWindow = preparedCall?.context?.contextWindow
    const requestContext: RequestContext = {
      provider: config.provider,
      model: config.model,
      ...contextWindow === undefined ? {} : { contextWindow },
    }
    const previousContext = session.requestContext()
    if (previousContext?.provider !== requestContext.provider
      || previousContext.model !== requestContext.model
      || previousContext.contextWindow !== requestContext.contextWindow) {
      session.append('request/context', requestContext)
    }
    signal.throwIfAborted()

    const request = markAgentLoopRequest(deepFreeze({
      ...header.config,
      messages: session.deriveMessages(),
      ...header.system !== undefined ? { system: header.system } : {},
      ...header.tools !== undefined ? { tools: header.tools } : {},
      sessionId: session.id,
      signal,
    }))
    return { request, config: header.config, ...preparedCall === undefined ? {} : { preparedCall } }
  }
}
