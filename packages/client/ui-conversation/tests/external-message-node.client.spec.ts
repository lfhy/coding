import { describe, expect, it } from 'vitest'
import { ACP_EVENT_MAX_BYTES, ACP_MESSAGE_MAX_DELTAS, ACP_PROMPT_OUTPUT_MAX_BYTES } from 'coding-agent'
import { ConversationNodeAssembler } from 'coding-client-runtime/client'
import type {
  ChatSnapshot, ConversationEventInput, ConversationNodeDefinition, ConversationViewDefinition,
} from 'coding-client-runtime/client'
import { chatViewDefinition } from '../src/client/conversation-nodes/chat-snapshot-builder.ts'
import { externalMessageDefinition } from '../src/client/conversation-nodes/external-message.ts'
import { messageDefinition } from '../src/client/conversation-nodes/message.ts'
import { turnTailDefinition } from '../src/client/conversation-nodes/turn-tail.ts'

function event(seq: number, type: string, data: unknown, extra: Record<string, unknown> = {}): ConversationEventInput {
  return { event: { seq, time: 1000 + seq, type, data, ...extra } as ConversationEventInput['event'], view: undefined }
}

const identity = (messageId: string, promptIndex = 1) => ({ turn: 1, promptIndex, messageId })
const start = (seq: number, id: string, prompt = 1) => event(seq, 'acp/message-start', identity(id, prompt))
const delta = (seq: number, id: string, index: number, text: string, prompt = 1) =>
  event(seq, 'acp/message-delta', { ...identity(id, prompt), index, text })
const end = (seq: number, id: string, deltaCount: number, reason = 'completed', prompt = 1) =>
  event(seq, 'acp/message-end', { ...identity(id, prompt), deltaCount, reason })
const turnStart = event(1, 'turn/start', { turn: 1 })
const turnEnd = (seq: number) => event(seq, 'turn/end', { turn: 1, reason: { kind: 'completed' } })

function assembler(entries: readonly ConversationEventInput[], hasMore = false): ConversationNodeAssembler {
  const definitions: readonly ConversationNodeDefinition[] = [externalMessageDefinition, messageDefinition, turnTailDefinition]
  const views: readonly ConversationViewDefinition[] = [chatViewDefinition]
  const value = new ConversationNodeAssembler(
    { entries: () => definitions, fallbackEntry: () => undefined },
    { entries: () => views },
  )
  value.replaceWindow(entries, hasMore)
  value.flush()
  return value
}

function snapshot(value: ConversationNodeAssembler): ChatSnapshot {
  return value.snapshot('chat') as ChatSnapshot
}

function visible(value: ConversationNodeAssembler) {
  const chat = snapshot(value)
  return chat.order.map(key => chat.nodes.get(key)).filter(node => node?.kind === 'external-message')
}

describe('外部消息 Conversation Node', () => {
  it('按消息身份增量归并，分段顺序与完整回放一致', () => {
    const user = event(5, 'user/message', {
      id: 'user-middle', source: { kind: 'user' }, content: [{ type: 'text', text: '继续' }],
    }, { surfaceOp: 'append' })
    const entries = [
      turnStart, start(2, 'first'), delta(3, 'first', 0, '第一'),
      delta(4, 'first', 1, '段'), user, end(6, 'first', 2),
      start(7, 'second', 2), delta(8, 'second', 0, '**第二段**', 2), end(9, 'second', 1, 'completed', 2),
      event(10, 'acp/prompt-completed', { turn: 1, promptIndex: 2, outcome: 'completed' }), turnEnd(11),
    ]
    const live = assembler(entries.slice(0, 2))
    expect(visible(live)).toEqual([])
    expect(live.append(entries[2]!)).toBe('animation-frame')
    live.flush()
    const first = visible(live)[0]!
    expect(first.data).toEqual({ status: 'running', blocks: [{ kind: 'text', text: '第一' }] })
    for (const entry of entries.slice(3)) {
      live.append(entry)
      live.flush()
    }
    const result = visible(live)
    expect(result.map(node => node?.id)).toEqual(['first', 'second'])
    expect(result[0]?.key).toBe(first.key)
    expect(result.map(node => node?.data)).toEqual([
      { status: 'settled', blocks: [{ kind: 'text', text: '第一段' }] },
      { status: 'settled', blocks: [{ kind: 'text', text: '**第二段**' }] },
    ])
    const ordered = snapshot(live).order.map(key => snapshot(live).nodes.get(key)?.kind)
    expect(ordered).toEqual(['external-message', 'user', 'external-message', 'turn-tail'])
    expect(snapshot(live).timeline.turns.get(1)?.steps).toEqual([])
    expect(snapshot(live).legacy.nodes.some(node => node.kind === 'assistant' || node.kind === 'tool-result')).toBe(false)
    const replay = assembler(entries)
    expect(visible(replay).map(node => ({ key: node?.key, data: node?.data, anchor: node?.anchorSeq })))
      .toEqual(result.map(node => ({ key: node?.key, data: node?.data, anchor: node?.anchorSeq })))
  })

  it('旧页补齐开始事件后激活待处理增量，不改变已有消息身份', () => {
    const earlier = [turnStart, start(2, 'first'), delta(3, 'first', 0, '前')]
    const later = [delta(4, 'first', 1, '缀'), end(5, 'first', 2), start(6, 'second'), delta(7, 'second', 0, '后')]
    const value = assembler(later, true)
    expect(visible(value).map(node => node?.id)).toEqual(['second'])
    const laterNode = visible(value)[0]
    value.prepend(earlier, false)
    value.flush()
    expect(visible(value).map(node => node?.data)).toEqual([
      { status: 'settled', blocks: [{ kind: 'text', text: '前缀' }] },
      { status: 'running', blocks: [{ kind: 'text', text: '后' }] },
    ])
    expect(visible(value)[1]?.key).toBe(laterNode?.key)
    const replay = assembler([...earlier, ...later])
    expect(visible(value).map(node => node?.data)).toEqual(visible(replay).map(node => node?.data))
  })

  it('显式中断与轮次关闭前缀均保留正文，空消息不占可见行', () => {
    const value = assembler([turnStart, start(2, 'cut'), delta(3, 'cut', 0, '保留'), end(4, 'cut', 1, 'interrupted'), start(5, 'open'), delta(6, 'open', 0, '未结束')])
    expect(visible(value).map(node => node?.data)).toEqual([
      { status: 'interrupted', blocks: [{ kind: 'text', text: '保留' }] },
      { status: 'running', blocks: [{ kind: 'text', text: '未结束' }] },
    ])
    value.append(turnEnd(7))
    value.flush()
    expect(visible(value)[1]?.data).toEqual({ status: 'interrupted', blocks: [{ kind: 'text', text: '未结束' }] })
    const replay = assembler([turnStart, start(2, 'empty'), end(3, 'empty', 0), turnEnd(4)])
    expect(visible(replay)).toEqual([])
  })

  it('关联坐标、增量顺序或结算损坏时隐藏整条消息，实时与回放一致', () => {
    const corruptions = [
      delta(4, 'id', 2, '缺号'),
      delta(4, 'id', 0, '重复'),
      delta(4, 'id', 1, '错误提示词', 2),
      event(4, 'acp/message-delta', { ...identity('id'), turn: 2, index: 1, text: '错误轮次' }),
      delta(4, 'id', 1, '\ud800'),
      end(4, 'id', 2),
      end(4, 'id', 1, 'unknown'),
    ]
    for (const corrupted of corruptions) {
      const prefix = [turnStart, start(2, 'id'), delta(3, 'id', 0, '可信前缀')]
      const value = assembler(prefix)
      expect(visible(value)).toHaveLength(1)
      value.append(corrupted)
      value.flush()
      expect(visible(value)).toEqual([])
      const hidden = snapshot(value).nodes.values().find(node => node.kind === 'external-message')
      expect(hidden?.data).toMatchObject({ blocks: [{ text: '' }] })
      expect(visible(assembler([...prefix, corrupted]))).toEqual([])
    }
    const afterEnd = assembler([turnStart, start(2, 'id'), delta(3, 'id', 0, '内容'), end(4, 'id', 1)])
    afterEnd.append(delta(5, 'id', 1, '多余'))
    afterEnd.flush()
    expect(visible(afterEnd)).toEqual([])
    const invalidStart = assembler([turnStart, event(2, 'acp/message-start', { ...identity('bad'), promptIndex: 0 }), delta(3, 'bad', 0, '内容')])
    expect(visible(invalidStart)).toEqual([])
  })

  it('限制完整事件信封，按 UTF-8 和 JSON 转义计数', () => {
    const data = { ...identity('bounded'), index: 0, text: '' }
    const reserved = Buffer.byteLength(JSON.stringify({
      type: 'acp/message-delta', seq: Number.MAX_SAFE_INTEGER, time: -Number.MAX_SAFE_INTEGER, data,
    }))
    const capacity = ACP_EVENT_MAX_BYTES - reserved
    const escaped = Math.floor((capacity - 1) / 2)
    const exact = '\n'.repeat(escaped) + 'a'.repeat(capacity - escaped * 2)
    const value = assembler([turnStart, start(2, 'bounded'), delta(3, 'bounded', 0, exact)])
    expect(visible(value)[0]).toMatchObject({ data: { blocks: [{ kind: 'text', text: exact }] } })
    expect(visible(assembler([turnStart, start(2, 'bounded'), delta(3, 'bounded', 0, `${exact}界`)]))).toEqual([])
  })

  it('限制单条消息输出总字节数，包括消息包装', () => {
    const owner = identity('output-budget')
    const wrapper = Buffer.byteLength(JSON.stringify({
      ...owner, startSeq: Number.MAX_SAFE_INTEGER, endSeq: Number.MAX_SAFE_INTEGER, text: '', status: 'interrupted',
    })) + 3
    const size = ACP_PROMPT_OUTPUT_MAX_BYTES - wrapper
    const chunks: string[] = []
    for (let remaining = size; remaining > 0;) {
      const length = Math.min(remaining, 800_000)
      chunks.push('a'.repeat(length))
      remaining -= length
    }
    const prefix = [turnStart, start(2, 'output-budget'), ...chunks.map((text, index) => delta(index + 3, 'output-budget', index, text))]
    const value = assembler(prefix)
    expect(visible(value)[0]?.data).toEqual({ status: 'running', blocks: [{ kind: 'text', text: 'a'.repeat(size) }] })
    value.append(delta(chunks.length + 3, 'output-budget', chunks.length, '界'))
    value.flush()
    expect(visible(value)).toEqual([])
  })

  it('限制空增量数量并拒绝非法消息标识', () => {
    const empty = Array.from({ length: ACP_MESSAGE_MAX_DELTAS - 1 }, (_, index) => delta(index + 4, 'many', index + 1, ''))
    const prefix = [turnStart, start(2, 'many'), delta(3, 'many', 0, '有效'), ...empty]
    const value = assembler(prefix)
    expect(visible(value)[0]).toMatchObject({ data: { blocks: [{ kind: 'text', text: '有效' }] } })
    value.append(delta(prefix.length + 1, 'many', ACP_MESSAGE_MAX_DELTAS, ''))
    value.flush()
    expect(visible(value)).toEqual([])
    for (const id of ['', 'a\u0000b', '\ud800', 'x'.repeat(1025), 'https://invalid']) {
      expect(visible(assembler([turnStart, start(2, id), delta(3, id, 0, '不显示')]))).toEqual([])
    }
  })
})
