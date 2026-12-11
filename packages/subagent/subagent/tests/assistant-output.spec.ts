import { describe, expect, it } from 'vitest'
import { createAcpConnectionId } from 'coding-agent'
import { MessageId, createAssistantMessage } from 'coding-llm'
import type { ContentBlock } from 'coding-llm'
import { Session, SessionId } from 'coding-session'
import type { SessionEvent } from 'coding-session'
import { AssistantOutputFold, finalAssistantOutput } from '../src/assistant-output.ts'

function message(content: ContentBlock[]): SessionEvent {
  return { type: 'assistant/message', data: { message: { content } } } as SessionEvent
}

function textDelta(text: string): SessionEvent {
  return { type: 'assistant/chunk', data: { chunk: { type: 'text-delta', text } } } as SessionEvent
}

function reasoningDelta(text: string): SessionEvent {
  return { type: 'assistant/chunk', data: { chunk: { type: 'reasoning-delta', text } } } as SessionEvent
}

function toolResult(text: string): SessionEvent {
  return {
    type: 'tool/result',
    data: {
      message: {
        content: [{
          type: 'tool-result',
          toolCallId: 'call-1',
          content: [{ type: 'text', text }],
          isError: false,
        }],
      },
    },
  } as SessionEvent
}

/** 构造带真实信封和连续序号的 ACP 会话日志。 */
function session(): Session {
  return Session.create(SessionId('output-selection'))
}

function startAcp(target: Session, turn: number): void {
  target.append('turn/start', { turn })
  target.append('acp/prompt', {
    turn, promptIndex: 1, connectionId: createAcpConnectionId('external'),
    modelId: 'model', remoteSessionId: 'remote', content: [{ type: 'text', text: '请求' }],
  })
}

function startAcpMessage(target: Session, turn: number, id: string) {
  const identity = { turn, promptIndex: 1, messageId: MessageId(id) }
  target.append('acp/message-start', identity)
  return identity
}

function appendAcpText(target: Session, identity: ReturnType<typeof startAcpMessage>, index: number, text: string): void {
  target.append('acp/message-delta', { ...identity, index, text })
}

function endAcpMessage(
  target: Session, identity: ReturnType<typeof startAcpMessage>, deltaCount: number, reason: 'completed' | 'interrupted' = 'completed',
): void {
  target.append('acp/message-end', { ...identity, deltaCount, reason })
}

function finishAcp(target: Session, turn: number): void {
  target.append('acp/prompt-completed', { turn, promptIndex: 1, outcome: 'completed' })
  target.append('turn/end', { turn, reason: { kind: 'completed' } })
}

function nativeTurn(target: Session, turn: number, text: string): void {
  target.append('turn/start', { turn })
  target.append('step/start', { turn, step: 1 })
  target.append('assistant/message', {
    turn, step: 1, message: createAssistantMessage({
      source: { provider: 'native', model: 'model' }, content: [{ type: 'text', text }],
    }),
  }, { surfaceOp: 'append' })
  target.append('step/end', { turn, step: 1 })
  target.append('turn/end', { turn, reason: { kind: 'completed' } })
}

describe('finalAssistantOutput', () => {
  it('selects the last non-empty message past a later empty usage-only message', () => {
    const events = [
      message([{ type: 'text', text: 'step one' }]),
      message([{ type: 'text', text: 'step two' }]),
      message([]),
    ]
    expect(finalAssistantOutput(events)).toEqual([{ type: 'text', text: 'step two' }])
  })

  it('prefers a non-empty message over text streamed before and after it', () => {
    const events = [
      textDelta('earlier partial'),
      message([{ type: 'text', text: 'complete answer' }]),
      textDelta('later partial'),
      message([]),
    ]
    expect(finalAssistantOutput(events)).toEqual([{ type: 'text', text: 'complete answer' }])
  })

  it('treats textless assistant content as a non-empty message', () => {
    const content: ContentBlock[] = [{ type: 'reasoning', text: 'complete reasoning' }]
    expect(finalAssistantOutput([
      textDelta('streamed text'),
      message(content),
      textDelta('later partial'),
    ])).toEqual(content)
  })

  it('falls back to text deltas without including reasoning or tool-result content', () => {
    const events = [
      reasoningDelta('thinking'),
      textDelta('partial '),
      toolResult('tool output'),
      textDelta('answer'),
      message([]),
    ]
    expect(finalAssistantOutput(events)).toEqual([{ type: 'text', text: 'partial answer' }])
  })

  it('returns undefined when the child produced neither messages nor text', () => {
    expect(finalAssistantOutput([])).toBeUndefined()
    expect(finalAssistantOutput([reasoningDelta('thinking'), message([])])).toBeUndefined()
  })
})

describe('ACP 外部文本的最终输出', () => {
  it('将同一外部消息的有序增量合成最终文本', () => {
    const log = session()
    startAcp(log, 1)
    const id = startAcpMessage(log, 1, 'first')
    appendAcpText(log, id, 0, '你')
    appendAcpText(log, id, 1, '好')
    endAcpMessage(log, id, 2)
    finishAcp(log, 1)
    expect(finalAssistantOutput(log.events)).toEqual([{ type: 'text', text: '你好' }])
  })

  it('消息跨越归属边界时仅交付边界后的文本，即使随后被中断', () => {
    const log = session()
    nativeTurn(log, 1, '旧原生回答')
    startAcp(log, 2)
    const id = startAcpMessage(log, 2, 'cross-boundary')
    appendAcpText(log, id, 0, '旧外部正文')
    const boundary = log.events.length
    appendAcpText(log, id, 1, '新外部正文')
    endAcpMessage(log, id, 2, 'interrupted')
    log.append('turn/end', { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } })

    expect(finalAssistantOutput(log.events, boundary)).toEqual([{ type: 'text', text: '新外部正文' }])
    expect(finalAssistantOutput(log.events, log.events.length)).toBeUndefined()
  })

  it('尚未关闭的外部消息也只返回已归属的增量', () => {
    const log = session()
    startAcp(log, 1)
    const id = startAcpMessage(log, 1, 'open')
    appendAcpText(log, id, 0, '旧前缀')
    const boundary = log.events.length
    appendAcpText(log, id, 1, '进行中的后缀')
    expect(finalAssistantOutput(log.events, boundary)).toEqual([{ type: 'text', text: '进行中的后缀' }])
  })

  it('归属区间只有空增量时不泄露之前的消息正文', () => {
    const log = session()
    nativeTurn(log, 1, '旧原生回答')
    startAcp(log, 2)
    const id = startAcpMessage(log, 2, 'empty-owned')
    appendAcpText(log, id, 0, '旧外部正文')
    const boundary = log.events.length
    appendAcpText(log, id, 1, '')
    endAcpMessage(log, id, 2, 'interrupted')
    log.append('turn/end', { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } })

    expect(finalAssistantOutput(log.events, boundary)).toBeUndefined()
  })

  it('多个外部消息以最后的非空消息为准，空消息不覆盖', () => {
    const log = session()
    startAcp(log, 1)
    const first = startAcpMessage(log, 1, 'first')
    appendAcpText(log, first, 0, '较早')
    endAcpMessage(log, first, 1)
    const second = startAcpMessage(log, 1, 'second')
    appendAcpText(log, second, 0, '最')
    appendAcpText(log, second, 1, '新')
    endAcpMessage(log, second, 2)
    const empty = startAcpMessage(log, 1, 'empty')
    appendAcpText(log, empty, 0, '')
    endAcpMessage(log, empty, 1)
    finishAcp(log, 1)

    expect(finalAssistantOutput(log.events)).toEqual([{ type: 'text', text: '最新' }])
  })

  it('外部文本与原生完整消息按实际先后顺序竞争', () => {
    const log = session()
    nativeTurn(log, 1, '第一条原生回答')
    startAcp(log, 2)
    const id = startAcpMessage(log, 2, 'external-answer')
    appendAcpText(log, id, 0, '后来的外部回答')
    endAcpMessage(log, id, 1)
    finishAcp(log, 2)
    expect(finalAssistantOutput(log.events)).toEqual([{ type: 'text', text: '后来的外部回答' }])

    nativeTurn(log, 3, '最后的原生回答')
    log.append('turn/start', { turn: 4 })
    log.append('step/start', { turn: 4, step: 1 })
    log.append('assistant/chunk', { turn: 4, step: 1, chunk: { type: 'text-delta', index: 0, text: '后续原生片段' } })
    log.append('step/end', { turn: 4, step: 1 })
    log.append('turn/end', { turn: 4, reason: { kind: 'aborted', reason: { kind: 'user' } } })
    expect(finalAssistantOutput(log.events)).toEqual([{ type: 'text', text: '最后的原生回答' }])
  })

  it('空外部消息不会覆盖较早的原生完整回答', () => {
    const log = session()
    nativeTurn(log, 1, '原生回答')
    startAcp(log, 2)
    const empty = startAcpMessage(log, 2, 'empty')
    endAcpMessage(log, empty, 0)
    finishAcp(log, 2)
    expect(finalAssistantOutput(log.events)).toEqual([{ type: 'text', text: '原生回答' }])
  })

  it('原始工具事件不会作为外部回答', () => {
    const log = session()
    startAcp(log, 1)
    const event = { type: 'tool/call', seq: log.seq, time: 1, data: {
      turn: 1, step: 1, callId: 'tool', name: 'tool-name', arguments: '工具内容',
    } } as SessionEvent
    const events = [...log.events, event]
    expect(finalAssistantOutput(events)).toBeUndefined()
  })

  it('校验归属边界并保留无信封原生测试的兼容性', () => {
    const events = [message([{ type: 'text', text: '旧回答' }]), textDelta('新片段')]
    expect(finalAssistantOutput(events, 1)).toEqual([{ type: 'text', text: '新片段' }])
    expect(finalAssistantOutput(events, events.length)).toBeUndefined()
    for (const boundary of [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, events.length + 1]) {
      expect(() => finalAssistantOutput(events, boundary)).toThrow(/边界/)
    }
  })

  it('即使错误位于归属边界之前，也拒绝无效的 ACP 增量、身份和结束状态', () => {
    const log = session()
    startAcp(log, 1)
    const id = startAcpMessage(log, 1, 'message')
    appendAcpText(log, id, 0, '前缀')
    const boundary = log.events.length
    appendAcpText(log, id, 1, '后缀')
    endAcpMessage(log, id, 2)
    finishAcp(log, 1)

    const invalidIndex = log.events.map(event => event.type === 'acp/message-delta' && event.data.index === 0
      ? { ...event, data: { ...event.data, index: 5 } } : event)
    const invalidIdentity = log.events.map(event => event.type === 'acp/message-delta' && event.data.index === 1
      ? { ...event, data: { ...event.data, messageId: MessageId('other') } } : event)
    const invalidEnd = log.events.map(event => event.type === 'acp/message-end'
      ? { ...event, data: { ...event.data, deltaCount: 3 } } : event)

    expect(() => finalAssistantOutput(invalidIndex, boundary)).toThrow(/ACP/)
    expect(() => finalAssistantOutput(invalidIdentity, boundary)).toThrow(/ACP/)
    expect(() => finalAssistantOutput(invalidEnd, boundary)).toThrow(/ACP/)
    expect(() => finalAssistantOutput(log.events.slice(1))).toThrow(/序号/)
    expect(() => finalAssistantOutput(invalidIndex, invalidIndex.length)).toThrow(/ACP/)
  })

  it('拒绝未知的 ACP 事件而不是将原始工具内容当作输出', () => {
    const log = session()
    startAcp(log, 1)
    const event = { type: 'acp/tool-call', seq: log.seq, time: 1, data: { text: '工具内容' } } as unknown as SessionEvent
    expect(() => finalAssistantOutput([...log.events, event])).toThrow(/未知事件/)
  })

  it('不能把含未结束外部消息的成功轮次当作有效输出', () => {
    const log = session()
    startAcp(log, 1)
    const id = startAcpMessage(log, 1, 'unclosed')
    appendAcpText(log, id, 0, '尚未结束')
    log.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(() => finalAssistantOutput(log.events)).toThrow(/未结束/)
  })
})

describe('AssistantOutputFold', () => {
  it('folds raw text pieces into the same streamed fallback (ACP chunk transport)', () => {
    const fold = new AssistantOutputFold()
    fold.pushText('partial ')
    fold.pushText('')
    fold.pushText('answer')
    expect(fold.collect()).toEqual([{ type: 'text', text: 'partial answer' }])
  })

  it('collects undefined until any output is folded', () => {
    expect(new AssistantOutputFold().collect()).toBeUndefined()
  })

  it('直接接收文本时仍优先选择已有的原生完整消息', () => {
    const fold = new AssistantOutputFold()
    fold.pushText('之前')
    fold.push(message([{ type: 'text', text: '完整回答' }]))
    fold.pushText('之后')
    expect(fold.collect()).toEqual([{ type: 'text', text: '完整回答' }])
  })
})
