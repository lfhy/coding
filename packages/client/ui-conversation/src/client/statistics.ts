/** 会话概览、消息尾注与输入区共享的统计计算，不依赖具体组件和挂载顺序。 */
import type { ConversationSnapshot } from 'coding-client-runtime/client'
import type { ContextPressureProjection, TokenUsageProjection } from 'coding-token-meter/client'
import { assistantStepReading } from './turn-metrics.ts'

/**
 * 将解码速度转换为可供本地化模板插入的数值。
 * @param tps 每秒生成的 token 数。
 * @returns 低于 10 时最多保留一位小数，其他值取整。
 */
export function formatTokensPerSecond(tps: number): string {
  const clamped = Math.max(0, tps)
  return clamped >= 10 ? String(Math.round(clamped)) : String(Math.round(clamped * 10) / 10)
}

interface WindowStats {
  turns: number
  steps: number
  llmMs: number
  toolMs: number
  ttftMs: number
  ttftSteps: number
  decodeMs: number
  decodeTokens: number
}

/**
 * 在没有完整日志投影时，从当前可见窗口汇总轮次、步骤和耗时。
 * @param nodes 当前窗口内的会话节点。
 * @returns 与会话统计投影对应的局部汇总。
 */
export function deriveStats(nodes: ConversationSnapshot['nodes']): WindowStats {
  const turns = new Set<number>()
  let steps = 0
  let llmMs = 0
  let toolMs = 0
  let ttftMs = 0
  let ttftSteps = 0
  let decodeMs = 0
  let decodeTokens = 0
  for (const node of nodes) {
    if (node.kind === 'tool-result') {
      if (node.callTime !== null) toolMs += Math.max(0, node.time - node.callTime)
      continue
    }
    if (node.kind !== 'assistant') continue
    turns.add(node.turn)
    steps += 1
    if (node.timing !== undefined && node.timing.stepStartTime !== null) {
      llmMs += Math.max(0, node.timing.completedTime - node.timing.stepStartTime)
    }
    const reading = assistantStepReading(node)
    if (reading.ttftMs !== null) {
      ttftMs += reading.ttftMs
      ttftSteps += 1
    }
    if (reading.decodeMs !== null && reading.outputTokens !== null) {
      decodeMs += reading.decodeMs
      decodeTokens += reading.outputTokens
    }
  }
  return { turns: turns.size, steps, llmMs, toolMs, ttftMs, ttftSteps, decodeMs, decodeTokens }
}

/**
 * 将 token 数量按千或百万缩写。
 * @param n 要展示的 token 数。
 * @returns 最多保留一位小数的紧凑文本。
 */
export function formatTokens(n: number): string {
  const scaled = (v: number): string =>
    v >= 100 ? String(Math.round(v)) : String(Math.round(v * 10) / 10)
  if (n < 1_000) return String(n)
  if (n < 1_000_000) return `${scaled(n / 1_000)}K`
  return `${scaled(n / 1_000_000)}M`
}

/**
 * 一分钟内显示秒数，超过后显示分秒。
 * @param ms 持续时间，单位为毫秒。
 * @returns 供统计行和会话概览使用的短文本。
 */
export function formatDuration(ms: number): string {
  const s = ms / 1_000
  if (s < 60) return `${Math.round(s * 10) / 10}s`
  const whole = Math.round(s)
  return `${Math.floor(whole / 60)}m${whole % 60}s`
}

/**
 * 按整个会话已计费的输入计算缓存命中比例。
 * @param usage 会话用量投影。
 * @returns 取整的百分比，未记录输入时返回 null。
 */
export function cacheHitPercent(usage: TokenUsageProjection): number | null {
  const denominator = billedInputTokens(usage)
  return denominator === 0
    ? null
    : Math.round(usage.cacheReadTokens / denominator * 100)
}

/**
 * 汇总互不重叠的输入计费项。
 * @param usage 会话用量投影。
 * @returns 未缓存、读缓存和写缓存的 token 总数。
 */
export function billedInputTokens(usage: TokenUsageProjection): number {
  return usage.uncachedInputTokens + usage.cacheReadTokens + usage.cacheWriteTokens
}

interface ContextOccupancy {
  percent: number
  usedTokens: number
  contextWindow: number
}

/**
 * 用压缩后更新的投影估计上下文占用，旧日志回退到最近的模型采样。
 * @param pressure 当前会话的上下文压力投影。
 * @returns 占用量、容量和上限为 100 的百分比。缺少任一数据时返回 null。
 */
export function contextOccupancy(
  pressure: ContextPressureProjection | undefined,
): ContextOccupancy | null {
  const usedTokens = pressure?.projectedTokens ?? pressure?.pressureTokens
  if (usedTokens === undefined || pressure?.contextWindow === undefined) return null
  return {
    percent: Math.min(100, Math.round(usedTokens / pressure.contextWindow * 100)),
    usedTokens,
    contextWindow: pressure.contextWindow,
  }
}
