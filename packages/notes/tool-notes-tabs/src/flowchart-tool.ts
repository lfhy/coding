/** 笔记助手的流程图工具；目录、结构与编辑事务仍由文件库验证和提交。 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from 'coding-agent'
import { NoteConflictError, NoteNotFoundError, type FlowchartSnapshot } from 'coding-file-library'
import { defineTool } from 'coding-tools'

const PAGE_BYTES = 8 * 1024
const PAGE_ITEMS = 24
const id = { type: 'string', required: true } as const
const text = { type: 'string', required: true, description: '节点文字，最多 200 个字符。' } as const
const shape = {
  type: 'string', description: '节点形状：process 步骤，decision 判断，terminator 开始或结束，io 输入或输出。',
  enum: ['process', 'decision', 'terminator', 'io'],
} as const
const nodeSchema = {
  type: 'object', additionalProperties: false,
  properties: { kind: { type: 'string', const: 'node', required: true }, id, text, shape },
} as const
const edgeSchema = {
  type: 'object', additionalProperties: false,
  properties: { kind: { type: 'string', const: 'edge', required: true }, id, from: id, to: id, text },
} as const

type ReadItem =
  | { kind: 'node'; id: string; text: string; shape: string }
  | { kind: 'edge'; id: string; from: string; to: string; text: string }

/** 节点在前、连线在后分页，并保留完整 JSON 的转义和元数据开销。 */
function pageOf(snapshot: FlowchartSnapshot, offset: number) {
  const { graph } = snapshot
  const items: ReadItem[] = [
    ...graph.nodes.map((node): ReadItem => ({ kind: 'node', id: node.id, text: node.text, shape: node.shape })),
    ...graph.edges.map((edge): ReadItem => ({ kind: 'edge', id: edge.id, from: edge.from, to: edge.to, text: edge.text })),
  ]
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > items.length) {
    throw new Error('条目分页位置无效，请从第一页读取。')
  }
  const page = {
    path: snapshot.path, revision: snapshot.revision,
    totalNodes: graph.nodes.length, totalEdges: graph.edges.length,
    items: [] as ReadItem[], nextOffset: offset < items.length ? offset : null,
  }
  for (const [index, item] of items.slice(offset, offset + PAGE_ITEMS).entries()) {
    const cursor = offset + index + 1
    const nextOffset = cursor < items.length ? cursor : null
    const candidate = { ...page, items: [...page.items, item], nextOffset }
    if (Buffer.byteLength(JSON.stringify(candidate)) > PAGE_BYTES) break
    page.items.push(item)
    page.nextOffset = nextOffset
  }
  if (page.items.length === 0 && page.nextOffset !== null) {
    throw new Error('无法在单次结果中返回该条目，请在流程图编辑器查看。')
  }
  return page
}

/**
 * 在笔记预设内注册有界读写工具，读不到活动标签时不猜测目标，写入始终使用明确路径。
 * @param ctx - 笔记预设插件上下文。
 * @param authorized - 判断调用者是否为当前笔记目录对应的 live 助手。
 * @param activePath - 核验当前唯一窗口的活动流程图路径。
 */
export function registerNotesFlowchart(
  ctx: Context,
  authorized: (agent: Agent | undefined) => agent is Agent,
  activePath: (agent: Agent, signal: AbortSignal) => Promise<string | undefined>,
): void {
  ctx.tools.register(defineTool({
    name: 'notes_flowchart',
    description: '读取、创建或编辑笔记目录中的 draw.io 流程图。读取可省略路径以使用当前流程图；编辑必须使用读取返回的 path、revision 和节点/连线标识，'
      + '一批 1 至 32 项编辑全部成功才写入。节点和连线文字最多 200 个字符；未指定坐标的节点会由 Host 重新排版。版本变化时重新读取并核对目标，不要覆盖他人的修改。',
    parameters: {
      action: { type: 'string', enum: ['read', 'create', 'edit'], required: true, description: '读取、创建或编辑流程图。' },
      path: { type: 'string', description: '流程图相对于笔记根目录的路径。读取当前流程图时可省略；翻页和编辑必填。' },
      name: { type: 'string', description: '创建时必填，作为新流程图的名称。' },
      directory: { type: 'string', description: '创建时可选的相对目录，省略时保存在笔记根目录。' },
      revision: { type: 'string', description: '翻页和编辑必填，使用读取结果里的 revision；不能自行生成。' },
      offset: { type: 'integer', description: '读取时使用上一页的 nextOffset；省略从第一条开始，null 表示没有下一页。' },
      edits: {
        type: 'array', description: '编辑时必填，按序执行的 1 至 32 项修改。新节点和新连线的 id 由系统分配，随后读取才能使用。',
        items: { oneOf: [
          { type: 'object', additionalProperties: false, properties: {
            op: { type: 'string', const: 'add_node', required: true }, text, shape,
            x: { type: 'integer', description: '可选的画布横坐标；省略时自动排版。' },
            y: { type: 'integer', description: '可选的画布纵坐标；必须与 x 同时提供。' },
          } },
          { type: 'object', additionalProperties: false, properties: {
            op: { type: 'string', const: 'update_node', required: true }, id,
            text: { type: 'string', description: '新的节点文字，最多 200 个字符。' }, shape,
            x: { type: 'integer', description: '新的画布横坐标；与 y 一起提供。' },
            y: { type: 'integer', description: '新的画布纵坐标；与 x 一起提供。' },
          } },
          { type: 'object', additionalProperties: false, properties: {
            op: { type: 'string', const: 'delete_node', required: true }, id,
          } },
          { type: 'object', additionalProperties: false, properties: {
            op: { type: 'string', const: 'add_edge', required: true }, from: id, to: id,
            text: { type: 'string', description: '可选的连线标签，例如「是」或「否」。' },
          } },
          { type: 'object', additionalProperties: false, properties: {
            op: { type: 'string', const: 'update_edge', required: true }, id,
            from: { type: 'string', description: '新的起点节点标识。' },
            to: { type: 'string', description: '新的终点节点标识。' },
            text: { type: 'string', description: '新的连线标签；空串表示无标签。' },
          } },
          { type: 'object', additionalProperties: false, properties: {
            op: { type: 'string', const: 'delete_edge', required: true }, id,
          } },
          { type: 'object', additionalProperties: false, properties: {
            op: { type: 'string', const: 'auto_layout', required: true },
          } },
        ] },
      },
    },
    output: {
      schema: { oneOf: [
        { type: 'object', additionalProperties: false, properties: { path: id } },
        { type: 'object', additionalProperties: false, properties: {
          path: id, revision: id,
          totalNodes: { type: 'integer', required: true },
          totalEdges: { type: 'integer', required: true },
          items: { type: 'array', required: true, items: { oneOf: [nodeSchema, edgeSchema] } },
          nextOffset: { oneOf: [{ type: 'integer' }, { type: 'null' }], required: true },
        } },
      ] },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    isConcurrencySafe: args => args.action === 'read',
    presentCall: ({ action }) => ({
      card: 'generic', kind: action === 'read' ? 'read' : 'other',
      title: action === 'read' ? '读取流程图' : action === 'create' ? '新建流程图' : '编辑流程图',
    }),
    async execute(args, { agent, signal }) {
      if (!authorized(agent)) throw new Error('只可在对应笔记目录的笔记会话中操作流程图。')
      signal.throwIfAborted()
      if (args.action !== 'read' && ctx.sandboxPolicy.resolve({ session: agent.session }).mode === 'read-only') {
        throw new Error('当前会话为只读，不能创建或编辑流程图。')
      }

      try {
        if (args.action === 'create') {
          if (!args.name?.trim()) throw new Error('请提供新流程图的名称。')
          return await ctx.fileLibrary.createNoteFlowchart(args.name, args.directory)
        }
        if (args.action === 'edit') {
          if (args.path === undefined || args.revision === undefined || args.edits === undefined) {
            throw new Error('请先读取目标流程图，再提供它的路径、版本和编辑内容。')
          }
          return pageOf(await ctx.fileLibrary.editNoteFlowchart(args.path, args.revision, args.edits), 0)
        }
        const offset = args.offset ?? 0
        if (offset !== 0 && (args.path === undefined || args.revision === undefined)) {
          throw new Error('翻页需要使用上一页返回的路径和版本。')
        }
        const path = args.path ?? await activePath(agent, signal)
        if (path === undefined) throw new Error('无法确定当前流程图。请打开目标流程图，或提供它在笔记目录中的相对路径。')
        signal.throwIfAborted()
        if (!authorized(agent)) throw new Error('笔记会话已关闭，请重新打开后再试。')
        const snapshot = await ctx.fileLibrary.readNoteFlowchart(path)
        if (args.revision !== undefined && args.revision !== snapshot.revision) {
          throw new NoteConflictError('流程图版本已更换')
        }
        return pageOf(snapshot, offset)
      } catch (error) {
        if (error instanceof NoteConflictError) {
          throw new Error(args.action === 'create' ? '无法创建流程图：同名笔记已存在或目录已变更。'
            : '流程图已发生变化。请重新读取并核对节点与连线后再试；本次没有写入。')
        }
        if (error instanceof NoteNotFoundError) throw new Error('找不到流程图或保存目录。请核对相对路径。')
        throw error
      }
    },
  }))
}
