/** 将已记录的外部文本按消息身份投影到对话，不生成本地模型步骤。 */
import type { Context } from '@deepseek-ai/cordis'
import type { AssistantBlock, ConversationNodeDefinition } from 'coding-client-runtime/client'
import type {} from 'coding-agent/types'
import { chatNode, contextLocation } from './common.ts'

// 生产方的校验器依赖 Node；浏览器侧按相同上限约束单条事件和消息。
const MAX_EVENT_BYTES = 1024 * 1024
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024
const MAX_MESSAGE_DELTAS = 16_384
const MAX_ID_BYTES = 1024
const encoder = new TextEncoder()

function byteLength(value: string): number {
  return encoder.encode(value).byteLength
}

function validMessageId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_ID_BYTES && value.trim() !== ''
    && value.isWellFormed() && !/[\u0000-\u001f\u007f{}\[\]"\\?#]/u.test(value)
    && !value.includes('://') && byteLength(value) <= MAX_ID_BYTES
}

function exactKeys(value: object, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

function fitsEvent(type: string, data: unknown): boolean {
  return byteLength(JSON.stringify({
    type, seq: Number.MAX_SAFE_INTEGER, time: -Number.MAX_SAFE_INTEGER, data,
  })) <= MAX_EVENT_BYTES
}

/** 外部消息标识由协议提供，异常坐标也应继续命中已有节点并隐藏。 */
function messageKey(data: Record<string, unknown>): string {
  return String(data.messageId)
}

interface ExternalMessageData {
  readonly status: 'running' | 'settled' | 'interrupted'
  readonly blocks: readonly AssistantBlock[]
}

declare module 'coding-client-ui-conversation/client' {
  interface ChatNodeDataMap {
    /** 外部执行返回的一条文本消息。 */
    'external-message': ExternalMessageData
  }
}

interface ExternalMessageState {
  readonly anchorSeq: number
  readonly turn: number
  readonly promptIndex: number
  readonly text: string
  readonly deltaCount: number
  readonly outputBytes: number
  readonly invalid: boolean
  readonly reason?: 'completed' | 'interrupted'
}

/** 逐条校验关联坐标和增量顺序，异常时隐藏整条消息。 */
export const externalMessageDefinition: ConversationNodeDefinition<ExternalMessageState> = {
  kind: 'external-message',
  target: 'chat',
  match: (event) => {
    if (event.type !== 'acp/message-start' && event.type !== 'acp/message-delta'
      && event.type !== 'acp/message-end') return null
    const data = event.data as unknown
    if (typeof data !== 'object' || data === null || !('messageId' in data)
      || !validMessageId(data.messageId)) return null
    return { id: messageKey(data), role: event.type === 'acp/message-start' ? 'start' : 'update' }
  },
  start: (_context, match) => {
    if (match.event.type !== 'acp/message-start') throw new Error('外部消息缺少开始事件')
    const { turn, promptIndex, messageId } = match.event.data
    const valid = Number.isSafeInteger(turn) && turn >= 1
      && Number.isSafeInteger(promptIndex) && promptIndex >= 1
      && exactKeys(match.event.data, ['turn', 'promptIndex', 'messageId'])
      && fitsEvent(match.event.type, match.event.data)
    return {
      anchorSeq: match.event.seq, turn, promptIndex, text: '', deltaCount: 0, invalid: !valid,
      outputBytes: valid ? byteLength(JSON.stringify({
        turn, promptIndex, messageId, startSeq: Number.MAX_SAFE_INTEGER,
        endSeq: Number.MAX_SAFE_INTEGER, text: '', status: 'interrupted',
      })) + 3 : 0,
    }
  },
  update: (context, match) => {
    const state = context.state
    const event = match.event
    if (event.type !== 'acp/message-delta' && event.type !== 'acp/message-end') return state
    const data = event.data
    if (state.invalid || state.reason !== undefined
      || data.turn !== state.turn || data.promptIndex !== state.promptIndex) {
      return { ...state, text: '', invalid: true }
    }
    if (event.type === 'acp/message-delta') {
      const { text, index } = event.data
      if (index !== state.deltaCount || state.deltaCount >= MAX_MESSAGE_DELTAS
        || typeof text !== 'string' || text.length > MAX_EVENT_BYTES || !text.isWellFormed()
        || !exactKeys(event.data, ['turn', 'promptIndex', 'messageId', 'index', 'text'])
        || !fitsEvent(event.type, event.data)) return { ...state, text: '', invalid: true }
      const outputBytes = state.outputBytes + byteLength(JSON.stringify(text)) - 2
      if (outputBytes > MAX_OUTPUT_BYTES) return { ...state, text: '', invalid: true }
      return { ...state, text: state.text + text, deltaCount: state.deltaCount + 1, outputBytes }
    }
    const reason: unknown = event.data.reason
    if (!exactKeys(event.data, ['turn', 'promptIndex', 'messageId', 'deltaCount', 'reason'])
      || !fitsEvent(event.type, event.data) || event.data.deltaCount !== state.deltaCount
      || (reason !== 'completed' && reason !== 'interrupted')) {
      return { ...state, text: '', invalid: true }
    }
    return { ...state, reason }
  },
  publication: match => match.event.type === 'acp/message-delta' ? 'animation-frame' : 'immediate',
  buildViewNode: (context) => {
    const state = context.state
    if (state === undefined) return null
    const location = contextLocation(context)
    const turnClosed = (location.kind === 'turn' || location.kind === 'step')
      && location.turn.status === 'closed'
    const status = state.reason === 'interrupted' || (state.reason === undefined && turnClosed)
      ? 'interrupted'
      : state.reason === 'completed' ? 'settled' : 'running'
    return chatNode(context, 'external-message', state.anchorSeq, {
      status,
      blocks: [{ kind: 'text', text: state.invalid ? '' : state.text }],
    }, { visibility: state.invalid || state.text.trim() === '' ? 'hidden' : 'visible' })
  },
}

/**
 * 注册外部文本消息的持久事件归并。
 * @param ctx - 对话插件上下文。
 */
export function registerExternalMessageConversationNode(ctx: Context): void {
  ctx.conversationEvents.register(externalMessageDefinition)
}
