/**
 * 在摘要模型的窗口内生成文本检查点，保留真实的调用参数和原始输出供回放。
 *
 * @module coding-compaction-basic/summarizer
 */

import type { Context } from '@deepseek-ai/cordis'
import { contentHasImage, createUserMessage, BlockAssembler, LlmError } from 'coding-llm'
import type {
  ContentBlock, FinishReason, GenerateOptions, Message, ReasoningEffortId, TokenUsage, ToolSchema,
} from 'coding-llm'
import type { Agent } from 'coding-agent'

interface SummaryConfig {
  readonly summarizationProvider: string
  readonly summarizationModel: string
  readonly maxTokens?: number
}

/** Tags wrapping the structured summary inside the landed checkpoint node. */
const SUMMARY_OPEN_TAG = '<compacted-summary>'
const SUMMARY_CLOSE_TAG = '</compacted-summary>'

/**
 * The summarization directive, delivered as the FINAL user message after the
 * replayed conversation rather than as a distinct summarizer system prompt.
 * Keeping the conversation's own system prompt, tools, and message prefix in
 * front of it makes the auxiliary call a genuine prefix of the last routed
 * request, so the provider's KV cache is reused instead of invalidated.
 */
const COMPACTION_INSTRUCTION = [
  'You are now acting as a compaction engine for this AI coding assistant. Condense the conversation ABOVE into a structured checkpoint that lets another model resume the work with no loss of essential context.',
  '',
  'Output EXACTLY the Markdown structure below: keep every section, in order. Use terse bullets, not prose paragraphs. Write "(none)" for an empty section — never drop a section.',
  '',
  '## Primary Request and Intent',
  "- [the user's original and evolving goals; quote verbatim where the exact wording matters]",
  '',
  '## Key Technical Concepts',
  '- [technologies, frameworks, patterns, and conventions in play]',
  '',
  '## Files and Code',
  '- [exact path: why it matters, key changes or snippets]',
  '',
  '## Errors and Fixes',
  '- [error: how it was resolved, plus any related user feedback]',
  '',
  '## Pending Jobs',
  '- [explicitly requested work not yet completed]',
  '',
  '## Current Work',
  '- [precisely what was in progress at this checkpoint]',
  '',
  '## Next Step',
  '- [the single next action, directly in line with the most recent request, or "(none)"]',
  '',
  '## Critical Context',
  '- [decisions and their rationale, constraints, user preferences, open questions, data needed to continue]',
].join('\n')

/** 通用规则放在可选的保留重点之后，避免长工具轨迹占满摘要输出。 */
const COMPACTION_RULES = [
  'Rules:',
  '- Keep each section to a few short bullets. Group repeated tool calls by outcome and omit raw logs, long code listings, and superseded investigation steps.',
  '- Write concise English engineering prose. Preserve exact file paths, commands, error strings, identifiers, numeric values, function signatures, and syntax fragments.',
  '- Capture user feedback and explicit instructions faithfully, especially corrections.',
  '- Do NOT mention this summarization request or that the context was compacted.',
  '- Output only the checkpoint text: do not call any tool or take any other action.',
  `- If the conversation already contains a ${SUMMARY_OPEN_TAG} block, it is a PRIOR checkpoint. Do not copy it forward verbatim: preserve still-true facts, drop stale ones, and merge newer information into a single consolidated summary under the same structure.`,
].join('\n')

/**
 * Compose the complete directive. The section structure stays fixed for every
 * request so checkpoints remain comparable; a stated focus only reweights which
 * details stay precise, and sits before the rules so those keep the last word.
 * @param focus - stated intent of the work continuing after the checkpoint.
 * @returns the directive appended after the replayed conversation.
 */
function compactionInstruction(focus?: string): string {
  return [
    COMPACTION_INSTRUCTION,
    ...focus === undefined ? [] : [
      '',
      'The work continuing after this checkpoint is:',
      focus,
      'Keep what that work needs at full precision, condense or drop what it has outgrown, and still emit every section above.',
    ],
    '',
    COMPACTION_RULES,
  ].join('\n')
}

/** Framing that makes the replacement user message established context. */
const CHECKPOINT_PREAMBLE =
  'This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context. Treat the captured context as established background and build on it without restating it. Continue the task directly from the messages that follow, without acknowledging this checkpoint.'

/** 回放上次请求的系统提示、工具与早期消息，让摘要请求复用提供方的前缀缓存。 */
export interface SummarizationInput {
  /** 原请求没有系统提示时省略。 */
  readonly system?: string
  /** 原请求未携带工具时省略。 */
  readonly tools?: readonly ToolSchema[]
  /** 按表层顺序排列的候选消息，不含末尾摘要指令。 */
  readonly messages: readonly Message[]
  /** 给出扣除摘要指令后的窗口和显式上限。只提交返回的消息对应的历史前缀。 */
  readonly fitHistory?: (capacity: number, maxTokens?: number) => { messages: readonly Message[]; maxTokens?: number }
  /** 调用方指定的保留重点，未指定时使用通用摘要指令。 */
  readonly focus?: string
}

/** 可写入检查点的摘要和本次辅助请求的实际参数。 */
export type SummaryResult = {
  summary: ContentBlock[]
  provider: string
  model: string
  reasoningEffort?: ReasoningEffortId
  maxTokens?: number
  /** 提供方返回的本次摘要用量。 */
  usage?: TokenUsage
} & (
  | {
    /** Complete provider output before the text-only summary projection. */
    rawOutput: ContentBlock[]
    /** Identifies exactly one call through this context's `ctx.llm.stream()`. */
    llmStreamCall: true
  }
  | {
    /** Optional complete output from an unmarked template, remote, or other summarizer. */
    rawOutput?: ContentBlock[]
    /** An unmarked result does not identify a call through this context's LLM seam. */
    llmStreamCall?: never
  }
)

/**
 * 在摘要模型的当前窗口内回放会话前缀，将摘要指令作为最后一条用户消息。
 * @param ctx - 提供模型和 token 计量服务的上下文。
 * @param config - 针对会话路由解析的摘要策略。
 * @param input - 原请求的系统提示、工具和待摘要的消息。
 * @param agent - 提供最近请求路由、备用模型和会话标识。
 * @param signal - 转发给容量查询和生成请求的取消信号。
 * @returns 纯文本摘要、完整输出及实际请求参数。
 */
export async function summarizeWithLlm(
  ctx: Context,
  config: SummaryConfig,
  input: SummarizationInput,
  agent: Agent,
  signal?: AbortSignal,
): Promise<SummaryResult> {
  const latest = agent.session.requestHeader()?.config
  const configured = config.summarizationProvider.length === 0
    ? undefined
    : { provider: config.summarizationProvider, model: config.summarizationModel }
  const agentTarget = agent.options.provider !== undefined
    && agent.options.provider.length > 0
    && agent.options.model !== undefined
    && agent.options.model.length > 0
    ? { provider: agent.options.provider, model: agent.options.model }
    : undefined
  const target = configured ?? latest ?? agentTarget
  if (target === undefined) {
    throw new Error(
      'no provider/model available for summarization: set both BasicCompactionConfig summarization fields, route one request, or set both AgentOptions fields',
    )
  }

  const instruction = createUserMessage({
    content: [{ type: 'text', text: compactionInstruction(input.focus) }],
    source: { kind: 'plugin', plugin: 'dsh-compaction-basic' },
  })
  // 同一路由的窗口可以热更新。只由 llm/stream 中间件处理的路由没有适配器元数据。
  const info = await ctx.llm.resolveModelInfo(target.provider, target.model, signal).catch((error: unknown) => {
    if (error instanceof LlmError && error.code === 'NO_ADAPTER') return undefined
    throw error
  })
  signal?.throwIfAborted()
  // 内置适配器按从低到高列出档位。省略档位可能回退到 Max，推理和摘要正文共用输出上限。
  const reasoningEffort = info?.reasoning?.efforts[0]?.id
  const history = input.fitHistory !== undefined && info?.context !== undefined
    ? input.fitHistory(info.context.contextWindow - ctx.tokenMeter.estimateMessage(instruction), config.maxTokens)
    : { messages: input.messages, maxTokens: config.maxTokens }
  const assembler = new BlockAssembler()
  const options: GenerateOptions = {
    provider: target.provider,
    model: target.model,
    messages: [...history.messages, instruction],
    ...input.system === undefined ? {} : { system: input.system },
    ...input.tools === undefined ? {} : { tools: [...input.tools] },
    ...reasoningEffort === undefined ? {} : { reasoningEffort },
    ...history.maxTokens === undefined ? {} : { maxTokens: history.maxTokens },
    sessionId: agent.session.id,
    purpose: 'compaction',
    ...signal === undefined ? {} : { signal },
  }
  for await (const chunk of ctx.llm.stream(options)) assembler.push(chunk)
  const error = finishError(assembler.finish)
  if (error !== undefined) throw error

  const rawOutput = assembler.blocks()
  const summary = summaryText(rawOutput)
  if (!summary.some(block => block.text.trim().length > 0)) {
    throw new Error('summarization produced no text summary content')
  }
  return {
    summary,
    rawOutput,
    llmStreamCall: true,
    provider: options.provider,
    model: options.model,
    ...reasoningEffort === undefined ? {} : { reasoningEffort },
    ...history.maxTokens === undefined ? {} : { maxTokens: history.maxTokens },
    ...(assembler.usage === undefined ? {} : { usage: assembler.usage }),
  }
}

/**
 * Wrap raw summary blocks in the durable checkpoint framing.
 * @param summary - safe text-only model output.
 * @returns content for the synthesized replacement user message.
 */
export function frameSummary(summary: readonly ContentBlock[]): ContentBlock[] {
  return [
    { type: 'text', text: `${CHECKPOINT_PREAMBLE}\n\n${SUMMARY_OPEN_TAG}` },
    ...summary,
    { type: 'text', text: SUMMARY_CLOSE_TAG },
  ]
}

/** 使用标准模型错误码区分上下文溢出和其他失败，截断的摘要不能写入会话。 */
function finishError(finish: FinishReason): Error | undefined {
  switch (finish.kind) {
    case 'error':
    case 'aborted':
      return new LlmError(finish.failure.message, finish.failure.code, finish.failure)
    case 'max-tokens':
      return new LlmError('summarization truncated at the token cap (incomplete checkpoint)', 'MAX_TOKENS')
    default:
      return undefined
  }
}

/** Reject visual output and keep only text before synthesizing a user message. */
function summaryText(
  blocks: readonly ContentBlock[],
): Array<Extract<ContentBlock, { type: 'text' }>> {
  if (contentHasImage(blocks)) {
    throw new LlmError('compaction summary cannot contain image output', 'UNSUPPORTED_CONTENT')
  }
  return blocks.filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
}
