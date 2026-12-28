/* oxlint-disable -- 该 Host 服务包含动态 Cordis/Agent 适配层，需保留其运行时判别。 */
// @ts-nocheck
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import z from '@deepseek-ai/schemastery'
import { resolveDshHome } from 'coding-home-paths'
import { FAST_MODE_PROMPT, FastMode } from './fast-mode.ts'

export const name = 'coding-continuous-mode'
export const inject = ['agents', 'goals', 'systemPrompt', 'tools']
/** 持续模式的部署选项。 */
export interface ContinuousModeConfig {
  /** 允许模型在复杂任务中自动开启持续模式。 */
  autoEnable?: boolean
  /** 独立复核未通过后的整改轮次上限。 */
  maxIterations?: number
  /** 单次持续模式的最长墙钟时间。 */
  maxWallMinutes?: number
  /** 跨整改目标累计的自动工作轮次上限。 */
  maxTotalRounds?: number
  /** 独立复核失败的最大尝试次数。 */
  maxReviewFailures?: number
  /** 单次独立复核的最长等待时间。 */
  reviewTimeoutMinutes?: number
}
export const Config = z.object({
      autoEnable: z.boolean()
        .default(false)
        .description('允许 AI 自主选择：复杂任务中可自行开启持续模式；关闭时只有你能手动开启。'),
      maxIterations: z.number()
        .default(48)
        .description('持续质量模式允许的整改轮次上限；每次独立复核未通过并启动新一轮整改计一次。'),
      maxWallMinutes: z.number()
        .default(1440)
        .description('单次持续质量模式的最长墙钟时间（分钟），到时在进行中的工作结束后交还控制权。'),
      maxTotalRounds: z.number()
        .default(1024)
        .description('跨整改目标累计的自动工作轮次上限，达到后不再开启新一轮。'),
      maxReviewFailures: z.number()
        .default(3)
        .description('独立复核 Agent 不可用或未返回有效裁决时的最大尝试次数；耗尽后安全关闭，不把未复核当作通过。'),
      reviewTimeoutMinutes: z.number()
        .default(20)
        .description('单次独立复核的最长等待时间（分钟），超时按复核失败重试。'),
    })

// 保留声明文件到会话事件扩展的引用，供消费构建产物的应用读取。
export type { FastModeChange } from './fast-mode.ts'

const API_PREFIX = '/continuous-mode/api-v2'
// 配套插件通过全局符号查询会话归属，热重载和多份模块实例共享同一个注册表。
const OWNERSHIP_REGISTRY = Symbol.for('dsh.continuous-mode.ownership.v1')
const ownershipRegistry = globalThis[OWNERSHIP_REGISTRY] instanceof Set
  ? globalThis[OWNERSHIP_REGISTRY]
  : (globalThis[OWNERSHIP_REGISTRY] = new Set())
const MAX_GOAL_ROUNDS = 128
const MAX_BODY_BYTES = 16 * 1024
const STATE_VERSION = 1
const COMPANION_PACKAGE = 'dsh-task-reliability'
const COMPANION_MIN_VERSION = '0.4.17'
const WORK_PHASE = 'work'
const AUDIT_PHASE = 'audit'
const AUDIT_OBJECTIVE_PREFIX = '独立复查与打磨：'
const REWORK_OBJECTIVE_PREFIX = '复核整改：'
const REWORK_MARKER = '\n\n【独立复核未通过，整改要求】\n'
const AUTO_ENABLE_TOOL = 'continuous_mode_enable'
// Reviewers inherit read tools, with shell execution confined to the pinned
// read-only sandbox. Every approval is denied deterministically. Direct file
// editors, desktop control and delegation remain unavailable. Deny names are
// accepted by tools.restrict() even when a tool is not registered.
const REVIEWER_LABEL = '独立质量复核'
const REVIEWER_PROVIDER = 'continuous-mode'
const REVIEWER_DESCRIPTOR_VERSION = 3
const REVIEWER_CATALOG_VERSION = 1
const REVIEWER_DENIED_TOOLS = Object.freeze([
  'write', 'edit', 'apply_patch', 'delete_file', 'move_file',
  'cua_run_code',
  'subagent', 'subagent_fork', 'workflow', 'send_message',
  'team_task_create', 'team_task_update', 'team_task_delete', 'team_task_reassign',
  'create_goal', 'update_goal', 'continuous_mode_enable', 'todo_write',
  'plugin_manager', 'plugin_market', 'skill', 'present',
  'purge_apply', 'purge_revert', 'schedule_create', 'schedule_edit',
])
const NATIVE_REVIEW_LIMITS = Object.freeze({
  maxIterations: 48,
  maxWallMinutes: 1440,
  maxTotalRounds: 1024,
  maxReviewFailures: 3,
  reviewTimeoutMs: 20 * 60 * 1000,
  reviewRetryDelayMs: 1200,
})

function objectiveDigest(objective) {
  return createHash('sha256').update(objective, 'utf8').digest('hex').slice(0, 32)
}

function boundedInteger(value, fallback, min, max) {
  let raw = value
  if (typeof raw === 'function') raw = raw()
  else if (raw && typeof raw === 'object' && typeof raw.get === 'function') raw = raw.get()
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback
  return Math.max(min, Math.min(max, Math.floor(raw)))
}

function versionTuple(value) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(String(value ?? '').trim())
  return match ? match.slice(1).map(Number) : null
}

function versionAtLeast(value, minimum) {
  const have = versionTuple(value)
  const need = versionTuple(minimum)
  if (!have || !need) return false
  for (let index = 0; index < 3; index += 1) {
    if (have[index] !== need[index]) return have[index] > need[index]
  }
  return true
}

function rootObjectiveOf(objective) {
  let text = typeof objective === 'string' ? objective.trim() : ''
  if (text.startsWith(REWORK_OBJECTIVE_PREFIX)) text = text.slice(REWORK_OBJECTIVE_PREFIX.length).trim()
  const marker = text.indexOf(REWORK_MARKER)
  if (marker >= 0) text = text.slice(0, marker).trim()
  return text
}

function reworkObjectiveFor(rootObjective, issues, summary, advice = {}) {
  const root = rootObjectiveOf(rootObjective)
  const clean = (value, cap) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, cap)
  const lines = []
  if (clean(summary, 1200)) lines.push(`复核结论：${clean(summary, 1200)}`)
  const list = (Array.isArray(issues) ? issues : [])
    .map((issue) => clean(issue, 1200))
    .filter(Boolean)
    .slice(0, 24)
  for (const issue of list.length ? list : ['复核认为仍有需要继续验证或打磨的细节，请重新对照原目标检查并给出实证。']) {
    lines.push(`- ${issue}`)
  }
  const optional = [
    ...(advice.improvements ?? []).slice(0, 4).map((item) => `- 改进「${clean(item.title, 120)}」${item.why ? `：${clean(item.why, 500)}` : ''}`),
    ...(advice.innovations ?? []).slice(0, 3).map((item) => `- 创新「${clean(item.title, 120)}」${item.idea ? `：${clean(item.idea, 500)}` : ''}`),
  ]
  if (optional.length) {
    lines.push('', '以下是独立复核附带的可选改进与创新建议。它们不是本次未通过的必需缺陷，不要为了清空建议而扩大范围；只顺手落实与目标一致、收益明确且风险可控的条目，其余在完成报告中简要说明取舍。', ...optional)
  }
  lines.push('', '不要把“已经存在实现或测试通过”直接当作完成。先复现并核验每条意见；修复后重新运行相关检查、观察真实输出，并在完成报告里写明证据。若某条意见不成立，也要给出可复核的反证。')
  return `${REWORK_OBJECTIVE_PREFIX}${root}${REWORK_MARKER}${lines.join('\n')}`
}

function isHumanMessageEvent(event) {
  if (event?.type !== 'user/message') return false
  const source = event.data?.source ?? event.data?.message?.source
  return !source?.kind || source.kind === 'user'
}

function sessionEventsOf(session) {
  try {
    const events = session?.snapshotEvents?.() ?? session?.events
    return Array.isArray(events) ? events : []
  } catch {
    return []
  }
}

function lastAssistantText(session) {
  const events = sessionEventsOf(session)
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event?.type !== 'assistant/message') continue
    const text = textFromContent(event.data?.message?.content)
    if (text) return text
  }
  return ''
}

function reviewerTurnOutcome(session, startIndex) {
  const events = sessionEventsOf(session).slice(Math.max(0, startIndex))
  const endings = events.filter((event) => event?.type === 'turn/end')
  if (!endings.length) return { ok: false, error: 'reviewer produced no completed turn' }
  for (const ending of endings) {
    const reason = ending.data?.reason
    if (reason?.kind === 'completed') continue
    const message = reason?.error?.message
    return {
      ok: false,
      error: `reviewer turn ended with ${reason?.kind ?? 'an unknown non-completed state'}${message ? `: ${message}` : ''}`,
    }
  }
  let text = ''
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event?.type !== 'assistant/message') continue
    text = textFromContent(event.data?.message?.content)
    if (text) break
  }
  return text ? { ok: true, text } : { ok: false, error: 'reviewer produced no final text' }
}

function latestHumanRequest(session, fallback) {
  const events = sessionEventsOf(session)
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (!isHumanMessageEvent(event)) continue
    const text = userTextFromEvent(event.data)
    if (text) return text.slice(0, 6000)
  }
  return fallback.slice(0, 6000)
}

function reviewUserMessage(text) {
  return {
    id: `msg-${randomUUID().replace(/-/g, '')}`,
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'user' },
  }
}

function reviewOutcomeNotice(review, reason, detail) {
  const passed = reason === 'verified-pass' && review?.outcome === 'pass'
  const lines = [
    passed ? '【独立复核已通过 · 持续模式已关闭】' : '【独立复核未完成或发现问题 · 持续模式已关闭】',
    passed
      ? '这不是新的任务。独立复核子代理已经结束，以下是它返回并已由系统接收的最终结果。'
      : '这不是新的任务。独立复核已停止，连续模式也已关闭；以下是最终审批结果或停止原因。',
  ]
  if (!passed) {
    const outcome = review?.outcome === 'revise'
      ? '复核未通过：仍有需要整改的阻塞问题'
      : review?.outcome === 'blocked'
        ? '复核受阻：缺少继续验证所需的外部条件'
        : '复核不可用或异常结束：没有得到可接受的质量结论'
    lines.push(`复核状态：${outcome}`)
    const explanation = String(review?.summary || detail || '').trim()
    if (explanation) lines.push(`停止说明：${explanation}`)
    if (detail && detail !== explanation) lines.push(`系统记录：${detail}`)
  } else if (review.summary) {
    lines.push(`复核结论：${review.summary}`)
  }
  const issues = (review?.issues ?? []).slice(0, 10)
  if (issues.length) {
    lines.push('', '需要解决的问题：', ...issues.map((issue, index) => `${index + 1}. ${issue}`))
  }
  const evidence = (review?.evidence ?? []).slice(0, 8)
  if (evidence.length) {
    lines.push('', '复核实际检查或验证过的证据：', ...evidence.map((item, index) => `${index + 1}. ${item}`))
  }
  const formatAdvisories = (items, kind, label) => {
    const list = (items ?? []).slice(0, 4)
    if (!list.length) return
    lines.push('', `${label}（可选建议，不是未通过的缺陷）：`)
    for (const item of list) {
      const detailKey = kind === 'innovation' ? 'idea' : 'why'
      const parts = [item[detailKey], item.benefit && `价值：${item.benefit}`, item.approach && `建议：${item.approach}`, item.risk && `代价/风险：${item.risk}`].filter(Boolean)
      lines.push(`- ${item.title}${parts.length ? `：${parts.join('；')}` : ''}`)
    }
  }
  formatAdvisories(review?.improvements, 'improvement', '可选的改进方向')
  formatAdvisories(review?.innovations, 'innovation', '可选的创新想法')
  lines.push(
    '',
    passed
      ? '请现在直接向用户提交最终交付报告：概述成果、关键验证证据、真实存在的限制或取舍；可选建议可择要提及，不必全部展开。不要因为可选建议继续修改、重跑测试或创建新 Goal。'
      : '请现在直接向用户提交最终说明：说明当前成果、已经验证的范围、复核发现的未解决问题或缺失验证；不要把未通过的工作说成全部完成。不要继续修改、重跑测试或重新开启目标，等待用户决定下一步。',
  )
  return lines.join('\n')
}

function normalizeReviewAdvisories(value, kind) {
  if (!Array.isArray(value)) return []
  const clip = (item, cap) => String(item ?? '').replace(/\s+/g, ' ').trim().slice(0, cap)
  return value.map((item) => {
    const source = typeof item === 'string'
      ? { title: item }
      : item && typeof item === 'object' && !Array.isArray(item) ? item : null
    if (!source) return null
    const pick = (...keys) => {
      for (const key of keys) if (typeof source[key] === 'string' && source[key].trim()) return source[key]
      return ''
    }
    const title = clip(pick('title', 'name', 'summary', 'suggestion', 'idea', 'description'), 240)
    const mainKey = kind === 'innovation' ? 'idea' : 'why'
    const main = clip(kind === 'innovation'
      ? pick('idea', 'what', 'proposal', 'description', 'why', 'detail')
      : pick('why', 'reason', 'observation', 'opportunity', 'description', 'detail'), 1000)
    if (!title && !main) return null
    return {
      title: title || clip(main, 120),
      [mainKey]: main,
      benefit: clip(pick('benefit', 'value', 'impact'), 800),
      approach: clip(pick('approach', 'how', 'suggestion', 'prototype'), 1000),
      risk: clip(pick('risk', 'cost', 'tradeoff', 'effort'), 800),
    }
  }).filter(Boolean).slice(0, 8)
}

function reviewPromptFor(objective, request, report, environment = {}) {
  const clip = (value, cap) => String(value ?? '').trim().slice(0, cap)
  const originalWorkspace = clip(environment.originalWorkspace, 2000)
  const verificationWorkspace = clip(environment.verificationWorkspace, 2000)
  return [
    'You are an independent, fresh-context quality reviewer and product improvement consultant for a completed work goal.',
    'You did not take part in the work. Treat the executor report below as an untrusted claim, not evidence. Inspect the real artifacts, rendered output, and logs yourself; run real checks where feasible instead of trusting the report.',
    originalWorkspace ? `ORIGINAL WORKSPACE (evidence under review; do not modify it):\n${originalWorkspace}` : '',
    verificationWorkspace ? `ISOLATED VERIFICATION WORKSPACE (read-only sandbox; disposable empty directory):\n${verificationWorkspace}\nYour session is pinned to read-only sandbox mode with approvals disabled. Do not write files, create build outputs, install packages, modify the original workspace, change permissions, or attempt to escalate. Inspect the original artifacts with read-only tools and logs, and run only non-mutating checks that need no filesystem writes. If a check needs a write, explicitly report that it could not be executed under the read-only review policy instead of attempting a workaround. Never claim to have run a command, interacted with a UI, or opened a screenshot you did not actually run or inspect; state any verification limitation explicitly.` : '',
    '',
    `ORIGINAL USER REQUEST:\n${clip(request, 6000)}`,
    '',
    `ACCEPTANCE OBJECTIVE:\n${clip(objective, 6000)}`,
    '',
    `EXECUTOR COMPLETION REPORT (UNTRUSTED):\n${clip(report, 8000) || '(No final report text was available. Inspect the artifacts directly.)'}`,
    '',
    'First decide whether the objective is genuinely complete to a high user-facing standard. `issues` is ONLY for concrete defects: missing requirements, real regressions, unverifiable claims, broken interactions/edges, or material gaps in the requested result. Do not invent busywork or demand scope expansion in `issues`. PASS when the requested result holds; REVISE only when one or more concrete blocking issues remain. Use BLOCKED only when an external missing prerequisite prevents verification or progress.',
    'Separately, act as a candid product consultant. Return useful, specific `improvements` (polish, clarity, ergonomics, robustness, performance) and `innovations` (grounded new ideas that could make the product more capable or distinctive). Include them even when the verdict is PASS. Every item must explain the observed opportunity, user benefit, concrete approach, and cost/risk; prefer a few high-signal ideas over generic filler. These advisory arrays NEVER block PASS and NEVER turn optional preference into a required defect.',
    'Your final reply must be ONLY one JSON object, with no Markdown fences or prose:',
    '{"verdict":"pass"|"revise"|"blocked","summary":"short reason","issues":["each concrete blocking defect; empty on PASS"],"evidence":["what you actually inspected, ran, or observed"],"improvements":[{"title":"...","why":"evidence-backed opportunity or gap","benefit":"user value","approach":"concrete suggested change","risk":"cost/tradeoff"}],"innovations":[{"title":"...","idea":"grounded new capability or interaction","benefit":"why it matters","approach":"how to prototype or deliver it","risk":"cost/tradeoff"}]}',
    'PASS requires issues to be empty and at least one non-empty evidence entry. REVISE requires at least one specific blocking issue. Empty advisory arrays are fine when there is no genuinely useful suggestion. Never claim you inspected or ran something you did not.',
  ].join('\n')
}

function parseReviewVerdict(text) {
  if (typeof text !== 'string') return null
  let raw = text.trim()
  if (!raw) return null
  const fenced = raw.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)
  if (fenced) raw = fenced[1].trim()
  if (!raw.startsWith('{')) {
    const start = raw.indexOf('{')
    const end = raw.lastIndexOf('}')
    if (start < 0 || end <= start) return null
    raw = raw.slice(start, end + 1)
  }
  let value
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const verdict = typeof value.verdict === 'string' ? value.verdict.trim().toLowerCase() : ''
  if (!['pass', 'revise', 'blocked'].includes(verdict)) return null
  const summary = typeof value.summary === 'string' ? value.summary.trim().slice(0, 1600) : ''
  const issues = Array.isArray(value.issues)
    ? value.issues
      .map((item) => typeof item === 'string' ? item.trim() : typeof item?.issue === 'string' ? item.issue.trim() : '')
      .filter(Boolean)
      .slice(0, 24)
      .map((item) => item.slice(0, 1200))
    : []
  const evidence = Array.isArray(value.evidence)
    ? value.evidence.filter((item) => typeof item === 'string' && item.trim()).slice(0, 20).map((item) => item.trim().slice(0, 800))
    : []
  if (verdict === 'pass' && (issues.length || !evidence.length)) return null
  if (verdict === 'revise' && !issues.length) return null
  const improvements = normalizeReviewAdvisories(value.improvements, 'improvement')
  const innovations = normalizeReviewAdvisories(value.innovations, 'innovation')
  return { verdict, summary, issues, evidence, improvements, innovations }
}

const AUTO_ENABLE_POLICY = [
  '## Persistent quality mode is available on demand (currently OFF)',
  '',
  'For this direct human request, decide whether the task genuinely needs sustained, multi-round quality work. If it does, you may turn Persistent quality mode ON yourself by calling the native `continuous_mode_enable` tool exactly once, with an outcome-focused objective you author. That also enables native Agent Teams collaboration for the session. Otherwise leave it OFF and answer normally.',
  '',
  '- Good fit: a substantial build, redesign, refactor, migration, debugging investigation, visual or document deliverable, or deep research/planning task that needs multiple concrete work cycles, real verification and refinement to reach a high bar.',
  '- Bad fit: casual chat, a quick factual question, explanation, translation, tiny edit, one-shot command, status lookup, simple clarification, or a task already completed in this turn. Never enable it just because a message is long or contains strong wording.',
  '- Never call `continuous_mode_enable` from a subagent or to create a goal for another session. Never enable it after the user switched it OFF manually in this session.',
  '- When it is a good fit, call `continuous_mode_enable` before the substantive work and do not also call `create_goal` yourself: the tool enables the switch and creates the single native goal from the objective you pass. Then continue useful work in this same turn.',
  '- The objective must state the durable outcome, important constraints and what a high-quality finished result means. Do not paste a vague or generic objective.',
].join('\n')

const TEAM_COLLAB_POLICY = '- Native Agent Teams collaboration is part of Persistent mode and remains ON for this session. For substantial work, use the shared team task board: record concrete deliverables, ownership, dependencies, write scopes and acceptance criteria; give independent review or verification items to fresh-context subagents, ask them to return evidence-backed findings, then track fixes and re-checks to completion. The root agent remains accountable for the final result. Do not create subagents or tasks merely for ceremony; small work can be done directly.'

const SETUP_POLICY = [
  '## Persistent quality mode — autonomous objective setup (ON, no goal yet)',
  '',
  'The user explicitly enabled Persistent quality mode, but there is no managed native goal yet. The plugin intentionally does not turn each user sentence into a goal. You decide whether sustained work is wanted and author the goal yourself.',
  '',
  '- During this direct human turn, read the recent conversation and the user\'s latest input as a whole. Infer the real durable outcome, constraints, quality bar and what "finished" should mean. When the user is asking for substantive work, use the native create_goal tool before ending this turn to create exactly ONE goal.',
  '- Write the objective in your own words as a clear, outcome-focused brief that captures the real intent and the quality expected. Do not copy the raw user message, do not turn an aside or clarification into a goal, and do not write a generic meta-goal such as "set a goal" or "do your best".',
  '- If the message is only casual conversation or a quick informational question, do not create a goal; answer it normally and leave Persistent mode ON, waiting. If a work request is too underspecified to define a sensible outcome, ask a focused clarifying question instead of inventing a goal.',
  '- Once you create the goal, the native goal round driver automatically sends another work round whenever the agent becomes idle, provided the goal stays active and armed. Each round is another deep-work cycle.',
  '- Work from evidence. Read the relevant implementation and artifacts before changing them, build an explicit acceptance checklist, and check assumptions against the live workspace rather than earlier narration.',
  '- Optimize for depth, not volume. Trace root causes, cover important edge cases and interactions, keep changes focused, verify each meaningful change with real checks, and inspect the resulting behavior and output rather than trusting tool success alone.',
  '- A first working version is only a checkpoint. Before finishing, critically review the whole result, actively look for omissions, weak details, regressions, rough edges and unverified claims, and fix what you find. Keep making progress across rounds while substantive improvements remain.',
  '- Do not complete the goal just because basic checks pass, a subtask works, or the turn is getting long. Complete only when every requirement is met, verification is fresh, and no material improvement remains worth doing. Completing the goal does not switch the mode off: it hands the actual artifacts to a brand-new independent reviewer, whose evidence-backed verdict decides whether another rework goal is needed.',
  '- Equally, do not manufacture busywork, churn files, or prolong the goal after the quality bar is genuinely met. When the work meets that standard, mark the goal complete so the refinement audit can begin.',
  TEAM_COLLAB_POLICY,
  '- If a concrete blocker genuinely prevents useful progress, follow the goal tool policy and report it accurately. Stop conditions remain authoritative: an explicit user abort, model error, blocked goal or paused goal turns the switch off.',
  '- The switch is controlled only by the user. Never call update_goal solely to turn persistent mode on or off.',
].join('\n')

const CONTINUOUS_POLICY = [
  '## Persistent quality mode — deep work phase (active)',
  '',
  'The user explicitly enabled Persistent quality mode: a quality-first commitment to spend more reasoning and working time getting the details right, not merely to finish quickly. A native DSH goal is active and the built-in goal round driver sends another work round whenever the agent becomes idle. Each round is another work cycle. When you finish, a fresh-context independent reviewer—not your own completion report—decides whether the result is genuinely done.',
  '',
  '- Your objective is the durable outcome you are responsible for fulfilling. Take concrete, useful actions with tools each round instead of merely describing a plan, repeating finished work, or asking the user to say "continue".',
  '- Work from evidence. Read the relevant implementation and artifacts before changing them, build an explicit acceptance checklist, and check assumptions against the live workspace rather than earlier narration.',
  '- Optimize for depth, not volume. Trace root causes, cover important edge cases and interactions, keep changes focused, verify each meaningful change with real checks, and inspect the resulting behavior and output rather than trusting tool success alone.',
  '- A first working version is only a checkpoint. Before finishing, critically review the whole result, actively look for omissions, weak details, regressions, rough edges and unverified claims, and fix what you find. Keep making progress across rounds while substantive improvements remain.',
  '- Do not complete the goal just because basic checks pass, a subtask works, or the turn is getting long. Complete only when every requirement is met, verification is fresh, and no material improvement remains worth doing. Completion freezes the goal. An independent reviewer will inspect the real workspace and issue a PASS, REVISE, or BLOCKED verdict. Only PASS is acceptance; REVISE creates a new rework goal carrying concrete defects back to you.',
  '- Equally, do not manufacture busywork, churn files, or prolong the goal after the quality bar is genuinely met. When the work meets that standard, mark the work goal complete and leave an evidence-backed final report—the artifacts and checks remain the authority, not the wording of your report.',
  TEAM_COLLAB_POLICY,
  '- Ordinary user messages during this goal are feedback, new evidence, constraints or mid-course corrections. Treat them as part of the current work; do not rewrite or replace the objective merely because a new message arrived. Carry the relevant instructions into the current work and following rounds.',
  '- Only when the user clearly replaces the desired outcome or materially redirects the goal should you update the objective yourself. Do this only during a direct human turn with the native update_goal action "edit", reframing it as a clear outcome-focused objective in your own words. Never rewrite it just to echo every sentence or record minor feedback. Automatic goal rounds cannot edit the objective; keep working toward the current one.',
  '- If a concrete blocker genuinely prevents useful progress, follow the goal tool policy and report it accurately. Stop conditions remain authoritative: an explicit user abort, model error, blocked goal or paused goal turns the switch off.',
  '- The switch is controlled only by the user. Never call update_goal solely to turn persistent mode on or off.',
].join('\n')

const AUDIT_POLICY = [
  '## Persistent quality mode — evidence-driven review and refinement (active)',
  '',
  'The execution goal was marked complete. The switch is still ON and has opened this separate native quality goal. Treat that earlier completion as an untrusted claim and run the following closed loop. Do not merely restate the completion report.',
  '',
  '1. RECONSTRUCT THE ACCEPTANCE CONTRACT. Recover the original request, constraints, explicit preferences and examples, plus any important implied expectations. Write a compact acceptance checklist whose items can each be proved with concrete evidence. Include, where relevant: correctness and edge cases; interaction and visual hierarchy; alignment, spacing, contrast, typography, overflow and motion; accessibility; consistency with the surrounding product; maintainability and documentation.',
  '2. INSPECT REAL OUTPUTS FIRST. Read the actual changed artifacts, then run them and inspect the real result: screenshots or renders for visual work, the real interactive flow for UI (including hover, drag, focus, keyboard, reduced-motion and dark/light themes when relevant), actual output samples for data or document work, and fresh exit codes plus the relevant portions of logs for code. Source code, a successful write, or an earlier narrator summary is not proof that the delivered experience is right.',
  '3. GET AN INDEPENDENT VIEW. When the native `subagent` tool is available, start a genuinely fresh-context reviewer with `subagent` (not `subagent_fork`, which inherits your conclusions). Give it only the original user brief, acceptance criteria, artifact locations and how to run or inspect them; do not tell it what you concluded or where you think it is already good. Ask for a concise list of material defects and polish gaps, each with concrete evidence and a user-impact severity. Verify its findings yourself; discard false positives rather than following them blindly. If no fresh reviewer is available, restart from raw outputs and deliberately argue against your own implementation.',
  '- USE THE SHARED TEAM BOARD. Persistent mode keeps native Agent Teams ON for this session. Put audit assignments, reviewer findings, fix tasks and re-verification evidence on the shared team task board; use fresh-context subagents for independent checks where available, and make the lead verify each finding before changing code. If a team tool is unavailable, keep the same evidence loop directly.',
  '4. MAKE COMPARISONS AND RANK FINDINGS. For aesthetic or interaction work, compare at least two concrete candidates or before/after variants using the actual rendered result against the acceptance checklist rather than imagination. Rank findings: P0 broken/incorrect or misleading; P1 materially affects the core task, comprehension, usability, accessibility or requested fidelity; P2 worthwhile polish that clearly improves the experience; P3 speculation or subjective nitpick. Fix every P0/P1 and worthwhile P2. Explain or drop weak findings instead of churning files.',
  '5. FIX, THEN RE-VERIFY THE SAME EVIDENCE. After each meaningful change, rerun the affected checks and inspect the new screenshot, interaction, output or log. Update the checklist and keep evidence for the final report. A passing unit test does not prove visual or interaction quality; a passing happy path does not prove edge cases. Check regressions in adjacent behavior and keep changes focused.',
  '6. STOP ON EVIDENCE, NOT EXHAUSTION. Use another native goal round whenever a material issue or credible unverified risk remains. Complete this audit goal only when every checklist item is backed by fresh evidence, all material findings are fixed and re-verified, and no substantial improvement remains worth the user\'s time. If the work already meets the bar, prove that with concrete fresh evidence and finish without busywork. Completing the audit ends this persistent-mode session and restores settings automatically.',
  '- If a concrete blocker prevents useful progress, report it accurately. Do not claim visual inspection from tests alone or success from an unread screenshot or log.',
  '- New user messages during the audit are feedback and acceptance criteria. Incorporate them without abandoning the review for every sentence. If the user clearly requests a different substantive outcome that needs real new work, during a direct human turn use update_goal action "edit" to rewrite the objective in your own words; the plugin will treat that as active work and open a fresh audit after it. Never rewrite merely to echo wording or record minor feedback.',
  '- Only the user controls the switch; never call update_goal merely to change its state.',
].join('\n')

const REVIEW_GATE_POLICY = [
  '## Persistent quality mode — independent verification in progress',
  '',
  'Your latest work goal is complete and frozen. A brand-new, fresh-context reviewer is now inspecting the actual artifacts and evidence. Your own completion claim is not acceptance.',
  '- Do not create another goal, rewrite the objective, declare victory, or continue polishing preemptively while this verdict is pending.',
  '- A PASS verdict ends Persistent quality mode. A REVISE verdict creates a new rework goal and returns the concrete findings to you for evidence-backed fixes and re-verification.',
  '- Any new user message is a binding constraint. It marks this review snapshot stale, so even a PASS cannot end the mode until the new request has been incorporated and checked.',
].join('\n')

const EFFORT_RANK = new Map([
  ['off', 0],
  ['none', 0],
  ['minimal', 1],
  ['low', 2],
  ['medium', 3],
  ['high', 4],
  ['xhigh', 5],
  ['max', 6],
])

function effortRank(effort) {
  return effort == null ? -1 : EFFORT_RANK.get(String(effort).toLowerCase()) ?? -1
}

class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function errorText(error) {
  if (error instanceof Error) return error.message
  return String(error)
}

function textFromContent(content) {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  return content
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
    .trim()
}

function userTextFromEvent(data) {
  return textFromContent(data?.content) || textFromContent(data?.message?.content)
}

function validateSessionId(value) {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > 512) {
    throw new HttpError(400, 'sessionId must be a non-empty string')
  }
  return value
}

function summary(goal) {
  if (!goal) return null
  return {
    id: goal.id,
    revision: goal.revision,
    phase: goal.phase,
    activation: goal.activation,
    roundsStarted: goal.roundsStarted,
    maxGoalRounds: goal.maxGoalRounds,
  }
}

function auditObjectiveFor(objective) {
  const text = typeof objective === 'string' ? objective.trim() : ''
  if (!text) return ''
  if (text.startsWith(AUDIT_OBJECTIVE_PREFIX)) return text
  return `${AUDIT_OBJECTIVE_PREFIX}${text}`
}

function writeJson(response, status, value) {
  if (response.writableEnded || response.destroyed) return
  const body = JSON.stringify(value)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  response.end(body)
}

async function readJsonBody(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'request body is too large')
    chunks.push(buffer)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (!text) throw new HttpError(400, 'request body must be a JSON object')
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new HttpError(400, 'request body is not valid JSON')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'request body must be a JSON object')
  }
  return parsed
}

/** 持续模式记录只在开启期间存在，目标由原生 Goal 插件持久化。快速模式单独从会话日志恢复。 */
export class ContinuousModeService {
  constructor(ctx, options = {}) {
    this.ctx = ctx
    this.agents = ctx.agents
    this.goals = ctx.goals
    this.agentTeams = options.agentTeams ?? (typeof ctx.get === 'function' ? ctx.get('agentTeams') : undefined)
    this.systemPrompt = ctx.systemPrompt
    this.tools = options.tools ?? ctx.tools ?? (typeof ctx.get === 'function' ? ctx.get('tools') : undefined)
    this.llm = options.llm ?? (typeof ctx.get === 'function' ? ctx.get('llm') : ctx.llm)
    const autoEnableOption = options.autoEnable
    this._autoEnableRegistered = false
    Object.defineProperty(this, 'autoEnable', {
      enumerable: true,
      get() {
        const value = this.syncAutoEnableTool()
        return value
      },
    })
    this._readAutoEnable = () => {
      let value = autoEnableOption
      if (typeof value?.get === 'function') value = value.get()
      else if (typeof value === 'function') value = value()
      return value === true
    }
    this.autoToolRegistered = false
    this.logger = options.logger ?? ctx.logger ?? console
    const home = resolveDshHome()
    this.stateDir = options.stateDir ?? join(home, 'continuous-mode')
    this.stateFile = join(this.stateDir, 'state.json')
    this.records = new Map()
    this.fastMode = new FastMode()
    this.defaults = { fastMode: false, persistent: false }
    this.blankAgents = new WeakSet()
    this.startingModes = new WeakMap()
    this.suppressed = new Set()
    this.pendingTeamRestores = new Set()
    this.teamRestoreChains = new Map()
    this.lastStops = new Map()
    this.chains = new Map()
    this.reviewRuns = new Map()
    this.reviewTasks = new Set()
    this.retryTimers = new Map()
    const profileName = process.env.DSH_PROFILE || 'desktop'
    this.companionDir = options.companionDir
      ?? process.env.DSH_PROFILE_DIR
      ?? join(home, 'profiles', profileName)
    this.companionCacheMs = boundedInteger(options.companionCacheMs, 15000, 0, 10 * 60 * 1000)
    this.companionCache = undefined
    const reviewTimeoutMinutes = boundedInteger(
      options.reviewTimeoutMinutes,
      NATIVE_REVIEW_LIMITS.reviewTimeoutMs / 60000,
      1,
      24 * 60,
    )
    this.reviewLimits = {
      maxIterations: boundedInteger(options.maxIterations, NATIVE_REVIEW_LIMITS.maxIterations, 1, 10000),
      maxWallMinutes: boundedInteger(options.maxWallMinutes, NATIVE_REVIEW_LIMITS.maxWallMinutes, 1, 60 * 24 * 30),
      maxTotalRounds: boundedInteger(options.maxTotalRounds, NATIVE_REVIEW_LIMITS.maxTotalRounds, 1, 100000),
      maxReviewFailures: boundedInteger(options.maxReviewFailures, NATIVE_REVIEW_LIMITS.maxReviewFailures, 1, 10),
      reviewTimeoutMs: boundedInteger(options.reviewTimeoutMs, reviewTimeoutMinutes * 60 * 1000, 50, 12 * 60 * 60 * 1000),
      reviewRetryDelayMs: boundedInteger(options.reviewRetryDelayMs, NATIVE_REVIEW_LIMITS.reviewRetryDelayMs, 1, 60 * 1000),
    }
    this.offFns = []
    this.unregisterPrompt = undefined
    this.unregisterTool = undefined
    this.writeChain = Promise.resolve()
    this.disposed = false
    this.ready = Promise.resolve()
    ownershipRegistry.add(this)
  }

  /** True only while this instance holds an enabled-session record. */
  ownsSession(sessionId) {
    return !this.disposed && this.records.has(sessionId)
  }

  start() {
    this.ready = this.loadState()
      .catch((error) => {
        this.logger.warn?.(`[continuous-mode] could not load saved state: ${errorText(error)}`)
      })
      .then(() => {
        if (this.disposed) return
        this.registerPrompt()
        this.syncAutoEnableTool()
        this.reconcileAll()
      })

    this.offFns.push(
      this.ctx.on('goal/changed', (payload) => this.whenReady(() => this.onGoalChanged(payload))),
      this.ctx.on('agent/created', (payload) => this.whenReady(() => this.onAgentCreated(payload))),
      this.ctx.on('agent/status', (payload) => this.whenReady(() => this.onAgentStatus(payload))),
      this.ctx.on('agent/error', (payload) => this.whenReady(() => this.onAgentError(payload))),
      this.ctx.on('session/event', (session, event) => this.whenReady(() => this.onSessionEvent(session, event))),
    )
  }

  whenReady(fn) {
    return this.ready
      .then(() => {
        if (this.disposed) return undefined
        return fn()
      })
      .catch((error) => {
        this.logger.warn?.(`[continuous-mode] event handling failed: ${errorText(error)}`)
      })
  }

  syncAutoEnableTool() {
    const enabled = this._readAutoEnable()
    if (enabled && !this._autoEnableRegistered && !this.disposed) {
      this._autoEnableRegistered = true
      this.registerTool()
    } else if (!enabled && this._autoEnableRegistered) {
      this._autoEnableRegistered = false
      try {
        this.unregisterTool?.()
      } catch {}
      this.unregisterTool = undefined
      this.autoToolRegistered = false
    }
    return enabled
  }

  registerPrompt() {
    if (this.unregisterPrompt || this.disposed) return
    const goalOrder = typeof this.systemPrompt.getSectionOrder === 'function'
      ? this.systemPrompt.getSectionOrder('TOOL_GOAL') : 100
    this.unregisterPrompt = this.systemPrompt.section({
      name: 'continuous-mode:policy',
      order: goalOrder + 1,
      retirement: 'The continuous-mode policy is no longer active.',
      text: (context) => {
        const agent = context?.agent
        if (this.isDelegatedAgent(agent)) return ''
        const id = agent?.id
        const rec = id ? this.records.get(id) : undefined
        if (!rec) return id && this.autoEnable && this.autoToolRegistered && !this.suppressed.has(id) ? AUTO_ENABLE_POLICY : ''
        if (rec.phase === AUDIT_PHASE) return rec.reviewMode === true ? REVIEW_GATE_POLICY : AUDIT_POLICY
        return rec.goalId === undefined ? SETUP_POLICY : CONTINUOUS_POLICY
      },
    })
    this.offFns.push(this.systemPrompt.section({
      name: 'continuous-mode:fast',
      order: goalOrder + 2,
      text: ({ agent }) => agent && !this.isDelegatedAgent(agent) && this.fastMode.enabled(agent.session)
        ? FAST_MODE_PROMPT : '',
    }))
  }

  isDelegatedAgent(agent) {
    const header = agent?.session?.header
    if (!header) return false
    if (header.origin === 'subagent') return true
    return Number.isFinite(header.delegationDepth) && header.delegationDepth > 0
  }

  /**
   * 标记可复用的空白入口。已有对话、分支和委派任务沿用各自的状态。
   * @param agent 刚装配或从持久化记录恢复的会话 Agent。
   * @returns 无返回值。
   */
  trackBlank(agent) {
    const { session } = agent
    if (session.transient || this.isDelegatedAgent(agent) || session.header.parentSession !== undefined) return
    if (session.events.some(event => event.type === 'turn/start' || event.type === 'request/header' || event.type === 'image-gen/created'
      || event.type === 'goal/change')) return
    // 旧版在空白页点亮 ∞ 就会启动计时并接管团队和档位。只释放未开始的手动等待记录。
    const rec = this.records.get(agent.id)
    if (rec) {
      if (rec.goalId !== undefined || rec.phase !== WORK_PHASE || rec.automatic || rec.iteration || rec.roundsBanked) return
      this.stopRecord(agent, agent.id, 'disabled')
      this.lastStops.delete(agent.id)
      this.queueSave()
    }
    this.blankAgents.add(agent)
  }

  /**
   * 空白会话跟随最新手动偏好。之前在这张空白页上关闭过模式，不会锁住下次新对话。
   * @param agent 当前会话的 Agent，尚未恢复时为空。
   * @returns 是否应在首次真人输入时启动新的持续任务。
   */
  inheritsPersistent(agent) {
    return this.defaults.persistent && this.blankAgents.has(agent) && this.supportsBlindReview()
      && !this.records.has(agent.id)
  }

  /**
   * 领取第一条真人输入时，在组装提示词前同步固定两项选择，此时才开始持续任务计时。
   * @param payload 输入被领取时的会话、消息和轮次。
   * @returns 开启持续模式时返回首步需等待的准备任务，其他情况下返回 undefined。
   */
  claimModes({ agent, message, turn }) {
    if (!this.blankAgents.has(agent)) return
    const persistent = this.inheritsPersistent(agent)
    this.blankAgents.delete(agent)
    if (turn !== 1 || message.source.kind !== 'user') return
    this.fastMode.set(agent.session, this.defaults.fastMode)
    if (!persistent) return
    const start = this.changeEnabled(agent.id, true, 'inherited')
    this.startingModes.set(agent, start)
    start.catch(error => this.logger.warn?.(`[continuous-mode] could not start persistent mode: ${errorText(error)}`))
      .finally(() => { this.startingModes.delete(agent) })
    return start
  }

  registerTool() {
    if (this.unregisterTool || this.disposed || !this.tools || typeof this.tools.register !== 'function') {
      if (!this.disposed) this.logger.warn?.('[continuous-mode] tools.register is unavailable; automatic enabling was not registered')
      return
    }
    try {
      const unregister = this.tools.register({
        name: AUTO_ENABLE_TOOL,
        description: 'Turn Persistent quality mode ON for this direct-human session and create its single native goal from an outcome-focused objective you author. Call this ONLY when the current user request is a genuinely complex, multi-step deliverable that benefits from extra autonomous work, verification and refinement. Do not call it for simple questions, small edits or after the user disabled the mode manually. This atomically enables the switch and creates the goal; do not call create_goal separately.',
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            objective: {
              type: 'string',
              minLength: 8,
              maxLength: 4000,
              description: 'Outcome-focused goal in your own words: desired deliverable, constraints, quality bar and how completion should be judged.',
            },
          },
          required: ['objective'],
        },
        host: 'independent',
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              ok: { type: 'boolean' },
              enabled: { type: 'boolean' },
              goalId: { type: 'string' },
              objective: { type: 'string' },
              phase: { type: 'string' },
              activation: { type: 'string' },
              created: { type: 'boolean' },
              message: { type: 'string' },
            },
            required: ['ok', 'enabled', 'goalId', 'objective', 'phase', 'activation', 'created', 'message'],
          },
          render: (_args, value) => [{ type: 'text', text: value?.message ?? 'Persistent quality mode enabled.' }],
        },
        execute: async (args, exec) => {
          try {
            const result = await this.enableAutomatically(exec?.agent, args?.objective)
            return {
              ok: true,
              enabled: true,
              goalId: result.goalId,
              objective: result.objective,
              phase: result.phase,
              activation: result.activation,
              created: result.created,
              message: `${result.created ? 'Persistent quality mode is now ON and its native goal is created.' : 'Persistent quality mode is ON and its existing goal is active.'} Continue working on the objective now; do not call create_goal again for this request.`,
            }
          } catch (error) {
            throw new Error(errorText(error))
          }
        },
      })
      this.unregisterTool = typeof unregister === 'function'
        ? unregister
        : typeof unregister?.dispose === 'function'
          ? () => unregister.dispose()
          : undefined
      this.autoToolRegistered = true
    } catch (error) {
      this.logger.warn?.(`[continuous-mode] could not register automatic enabling tool: ${errorText(error)}`)
    }
  }

  async loadState() {
    let raw
    try {
      raw = await readFile(this.stateFile, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') return
      throw error
    }
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new Error('state.json contains invalid JSON')
    }
    const sessions = parsed?.version === STATE_VERSION && parsed.sessions && typeof parsed.sessions === 'object'
      ? parsed.sessions
      : {}
    if (parsed?.version === STATE_VERSION && parsed.defaults !== undefined) {
      const defaults = parsed.defaults
      if (typeof defaults?.fastMode === 'boolean' && typeof defaults.persistent === 'boolean') {
        this.defaults = { fastMode: defaults.fastMode, persistent: defaults.persistent }
      } else {
        this.logger.warn?.('[continuous-mode] state.json defaults.fastMode and defaults.persistent must be booleans')
      }
    }
    for (const [sessionId, saved] of Object.entries(sessions)) {
      if (!sessionId || !saved || typeof saved !== 'object') continue
      const rec = { phase: saved.phase === AUDIT_PHASE ? AUDIT_PHASE : WORK_PHASE }
      if (typeof saved.goalId === 'string' && saved.goalId) rec.goalId = saved.goalId
      if (saved.automatic === true) rec.automatic = true
      if (saved.teamRestore === true) rec.teamRestore = true
      // Every enabled session now uses the independent-review gate. Upgrade
      // records written by older builds instead of letting them fall back to
      // the executor's own audit report.
      rec.reviewMode = true
      if (!Number.isFinite(rec.startedAt)) rec.startedAt = Date.now()
      if (!Number.isFinite(rec.iteration)) rec.iteration = 0
      if (!Number.isFinite(rec.roundsBanked)) rec.roundsBanked = 0
      if (Number.isFinite(saved.iteration) && saved.iteration >= 0) rec.iteration = Math.floor(saved.iteration)
      if (Number.isFinite(saved.startedAt) && saved.startedAt > 0) rec.startedAt = saved.startedAt
      if (Number.isFinite(saved.roundsBanked) && saved.roundsBanked >= 0) rec.roundsBanked = Math.floor(saved.roundsBanked)
      if (typeof saved.lastBankedGoalId === 'string' && saved.lastBankedGoalId) rec.lastBankedGoalId = saved.lastBankedGoalId
      if (typeof saved.reworkDigest === 'string' && /^[0-9a-f]{32}$/.test(saved.reworkDigest)) rec.reworkDigest = saved.reworkDigest
      if (typeof saved.auditDigest === 'string' && /^[0-9a-f]{32}$/.test(saved.auditDigest)) rec.auditDigest = saved.auditDigest
      const restored = saved.effortRestore
      if (
        restored && typeof restored === 'object'
        && typeof restored.provider === 'string' && restored.provider
        && typeof restored.model === 'string' && restored.model
        && typeof restored.target === 'string' && restored.target
        && (restored.previousEffort === null || typeof restored.previousEffort === 'string')
      ) {
        rec.effortRestore = {
          provider: restored.provider,
          model: restored.model,
          previousEffort: restored.previousEffort,
          target: restored.target,
        }
      }
      this.records.set(sessionId, rec)
    }
    if (parsed?.version === STATE_VERSION && Array.isArray(parsed.suppressed)) {
      for (const sessionId of parsed.suppressed) {
        if (typeof sessionId === 'string' && sessionId.length > 0 && sessionId.length <= 512) {
          this.suppressed.add(sessionId)
        }
      }
    }
    // Recover sessions whose Team selection still needs to be put back after
    // an interrupted OFF or plugin shutdown.
    for (const [sessionId, rec] of Object.entries(sessions)) {
      if (rec?.teamRestore === true) this.pendingTeamRestores.add(sessionId)
    }
    if (parsed?.version === STATE_VERSION && Array.isArray(parsed.teamRestores)) {
      for (const sessionId of parsed.teamRestores) {
        if (typeof sessionId === 'string' && sessionId.length > 0 && sessionId.length <= 512) {
          this.pendingTeamRestores.add(sessionId)
        }
      }
    }
    // Keep only non-sensitive stop metadata across restarts. Reviewer summaries
    // and other details remain in memory and are never written to disk.
    if (parsed?.version === STATE_VERSION && parsed.lastStops && typeof parsed.lastStops === 'object') {
      for (const [sessionId, stop] of Object.entries(parsed.lastStops)) {
        if (!sessionId || sessionId.length > 512 || !stop || typeof stop !== 'object') continue
        if (typeof stop.reason !== 'string' || !stop.reason || stop.reason.length > 80) continue
        this.lastStops.set(sessionId, { reason: stop.reason, at: Number.isFinite(stop.at) ? stop.at : 0 })
      }
    }
  }

  async writeNow(defaults = this.defaults) {
    const sessions = {}
    for (const [sessionId, rec] of this.records) {
      const saved = {}
      if (rec.goalId) saved.goalId = rec.goalId
      if (rec.phase === AUDIT_PHASE) saved.phase = AUDIT_PHASE
      if (rec.automatic) saved.automatic = true
      if (rec.teamRestore) saved.teamRestore = true
      if (rec.reviewMode) saved.reviewMode = true
      if (rec.iteration) saved.iteration = rec.iteration
      if (rec.startedAt) saved.startedAt = rec.startedAt
      if (rec.roundsBanked) saved.roundsBanked = rec.roundsBanked
      if (rec.lastBankedGoalId) saved.lastBankedGoalId = rec.lastBankedGoalId
      if (rec.reworkDigest) saved.reworkDigest = rec.reworkDigest
      if (rec.auditDigest) saved.auditDigest = rec.auditDigest
      if (rec.effortRestore) saved.effortRestore = { ...rec.effortRestore }
      sessions[sessionId] = saved
    }
    const state = { version: STATE_VERSION, sessions, defaults }
    if (this.suppressed.size) state.suppressed = [...this.suppressed]
    if (this.pendingTeamRestores.size) state.teamRestores = [...this.pendingTeamRestores]
    if (this.lastStops.size) {
      state.lastStops = Object.fromEntries(
        [...this.lastStops].map(([sessionId, stop]) => [sessionId, { reason: stop.reason, at: stop.at }]),
      )
    }
    const payload = JSON.stringify(state, null, 2)
    await mkdir(this.stateDir, { recursive: true })
    const temp = `${this.stateFile}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
    await writeFile(temp, payload, { encoding: 'utf8', mode: 0o600 })
    await rename(temp, this.stateFile)
  }

  /**
   * 在同一写入队列中合并手动选择，避免不同会话同时修改时覆盖另一项。
   * @param preference 本次更新的开关，自动任务保存进度时省略。
   * @returns 写入成功后偏好才对新会话生效，写入失败时拒绝。
   */
  persist(preference?: { fastMode?: boolean; persistent?: boolean }) {
    const next = this.writeChain.catch(() => {}).then(async () => {
      const defaults = preference ? { ...this.defaults, ...preference } : this.defaults
      await this.writeNow(defaults)
      this.defaults = defaults
    })
    this.writeChain = next
    return next
  }

  queueSave() {
    this.persist().catch((error) => {
      this.logger.warn?.(`[continuous-mode] could not save state: ${errorText(error)}`)
    })
  }

  supportsBlindReview() {
    return typeof this.agents?.create === 'function'
  }

  cancelReview(sessionId) {
    const run = this.reviewRuns.get(sessionId)
    if (run) {
      run.cancelled = true
      run.wake?.()
      this.reviewRuns.delete(sessionId)
      void this.releaseReviewer(run)
    }
    const timer = this.retryTimers.get(sessionId)
    if (timer) {
      clearTimeout(timer)
      this.retryTimers.delete(sessionId)
    }
  }

  scheduleReconcileRetry(agent, rec, delayMs = this.reviewLimits.reviewRetryDelayMs) {
    const sessionId = agent?.id
    if (!sessionId || this.disposed || this.records.get(sessionId) !== rec || this.retryTimers.has(sessionId)) return
    const timer = setTimeout(() => {
      this.retryTimers.delete(sessionId)
      if (this.disposed || this.records.get(sessionId) !== rec) return
      void this.enqueueReconcile(agent)
    }, Math.max(0, delayMs))
    timer.unref?.()
    this.retryTimers.set(sessionId, timer)
  }

  async pauseGoalQuietly(agent, goalId) {
    if (!agent || !goalId) return
    try {
      const live = this.goals.get(agent)
      if (live && live.id === goalId && live.phase === 'active') {
        await this.goals.pause(agent, { id: live.id, revision: live.revision })
      }
    } catch {}
  }

  async cleanupReviewer(handle, childId, workspace) {
    if (handle) {
      try { await handle.dispose?.() } catch (error) {
        this.logger.warn?.('[continuous-mode] reviewer disposal failed: ' + errorText(error))
      }
    }
    if (childId) {
      try {
        const registry = this.ctx?.get?.('workspaceRegistry')
        if (typeof registry?.archiveSession === 'function') {
          await registry.archiveSession(childId, { stopActivity: true })
        }
      } catch (error) {
        this.logger.warn?.('[continuous-mode] reviewer archive failed: ' + errorText(error))
      }
    }
    if (workspace) {
      try { await rm(workspace, { recursive: true, force: true }) } catch {}
    }
  }

  async releaseReviewer(run) {
    const reviewer = run?.reviewer
    if (!reviewer) return
    run.reviewer = undefined
    if (run.handle === reviewer.handle) run.handle = undefined
    await this.cleanupReviewer(reviewer.handle, reviewer.childId, reviewer.workspace)
  }

  async waitForReviewer(agent, objective, run) {
    if (!this.supportsBlindReview()) throw new Error('native agent factory is unavailable')
    let timer
    try {
      let reviewer = run.reviewer
      if (!reviewer) {
        const sessionId = `quality-review-${randomUUID().replace(/-/g, '').slice(0, 20)}`
        const model = typeof agent?.model?.current === 'function' ? agent.model.current() : undefined
        const createdOptions = { ...(agent?.options ?? {}) }
        delete createdOptions.provider
        delete createdOptions.model
        delete createdOptions.reasoningEffort
        const agentOptions = { ...createdOptions, ...(model ?? {}), subagentDepth: 1 }
        let composedPreset
        try {
          composedPreset = this.ctx?.get?.('agentPresets')?.composedPreset?.(agent.ctx)
        } catch {}
        const meta = {
          ...(typeof composedPreset === 'string' && composedPreset ? { agentPreset: composedPreset } : {}),
          parentSession: agent.id,
          origin: 'subagent',
          delegationDepth: 1,
        }
        let verificationWorkspace
        let createdHandle
        let createPromise
        try {
          verificationWorkspace = await mkdtemp(join(tmpdir(), 'dsh-quality-review-'))
          meta.cwd = verificationWorkspace
          createPromise = Promise.resolve().then(() => this.agents.create({
            sessionId,
            meta,
            agentOptions,
            // DSH 0.3 rc4 treats setup(ctx, child) as the unpublished commit:
            // descriptor and inherited sandbox policy must be durable before
            // the child can publish or start its first turn.
            setup: async (childCtx, child) => {
              const presets = childCtx?.get?.('agentPresets')
              if (typeof presets?.composeFrom === 'function') {
                await presets.composeFrom(childCtx, agent.ctx)
              }
              const tools = childCtx?.tools ?? childCtx?.get?.('tools')
              if (typeof tools?.restrict !== 'function') {
                throw new Error('reviewer tool restriction is unavailable')
              }
              tools.restrict({ deny: [...REVIEWER_DENIED_TOOLS] })
              const reviewerSession = child?.session
              if (typeof reviewerSession?.append !== 'function') {
                throw new Error('reviewer descriptor and sandbox policy cannot be recorded')
              }
              reviewerSession.append('subagent/descriptor', {
                version: REVIEWER_DESCRIPTOR_VERSION,
                mode: 'one-shot',
                provider: REVIEWER_PROVIDER,
                label: REVIEWER_LABEL,
              })
              reviewerSession.append('sandbox/mode', { mode: 'read-only', source: 'delegation' })
              reviewerSession.append('approval/policy', { policy: 'never', source: 'delegation' })
            },
          }))
          const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(`review timed out after ${this.reviewLimits.reviewTimeoutMs}ms`)), this.reviewLimits.reviewTimeoutMs)
          })
          const cancelled = new Promise((resolve) => { run.wake = resolve })
          try {
            createdHandle = await Promise.race([createPromise, timeout, cancelled])
          } catch (error) {
            if (!createdHandle) {
              createPromise.then((late) => {
                const lateId = late?.agent?.session?.header?.id ?? late?.agent?.id
                return this.cleanupReviewer(late, lateId, verificationWorkspace)
              }).catch(() => {})
            }
            throw error
          } finally {
            if (timer) { clearTimeout(timer); timer = undefined }
            run.wake = undefined
          }
          if (run.cancelled || this.disposed) {
            if (createdHandle) {
              const childId = createdHandle?.agent?.session?.header?.id ?? createdHandle?.agent?.id
              await this.cleanupReviewer(createdHandle, childId, verificationWorkspace)
            } else {
              try { await rm(verificationWorkspace, { recursive: true, force: true }) } catch {}
              createPromise.then((late) => {
                const lateId = late?.agent?.session?.header?.id ?? late?.agent?.id
                return this.cleanupReviewer(late, lateId, undefined)
              }).catch(() => {})
            }
            return null
          }
          const reviewerSession = createdHandle?.agent?.session
          const childId = reviewerSession?.header?.id ?? createdHandle?.agent?.id ?? sessionId
          const childCreatedAt = reviewerSession?.header?.createdAt
          if (!Number.isFinite(childCreatedAt)) {
            await this.cleanupReviewer(createdHandle, childId, verificationWorkspace)
            throw new Error('reviewer header has no durable creation timestamp')
          }
          try {
            const titleService = this.ctx?.get?.('sessionTitle')
            if (typeof titleService?.rename === 'function') {
              await titleService.rename(reviewerSession, REVIEWER_LABEL)
            }
            if (typeof agent?.session?.append !== 'function') {
              throw new Error('parent session cannot register reviewer catalog entry')
            }
            agent.session.append('subagent/catalog', {
              version: REVIEWER_CATALOG_VERSION,
              childId,
              childCreatedAt,
              mode: 'one-shot',
              label: REVIEWER_LABEL,
            })
          } catch (error) {
            await this.cleanupReviewer(createdHandle, childId, verificationWorkspace)
            throw error
          }
          reviewer = { handle: createdHandle, childId, workspace: verificationWorkspace, turns: 0 }
          run.reviewer = reviewer
          run.handle = createdHandle
        } catch (error) {
          if (!createdHandle && verificationWorkspace) {
            try { await rm(verificationWorkspace, { recursive: true, force: true }) } catch {}
          }
          throw error
        }
      }

      const handle = reviewer.handle
      const report = lastAssistantText(agent.session)
      const request = latestHumanRequest(agent.session, objective)
      const retryNotice = reviewer.turns > 0
        ? '\n\nRETRY INSTRUCTION: An earlier reply in this same reviewer session was not accepted as a valid final verdict. Re-evaluate from actual evidence and return one corrected JSON object matching the schema. Do not repeat an invalid reply or invent evidence.'
        : ''
      const prompt = reviewPromptFor(objective, request, report, {
        originalWorkspace: agent?.session?.header?.cwd ?? '',
        verificationWorkspace: reviewer.workspace,
      }) + retryNotice
      reviewer.turns += 1
      const startIndex = sessionEventsOf(handle.agent.session).length
      let submitted = false
      let timedOut = false
      let idleSettled = false
      const cancelled = new Promise((resolve) => { run.wake = resolve })
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true
          reject(new Error(`review timed out after ${this.reviewLimits.reviewTimeoutMs}ms`))
        }, this.reviewLimits.reviewTimeoutMs)
      })
      const idle = Promise.resolve()
        .then(() => {
          handle.agent.followup(reviewUserMessage(prompt))
          submitted = true
        })
        .then(() => handle.agent.whenIdle())
        .then(() => { idleSettled = true })
      try {
        await Promise.race([idle, timeout, cancelled])
      } catch (error) {
        if (timedOut && !run.cancelled && !this.disposed) {
          // Stop only the timed-out attempt, wait briefly for quiescence, and
          // reuse this same registered reviewer for the bounded retry when it
          // settles. No new catalog row or orphan is created for each timeout.
          if (typeof handle.agent.cancel === 'function') {
            try { handle.agent.cancel({ kind: 'parent' }) } catch {}
          }
          await Promise.race([
            idle.catch(() => {}),
            new Promise((resolve) => {
              const grace = setTimeout(resolve, 2000)
              grace.unref?.()
            }),
          ])
          if (!idleSettled) await this.releaseReviewer(run)
        } else if (!submitted) {
          await this.releaseReviewer(run)
        }
        throw error
      } finally {
        if (timer) { clearTimeout(timer); timer = undefined }
        run.wake = undefined
      }
      if (run.cancelled || this.disposed) return null
      const outcome = reviewerTurnOutcome(handle.agent.session, startIndex)
      if (!outcome.ok) throw new Error(outcome.error)
      const verdict = parseReviewVerdict(outcome.text)
      if (!verdict) throw new Error('reviewer returned no valid JSON verdict')
      await this.releaseReviewer(run)
      return verdict
    } finally {
      if (timer) clearTimeout(timer)
      run.wake = undefined
      if (run.cancelled || this.disposed) await this.releaseReviewer(run)
    }
  }
  async stopAfterReview(agent, rec, reason, detail) {
    if (this.disposed || this.records.get(agent.id) !== rec) return
    rec.reviewing = false
    rec.reviewDirty = false
    const stopped = this.stopRecord(agent, agent.id, reason, detail)
    if (!stopped) return
    const stop = this.lastStops.get(agent.id)
    if (stop && rec.lastReview) stop.review = rec.lastReview
    await this.persist().catch(() => {})
    if (this.disposed) return
    const deliver = typeof agent?.steer === 'function'
      ? agent.steer.bind(agent)
      : typeof agent?.followup === 'function' ? agent.followup.bind(agent) : null
    if (!deliver) {
      this.logger.warn?.(`[continuous-mode] ${agent.id}: the completed review could not be delivered because the parent agent has no steer/followup method.`)
      return
    }
    try {
      await deliver(reviewUserMessage(reviewOutcomeNotice(rec.lastReview, reason, detail)))
      const deliveredStop = this.lastStops.get(agent.id)
      if (deliveredStop) deliveredStop.reviewDelivered = true
    } catch (error) {
      const failedStop = this.lastStops.get(agent.id)
      if (failedStop) failedStop.reviewDeliveryError = errorText(error)
      this.logger.warn?.(`[continuous-mode] ${agent.id}: could not deliver the final review to the parent agent: ${errorText(error)}`)
    }
  }

  async applyBlindVerdict(agent, rec, goal, verdict, run) {
    if (run.cancelled || this.disposed || this.records.get(agent.id) !== rec) return
    const verdictName = verdict.verdict
    if (verdictName === 'blocked') {
      await this.stopAfterReview(agent, rec, 'review-blocked', verdict.summary || '独立复核报告了阻塞条件。')
      return
    }
    const dirty = rec.reviewDirty === true
    if (verdictName === 'pass' && !dirty) {
      await this.stopAfterReview(agent, rec, 'verified-pass', verdict.summary || 'Independent reviewer passed the completed work.')
      return
    }

    const issues = [...verdict.issues]
    if (dirty) {
      issues.unshift('用户在独立复核进行期间补充了新的要求或反馈。先完整阅读并纳入这些新增约束，再对照原目标验证；不要忽略这次补充。')
    }
    if (!issues.length) {
      issues.push('独立复核认为仍需继续验证或打磨；请对照原目标重新检查实际结果，并以新证据决定是否完成。')
    }
    if ((rec.iteration ?? 0) >= this.reviewLimits.maxIterations) {
      await this.stopAfterReview(agent, rec, 'iteration-budget', `已达到 ${this.reviewLimits.maxIterations} 次整改上限；最后一次独立复核仍未通过：${verdict.summary || issues[0]}`)
      return
    }
    const elapsedMs = Date.now() - (rec.startedAt ?? Date.now())
    if (elapsedMs >= this.reviewLimits.maxWallMinutes * 60 * 1000) {
      await this.stopAfterReview(agent, rec, 'time-budget', `已达到 ${this.reviewLimits.maxWallMinutes} 分钟累计时长上限；最后一次独立复核仍未通过：${verdict.summary || issues[0]}`)
      return
    }

    rec.iteration = (rec.iteration ?? 0) + 1
    rec.reviewing = false
    rec.reviewDirty = false
    rec.stage = 'reworking'
    const draft = {
      objective: reworkObjectiveFor(goal.objective, issues, verdict.summary, {
        improvements: verdict.improvements,
        innovations: verdict.innovations,
      }),
      issues,
      summary: verdict.summary,
    }
    rec.reworkDraft = draft
    rec.reworkDigest = objectiveDigest(draft.objective)
    delete rec.reworkAttempts
    delete rec.lastError
    await this.persist().catch((error) => this.setRecordError(agent.id, error))
    if (this.disposed || this.records.get(agent.id) !== rec) return
    await this.enqueueReconcile(agent)
  }

  async runBlindReview(agent, rec, goal, run) {
    const sessionId = agent.id
    const maxAttempts = this.reviewLimits.maxReviewFailures
    let lastError = 'reviewer unavailable'
    try {
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        if (run.cancelled || this.disposed || this.records.get(sessionId) !== rec) return
        try {
          const verdict = await this.waitForReviewer(agent, rootObjectiveOf(goal.objective), run)
          if (!verdict || run.cancelled || this.disposed || this.records.get(sessionId) !== rec) return
          delete rec.lastError
          rec.lastReview = {
            outcome: verdict.verdict,
            summary: verdict.summary,
            issues: [...verdict.issues].slice(0, 20),
            evidence: [...verdict.evidence].slice(0, 20),
            improvements: (verdict.improvements ?? []).slice(0, 8),
            innovations: (verdict.innovations ?? []).slice(0, 8),
            at: Date.now(),
            failures: attempt - 1,
          }
          // Remove the run before handing a revision request back through the
          // per-session reconcile chain; otherwise the active-run guard would
          // correctly reject that new reconcile as a duplicate.
          if (this.reviewRuns.get(sessionId) === run) this.reviewRuns.delete(sessionId)
          run.settled = true
          await this.applyBlindVerdict(agent, rec, goal, verdict, run)
          return
        } catch (error) {
          lastError = errorText(error)
          if (run.cancelled || this.disposed || this.records.get(sessionId) !== rec) return
          this.logger.warn?.(`[continuous-mode] ${sessionId}: independent review attempt ${attempt}/${maxAttempts} failed: ${lastError}`)
          rec.lastReview = {
            outcome: 'unavailable',
            summary: `独立复核暂不可用（${attempt}/${maxAttempts}）：${lastError}`,
            issues: [],
            evidence: [],
            improvements: [],
            innovations: [],
            at: Date.now(),
            failures: attempt,
          }
          if (attempt < maxAttempts) {
            rec.lastError = `独立复核暂不可用（${attempt}/${maxAttempts}）：${lastError}`
            await new Promise((resolve) => {
              const timer = setTimeout(() => {
                run.wake = undefined
                resolve()
              }, this.reviewLimits.reviewRetryDelayMs)
              timer.unref?.()
              run.wake = () => {
                clearTimeout(timer)
                resolve()
              }
            })
          }
        }
      }
      if (run.cancelled || this.disposed || this.records.get(sessionId) !== rec) return
      if (this.reviewRuns.get(sessionId) === run) this.reviewRuns.delete(sessionId)
      run.settled = true
      rec.reviewing = false
      await this.stopAfterReview(agent, rec, 'review-unavailable', `独立复核连续 ${maxAttempts} 次不可用或未给出有效裁决：${lastError}`)
    } catch (error) {
      if (run.cancelled || this.disposed || this.records.get(sessionId) !== rec) return
      if (this.reviewRuns.get(sessionId) === run) this.reviewRuns.delete(sessionId)
      rec.reviewing = false
      await this.stopAfterReview(agent, rec, 'review-error', errorText(error))
    } finally {
      if (this.reviewRuns.get(sessionId) === run) this.reviewRuns.delete(sessionId)
      await this.releaseReviewer(run)
    }
  }

  launchBlindReview(agent, rec, goal) {
    if (this.reviewRuns.has(agent.id) || rec.reviewing || this.disposed) return
    const run = { cancelled: false, settled: false, handle: undefined }
    this.reviewRuns.set(agent.id, run)
    rec.reviewing = true
    rec.stage = 'reviewing'
    rec.reviewStartedAt = Date.now()
    const task = this.runBlindReview(agent, rec, goal, run)
    run.promise = task
    this.reviewTasks.add(task)
    task.catch(() => {}).finally(() => {
      this.reviewTasks.delete(task)
      if (!run.settled && this.reviewRuns.get(agent.id) === run) this.reviewRuns.delete(agent.id)
    })
  }

  async createReworkGoal(agent, rec) {
    const sessionId = agent.id
    const draft = rec.reworkDraft
    if (!draft || this.disposed || this.records.get(sessionId) !== rec) return
    rec.reworkCreating = true
    rec.stage = 'reworking'
    rec.reviewing = false
    rec.reworkDigest = objectiveDigest(draft.objective)
    try {
      let created
      rec.adjusting = true
      try {
        created = await this.goals.create(agent, {
          objective: draft.objective,
          maxGoalRounds: MAX_GOAL_ROUNDS,
        })
      } finally {
        delete rec.adjusting
      }
      if (!created) throw new Error('native Goal.create returned no rework goal')
      if (this.disposed || this.records.get(sessionId) !== rec) {
        await this.pauseGoalQuietly(agent, created.id)
        return
      }
      rec.goalId = created.id
      rec.phase = WORK_PHASE
      delete rec.reviewing
      delete rec.stage
      delete rec.reworkDraft
      delete rec.reworkDigest
      delete rec.reworkAttempts
      delete rec.lastError
      let live = this.goals.get(agent) ?? created
      await this.persist().catch((error) => this.setRecordError(sessionId, error))
      if (this.disposed || this.records.get(sessionId) !== rec) return
      if (!(live.phase === 'active' && live.activation === 'armed')) {
        rec.adjusting = true
        try {
          live = await this.goals.resume(agent, { id: live.id, revision: live.revision })
        } finally {
          delete rec.adjusting
        }
      }
      if (this.disposed || this.records.get(sessionId) !== rec) {
        await this.pauseGoalQuietly(agent, live?.id ?? created.id)
        return
      }
      delete rec.lastError
      await this.persist().catch((error) => this.setRecordError(sessionId, error))
    } catch (error) {
      if (this.disposed || this.records.get(sessionId) !== rec) return
      rec.reworkAttempts = (rec.reworkAttempts ?? 0) + 1
      rec.lastError = `独立复核要求整改，但创建新一轮工作 Goal 失败：${errorText(error)}`
      this.logger.warn?.(`[continuous-mode] ${sessionId}: ${rec.lastError}`)
      if (rec.reworkAttempts >= 8) {
        this.stopAfterReview(agent, rec, 'rework-create-failed', rec.lastError)
        return
      }
      const delay = Math.min(
        60_000,
        Math.max(0, this.reviewLimits.reviewRetryDelayMs) * 2 ** Math.min(rec.reworkAttempts - 1, 10),
      )
      this.scheduleReconcileRetry(agent, rec, delay)
    } finally {
      delete rec.reworkCreating
    }
  }

  async handleNativeWorkComplete(agent, rec, goal) {
    const sessionId = agent.id
    if (this.disposed || this.records.get(sessionId) !== rec) return
    rec.reviewMode = true
    if (!rec.startedAt) rec.startedAt = Date.now()
    rec.phase = AUDIT_PHASE
    const rounds = Number.isFinite(goal.roundsStarted) && goal.roundsStarted > 0 ? Math.floor(goal.roundsStarted) : 0
    if (rec.lastBankedGoalId !== goal.id) {
      rec.roundsBanked = (rec.roundsBanked ?? 0) + rounds
      rec.lastBankedGoalId = goal.id
    }
    if (rec.reworkDraft) {
      if (rec.reworkCreating) return
      await this.createReworkGoal(agent, rec)
      return
    }
    if (rec.reviewing || this.reviewRuns.has(sessionId)) return

    const elapsedMs = Date.now() - rec.startedAt
    if (elapsedMs >= this.reviewLimits.maxWallMinutes * 60 * 1000) {
      this.stopRecord(agent, sessionId, 'time-budget', `已达到 ${this.reviewLimits.maxWallMinutes} 分钟累计时长上限，停止开启新的工作轮次。`)
      await this.persist().catch(() => {})
      return
    }
    if ((rec.roundsBanked ?? 0) >= this.reviewLimits.maxTotalRounds) {
      this.stopRecord(agent, sessionId, 'round-budget', `累计自动工作轮次已达到 ${this.reviewLimits.maxTotalRounds} 轮上限。`)
      await this.persist().catch(() => {})
      return
    }
    delete rec.lastError
    await this.persist().catch((error) => this.setRecordError(sessionId, error))
    if (this.disposed || this.records.get(sessionId) !== rec) return
    this.launchBlindReview(agent, rec, goal)
  }

  /**
   * Persistent mode asks the active model for its deepest supported reasoning
   * effort while the switch is ON. This only changes per-session selection; it
   * never edits profile defaults or forces an unsupported effort on a model.
   */
  async applyReasoningBoost(agent, rec) {
    const model = agent?.model
    if (!rec || !model || typeof model.current !== 'function' || typeof model.select !== 'function') return
    let current
    try {
      current = model.current()
    } catch {
      return
    }
    if (!current?.provider || !current?.model) return

    if (rec.effortRestore) {
      const saved = rec.effortRestore
      if (current.provider !== saved.provider || current.model !== saved.model) return
      if (current.reasoningEffort === saved.target) return
      try {
        model.select({ provider: current.provider, model: current.model, reasoningEffort: saved.target })
      } catch (error) {
        this.logger.warn?.(`[continuous-mode] could not reapply reasoning effort: ${errorText(error)}`)
      }
      return
    }
    if (rec.effortChecked) return
    rec.effortChecked = true
    if (typeof this.llm?.resolveModelInfo !== 'function') return

    let info
    try {
      info = await this.llm.resolveModelInfo(current.provider, current.model)
    } catch (error) {
      this.logger.warn?.(`[continuous-mode] could not inspect reasoning efforts: ${errorText(error)}`)
      return
    }
    // The user may have switched the session OFF or changed model while the
    // capability lookup was in flight.
    if (this.disposed || this.records.get(agent.id) !== rec) return
    let latest
    try {
      latest = model.current()
    } catch {
      return
    }
    if (!latest || latest.provider !== current.provider || latest.model !== current.model) return

    const effortIds = Array.isArray(info?.reasoning?.efforts)
      ? info.reasoning.efforts
        .map((item) => typeof item === 'string' ? item : item?.id)
        .filter((item) => typeof item === 'string' && item.length > 0)
      : []
    let target
    for (const id of effortIds) {
      if (!target || effortRank(id) > effortRank(target)) target = id
    }
    if (!target) return
    const effective = latest.reasoningEffort ?? info?.reasoning?.defaultEffort ?? effortIds[0]
    if (effortRank(target) <= effortRank(effective)) return

    const previousEffort = typeof latest.reasoningEffort === 'string' ? latest.reasoningEffort : null
    try {
      model.select({ provider: latest.provider, model: latest.model, reasoningEffort: target })
    } catch (error) {
      this.logger.warn?.(`[continuous-mode] could not raise reasoning effort: ${errorText(error)}`)
      return
    }
    if (this.disposed || this.records.get(agent.id) !== rec) {
      // OFF raced with select(). Put the previous effort back if the session is
      // still on the same route and our boosted value is present.
      try {
        const now = model.current()
        if (now?.provider === latest.provider && now?.model === latest.model && now.reasoningEffort === target) {
          const undo = { provider: latest.provider, model: latest.model }
          if (previousEffort !== null) undo.reasoningEffort = previousEffort
          model.select(undo)
        }
      } catch {}
      return
    }
    rec.effortRestore = {
      provider: latest.provider,
      model: latest.model,
      previousEffort,
      target,
    }
  }

  restoreReasoning(agent, rec) {
    const saved = rec?.effortRestore
    if (!saved) return
    delete rec.effortRestore
    delete rec.effortChecked
    const model = agent?.model
    if (!model || typeof model.current !== 'function' || typeof model.select !== 'function') return
    try {
      const current = model.current()
      // Respect a model/effort the user chose manually while the switch was ON.
      if (
        !current
        || current.provider !== saved.provider
        || current.model !== saved.model
        || current.reasoningEffort !== saved.target
      ) return
      const selection = { provider: saved.provider, model: saved.model }
      if (saved.previousEffort !== null) selection.reasoningEffort = saved.previousEffort
      const result = model.select(selection)
      if (result && typeof result.catch === 'function') result.catch(() => {})
    } catch (error) {
      this.logger.warn?.(`[continuous-mode] could not restore reasoning effort: ${errorText(error)}`)
    }
  }

  /**
   * Native Agent Teams uses one root-owned selection and a shared task board.
   * Keep it ON for the lifetime of this plugin's active record. Only remember
   * ownership when we actually changed the user's prior OFF selection.
   */
  async ensureTeam(agent, rec) {
    if (!rec || this.isDelegatedAgent(agent)) return
    if (typeof this.agentTeams?.isEnabled !== 'function' || typeof this.agentTeams?.setEnabled !== 'function') return
    let enabled
    try {
      enabled = this.agentTeams.isEnabled(agent) === true
    } catch (error) {
      throw new Error(`could not inspect agent teamwork: ${errorText(error)}`)
    }
    if (enabled) return
    if (!rec.teamRestore) {
      rec.teamRestore = true
      await this.persist()
    }
    if (this.records.get(agent.id) !== rec || this.disposed) return
    try {
      await this.agentTeams.setEnabled(agent, true)
    } catch (error) {
      throw new Error(`could not enable agent teamwork: ${errorText(error)}`)
    }
  }

  queueTeamRestore(agent, sessionId) {
    if (!agent || !this.pendingTeamRestores.has(sessionId)) return Promise.resolve(false)
    const existing = this.teamRestoreChains.get(sessionId)
    if (existing) return existing
    const run = (async () => {
      if (typeof this.agentTeams?.isEnabled !== 'function' || typeof this.agentTeams?.setEnabled !== 'function') return false
      try {
        // Always ask the native service to restore. It records the selection
        // before flushing, so a failed earlier attempt can leave memory OFF
        // while the persisted selection is still ON. Native setEnabled(false)
        // is idempotent in memory and retries that flush without duplicating
        // the team/mode event.
        await this.agentTeams.setEnabled(agent, false)
        if (this.agentTeams.isEnabled(agent) === true) throw new Error('native team selection is still enabled')
      } catch (error) {
        this.logger.warn?.(`[continuous-mode] could not restore agent teamwork: ${errorText(error)}`)
        return false
      }
      this.pendingTeamRestores.delete(sessionId)
      try {
        await this.persist()
      } catch (error) {
        this.logger.warn?.(`[continuous-mode] could not save team restoration: ${errorText(error)}`)
      }
      // OFF then ON can race with the native persistence flush. If this session
      // was re-enabled meanwhile, restore Team for its new active record.
      const current = this.records.get(sessionId)
      if (current) {
        try {
          await this.ensureTeam(agent, current)
        } catch (error) {
          this.setRecordError(sessionId, error)
          return true
        }
        this.enqueueReconcile(agent)
      }
      return true
    })().finally(() => {
      if (this.teamRestoreChains.get(sessionId) === run) this.teamRestoreChains.delete(sessionId)
    })
    this.teamRestoreChains.set(sessionId, run)
    return run
  }

  stopRecord(agent, sessionId, reason, detail) {
    const rec = this.records.get(sessionId)
    if (!rec) return false
    this.cancelReview(sessionId)
    this.restoreReasoning(agent, rec)
    if (rec.teamRestore) this.pendingTeamRestores.add(sessionId)
    const stopped = this.disableRecord(sessionId, reason, detail)
    if (stopped && rec.lastReview) {
      const stop = this.lastStops.get(sessionId)
      if (stop) stop.review = rec.lastReview
    }
    if (stopped && rec.teamRestore && agent) void this.queueTeamRestore(agent, sessionId)
    return stopped
  }

  setRecordError(sessionId, error) {
    const rec = this.records.get(sessionId)
    if (!rec) return
    rec.lastError = errorText(error)
    this.logger.warn?.(`[continuous-mode] ${sessionId}: ${rec.lastError}`)
  }

  reconcileAll() {
    for (const sessionId of [...this.pendingTeamRestores]) {
      if (this.records.has(sessionId)) continue
      const agent = this.agents.get(sessionId)
      if (agent) void this.queueTeamRestore(agent, sessionId)
    }
    if (!this.records.size) return
    for (const [sessionId, rec] of [...this.records]) {
      if (rec.suspended) continue
      if (rec.goalId === undefined && rec.phase !== AUDIT_PHASE) {
        // A waiting session only starts from a human message, never from a
        // goal round or an old system-generated turn.
        continue
      }
      const agent = this.agents.get(sessionId)
      if (agent) this.enqueueReconcile(agent)
    }
  }

  onGoalChanged(payload) {
    const agent = payload?.agent
    const change = payload?.change
    const rec = agent && this.records.get(agent.id)
    if (!rec) return
    if (rec.adjusting) return
    const goal = this.goals.get(agent)
    if (!goal) return
    if (rec.goalId === undefined) {
      // The model owns goal creation. An explicit ON only arms the plugin;
      // the assistant creates its own native goal during a direct human turn.
      if (goal.phase === 'complete') return
      rec.goalId = goal.id
      if (rec.phase === AUDIT_PHASE) rec.phase = WORK_PHASE
      delete rec.auditDigest
      delete rec.lastError
      this.queueSave()
    } else {
      if (rec.goalId !== goal.id) return
      if (rec.phase === AUDIT_PHASE && change?.operation === 'edit' && goal.phase !== 'complete') {
        // A direct human turn may ask the model to edit the objective. New
        // work means the audit is superseded and a fresh audit follows later.
        rec.phase = WORK_PHASE
        this.queueSave()
      }
    }
    if (goal.phase === 'complete') {
      if (rec.reviewMode === true || rec.reviewing || this.reviewRuns.has(agent.id)) {
        // Native completion is only a checkpoint now. The fresh-context
        // reviewer, not the working agent's own "done" signal, owns the exit.
        this.enqueueReconcile(agent)
        return
      }
      if (rec.phase !== AUDIT_PHASE) {
        // Work completion opens a fresh, clearly named refinement goal.
        this.enqueueReconcile(agent)
        return
      }
      this.stopRecord(agent, agent.id, 'goal-complete')
      this.queueSave()
      return
    }
    if (goal.phase === 'paused' && rec.suspended) {
      // Paused by this switch's explicit Pause control; keep the record so
      // Resume can re-arm the same native goal.
      return
    }
    if (goal.phase === 'blocked' || goal.phase === 'paused') {
      // A native pause/block is an intentional stop. Do not silently auto-enable
      // this session again on a later request unless the user turns it on.
      this.suppressAutomatic(agent.id)
      this.stopRecord(agent, agent.id, `goal-${goal.phase}`)
      this.queueSave()
      return
    }
    // The native driver may disarm a still-active goal after a recoverable
    // interruption. An explicit ON remains authoritative, so reconcile.
    if (goal.phase === 'active' && goal.activation !== 'armed') {
      this.enqueueReconcile(agent)
    }
  }

  onAgentCreated(payload) {
    const agent = payload?.agent
    if (!agent) return
    if (!this.records.has(agent.id)) {
      // A lazy-loaded session can be the only owner of a durable Team restore
      // after the switch already turned OFF. Re-attach the retry as soon as it
      // becomes live; waiting for another status event would leave Teams ON.
      if (this.pendingTeamRestores.has(agent.id)) void this.queueTeamRestore(agent, agent.id)
      return
    }
    this.enqueueReconcile(agent)
  }

  onAgentStatus(payload) {
    const agent = payload?.agent
    if (!agent || payload?.status !== 'idle' || !this.records.has(agent.id)) return
    this.enqueueReconcile(agent)
  }

  onAgentError(payload) {
    const agent = payload?.agent
    if (!agent || !this.records.has(agent.id)) return
    // Native goal-round-driver disarms the goal on agent/error. Treat the
    // interruption as a stop, otherwise an idle event would resume it.
    const rec = this.records.get(agent.id)
    this.pauseManagedGoal(agent, rec)
    this.stopRecord(agent, agent.id, 'agent-error')
    this.queueSave()
  }

  pauseManagedGoal(agent, rec) {
    if (!agent || !rec || rec.goalId === undefined) return
    try {
      const goal = this.goals.get(agent)
      if (goal && goal.id === rec.goalId && goal.phase === 'active') {
        // Native GoalService requires an optimistic-concurrency ref.
        rec.adjusting = true
        let result
        try {
          result = this.goals.pause(agent, { id: goal.id, revision: goal.revision })
        } finally {
          delete rec.adjusting
        }
        Promise.resolve(result).catch(() => {})
      }
    } catch {}
  }

  onSessionEvent(session, event) {
    const sessionId = session?.id
    if (event?.type === 'turn/end' || event?.type === 'image-gen/created' || event?.type === 'goal/change') {
      const agent = this.agents.get(sessionId)
      if (agent?.session === session) this.blankAgents.delete(agent)
    }
    const rec = sessionId && this.records.get(sessionId)
    if (!rec || !event) return
    if (
      isHumanMessageEvent(event)
      && (rec.phase === AUDIT_PHASE || rec.reviewing === true || rec.stage === 'reworking')
    ) {
      // The reviewer may be reading a snapshot from before this message was
      // appended. Keep its verdict useful, but never let a stale PASS end the
      // user's newly changed request. The rework prompt receives this notice.
      rec.reviewDirty = true
    }
    if (event.type === 'team/mode') {
      // Teamwork is part of Persistent mode. If the native control is turned
      // off mid-run, reconcile restores it and records the ownership needed
      // to put the user's chosen value back when Persistent mode stops.
      if (event.data?.enabled === false) {
        const agent = this.agents.get(sessionId)
        if (agent) this.enqueueReconcile(agent)
      }
      return
    }
    if (event.type === 'turn/end') {
      const kind = event.data?.reason?.kind
      if (kind && kind !== 'completed') {
        // User aborts, model errors, token limits, blocked and interrupted
        // turns all stop automatic continuation. Native pause/complete also
        // arrive here as a completed turn, but their goal/changed handler
        // has already switched continuous mode OFF in that case.
        const agent = this.agents.get(sessionId)
        this.suppressAutomatic(sessionId)
        this.pauseManagedGoal(agent, rec)
        this.stopRecord(agent, sessionId, kind === 'aborted' ? 'aborted' : 'interrupted')
        this.queueSave()
      }
    }
  }

  disableRecord(sessionId, reason, detail) {
    const rec = this.records.get(sessionId)
    if (!rec) return false
    this.records.delete(sessionId)
    this.lastStops.delete(sessionId)
    const stop = { reason, at: Date.now() }
    if (typeof detail === 'string' && detail) stop.detail = detail
    this.lastStops.set(sessionId, stop)
    if (this.lastStops.size > 200) {
      const oldest = this.lastStops.keys().next().value
      if (oldest !== undefined) this.lastStops.delete(oldest)
    }
    return true
  }

  enqueueReconcile(agent) {
    const sessionId = agent.id
    const previous = this.chains.get(sessionId) ?? Promise.resolve()
    const run = previous
      .catch(() => {})
      .then(() => this.reconcileInner(agent))
      .catch((error) => {
        this.setRecordError(sessionId, error)
      })
    this.chains.set(sessionId, run)
    run.finally(() => {
      if (this.chains.get(sessionId) === run) this.chains.delete(sessionId)
    })
    return run
  }

  async reconcileInner(agent) {
    if (this.disposed) return
    const sessionId = agent.id
    const rec = this.records.get(sessionId)
    if (!rec || rec.suspended) return
    await this.ensureTeam(agent, rec)
    if (this.disposed || this.records.get(sessionId) !== rec) return
    await this.applyReasoningBoost(agent, rec)
    if (this.disposed || this.records.get(sessionId) !== rec) return

    let goal = this.goals.get(agent)
    if (
      goal
      && rec.reworkDigest
      && rec.goalId !== undefined
      && goal.id !== rec.goalId
      && objectiveDigest(goal.objective) === rec.reworkDigest
    ) {
      // A rework Goal.create succeeded before the response id was persisted.
      // Adopt it only by the exact digest of the objective we authored.
      rec.goalId = goal.id
      rec.phase = WORK_PHASE
      delete rec.reworkDigest
      delete rec.reworkDraft
      delete rec.stage
      delete rec.lastError
      await this.persist().catch((error) => this.setRecordError(sessionId, error))
      if (this.disposed || this.records.get(sessionId) !== rec) return
    }
    if (goal && rec.goalId !== undefined && goal.id !== rec.goalId) {
      // Another goal replaced the one this switch created. Do not hijack it.
      this.suppressAutomatic(sessionId)
      if (this.stopRecord(agent, sessionId, 'goal-replaced')) await this.persist().catch(() => {})
      return
    }
    if (!goal && rec.goalId !== undefined) {
      // The user or host removed the managed goal. Automatic resurrection
      // would undo an explicit cancellation, so switch OFF instead.
      this.suppressAutomatic(sessionId)
      if (this.stopRecord(agent, sessionId, 'goal-removed')) await this.persist().catch(() => {})
      return
    }
    if (!goal && rec.phase === AUDIT_PHASE && rec.goalId === undefined) {
      if (this.stopRecord(agent, sessionId, 'goal-removed')) await this.persist().catch(() => {})
      return
    }

    const pendingAudit = rec.phase === AUDIT_PHASE && rec.goalId === undefined
    if (pendingAudit && goal) {
      if (typeof rec.auditDigest === 'string' && objectiveDigest(goal.objective) === rec.auditDigest) {
        // Our audit goal was created, but the response/id was not committed.
        // Adopt it by exact objective instead of leaving the phase unresolved.
        rec.goalId = goal.id
        delete rec.auditDigest
        delete rec.lastError
        await this.persist().catch((error) => this.setRecordError(sessionId, error))
        if (this.disposed || this.records.get(sessionId) !== rec) return
      } else if (goal.phase !== 'complete') {
        // A different non-complete goal appeared while preparing the audit: it
        // is new execution work, not the audit goal. Return to work phase.
        rec.phase = WORK_PHASE
        rec.goalId = goal.id
        delete rec.auditDigest
        delete rec.lastError
        await this.persist().catch((error) => this.setRecordError(sessionId, error))
        if (this.disposed || this.records.get(sessionId) !== rec) return
      }
    }
    if (rec.reworkDigest && !rec.reworkDraft) {
      // A REVISE verdict was committed, but the process stopped before the new
      // rework goal was adopted. The findings are deliberately not written to
      // disk, so do not pretend the old completed goal can pass a fresh gate.
      if (this.stopRecord(agent, sessionId, 'rework-recovery-required', '独立复核已要求整改，但整改目标在重启前尚未创建完成；为避免把旧成果误判为通过，已安全关闭。请重新开启持续模式。')) {
        await this.persist().catch(() => {})
      }
      return
    }
    if (rec.goalId === undefined && !pendingAudit) {
      if (!goal || goal.phase === 'complete') {
        // Explicit ON arms the switch, but the assistant authors the goal.
        // Until it does, do not infer one from each human sentence.
        if (rec.lastError) delete rec.lastError
        await this.persist().catch((error) => this.setRecordError(sessionId, error))
        return
      }
      // Adopt a non-complete native goal the assistant created while the
      // switch was waiting.
      rec.goalId = goal.id
      if (rec.phase === AUDIT_PHASE) rec.phase = WORK_PHASE
      delete rec.lastError
      await this.persist().catch((error) => this.setRecordError(sessionId, error))
      if (this.disposed || this.records.get(sessionId) !== rec) return
    }

    if (goal && goal.phase === 'complete') {
      if (rec.goalId === goal.id && rec.reviewMode === true) {
        await this.handleNativeWorkComplete(agent, rec, goal)
        return
      }
      if (rec.phase === AUDIT_PHASE) {
        if (rec.goalId === goal.id) {
          if (this.stopRecord(agent, sessionId, 'goal-complete')) {
            await this.persist().catch(() => {})
          }
          return
        }
        if (rec.goalId !== undefined) return
        // No audit goal id yet: this is the completed work goal whose audit
        // creation was interrupted. Its objective below lets us retry safely.
      } else if (rec.goalId !== goal.id) {
        return
      }

      // Work is complete, but the switch stays ON. Open a clearly prefixed
      // independent audit/refinement goal to continue the same session's
      // quality pass. Only completion of this fresh goal turns the mode off.
      const auditObjective = auditObjectiveFor(goal.objective)
      if (!auditObjective) {
        if (this.stopRecord(agent, sessionId, 'empty-objective')) await this.persist().catch(() => {})
        return
      }
      // Persist only a digest while creation is in flight. If the process dies
      // after native Goal.create succeeds, an incoming refinement goal with
      // this digest is adopted; the objective text never enters plugin state.
      rec.auditDigest = objectiveDigest(auditObjective)
      rec.phase = AUDIT_PHASE
      delete rec.goalId
      delete rec.lastError
      await this.persist().catch((error) => this.setRecordError(sessionId, error))
      if (this.disposed || this.records.get(sessionId) !== rec) return

      let audit
      rec.adjusting = true
      try {
        audit = await this.goals.create(agent, {
          objective: auditObjective,
          maxGoalRounds: MAX_GOAL_ROUNDS,
        })
      } finally {
        delete rec.adjusting
      }
      if (!audit) throw new Error('native Goal.create returned no goal')
      if (this.disposed) return
      const current = this.records.get(sessionId)
      if (current !== rec) {
        // The user switched OFF while create() was in flight. Undo our audit
        // goal without touching a goal someone else may have created since.
        try {
          const g = this.goals.get(agent)
          if (g && g.id === audit.id && g.phase === 'active') {
            await this.goals.pause(agent, { id: g.id, revision: g.revision })
          }
        } catch {}
        return
      }
      current.goalId = audit.id
      delete current.auditDigest
      delete current.lastError
      await this.persist().catch((error) => this.setRecordError(sessionId, error))
      return
    }

    if (rec.goalId === undefined) rec.goalId = goal.id
    const patch = {}
    if (Number.isFinite(goal.maxGoalRounds) && Number.isFinite(goal.roundsStarted) && goal.roundsStarted >= goal.maxGoalRounds) {
      patch.maxGoalRounds = Math.max(goal.maxGoalRounds, goal.roundsStarted) + MAX_GOAL_ROUNDS
    }
    // goal/changed fires synchronously inside edit/resume. Our own edits and
    // deliberate resume of a paused goal must not be mistaken for a user
    // pause or a native-driver block event.
    rec.adjusting = true
    try {
      if (Object.keys(patch).length) {
        goal = await this.goals.edit(agent, { id: goal.id, revision: goal.revision }, patch)
        if (this.disposed || !this.records.has(sessionId)) return
      }
      if (!(goal.phase === 'active' && goal.activation === 'armed')) {
        await this.goals.resume(agent, { id: goal.id, revision: goal.revision })
        if (this.disposed) return
        if (!this.records.has(sessionId)) {
          // Toggled OFF while resume() was in flight.
          try {
            const g = this.goals.get(agent)
            if (g && g.id === goal.id && g.phase === 'active') {
              await this.goals.pause(agent, { id: g.id, revision: g.revision })
            }
          } catch {}
          this.restoreReasoning(agent, rec)
          return
        }
      }
    } finally {
      delete rec.adjusting
    }
    delete rec.lastError
    await this.persist().catch((error) => this.setRecordError(sessionId, error))
  }

  async status(sessionId) {
    await this.ready
    const agent = this.agents.get(sessionId)
    // 切到另一张空白页时，先等已经提交的手动偏好落盘。失败时继续显示上一次成功的值。
    if (this.blankAgents.has(agent)) await this.writeChain.catch(() => {})
    const rec = this.records.get(sessionId)
    const inherited = this.inheritsPersistent(agent)
    const goal = agent ? this.goals.get(agent) : undefined
    const companion = await this.inspectCompanion()
    const stop = rec || inherited ? null : this.lastStops.get(sessionId) ?? null
    const reviewing = Boolean(rec?.reviewing)
    const waiting = Boolean(
      rec
      && rec.phase !== AUDIT_PHASE
      && (!goal || (goal.phase === 'complete' && rec.goalId === undefined)),
    )
    return {
      sessionId,
      enabled: Boolean(rec) || inherited,
      fastMode: Boolean(agent && !this.isDelegatedAgent(agent)
        && (this.blankAgents.has(agent) ? this.defaults.fastMode : this.fastMode.enabled(agent.session))),
      waiting: waiting || inherited,
      paused: rec?.suspended === true,
      phase: rec?.phase ?? (inherited ? WORK_PHASE : null),
      reviewing,
      stage: rec?.stage ?? null,
      iteration: rec?.iteration ?? 0,
      maxIterations: rec?.reviewMode ? this.reviewLimits.maxIterations : null,
      roundsBanked: rec?.roundsBanked ?? 0,
      maxTotalRounds: rec?.reviewMode ? this.reviewLimits.maxTotalRounds : null,
      elapsedMs: rec?.startedAt ? Math.max(0, Date.now() - rec.startedAt) : 0,
      maxWallMinutes: rec?.reviewMode ? this.reviewLimits.maxWallMinutes : null,
      reasoningBoosted: Boolean(rec?.effortRestore),
      goal: waiting
        || (rec?.phase === AUDIT_PHASE && rec.goalId === undefined)
        || rec?.stage === 'reworking'
        || reviewing
        ? null
        : summary(goal),
      lastError: rec?.lastError ?? null,
      lastStop: stop,
      review: rec ? this.publicReview(rec) : stop?.review ?? null,
      companion,
    }
  }

  publicReview(rec) {
    if (!rec || !rec.lastReview) return null
    return rec.lastReview
  }

  async inspectCompanion(force = false) {
    const now = Date.now()
    if (!force && this.companionCache && now - this.companionCache.at < this.companionCacheMs) {
      return this.companionCache.value
    }
    const base = {
      package: COMPANION_PACKAGE,
      minVersion: COMPANION_MIN_VERSION,
      installed: false,
      compatible: false,
      version: null,
      status: 'unknown',
      detail: '',
    }
    let value
    if (!this.companionDir) {
      value = { ...base, detail: '未找到 DSH profile 目录，无法检查配套插件。' }
    } else {
      const packageDir = join(this.companionDir, 'node_modules', COMPANION_PACKAGE)
      try {
        const pkg = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8'))
        const version = typeof pkg?.version === 'string' ? pkg.version : null
        if (!versionAtLeast(version, COMPANION_MIN_VERSION)) {
          value = { ...base, installed: true, version, status: 'outdated', detail: `当前 ${COMPANION_PACKAGE}${version ? `@${version}` : ''} 尚未包含等待您确认的修复；需要 ≥ ${COMPANION_MIN_VERSION}。` }
        } else {
          let verify = ''
          let events = ''
          let goalGuard = ''
          try {
            ;[verify, events, goalGuard] = await Promise.all([
              readFile(join(packageDir, 'lib', 'verify.js'), 'utf8'),
              readFile(join(packageDir, 'lib', 'events.js'), 'utf8'),
              readFile(join(packageDir, 'lib', 'goal-guard.js'), 'utf8'),
            ])
          } catch {}
          const steerInstalled = /agent\.steer\(userMessage\((?:DIRECT_CONTINUE_TEXT|reason)\b/.test(verify)
          const noReentry = /\bautoTaskBelongsToGoal\b/.test(events)
          const ownershipAware = /\bcontinuousModeOwnsSession\b/.test(goalGuard)
            && /\bcontinuousModeOwnsSession\b/.test(events)
          if (steerInstalled && noReentry && ownershipAware) {
            value = { ...base, installed: true, compatible: true, version, status: 'ok', detail: `已安装 ${COMPANION_PACKAGE}@${version}；直接插话、Goal 守卫和持续模式归属让路修复均已就绪。` }
          } else {
            value = { ...base, installed: true, version, status: 'incompatible', detail: `已安装 ${COMPANION_PACKAGE}@${version}，但缺少直接插话、Goal 守卫或持续模式归属让路修复；请更新到配套修复版。` }
          }
        }
      } catch (error) {
        const code = error && typeof error === 'object' ? error.code : undefined
        if (code === 'ENOENT') {
          value = { ...base, status: 'missing', detail: `未安装配套插件 ${COMPANION_PACKAGE}（需要 ≥ ${COMPANION_MIN_VERSION}）；自动验证/插话可能不完整。` }
        } else {
          value = { ...base, status: 'unknown', detail: `无法读取配套插件状态：${errorText(error)}` }
        }
      }
    }
    this.companionCache = { at: now, value }
    return value
  }

  async control(sessionId, action) {
    await this.ready
    if (this.disposed) throw new HttpError(503, 'continuous mode service is stopping')
    if (action === 'stop') return this.setEnabled(sessionId, false)
    const rec = this.records.get(sessionId)
    const agent = this.agents.get(sessionId)
    if (!rec) throw new HttpError(409, 'continuous mode is not enabled for this session')
    if (!['pause', 'resume', 'reconcile'].includes(action)) throw new HttpError(400, 'unsupported control action')
    if (action === 'pause') {
      if (rec.suspended) return this.status(sessionId)
      rec.suspended = true
      let goal
      try {
        goal = agent ? this.goals.get(agent) : undefined
        if (goal && rec.goalId !== undefined && goal.id === rec.goalId && goal.phase === 'active') {
          rec.adjusting = true
          try {
            await this.goals.pause(agent, { id: goal.id, revision: goal.revision })
          } finally {
            delete rec.adjusting
          }
        }
      } catch (error) {
        rec.suspended = false
        throw new HttpError(500, `could not pause managed goal: ${errorText(error)}`)
      }
      await this.persist().catch((error) => this.setRecordError(sessionId, error))
      return this.status(sessionId)
    }
    if (action === 'resume') {
      if (!rec.suspended) return this.status(sessionId)
      rec.suspended = false
      delete rec.lastError
      await this.persist().catch((error) => this.setRecordError(sessionId, error))
      if (agent) {
        await this.enqueueReconcile(agent)
      }
      return this.status(sessionId)
    }
    if (rec.suspended) throw new HttpError(409, 'continuous mode is paused; resume it before reconciling')
    if (!agent) throw new HttpError(404, 'session is not active')
    await this.enqueueReconcile(agent)
    return this.status(sessionId)
  }

  suppressAutomatic(sessionId) {
    if (!sessionId || this.suppressed.has(sessionId)) return false
    this.suppressed.add(sessionId)
    if (this.suppressed.size > 500) {
      const oldest = this.suppressed.values().next().value
      if (oldest !== undefined) this.suppressed.delete(oldest)
    }
    return true
  }

  async enableAutomatically(agent, rawObjective) {
    await this.ready
    if (this.disposed) throw new HttpError(503, 'continuous mode service is stopping')
    if (!this.autoEnable) throw new HttpError(409, 'automatic enabling is disabled in this installation')
    if (!agent?.id) throw new HttpError(409, 'continuous_mode_enable is only available inside a direct session agent')
    if (this.isDelegatedAgent(agent)) throw new HttpError(409, 'continuous_mode_enable cannot be called by a delegated subagent')
    const sessionId = agent.id
    if (this.suppressed.has(sessionId)) {
      throw new HttpError(409, 'the user switched Persistent mode OFF manually in this session; keep it OFF and complete the request normally')
    }
    const objective = typeof rawObjective === 'string' ? rawObjective.trim() : ''
    if (objective.length < 8 || objective.length > 4000) {
      throw new HttpError(400, 'objective must be a self-authored, outcome-focused brief between 8 and 4000 characters')
    }

    const existing = this.records.get(sessionId)
    if (existing?.goalId !== undefined) {
      const goal = this.goals.get(agent)
      if (goal && goal.id === existing.goalId && goal.phase !== 'complete') {
        await this.enqueueReconcile(agent)
        return {
          goalId: goal.id,
          objective: goal.objective ?? objective,
          phase: goal.phase,
          activation: goal.activation,
          created: false,
        }
      }
    }

    const startedHere = !existing
    if (startedHere) {
      await this.setEnabled(sessionId, true, { origin: 'auto' })
    }
    const rec = this.records.get(sessionId)
    if (!rec) throw new HttpError(409, 'Persistent mode did not remain enabled')
    try {
      let goal = this.goals.get(agent)
      let created = false
      if (goal && goal.phase !== 'complete') {
        // The assistant may already have created a goal during this turn.
        if (rec.goalId !== goal.id) {
          rec.goalId = goal.id
          delete rec.lastError
          await this.persist()
        }
      } else {
        rec.adjusting = true
        try {
          goal = await this.goals.create(agent, {
            objective,
            maxGoalRounds: MAX_GOAL_ROUNDS,
          })
        } finally {
          delete rec.adjusting
        }
        if (!goal) throw new Error('native Goal.create returned no goal')
        if (this.disposed || this.records.get(sessionId) !== rec) {
          try {
            const live = this.goals.get(agent)
            if (live && live.id === goal.id && live.phase === 'active') {
              await this.goals.pause(agent, { id: live.id, revision: live.revision })
            }
          } catch {}
          throw new HttpError(409, 'Persistent mode was switched OFF before its goal could be armed')
        }
        rec.goalId = goal.id
        delete rec.lastError
        await this.persist()
        created = true
      }
      await this.enqueueReconcile(agent)
      const live = this.goals.get(agent) ?? goal
      return {
        goalId: live.id,
        objective: live.objective ?? objective,
        phase: live.phase,
        activation: live.activation,
        created,
      }
    } catch (error) {
      if (startedHere && this.records.get(sessionId) === rec) {
        this.stopRecord(agent, sessionId, 'auto-enable-failed')
        await this.persist().catch(() => {})
      }
      throw error
    }
  }

  /**
   * 保存手动闪电偏好。空白会话直到领取输入才记录最终选择。
   * @param sessionId 用户操作的会话。
   * @param enabled 是否开启快速模式。
   * @returns 保存后的会话状态。会话不可用或写入失败时拒绝。
   */
  async setFastMode(sessionId, enabled) {
    await this.ready
    if (this.disposed) throw new HttpError(503, 'continuous mode service is stopping')
    const agent = this.agents.get(sessionId)
    if (!agent || agent.session.transient) throw new HttpError(404, 'session is not active')
    if (this.isDelegatedAgent(agent)) throw new HttpError(403, 'fast mode is unavailable for delegated agents')
    await this.persist({ fastMode: enabled })
    if (!this.blankAgents.has(agent)) this.fastMode.set(agent.session, enabled)
    return this.status(sessionId)
  }

  /**
   * 更新持续模式，只有手动选择会成为后续空白会话的偏好。
   * @param sessionId 目标会话。
   * @param enabled 是否开启持续模式。
   * @param options 指定自动开启来源，默认按手动选择处理。
   * @returns 当前会话状态。模式不可用或偏好保存失败时拒绝。
   */
  async setEnabled(sessionId, enabled, options = {}) {
    await this.ready
    const origin = options.origin === 'auto' ? 'auto' : 'manual'
    const agent = this.agents.get(sessionId)
    if (origin === 'manual' && this.blankAgents.has(agent) && !this.records.has(sessionId)) {
      if (this.disposed) throw new HttpError(503, 'continuous mode service is stopping')
      if (enabled && !this.supportsBlindReview()) {
        throw new HttpError(503, 'native independent reviewer is unavailable; persistent mode was not enabled')
      }
      // 这里只保存预览，避免为没有发送过消息的工作区提前建立持续任务。
      const suppressed = !enabled && this.suppressAutomatic(sessionId)
      try {
        await this.persist({ persistent: enabled })
      } catch (error) {
        if (suppressed) this.suppressed.delete(sessionId)
        throw error
      }
      return this.status(sessionId)
    }
    const result = await this.changeEnabled(sessionId, enabled, origin)
    if (origin === 'manual' && result.enabled === enabled && agent && !agent.session.transient && !this.isDelegatedAgent(agent)) {
      await this.persist({ persistent: enabled })
    }
    return result
  }

  /**
   * 在首次提示词组装前同步建立运行记录，继承或自动开启时不改写手动偏好。
   * @param sessionId 当前会话。
   * @param enabled 目标状态。
   * @param origin 手动选择、从偏好继承或由模型自动开启。
   * @returns 本次切换后的会话状态。
   */
  async changeEnabled(sessionId, enabled, origin) {
    if (this.disposed) throw new HttpError(503, 'continuous mode service is stopping')
    const agent = this.agents.get(sessionId)
    if (enabled) {
      if (!agent) throw new HttpError(404, 'session is not active')
      if (!this.supportsBlindReview()) {
        throw new HttpError(503, 'native independent reviewer is unavailable; persistent mode was not enabled')
      }
      if (origin === 'auto' && (!this.autoEnable || this.isDelegatedAgent(agent) || this.suppressed.has(sessionId))) {
        throw new HttpError(409, 'automatic enabling is not allowed in this session')
      }
      let changed = false
      if (origin !== 'auto' && this.suppressed.delete(sessionId)) changed = true
      this.lastStops.delete(sessionId)
      let rec = this.records.get(sessionId)
      if (!rec) {
        rec = { phase: WORK_PHASE, reviewMode: true, startedAt: Date.now(), iteration: 0, roundsBanked: 0 }
        if (origin === 'auto') rec.automatic = true
        this.records.set(sessionId, rec)
        changed = true
      }
      if (rec.reviewMode !== true) {
        rec.reviewMode = true
        rec.startedAt ??= Date.now()
        rec.iteration ??= 0
        rec.roundsBanked ??= 0
        changed = true
      }
      if (this.pendingTeamRestores.delete(sessionId)) changed = true
      if (changed) {
        try {
          await this.persist()
        } catch (error) {
          if (this.records.get(sessionId) === rec) this.records.delete(sessionId)
          throw new HttpError(500, `could not persist continuous mode: ${errorText(error)}`)
        }
      }
      try {
        await this.ensureTeam(agent, rec)
      } catch (error) {
        if (this.records.get(sessionId) === rec) {
          this.stopRecord(agent, sessionId, 'team-enable-failed')
          await this.persist().catch(() => {})
        }
        throw new HttpError(500, errorText(error))
      }
      await this.enqueueReconcile(agent)
      return this.status(sessionId)
    }

    const rec = this.records.get(sessionId)
    let changed = false
    if (origin === 'manual' && this.suppressAutomatic(sessionId)) changed = true
    if (rec) {
      // 立即还原原生档位，不等待目标暂停或状态写入。
      this.stopRecord(agent, sessionId, origin === 'auto' ? 'auto-disabled' : 'disabled')
      changed = true
    }
    if (changed) {
      try {
        await this.persist()
      } catch (error) {
        this.logger.warn?.(`[continuous-mode] could not save disabled state: ${errorText(error)}`)
      }
      if (rec && agent) {
        await this.queueTeamRestore(agent, sessionId)
        try {
          const goal = this.goals.get(agent)
          if (goal && rec.goalId !== undefined && goal.id === rec.goalId && goal.phase === 'active') {
            await this.goals.pause(agent, { id: goal.id, revision: goal.revision })
          }
        } catch (error) {
          this.logger.warn?.(`[continuous-mode] could not pause the managed goal: ${errorText(error)}`)
        }
      }
    }
    return this.status(sessionId)
  }

  async handleHttp(request, response) {
    try {
      const url = new URL(request.url ?? '/', 'http://dsh.internal')
      const path = url.pathname
      if (path === `${API_PREFIX}/status`) {
        if (request.method !== 'GET') {
          response.setHeader?.('allow', 'GET')
          throw new HttpError(405, 'method not allowed')
        }
        const sessionId = validateSessionId(url.searchParams.get('sessionId'))
        writeJson(response, 200, { ok: true, state: await this.status(sessionId) })
        return
      }
      if (path === `${API_PREFIX}/toggle` || path === `${API_PREFIX}/fast-mode`) {
        if (request.method !== 'POST') {
          response.setHeader?.('allow', 'POST')
          throw new HttpError(405, 'method not allowed')
        }
        const fast = path === `${API_PREFIX}/fast-mode`
        if (request.headers?.['x-continuous-mode'] !== (fast ? 'fast-mode' : 'toggle')) {
          throw new HttpError(403, 'missing same-origin request header')
        }
        const body = await readJsonBody(request)
        const sessionId = validateSessionId(body.sessionId)
        if (typeof body.enabled !== 'boolean') throw new HttpError(400, 'enabled must be a boolean')
        const state = fast ? await this.setFastMode(sessionId, body.enabled) : await this.setEnabled(sessionId, body.enabled)
        writeJson(response, 200, { ok: true, state })
        return
      }
      if (path === `${API_PREFIX}/control`) {
        if (request.method !== 'POST') {
          response.setHeader?.('allow', 'POST')
          throw new HttpError(405, 'method not allowed')
        }
        if (request.headers?.['x-continuous-mode'] !== 'control') {
          throw new HttpError(403, 'missing same-origin request header')
        }
        const body = await readJsonBody(request)
        const sessionId = validateSessionId(body.sessionId)
        if (typeof body.action !== 'string' || !['pause', 'resume', 'reconcile', 'stop'].includes(body.action)) {
          throw new HttpError(400, 'action must be pause, resume, reconcile, or stop')
        }
        const state = await this.control(sessionId, body.action)
        writeJson(response, 200, { ok: true, state })
        return
      }
      throw new HttpError(404, 'not found')
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500
      if (!(error instanceof HttpError)) {
        this.logger.warn?.(`[continuous-mode] HTTP request failed: ${errorText(error)}`)
      }
      writeJson(response, status, { ok: false, error: error instanceof HttpError ? error.message : 'internal error' })
    }
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    ownershipRegistry.delete(this)
    for (const sessionId of [...this.reviewRuns.keys()]) this.cancelReview(sessionId)
    for (const timer of this.retryTimers.values()) clearTimeout(timer)
    this.retryTimers.clear()
    for (const off of this.offFns.splice(0)) {
      try {
        if (typeof off === 'function') off()
        else off?.dispose?.()
      } catch (error) {
        this.logger.warn?.(`[continuous-mode] listener cleanup failed: ${errorText(error)}`)
      }
    }
    try {
      this.unregisterPrompt?.()
    } catch (error) {
      this.logger.warn?.(`[continuous-mode] prompt cleanup failed: ${errorText(error)}`)
    }
    try {
      this.unregisterTool?.()
    } catch (error) {
      this.logger.warn?.(`[continuous-mode] tool cleanup failed: ${errorText(error)}`)
    }
    this.unregisterPrompt = undefined
    this.unregisterTool = undefined
  }
}

const activeServices = new WeakMap()

function readAutoEnable(config) {
  const value = config?.autoEnable
  if (typeof value?.get === 'function') return value.get() === true
  return value === true
}

/**
 * 在开放菜单和新会话入口前恢复状态，避免首次请求使用未加载的偏好。
 * @param ctx 插件上下文。
 * @param config 部署配置。
 * @returns 状态读取和监听器注册完成后结算。
 */
export async function apply(ctx, config: ContinuousModeConfig = {}) {
  const previous = activeServices.get(ctx)
  if (previous) {
    try {
      previous.dispose()
    } catch {}
  }
  const service = new ContinuousModeService(ctx, {
    autoEnable: () => readAutoEnable(config),
    maxIterations: config?.maxIterations,
    maxWallMinutes: config?.maxWallMinutes,
    maxTotalRounds: config?.maxTotalRounds,
    maxReviewFailures: config?.maxReviewFailures,
    reviewTimeoutMinutes: config?.reviewTimeoutMinutes,
  })
  activeServices.set(ctx, service)
  ctx.effect(() => {
    service.start()
    return () => {
      if (activeServices.get(ctx) === service) {
        service.dispose()
        activeServices.delete(ctx)
      }
    }
  })
  await service.ready
  // 只有桌面与 Web 的普通空白会话使用模型菜单偏好。无界面任务继续按自己的会话记录运行。
  ctx.inject(['webServer'], (webCtx) => {
    for (const agent of service.agents.roots()) service.trackBlank(agent)
    webCtx.on('agent/session-start', ({ agent }) => service.trackBlank(agent))
    webCtx.on('agent/inbox/claimed', payload => { service.claimModes(payload) })
    webCtx.on('agent/pre-step', async ({ agent }, next) => {
      const pending = service.startingModes.get(agent)
      if (pending) await pending
      return next()
    })
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'prefix',
      path: API_PREFIX,
      handler: (request, response) => service.handleHttp(request, response),
    }), 'continuous-mode: model menu')
  })
}
