/**
 * 跨会话协调的模型工具：列出会话、分页读取某一个会话的对话、把消息投递到另一个会话。
 *
 * 三个工具都走宿主自己的 `ctx.apiProxy`：列表读的是客户端侧栏同一份行数据，
 * 详情读的是同一个分页历史入口，投递走的是普通提示词路径——因此冷会话会按它
 * 记录的 Agent 预设恢复，被投递的消息带 `session-relay` 来源，每个客户端都按
 * “来自另一个会话的消息”呈现。
 * @module coding-tool-session-control
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { RpcId } from 'coding-host-apiproxy'
import type { ApiProxy, SessionSummary } from 'coding-host-apiproxy'
import type { SessionEvent } from 'coding-session'
import { defineTool } from 'coding-tools'
import type {} from 'coding-host-apiproxy'
import type {} from 'coding-workspace'

/** Loader 诊断用的插件名。 */
export const name = 'tool-session-control'

/** 工具执行需要的服务：只有注册表是硬依赖；网关是可选能力，缺失时给出明确诊断。 */
export const inject = ['tools']

/** 一条结果文本里允许的最长文本块。 */
const BLOCK_MAX_CHARS = 1_200

/** 一次详情读取允许返回的最大事件数。 */
const DETAIL_EVENTS_MAX = 200

/** 一次列表调用允许返回的最大会话数。 */
const LIST_MAX = 50

/** 部署可调的列表与详情上限。 */
export interface Config {
  /** 未显式请求时的会话条数上限，默认 20，硬上限 50。 */
  maxListedSessions?: number
  /** 未显式请求时的详情事件条数，默认 40，硬上限 200。 */
  maxDetailEvents?: number
}

/** Loader 与生成配置文档用的 schema。 */
export const Config: z<Config> = z.object({
  maxListedSessions: z.number().step(1).min(1).max(LIST_MAX).default(20),
  maxDetailEvents: z.number().step(1).min(1).max(DETAIL_EVENTS_MAX).default(40),
})

interface ResolvedConfig {
  readonly maxListedSessions: number
  readonly maxDetailEvents: number
}

function resolveConfig(config: Config): ResolvedConfig {
  return {
    maxListedSessions: Math.min(config.maxListedSessions ?? 20, LIST_MAX),
    maxDetailEvents: Math.min(config.maxDetailEvents ?? 40, DETAIL_EVENTS_MAX),
  }
}

/** 每次调用铸一个新的请求身份；同进程内单调递增，便于日志对照。 */
let rpcSequence = 0
function nextRpcId(): RpcId {
  rpcSequence += 1
  return RpcId(`tool-session-control:${String(process.pid)}:${String(Date.now())}:${String(rpcSequence)}`)
}

interface ListArgs {
  query?: string
  workspace?: string
  include_archived?: boolean
  limit?: number
}

interface DetailArgs {
  session_id: string
  before_seq?: number
  max_events?: number
}

interface SendArgs {
  session_id: string
  message: string
  mode?: string
}

/** 会话标题来自 `title` 投影；缺失时留空，不伪造标题。 */
function titleOf(item: SessionSummary): string | undefined {
  const values = item.projections?.values as Record<string, unknown> | undefined
  const title = values?.['title']
  return typeof title === 'string' && title.trim() !== '' ? title.trim() : undefined
}

/** 会话所属工作区的显示名：注册表里有记录就用它的标题，否则退回目录名。 */
function workspaceOf(path: string | undefined, names: ReadonlyMap<string, string>): string | undefined {
  if (path === undefined) return undefined
  const named = names.get(path)
  if (named !== undefined) return named
  const trimmed = path.replace(/\/+$/u, '')
  const base = trimmed.slice(trimmed.lastIndexOf('/') + 1)
  return base === '' ? path : base
}

function isoTime(time: number): string {
  return new Date(time).toISOString().replace('T', ' ').slice(0, 19)
}

/** 文本块压到 {@link BLOCK_MAX_CHARS}，其余用省略号表示被截断。 */
function clip(text: string): string {
  const collapsed = text.trim()
  return collapsed.length <= BLOCK_MAX_CHARS
    ? collapsed
    : `${collapsed.slice(0, BLOCK_MAX_CHARS)}…`
}

function textOf(content: readonly unknown[]): string {
  const texts: string[] = []
  for (const block of content) {
    const candidate = block as { type?: string; text?: unknown }
    if (candidate.type === 'text' && typeof candidate.text === 'string') texts.push(candidate.text)
  }
  return texts.join('\n')
}

/** 一条事件在历史里是否值得呈现给调用方：只挑对话内容与工具结果。 */
function renderEvent(event: SessionEvent): string | undefined {
  if (event.type === 'user/message') {
    const message = event.data as {
      content?: readonly unknown[]
      source?: { kind?: string; senderSessionId?: string }
    }
    const text = clip(textOf(message.content ?? []))
    if (text === '') return undefined
    const sender = message.source?.senderSessionId
    const who = message.source?.kind === 'user'
      ? 'human'
      : sender === undefined ? 'context' : `session ${sender}`
    return `[${String(event.seq)}] ${who}: ${text}`
  }
  if (event.type === 'assistant/message') {
    const message = event.data as { message?: { content?: readonly unknown[] } }
    const text = clip(textOf(message.message?.content ?? []))
    return text === '' ? undefined : `[${String(event.seq)}] assistant: ${text}`
  }
  if (event.type === 'tool/call') {
    const call = event.data as { name?: string; arguments?: unknown }
    const raw = typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments ?? {})
    return `[${String(event.seq)}] tool call ${call.name ?? 'unknown'}: ${clip(raw)}`
  }
  if (event.type === 'tool/result') {
    const result = event.data as {
      message?: { content?: readonly unknown[]; source?: { callId?: string } }
    }
    const text = clip(textOf(result.message?.content ?? []))
    return text === '' ? undefined : `[${String(event.seq)}] tool result: ${text}`
  }
  return undefined
}

/**
 * 注册跨会话协调工具。
 * @param ctx - 宿主上下文，必须已有 `tools` 与 `apiProxy`。
 * @param config - 部署上限；缺省值见 {@link Config}。
 */
export function apply(ctx: Context, config: Config = {}): void {
  const resolved = resolveConfig(config)

  /**
   * 读取宿主网关。预设可以被装进不带网关的最小组合（测试、纯 CLI），
   * 那种组合里这三个工具仍要注册，只在真正调用时报告能力缺失。
   */
  const gateway = (): ApiProxy => {
    const api = ctx.get('apiProxy')
    if (api === undefined) {
      throw new Error('cross-session coordination is unavailable: this deployment mounts no host gateway')
    }
    return api
  }

  /** 工作区标题表：宿主没挂工作区注册表时为空，路径仍会退回目录名。 */
  const workspaceNames = (): ReadonlyMap<string, string> => {
    const registry = ctx.get('workspaceRegistry')
    if (registry === undefined) return new Map()
    const names = new Map<string, string>()
    for (const workspace of registry.list()) names.set(workspace.path, workspace.title)
    return names
  }

  const archivedIds = (): ReadonlySet<string> => {
    const registry = ctx.get('workspaceRegistry')
    return new Set(registry === undefined ? [] : registry.archivedSessionIds.map(String))
  }

  ctx.tools.register(defineTool({
    name: 'coding_session_list',
    description:
      'List sessions in this Coding runtime, including sessions in other workspaces. Each row carries the '
      + 'session id to pass to coding_session_detail or coding_session_send, its title, its workspace, whether '
      + 'its agent is running, and when it last changed. Filter with `query` (title, workspace or path substring) '
      + 'and `workspace`. The calling session is marked so it is never mistaken for a coordination target.',
    parameters: {
      query: { type: 'string', description: 'Substring to match against session title, workspace name, or path.' },
      workspace: { type: 'string', description: 'Only sessions whose workspace name or path contains this text.' },
      include_archived: { type: 'boolean', description: 'Include archived sessions. Defaults to false.' },
      limit: { type: 'number', description: `Maximum rows to return (at most ${String(LIST_MAX)}).` },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    isConcurrencySafe: () => true,
    async execute(args: ListArgs, exec) {
      const limit = Math.min(Math.max(Math.trunc(args.limit ?? resolved.maxListedSessions), 1), LIST_MAX)
      const listed = await gateway().sessions.list({ rpcId: nextRpcId(), payload: {} })
      if (!listed.result.ok) throw new Error(`session list failed: ${listed.result.error.message}`)
      const query = args.query?.trim().toLocaleLowerCase()
      const workspaceFilter = args.workspace?.trim().toLocaleLowerCase()
      const names = workspaceNames()
      const archived = args.include_archived === true ? new Set<string>() : archivedIds()
      const self = exec.agent?.session.id
      const rows = listed.result.value.items
        .filter(item => item.origin !== 'subagent' && !item.blank)
        .filter(item => !archived.has(String(item.sessionId)))
        .map(item => ({
          item,
          title: titleOf(item),
          workspace: workspaceOf(item.cwd, names),
        }))
        .filter(row => workspaceFilter === undefined
          || (row.workspace ?? '').toLocaleLowerCase().includes(workspaceFilter)
          || (row.item.cwd ?? '').toLocaleLowerCase().includes(workspaceFilter))
        .filter(row => query === undefined
          || (row.title ?? '').toLocaleLowerCase().includes(query)
          || (row.workspace ?? '').toLocaleLowerCase().includes(query)
          || (row.item.cwd ?? '').toLocaleLowerCase().includes(query))
        .sort((left, right) => right.item.updatedAt - left.item.updatedAt)
      if (rows.length === 0) return 'no session matches this filter'
      const shown = rows.slice(0, limit)
      const lines = shown.map(({ item, title, workspace }) => [
        String(item.sessionId),
        item.sessionId === self ? '[this session]' : '',
        title ?? '(untitled)',
        workspace === undefined ? '(no workspace)' : `workspace: ${workspace}`,
        item.cwd ?? '',
        item.running ? 'running' : 'idle',
        isoTime(item.updatedAt),
      ].filter(part => part !== '').join(' · '))
      const footer = rows.length > shown.length
        ? `\n…${String(rows.length - shown.length)} more match; narrow with query/workspace or raise limit`
        : ''
      return `${lines.join('\n')}${footer}\n\nUse coding_session_detail to read a transcript and coding_session_send to talk to one of these sessions.`
    },
  }))

  ctx.tools.register(defineTool({
    name: 'coding_session_detail',
    description:
      'Read one session transcript in pages, newest page first. Rows are the durable conversation content: '
      + 'user messages (labelled human, context, or the sending session), assistant messages, tool calls and '
      + 'tool results, each prefixed with its event seq. Pass the returned next_before_seq back as before_seq to '
      + 'page towards the start; an empty next_before_seq means the log start was reached.',
    parameters: {
      session_id: { type: 'string', required: true, description: 'Session id from coding_session_list.' },
      before_seq: { type: 'number', description: 'Return events older than this seq. Omit for the newest page.' },
      max_events: {
        type: 'number',
        description: `Raw events to scan for one page (at most ${String(DETAIL_EVENTS_MAX)}).`,
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    isConcurrencySafe: () => true,
    async execute(args: DetailArgs) {
      const maxEvents = Math.min(Math.max(Math.trunc(args.max_events ?? resolved.maxDetailEvents), 1), DETAIL_EVENTS_MAX)
      const history = await gateway().sessions.history({
        rpcId: nextRpcId(),
        payload: {
          sessionId: args.session_id as never,
          maxMessages: maxEvents,
          ...(args.before_seq === undefined ? {} : { beforeSeq: Math.trunc(args.before_seq) }),
        },
      })
      if (!history.result.ok) throw new Error(`session detail failed: ${history.result.error.message}`)
      const entries = history.result.value.events
      if (entries.length === 0) return 'no events in this range'
      const rendered: string[] = []
      for (const entry of entries) {
        const row = renderEvent(entry.event)
        if (row !== undefined) rendered.push(row)
      }
      const oldest = entries[0]?.event.seq
      const next = history.result.value.hasMore && oldest !== undefined && oldest > 0
        ? String(oldest)
        : ''
      const header = `session ${args.session_id} · ${String(entries.length)} events`
      const footer = next === ''
        ? 'next_before_seq: (none — start of the log)'
        : `next_before_seq: ${next}`
      return `${header}\n${rendered.length === 0 ? '(no conversation rows in this page)' : rendered.join('\n')}\n\n${footer}`
    },
  }))

  ctx.tools.register(defineTool({
    name: 'coding_session_send',
    description:
      'Send a message into another session of this Coding runtime. The message is admitted as a message from '
      + 'the calling session, so the target shows it as a bubble naming this session rather than as human input. '
      + 'mode "next-step" (default) inserts it at the target\'s next step without interrupting an in-flight '
      + 'request and wakes an idle session immediately; "next-turn" queues it for the next turn. A cold session '
      + 'resumes under the agent preset its log recorded. This confirms acceptance only — read the answer with '
      + 'coding_session_detail.',
    parameters: {
      session_id: { type: 'string', required: true, description: 'Target session id from coding_session_list.' },
      message: { type: 'string', required: true, description: 'Text to deliver.' },
      mode: {
        type: 'string',
        description: 'Delivery mode: "next-step" (default, timely, non-interrupting) or "next-turn".',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          sessionId: { type: 'string', required: true },
          mode: { type: 'string', required: true },
        },
      },
      render: (args, value) => [{
        type: 'text',
        text: `message accepted for ${value.mode} delivery to session ${args.session_id}`,
      }],
    },
    async execute(args: SendArgs, exec) {
      const sender = exec.agent?.session.id
      if (sender === undefined) throw new Error('coding_session_send requires a calling agent')
      if (args.session_id === String(sender)) throw new Error('coding_session_send cannot target the calling session')
      const mode = args.mode === undefined || args.mode === 'next-step'
        ? 'next-step'
        : args.mode === 'next-turn' ? 'next-turn' : undefined
      if (mode === undefined) throw new Error(`unknown delivery mode: ${args.mode}`)
      const text = args.message.trim()
      if (text === '') throw new Error('coding_session_send requires a non-empty message')
      const response = await gateway().sessions.prompt({
        rpcId: nextRpcId(),
        payload: {
          sessionId: args.session_id as never,
          mode: mode === 'next-step' ? 'steer' : 'queue',
          content: [{ type: 'text', text }],
          relayFrom: sender,
        },
      })
      if (!response.result.ok) throw new Error(`delivery failed: ${response.result.error.message}`)
      return { sessionId: args.session_id, mode }
    },
  }))
}
