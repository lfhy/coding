/**
 * Durable session skill catalog and model-facing `skill` loader tool.
 *
 * @module coding-tool-skill
 */

import { createHash } from 'node:crypto'
import { readFile, readdir, realpath, stat } from 'node:fs/promises'
import { join, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from 'coding-fs'
import z from '@deepseek-ai/schemastery'
import type { Agent, PreStepDecision } from 'coding-agent'
import { defineTool, type ToolDefinition } from 'coding-tools'
import { createUserMessage } from 'coding-llm'
import type { UserMessage } from 'coding-session'
import {
  escapeText,
  isModelInvocable,
  isSkillName,
  isUserInvocable,
  renderSkillContent,
  type SkillInvocationSource,
  type SkillSummary,
} from 'coding-skill'

/**
 * `skill_read` 接受的最大文件字节数：内置技能的资源是示例与参考，超过这个尺寸说明读错了目标。
 */
const SKILL_READ_MAX_BYTES = 256 * 1024

/** 资源根下一个文件的内容与字节数。 */
interface BundledFile {
  readonly content: string
  readonly bytes: number
}

/**
 * 校验技能资源的相对路径：拒绝绝对路径、盘符、`.`／`..` 段与空段。
 * @param path - 模型给出的路径。
 * @returns 归一化后的相对路径；不安全时 undefined。
 */
function skillResourcePath(path: string): string | undefined {
  const normalized = path.trim().replace(/\\/gu, '/').replace(/^\.\//u, '')
  if (normalized === '' || normalized.startsWith('/') || /^[A-Za-z]:/u.test(normalized)) return undefined
  const segments = normalized.split('/')
  if (segments.some(segment => segment === '' || segment === '.' || segment === '..')) return undefined
  return segments.join('/')
}

/**
 * 收尾：限制尺寸并把二进制拒掉，让模型看到的是可读文本而不是乱码。
 * @param content - 读出的内容。
 * @param size - 已知字节数；缺省按 UTF-8 长度计算。
 * @returns 内容与字节数。
 */
function bundledFile(content: string, size?: number): BundledFile {
  const bytes = size ?? Buffer.byteLength(content, 'utf8')
  if (bytes > SKILL_READ_MAX_BYTES) {
    throw new Error(`file is ${bytes} bytes; skill_read reads at most ${SKILL_READ_MAX_BYTES} bytes`)
  }
  if (content.includes('\u0000')) throw new Error('skill_read returns text files only; this file looks binary')
  return { content, bytes }
}

/**
 * 读 `directory` 型资源：直接用真实路径，并确认没有顺着符号链接跑出资源根。
 * @param base - 资源根目录。
 * @param relative - 资源根下的相对路径。
 * @returns 文件内容。
 */
async function readBundledFile(base: string, relative: string): Promise<BundledFile> {
  const root = await realpath(base).catch(() => undefined)
  if (root === undefined) throw new Error(`skill resource directory is unavailable: ${base}`)
  const target = await realpath(join(root, relative))
  if (target !== root && !target.startsWith(`${root}${sep}`)) {
    throw new Error(`path escapes the skill resource directory: ${relative}`)
  }
  const info = await stat(target)
  if (info.isDirectory()) {
    const entries = await readdir(target).catch(() => [] as string[])
    throw new Error(`"${relative}" is a directory; files: ${entries.slice(0, 20).join(', ')}`)
  }
  if (!info.isFile()) throw new Error(`"${relative}" is not a regular file`)
  if (info.size > SKILL_READ_MAX_BYTES) {
    throw new Error(`file is ${info.size} bytes; skill_read reads at most ${SKILL_READ_MAX_BYTES} bytes`)
  }
  return bundledFile(await readFile(target, 'utf8'), info.size)
}

/**
 * 读 `alias` 型资源：把虚拟前缀交给宿主文件系统服务解析，内置技能都走这条路。
 * @param ctx - 宿主上下文，需带 `fs` 服务。
 * @param base - 注册过的虚拟前缀。
 * @param relative - 前缀下的相对路径。
 * @param signal - 取消信号。
 * @returns 文件内容。
 */
async function readAliasedFile(
  ctx: Context,
  base: string,
  relative: string,
  signal: AbortSignal | undefined,
): Promise<BundledFile> {
  const fs = ctx.get('fs')
  if (fs === undefined) throw new Error('this Host has no filesystem service, so bundled skill files cannot be read')
  const target = await fs.resolve(`${base.replace(/\/+$/u, '')}/${relative}`, signal === undefined ? {} : { signal })
  const info = await fs.stat(target, signal)
  if (info === undefined) throw new Error(`not found: ${relative}`)
  if (info.type === 'directory') {
    const entries = await fs.listDir(target, signal)
    throw new Error(`"${relative}" is a directory; files: ${entries.slice(0, 20).map(entry => entry.name).join(', ')}`)
  }
  return bundledFile(await fs.readText(target, signal), info.size)
}

export const name = 'tool-skill'
export const inject = ['agents', 'tools', 'skills', 'systemPrompt']

const DEFAULT_CATALOG_DESCRIPTION_MAX_LENGTH = 500
const catalogToolDefinitions = new WeakSet<ToolDefinition>()

/** 只补充与本技能相关的可见名称。正文保持原样，详细参数由 tool_search 返回。 */
function searchGuide(ctx: Context, agent: Agent | undefined, content: string) {
  const groups = ctx.tools.searchGroups(agent)
  if (!groups.size) return []
  // 只匹配完整标识符及组前缀，避免别的工具名中间的同名单词误选整组。
  const mentions = new Set(content.match(/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*/gu))
  const exact: string[] = []
  const others: string[] = []
  for (const [group, tools] of groups) {
    const related = mentions.has(group) || mentions.has(`${group}_`) || mentions.has(`${group}__`)
    for (const name of tools) {
      if (mentions.has(name)) exact.push(name)
      else if (related) others.push(name)
    }
  }
  if (!exact.length && !others.length) return []
  const names = [...exact.sort(), ...others.sort()]
  const sample = names.slice(0, 12).map(escapeText).join(', ')
  const route = ctx.tools.get('run_code', agent)
    ? 'Call them in run_code with await tools[name](args).'
    : 'Use tool_call with the exact name and an arguments object.'
  const text = `<system-reminder>Available on demand: ${sample}${names.length > 12 ? ', …' : ''}. Use tool_search for parameters and other matches. ${route}</system-reminder>`
  return [{ type: 'text' as const, text }]
}

/**
 * Durable provider and item records for one published session skill catalog. The catalog is a
 * `catalog`-form context, so it records the entries it published beside the
 * model-facing prose: a consumer presenting the list must not re-parse the
 * `<available_skills>` block, whose framing exists for the model.
 */
export interface SkillCatalogSource {
  readonly kind: 'skill-catalog'
  readonly form: 'catalog'
  /** Marks a replacement catalog rather than this session's first publication. */
  readonly update?: true
  /** Exactly the entries this message published, in catalog order. */
  readonly entries: readonly { readonly name: string; readonly description: string }[]
}

/**
 * 每轮第一步发出的技能匹配提醒。`candidates` 与渲染的列表一一对应，
 * 因此消费方不必重新解析提醒正文就能知道这一轮建议过哪些技能。
 */
export interface SkillTurnReminderSource {
  readonly kind: 'skill-reminder'
  readonly form: 'turn-reminder'
  /** 本轮按用户输入匹配到的候选技能，可能为空。 */
  readonly candidates: readonly { readonly name: string; readonly description: string }[]
}

declare module 'coding-llm' {
  interface MessageSourceMap {
    'skill-catalog': SkillCatalogSource
    'skill-reminder': SkillTurnReminderSource
  }
}

/** Durable entry list mirroring the rendered catalog lines, for non-model consumers. */
function catalogSourceEntries(
  skills: SkillSummary[],
  descriptionMaxLength: number,
): SkillCatalogSource['entries'] {
  return skills.map(skill => ({
    name: skill.name,
    description: catalogDescription(skill.description, descriptionMaxLength),
  }))
}

/** Model-facing skill catalog configuration. */
export interface Config {
  /** Maximum normalized description length rendered in the session catalog; minimum 3. */
  catalogDescriptionMaxLength?: number
  /**
   * 每轮第一步是否补一条技能匹配提醒。目录本身是持久背景，弱模型经常直接跳过；
   * 打开后在用户发出这一轮内容的第一步骤再点名一次候选技能。默认关闭，按模式装配打开。
   */
  turnReminder?: boolean
}

/** Validate and default the model-facing skill catalog configuration. */
export const Config: z<Config> = z.object({
  catalogDescriptionMaxLength: z.number().default(DEFAULT_CATALOG_DESCRIPTION_MAX_LENGTH),
  turnReminder: z.boolean().default(false),
})

/**
 * Register the model-facing skill loader and its visibility-matched
 * durable session catalog. The catalog is emitted only when the calling agent
 * resolves this plugin's exact tool registration; a restriction or scoped
 * same-name shadow therefore removes both the schema and its call guidance.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const catalogDescriptionMaxLength = config.catalogDescriptionMaxLength ?? DEFAULT_CATALOG_DESCRIPTION_MAX_LENGTH
  assertPositiveInteger('catalogDescriptionMaxLength', catalogDescriptionMaxLength, 3)
  const turnReminder = config.turnReminder ?? false

  // 目录本身是持久 user-role 消息，模型会把它当背景；路由规则因此还需要一段系统提示词指引，
  // 它承担「先在目录里找，再动手」的时机，目录与工具 schema 只声明各自范围内的规则。
  ctx.systemPrompt.section({
    name: 'tool:skill',
    order: 108,
    text: 'Check the session skill catalog before acting, and load any skill that plausibly covers the task with the `skill` tool before your first action; follow the loaded instructions rather than the catalog summaries. Read files bundled with a skill (examples, references, assets) with the `skill_read` tool and a path relative to that skill, not with shell commands or absolute paths.',
  })

  const skillTool = defineTool({
    name: 'skill',
    description: 'Load the full instructions for an available skill. Call this with the exact skill name from the session skill catalog before acting on a task that names or clearly matches that skill.',
    parameters: {
      name: { type: 'string', required: true, description: 'The exact skill name from the available skills list.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string', required: true },
          provider: { type: 'string', required: true },
          resourceBase: {
            oneOf: [
              {
                type: 'object',
                additionalProperties: false,
                properties: {
                  kind: { type: 'string', required: true, const: 'directory' },
                  path: { type: 'string', required: true },
                },
              },
              {
                type: 'object',
                additionalProperties: false,
                properties: {
                  kind: { type: 'string', required: true, const: 'url' },
                  url: { type: 'string', required: true },
                },
              },
              {
                type: 'object',
                additionalProperties: false,
                properties: {
                  kind: { type: 'string', required: true, const: 'alias' },
                  path: { type: 'string', required: true },
                },
              },
              {
                type: 'object',
                additionalProperties: false,
                properties: {
                  kind: { type: 'string', required: true, const: 'opaque' },
                  description: { type: 'string', required: true },
                },
              },
            ],
          },
          content: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderSkillContent(value) }],
    },
    async execute(args, exec) {
      if (!isSkillName(args.name)) {
        throw new Error(`invalid skill name "${args.name}"`)
      }
      // The agent is its own scope key, so the lookup resolves the layered
      // registry exactly as this agent's composition sees it.
      const lookup = { cwd: exec.agent?.session.header.cwd, signal: exec.signal, scope: exec.agent }
      const summary = (await ctx.skills.list(lookup)).find(skill => skill.name === args.name)
      if (!summary) {
        throw new Error(`skill "${args.name}" is unknown or no longer available`)
      }
      if (!isModelInvocable(summary)) {
        throw new Error(`skill "${args.name}" is not available for model invocation`)
      }
      const skill = await ctx.skills.get(args.name, lookup)
      if (!skill) {
        throw new Error(`skill "${args.name}" is unknown or no longer available`)
      }
      if (!isModelInvocable(skill)) {
        throw new Error(`skill "${args.name}" is not available for model invocation`)
      }
      // Code Mode 只把规范值交给程序，额外提示随外层调用落盘，避免程序只返回正文时丢失入口。
      if (exec.parent !== undefined) {
        const guide = searchGuide(ctx, exec.agent, skill.content)
        if (guide.length) exec.deferContext(createUserMessage({
          content: guide, source: { kind: 'plugin', plugin: 'coding-tool-skill' },
        }))
      }
      return {
        name: skill.name,
        provider: skill.provider,
        ...skill.resourceBase !== undefined ? {
          resourceBase: { ...skill.resourceBase },
        } : {},
        content: skill.content,
      }
    },
    finalizeContent(exec, result) {
      if (result.isError || exec.parent !== undefined) return
      const [body] = result.content
      if (body?.type !== 'text' || !body.text.startsWith('<skill_content ')) return
      const guide = searchGuide(ctx, exec.agent, body.text)
      return guide.length ? [...result.content, ...guide] : undefined
    },
    presentCall(args) {
      return { card: 'generic', title: `Load skill ${args.name}`, kind: 'read', rawInput: args.name }
    },
  })
  ctx.tools.register(skillTool)
  catalogToolDefinitions.add(skillTool)

  const skillReadTool = defineTool({
    name: 'skill_read',
    description: 'Read a file bundled with a skill (examples, references, recipes, assets). The path is relative to that skill\'s resource root, for example "examples/index.md". Use this instead of file-system or shell tools when reading bundled skill files.',
    parameters: {
      name: { type: 'string', required: true, description: 'The exact skill name from the available skills list.' },
      path: { type: 'string', required: true, description: 'File path relative to the skill resource root, e.g. "examples/index.md".' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string', required: true },
          path: { type: 'string', required: true },
          bytes: { type: 'number', required: true },
          content: { type: 'string', required: true },
        },
      },
      render: (_args: unknown, value: { content: string }) => [{ type: 'text' as const, text: value.content }],
    },
    async execute(args, exec) {
      const lookup = { cwd: exec.agent?.session.header.cwd, signal: exec.signal, scope: exec.agent }
      const skill = await ctx.skills.get(args.name, lookup)
      if (skill === undefined) throw new Error(`skill "${args.name}" is unknown or no longer available`)
      const relative = skillResourcePath(args.path)
      if (relative === undefined) {
        throw new Error(`path must be a relative path inside the skill resource directory, without "." or ".." segments: ${args.path}`)
      }
      if (skill.resourceBase === undefined) throw new Error(`skill "${args.name}" ships no files`)
      if (skill.resourceBase.kind === 'url') {
        throw new Error(`skill "${args.name}" keeps its files at ${skill.resourceBase.url}; read them over the network instead`)
      }
      if (skill.resourceBase.kind === 'opaque') {
        throw new Error(`skill "${args.name}" resources are managed by its provider: ${skill.resourceBase.description}`)
      }
      const read = skill.resourceBase.kind === 'directory'
        ? await readBundledFile(skill.resourceBase.path, relative)
        : await readAliasedFile(ctx, skill.resourceBase.path, relative, exec.signal)
      return { name: skill.name, path: relative, bytes: read.bytes, content: read.content }
    },
    presentCall(args) {
      return { card: 'generic', title: `Read skill file ${args.name}/${args.path}`, kind: 'read', rawInput: args.path }
    },
  })
  ctx.tools.register(skillReadTool)

  // 每轮第一步补一条技能匹配提醒。先注册＝最外层：它拿到内层监听器处理完的决策，
  // 因此提醒排在目录与 /name 正文之后，成为模型读到这一轮请求时的最后一段指引。
  // 只在用户真实发出内容的那一步触发一次，后续步骤与工具循环不重复。
  ctx.on('agent/pre-step', async (
    { agent, messages, step, signal },
    next,
  ): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject' || !turnReminder || step !== 1) return decision
    // 子代理拿到的任务提示由派发方写好，不需要每轮再劝它找技能。
    if (agent.session.header.origin === 'subagent') return decision
    // 已点名技能、或本步骤已发过提醒时不重复。
    if (invokedSkillNames(messages).length > 0) return decision
    if (decision.messages.some(message => message.source.kind === 'skill-reminder')) return decision
    const request = claimedRequestText(messages)
    if (request === '') return decision
    signal.throwIfAborted()
    // 只有本轮可见的正是本插件的 `skill` 工具时才提醒；受限或被同名遮蔽时不说话。
    if (ctx.tools.get(skillTool.name, agent) !== skillTool) return decision
    const snapshot = await ctx.skills.snapshot({ cwd: agent.session.header.cwd, signal, scope: agent })
    signal.throwIfAborted()
    if (!snapshot.complete) return decision
    const skills = snapshot.skills.filter(isModelInvocable)
    if (skills.length === 0) return decision
    return {
      kind: 'enter',
      messages: [...decision.messages, renderTurnReminder(request, rankReminderCandidates(skills, request), catalogDescriptionMaxLength)],
    }
  })

  // 用户消息中的 /name 手势独立于模型工具可见性；用户专用技能也经此入口加载。
  // 先向下游委托，目录等背景上下文排在已加载正文之前；同一步骤若有其他实例已注入同名正文，则沿用它。
  ctx.on('agent/pre-step', async (
    { agent, messages, signal },
    next,
  ): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject') return decision
    const names = invokedSkillNames(messages).filter(name => !decision.messages.some(message =>
      message.source.kind === 'skill-invocation' && message.source.name === name))
    if (names.length === 0) return decision
    signal.throwIfAborted()
    const lookup = { cwd: agent.session.header.cwd, signal, scope: agent }
    const injections: UserMessage[] = []
    for (const name of names) {
      const skill = await ctx.skills.get(name, lookup)
      signal.throwIfAborted()
      // 未知名称和禁止用户调用的技能保留为普通文本；按实际加载的定义裁决。
      if (skill === undefined || !isUserInvocable(skill)) continue
      const source: SkillInvocationSource = { kind: 'skill-invocation', name, form: 'instructions' }
      injections.push(createUserMessage({
        content: [{ type: 'text', text: renderSkillContent(skill) }, ...searchGuide(ctx, agent, skill.content)],
        source,
      }))
    }
    if (injections.length === 0) return decision
    return { kind: 'enter', messages: [...decision.messages, ...injections] }
  })

  // 在工具之后注册监听器，卸载时先撤销目录指引。精确工具身份可排除普通同名遮蔽；
  // 同类插件的其他实例则由当前可见实例处理，避免外层监听器删除其目录。
  ctx.on('agent/pre-step', async (
    { agent, messages, step, signal },
    next,
  ): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject') return decision
    signal.throwIfAborted()
    // 重试副本只替换之前的用户消息。即使原目录刚被压缩，也不要把重试当成新一轮提问。
    const fresh = messages.some(isNewUserInput)
    if (!fresh && messages.some(({ source }) => source.kind === 'user' && 'retry' in source)) return decision
    const visibleTool = ctx.tools.get(skillTool.name, agent)
    // 其他预设的同类工具负责自己的目录；普通遮蔽项或隐藏仍要停用旧目录。
    if (visibleTool !== skillTool && visibleTool !== undefined && catalogToolDefinitions.has(visibleTool)) {
      return decision
    }
    const toolVisible = visibleTool === skillTool
    const snapshot = toolVisible
      ? await ctx.skills.snapshot({ cwd: agent.session.header.cwd, signal, scope: agent })
      : { skills: [], complete: true }
    signal.throwIfAborted()
    if (!snapshot.complete) return decision
    const skills = snapshot.skills.filter(isModelInvocable)
    const entries = catalogSourceEntries(skills, catalogDescriptionMaxLength)
    const digest = digestCatalogEntries(entries)
    const history = catalogHistory(agent)
    const existing = catalogMessage(decision.messages)

    // 轮次首步（`step === 1`）由真人开启时重发一次完整目录：目录是持久用户角色消息，
    // 长对话里模型会把它当背景跳过。中途插话（steering）与工具循环都落在同轮的后续步骤，
    // 不重发；子代理的任务提示由派发方写好，也不按轮次刷新。
    const userSpoke = step === 1 && agent.session.header.origin !== 'subagent' && fresh
    // 空目录没有可加载的技能，只在新变空时发一次失效指引，不按轮次重复刷屏。
    const refreshTurn = userSpoke && entries.length > 0
    if (!refreshTurn && history.visibleDigest === digest) {
      return existing === undefined
        ? decision
        : { kind: 'enter', messages: decision.messages.filter(message => message.id !== existing.message.id) }
    }
    if (existing !== undefined && digestCatalogEntries(existing.entries) === digest) return decision
    if (!history.published && entries.length === 0) {
      return existing === undefined
        ? decision
        : { kind: 'enter', messages: decision.messages.filter(message => message.id !== existing.message.id) }
    }
    // 只有空目录使用替换模板（明确停用旧名）；完整目录在首次发布、压缩后重建与逐轮重发时都读作当前清单。
    const catalog = entries.length > 0 && (history.visibleDigest === undefined || history.visibleDigest === digest)
      ? renderCatalogMessage(entries)
      : renderCatalogUpdate(entries)
    return {
      kind: 'enter',
      messages: existing === undefined
        ? [...decision.messages, catalog]
        : decision.messages.map(message => message.id === existing.message.id ? catalog : message),
    }
  })
}

function renderCatalogMessage(entries: SkillCatalogSource['entries']): UserMessage {
  return createUserMessage({
    content: [{
      type: 'text',
      text: [
        '<system-reminder>',
        'A skill is a reusable set of task-specific instructions. The following skills are available in this session:',
        '',
        '<available_skills>',
        ...renderCatalogEntries(entries),
        '</available_skills>',
        '',
        "If the user names a skill, or a skill plausibly covers the task, call the `skill` tool with the exact skill name before taking task actions. Load all applicable skills, then follow their full instructions. This catalog contains summaries only; do not infer or follow a skill's instructions until it has been loaded.",
        'A user may also invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool again for that skill.',
        '</system-reminder>',
      ].join('\n'),
    }],
    source: {
      kind: 'skill-catalog',
      form: 'catalog',
      entries,
    },
  })
}

function renderCatalogUpdate(entries: SkillCatalogSource['entries']): UserMessage {
  const availability = entries.length === 0
    ? [
      'No skills are currently available through the `skill` tool. Do not use names from earlier skill catalogs.',
      'A user may still invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool for it.',
    ]
    : [
      'Use only names in this replacement catalog. If the user names a listed skill, or a listed skill plausibly covers the task, call the `skill` tool with the exact name before acting.',
      'A user may also invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool again for that skill.',
    ]
  return createUserMessage({
    content: [{
      type: 'text',
      text: [
        '<system-reminder>',
        'The available skill catalog changed. This complete catalog replaces every earlier available-skills list in this session:',
        '',
        '<available_skills>',
        ...renderCatalogEntries(entries),
        '</available_skills>',
        '',
        ...availability,
        '</system-reminder>',
      ].join('\n'),
    }],
    source: {
      kind: 'skill-catalog',
      form: 'catalog',
      update: true,
      entries,
    },
  })
}

/**
 * Model-facing catalog lines, projected from the same entries the source records.
 * The pseudo-XML escaping belongs to this frame, not to the published fact, so it
 * is applied here and never stored. Names are `isSkillName`-validated and carry
 * no escapable character.
 */
function renderCatalogEntries(entries: SkillCatalogSource['entries']): string[] {
  return entries.map(entry => `- \`${entry.name}\`: ${escapeText(entry.description)}`)
}

/** 提醒里最多点名的候选技能数：再多就成了第二份目录。 */
const REMINDER_CANDIDATE_LIMIT = 4
/** 提醒只引用一小段用户原文：模型需要认出这是哪一句请求，不需要读第二遍全文。 */
const REMINDER_EXCERPT_LIMIT = 160
/** 常见英文虚词与泛动词：几乎命中每个技能，不参与打分。 */
const REMINDER_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'you', 'are', 'can', 'this', 'that', 'please', 'use', 'using',
  'from', 'have', 'will', 'not', 'but', 'all', 'any', 'how', 'why', 'what', 'when', 'make',
  'sure', 'test', 'tests', 'code', 'file', 'files', 'add', 'fix', 'run', 'new', 'get', 'set',
])

/** 重试沿用原请求已经加载的技能，只有同批中的新输入能触发匹配和显式调用。 */
function isNewUserInput({ source }: UserMessage): boolean {
  return source.kind === 'user' && !('retry' in source)
}

/**
 * 只用本轮第一步直接由用户发出的正文匹配技能。
 * @param messages - 本步骤认领的用户消息。
 * @returns 拼接后的用户原文；没有真实用户输入时为空串。
 */
function claimedRequestText(messages: readonly UserMessage[]): string {
  const blocks: string[] = []
  for (const message of messages) {
    if (!isNewUserInput(message)) continue
    for (const block of message.content) {
      if (block.type === 'text' && block.text.trim() !== '') blocks.push(block.text)
    }
  }
  return blocks.join('\n').trim()
}

/**
 * 匹配用的词元：英文按单词（去掉虚词），中文按二元组，避免单字过宽。
 * @param text - 用户原文。
 * @returns 去重后的词元。
 */
function reminderTokens(text: string): string[] {
  const tokens = new Set<string>()
  for (const match of text.toLowerCase().matchAll(/[a-z0-9][a-z0-9+#.-]{2,}/gu)) {
    if (!REMINDER_STOPWORDS.has(match[0])) tokens.add(match[0])
  }
  for (const run of text.match(/[\u4e00-\u9fff]+/gu) ?? []) {
    if (run.length === 1) {
      tokens.add(run)
      continue
    }
    for (let index = 0; index + 1 < run.length; index += 1) tokens.add(run.slice(index, index + 2))
  }
  return [...tokens]
}

/**
 * 一个技能与请求的词元重合度。名称按连字符拆开参与匹配，`whenToUse` 与描述同等权重。
 * @param tokens - 请求词元。
 * @param skill - 候选技能摘要。
 * @returns 命中的不同词元数量。
 */
function skillMatchScore(tokens: readonly string[], skill: SkillSummary): number {
  const haystack = [skill.name.replaceAll('-', ' '), skill.name, skill.description, skill.whenToUse ?? '']
    .join(' ')
    .toLowerCase()
  let score = 0
  for (const token of tokens) if (haystack.includes(token)) score += 1
  return score
}

/**
 * 按重合度排序候选技能，同分保持目录顺序。
 * @param skills - 当前可见且可模型调用的技能。
 * @param request - 用户原文。
 * @returns 至多 {@link REMINDER_CANDIDATE_LIMIT} 个候选；没有命中时为空。
 */
function rankReminderCandidates(skills: readonly SkillSummary[], request: string): SkillSummary[] {
  const tokens = reminderTokens(request)
  if (tokens.length === 0) return []
  return skills
    .map(skill => ({ skill, score: skillMatchScore(tokens, skill) }))
    .filter(entry => entry.score > 0)
    .sort((left, right) => right.score - left.score)
    .slice(0, REMINDER_CANDIDATE_LIMIT)
    .map(entry => entry.skill)
}

/**
 * 提醒里引用请求时的折叠与截断。
 * @param request - 用户原文。
 * @returns 单行摘录。
 */
function requestExcerpt(request: string): string {
  const normalized = request.replaceAll(/\s+/gu, ' ').trim()
  return normalized.length <= REMINDER_EXCERPT_LIMIT
    ? normalized
    : `${normalized.slice(0, REMINDER_EXCERPT_LIMIT - 3)}...`
}

/**
 * 每轮第一步的技能匹配提醒。没有命中候选时仍然提醒查目录，只是不点名具体技能，
 * 因此弱模型拿到的是一句可执行的指令，而不是一份可以忽略的背景列表。
 * @param request - 本轮用户原文。
 * @param candidates - 匹配到的候选技能。
 * @param descriptionMaxLength - 候选描述的截断长度。
 * @returns 持久 user 角色消息。
 */
function renderTurnReminder(
  request: string,
  candidates: readonly SkillSummary[],
  descriptionMaxLength: number,
): UserMessage {
  const lines = [
    '<system-reminder>',
    'A new request arrived in this turn. Before your first action on it, match it against the session skill catalog: if a skill plausibly covers what was just asked, call the `skill` tool with its exact name and follow the loaded instructions instead of improvising from the catalog summary.',
    `Request: "${escapeText(requestExcerpt(request))}"`,
  ]
  if (candidates.length === 0) {
    lines.push('No catalog entry matched this request by keyword. Skim the catalog once, then continue without loading a skill if nothing applies.')
  } else {
    lines.push('Possibly relevant skills for this request:')
    for (const skill of candidates) {
      lines.push(`- \`${skill.name}\`: ${escapeText(catalogDescription(skill.description, descriptionMaxLength))}`)
    }
    lines.push('Load the ones that apply before acting. If none apply, continue without loading a skill.')
  }
  lines.push('</system-reminder>')
  return createUserMessage({
    content: [{ type: 'text', text: lines.join('\n') }],
    source: {
      kind: 'skill-reminder',
      form: 'turn-reminder',
      candidates: candidates.map(skill => ({
        name: skill.name,
        description: catalogDescription(skill.description, descriptionMaxLength),
      })),
    },
  })
}

/**
 * Catalog identity over the durable entry list rather than the rendered prose.
 * The entries are what changes; the surrounding `<system-reminder>` framing is
 * written for the model and must not decide whether a republish is needed.
 */
function digestCatalogEntries(entries: SkillCatalogSource['entries']): string {
  // JSON per entry rather than a separator character: every separator is itself
  // a legal description character, so only quoting makes the boundary exact.
  const canonical = entries.map(entry => JSON.stringify([entry.name, entry.description])).join('\n')
  return createHash('sha256')
    .update(canonical)
    .digest('hex')
}

/**
 * Entries of one durable catalog message, or undefined when the record is not a
 * usable catalog.
 *
 * `agent.session.events` may be a resumed, forked, or externally written seed,
 * and seed validation only guarantees a source object with a non-empty `kind`;
 * no per-kind field is checked there. An unreadable record is therefore treated
 * as "not this plugin's catalog" — the posture the replaced content digest had —
 * rather than throwing inside the step listener, which would fail every
 * subsequent turn of that session.
 */
function readCatalogEntries(source: unknown): SkillCatalogSource['entries'] | undefined {
  const entries = (source as { entries?: unknown }).entries
  if (!Array.isArray(entries)) return undefined
  const readable: { name: string; description: string }[] = []
  for (const entry of entries as readonly unknown[]) {
    if (typeof entry !== 'object' || entry === null) return undefined
    const { name, description } = entry as { name?: unknown; description?: unknown }
    if (typeof name !== 'string' || name === '' || typeof description !== 'string') return undefined
    readable.push({ name, description })
  }
  return readable
}

function catalogHistory(agent: Agent): { visibleDigest?: string; published: boolean } {
  const visible = new Set(agent.session.surface.nodes)
  const events = agent.session.events
  let published = false
  for (let index = events.length - 1; index >= 0; index -= 1) {
    // The loop bounds prove the read-only event view contains this index.
    // oxlint-disable-next-line typescript/no-non-null-assertion
    const event = events[index]!
    if (event.type !== 'user/message' || event.data.source.kind !== 'skill-catalog') continue
    const entries = readCatalogEntries(event.data.source)
    if (entries === undefined) continue
    const digest = digestCatalogEntries(entries)
    published = true
    if (visible.has(event.seq)) return { visibleDigest: digest, published }
  }
  return { published }
}

function catalogMessage(
  messages: readonly UserMessage[],
): { message: UserMessage; entries: SkillCatalogSource['entries'] } | undefined {
  for (const message of messages) {
    if (message.source.kind !== 'skill-catalog') continue
    const entries = readCatalogEntries(message.source)
    if (entries !== undefined) return { message, entries }
  }
  return undefined
}

/** Normalized, length-bounded description exactly as the catalog publishes it (unescaped). */
function catalogDescription(value: string, maxLength: number): string {
  const normalized = value.replaceAll(/\s+/g, ' ').trim()
  return normalized.length <= maxLength ? normalized : `${normalized.slice(0, maxLength - 3)}...`
}

function assertPositiveInteger(name: string, value: number, minimum = 1): void {
  if (!Number.isInteger(value) || value < minimum) {
    throw new Error(`tool-skill: ${name} must be an integer greater than or equal to ${minimum}`)
  }
}

/**
 * A whitespace-bounded `/name` token (the public skill-name grammar) anywhere
 * in the text — the same word-boundary shape the transcript chip decoration
 * uses, so a gesture reads as one wherever it sits in the sentence. A second
 * `/` or any non-boundary character breaks the match, which keeps file paths
 * (`/usr/bin`) and fractions (`5/8`) out.
 */
const SKILL_GESTURE = /(^|\s)\/([a-z0-9]+(?:-[a-z0-9]+)*)(?=\s|$)/g

/**
 * 从用户新提交的文本中提取 `/name`，按首次出现的顺序去重。
 * @param messages - 本步骤认领的消息。
 * @returns 尚未向注册表校验的候选技能名。
 */
function invokedSkillNames(messages: readonly UserMessage[]): string[] {
  const names: string[] = []
  for (const message of messages) {
    if (!isNewUserInput(message)) continue
    for (const block of message.content) {
      if (block.type !== 'text') continue
      for (const match of block.text.matchAll(SKILL_GESTURE)) {
        const name = match[2]
        if (name !== undefined && !names.includes(name)) names.push(name)
      }
    }
  }
  return names
}
