import type { Context } from '@deepseek-ai/cordis'
import type {
  ConversationMatch, ConversationNodeContext, ConversationNodeDefinition, TurnErrorNode,
} from 'coding-client-runtime/client'
import { displayFailureMessage } from 'coding-client-runtime/client'
import type {} from 'coding-llm-retry/types'
import { chatNode } from './common.ts'

declare module 'coding-client-ui-conversation/client' {
  interface ChatNodeDataMap {
    /** 尚未被重试取代的轮次失败。 */
    'turn-error': TurnErrorNode
  }
}

interface TurnErrorState {
  readonly turn: number
  readonly hidden: boolean
  readonly failure?: {
    readonly seq: number
    readonly time: number
    readonly message: string
    readonly code?: string
  }
}

function lastStep(context: ConversationNodeContext<TurnErrorState>): number {
  const location = context.start?.location ?? context.matches[0]?.location
  if (location?.kind !== 'turn' && location?.kind !== 'step') return 0
  return location.turn.steps.at(-1)?.step ?? 0
}

function retryTurn(event: Parameters<ConversationNodeDefinition['match']>[0]): number | undefined {
  // 以 Host 接受重试的入队记录为准。原提问若已被压缩，重跑时不会再写一条替换消息。
  if (event.type === 'agent/inbox/spliced' && event.data.target === 'next-turn') {
    for (const { source } of event.data.inserted) {
      if (source.kind !== 'user' || !('retry' in source)) continue
      const { retry } = source
      if (typeof retry === 'object' && retry !== null && 'turn' in retry
        && typeof retry.turn === 'number' && Number.isSafeInteger(retry.turn) && retry.turn > 0) return retry.turn
    }
  }
  return event.type === 'llm/retry' || event.type === 'llm/retry-started'
    ? event.data.turn
    : undefined
}

function failureFrom(match: ConversationMatch): TurnErrorState['failure'] | undefined {
  if (match.event.type !== 'turn/end' || match.event.data.reason.kind !== 'error') return undefined
  const failure = match.event.data.reason.error
  return {
    seq: match.event.seq,
    time: match.event.time,
    message: displayFailureMessage(failure),
    code: failure.code,
  }
}

function fallbackState(context: ConversationNodeContext<TurnErrorState>): TurnErrorState | undefined {
  const end = context.matches.find(match => failureFrom(match) !== undefined)
  if (end?.event.type !== 'turn/end') return undefined
  const failure = failureFrom(end)
  if (failure === undefined) return undefined
  const turn = end.event.data.turn
  return {
    turn,
    hidden: context.matches.some(match => retryTurn(match.event) === turn),
    failure,
  }
}

/** 自动重试或手动重跑后收起旧失败卡片。重跑本身的失败由新轮次独立显示。 */
export const turnErrorDefinition: ConversationNodeDefinition<TurnErrorState> = {
  kind: 'turn-error',
  target: 'chat',
  match: (event) => {
    if (event.type === 'turn/start') return { id: String(event.data.turn), role: 'start' }
    if (event.type === 'turn/end' && event.data.reason.kind === 'error') {
      return { id: String(event.data.turn), role: 'update' }
    }
    const turn = retryTurn(event)
    return turn === undefined ? null : { id: String(turn), role: 'update' }
  },
  start: (_context, match) => {
    if (match.event.type !== 'turn/start') throw new Error('turn-error start requires turn/start')
    return { turn: match.event.data.turn, hidden: false }
  },
  update: (context, match) => {
    const failure = failureFrom(match)
    if (failure !== undefined) return { ...context.state, failure }
    return retryTurn(match.event) === context.state.turn
      ? { ...context.state, hidden: true }
      : context.state
  },
  buildViewNode: (context) => {
    const state = context.state ?? fallbackState(context)
    if (state?.failure === undefined) return null
    const failure = state.failure
    const node: TurnErrorNode = {
      kind: 'turn-error',
      seq: failure.seq,
      time: failure.time,
      turn: state.turn,
      step: lastStep(context),
      message: failure.message,
      ...failure.code === undefined ? {} : { code: failure.code },
    }
    if (!state.hidden) return chatNode(context, 'turn-error', node.seq, node)
    const current = context.current.get('chat')
    return current === undefined || current === null
      ? null
      : chatNode(context, 'turn-error', node.seq, node, { visibility: 'hidden' })
  },
}

/**
 * Register the terminal Turn-error business contribution.
 * @param ctx - owning UI Conversation context.
 */
export function registerTurnErrorConversationNode(ctx: Context): void {
  ctx.conversationEvents.register(turnErrorDefinition)
}
