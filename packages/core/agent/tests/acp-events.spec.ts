import { MessageId, createAssistantMessage, createUserMessage } from 'coding-llm'
import { Session, SessionId } from 'coding-session'
import { describe, expect, it } from 'vitest'
import {
  ACP_EVENT_MAX_BYTES,
  ACP_MESSAGE_MAX_DELTAS,
  ACP_PROMPT_EVENT_MAX_BYTES,
  ACP_PROMPT_EVENT_MAX_COUNT,
  ACP_PROMPT_MAX_BLOCKS,
  ACP_PROMPT_MAX_MESSAGES,
  ACP_PROMPT_OUTPUT_MAX_BYTES,
  commitAcpEvent,
  createAcpValidationState,
  foldAcpEvents,
  parseAcpEvent,
  parseAcpEventData,
  prepareAcpEvent,
} from '../src/acp-events.ts'
import { createAcpConnectionId } from '../src/execution-target.ts'
import type { AcpMessageIdentity, AcpPromptEvent } from '../src/types.ts'

/** 构造日志事件，供负例明确控制序号和不可信字段。 */
function log(items: readonly { type: string; data: unknown }[]): unknown[] {
  return items.map((item, seq) => ({ ...item, seq, time: 1 }))
}

const startTurn = (turn = 1) => ({ type: 'turn/start', data: { turn } })
const endTurn = (turn = 1, kind = 'completed') => ({ type: 'turn/end', data: { turn, reason: { kind } } })
const promptData = (turn = 1, promptIndex = 1): AcpPromptEvent => ({
  turn,
  promptIndex,
  connectionId: createAcpConnectionId('external-1'),
  modelId: 'model-a',
  remoteSessionId: 'remote-1',
  content: [{ type: 'text', text: '你好' }],
})
const prompt = (data = promptData()) => ({ type: 'acp/prompt', data })
const completed = (turn = 1, promptIndex = 1, outcome: 'completed' | 'max-tokens' = 'completed') => ({
  type: 'acp/prompt-completed', data: { turn, promptIndex, outcome },
})
const identity = (turn = 1, promptIndex = 1, id = 'message-1'): AcpMessageIdentity => ({
  turn, promptIndex, messageId: MessageId(id),
})
const start = (data = identity()) => ({ type: 'acp/message-start', data })
const delta = (index: number, value: string, owner = identity()) => ({
  type: 'acp/message-delta', data: { ...owner, index, text: value },
})
const end = (deltaCount: number, reason: 'completed' | 'interrupted' = 'completed', owner = identity()) => ({
  type: 'acp/message-end', data: { ...owner, deltaCount, reason },
})

/** 按解析器的最大序号与时间预留计算完整事件信封大小。 */
function reservedEventBytes(type: string, data: unknown): number {
  return Buffer.byteLength(JSON.stringify({
    type, seq: Number.MAX_SAFE_INTEGER, time: -Number.MAX_SAFE_INTEGER, data,
  }), 'utf8')
}

/** 累计日志预算还包含每条 JSONL 事件的换行分隔符。 */
function reservedLogBytes(event: { type: string; data: unknown }): number {
  return reservedEventBytes(event.type, event.data) + 1
}

/** 按折叠器预留最坏情况的最终消息包装大小。 */
function reservedOutputBytes(owner: AcpMessageIdentity): number {
  return 2 + Buffer.byteLength(JSON.stringify({
    ...owner, startSeq: Number.MAX_SAFE_INTEGER, endSeq: Number.MAX_SAFE_INTEGER,
    text: '', status: 'interrupted',
  }), 'utf8') + 1
}

describe('ACP 事件数据边界', () => {
  it('保留文本与图片引用的顺序，分离并冻结输入', () => {
    const firstText = { type: 'text', text: '' }
    const input = {
      ...promptData(),
      content: [
        firstText,
        { type: 'image', attachment: {
          attachmentId: 'sha256:sample', mediaType: 'image/png', bytes: 12, width: 2, height: 3, name: '图.png',
        } },
        { type: 'text', text: '下一段' },
      ],
    }
    const result = parseAcpEventData('acp/prompt', input)
    expect(result).toEqual(input)
    expect(Object.isFrozen(result)).toBe(true)
    expect(Object.isFrozen(result.content)).toBe(true)
    expect(Object.isFrozen(result.content[1])).toBe(true)
    firstText.text = '更改后'
    expect(result.content[0]).toEqual({ type: 'text', text: '' })
  })

  it('拒绝凭据、原始协议扩展、不支持的块和非法附件', () => {
    const image = { attachmentId: 'sha256:sample', mediaType: 'image/png', bytes: 12, width: 2, height: 3 }
    const invalid = [
      { ...promptData(), password: 'secret' },
      { ...promptData(), content: [{ type: 'text', text: 'ok', raw: { token: 'secret' } }] },
      { ...promptData(), content: [{ type: 'image', attachment: { ...image, url: 'https://example.invalid' } }] },
      { ...promptData(), content: [{ type: 'image', attachment: { ...image, attachmentId: '../private' } }] },
      { ...promptData(), content: [{ type: 'image', attachment: { ...image, name: '../private' } }] },
      { ...promptData(), content: [{ type: 'image', attachment: { ...image, bytes: 0 } }] },
      { ...promptData(), content: [{ type: 'image', attachment: { ...image, width: -1 } }] },
      { ...promptData(), content: [{ type: 'image', attachment: { ...image, width: Number.MAX_SAFE_INTEGER } }] },
      { ...promptData(), content: [{ type: 'image', attachment: { ...image, mediaType: 'image/svg+xml' } }] },
      { ...promptData(), content: [{ type: 'image', attachment: null }] },
      { ...promptData(), content: [{ type: 'tool-call', id: 'fake', name: 'exec', arguments: '{}' }] },
      { ...promptData(), content: [] },
      { ...promptData(), content: Array.from({ length: ACP_PROMPT_MAX_BLOCKS + 1 }, () => ({ type: 'text', text: '' })) },
      { ...promptData(), remoteSessionId: '' },
      { ...promptData(), remoteSessionId: 'a\u0000b' },
      { ...promptData(), remoteSessionId: '{"token":"secret"}' },
      { ...promptData(), modelId: ' model ' },
      { ...promptData(), modelId: 'm\ud800' },
      { ...promptData(), modelId: 'https://example.invalid/model?token=secret' },
      { ...promptData(), connectionId: '../outside' },
      { ...promptData(), turn: 0 },
      { ...promptData(), promptIndex: -0 },
    ]
    for (const value of invalid) expect(() => parseAcpEventData('acp/prompt', value)).toThrow()
    expect(parseAcpEventData('acp/prompt', {
      ...promptData(), content: Array.from({ length: ACP_PROMPT_MAX_BLOCKS }, () => ({ type: 'text', text: '' })),
    }).content).toHaveLength(ACP_PROMPT_MAX_BLOCKS)
  })

  it('拒绝非 JSON、无效消息身份、无效结算和隐藏的信封字段', () => {
    const sparse = Array(1)
    const payload = { ...promptData(), content: sparse }
    for (const value of [payload, { ...promptData(), unused: undefined }, new Date(), null]) {
      expect(() => parseAcpEventData('acp/prompt', value)).toThrow()
    }
    for (const value of ['', ' ', 'a\u0000b', '\ud800', 'x'.repeat(1025)]) {
      expect(() => parseAcpEventData('acp/message-start', { ...identity(), messageId: value })).toThrow()
    }
    expect(() => parseAcpEventData('acp/message-delta', { ...identity(), index: 0, text: '\ud800' })).toThrow()
    expect(() => parseAcpEventData('acp/message-end', { ...identity(), deltaCount: 0, reason: 'stop' })).toThrow()
    expect(() => parseAcpEventData('not-acp' as never, {})).toThrow()
    const valid = { type: 'acp/message-start', seq: 0, time: 1, data: identity() }
    expect(parseAcpEvent(valid)).toEqual(valid)
    expect(() => parseAcpEvent({ ...valid, ignorable: true })).toThrow()
    expect(() => parseAcpEvent({ ...valid, surfaceOp: 'append' })).toThrow()
    expect(() => parseAcpEvent({ ...valid, sourceEventSeqs: [] })).toThrow()
    expect(() => parseAcpEvent({ ...valid, seq: -1 })).toThrow()
    expect(() => parseAcpEvent({ ...valid, time: Infinity })).toThrow()
  })

  it('以单次读取结果校验和快照，不能靠 getter 调换有效载荷', () => {
    let reads = 0
    const data = {
      ...promptData(),
      get remoteSessionId() { reads++; return reads === 1 ? 'remote-1' : '' },
    }
    const result = parseAcpEventData('acp/prompt', data)
    expect(reads).toBe(1)
    expect(result.remoteSessionId).toBe('remote-1')
  })

  it('限制完整 UTF-8 事件信封，包含转义和元数据', () => {
    const base = { ...identity(), index: 0, text: '' }
    const capacity = ACP_EVENT_MAX_BYTES - reservedEventBytes('acp/message-delta', base)
    expect(capacity).toBeGreaterThan(0)
    const exact = { ...base, text: 'a'.repeat(capacity) }
    expect(reservedEventBytes('acp/message-delta', exact)).toBe(ACP_EVENT_MAX_BYTES)
    expect(parseAcpEventData('acp/message-delta', exact).text).toHaveLength(capacity)
    expect(() => parseAcpEventData('acp/message-delta', { ...exact, text: `${exact.text}a` })).toThrow(/字节上限/)
    const escaped = { ...base, text: '\n'.repeat(Math.floor(capacity / 2) + 1) }
    expect(Buffer.byteLength(escaped.text)).toBeLessThan(capacity)
    expect(() => parseAcpEventData('acp/message-delta', escaped)).toThrow(/字节上限/)
  })
})

describe('ACP 日志回放', () => {
  it('区分发送意图和远端已验证的完成响应，允许无文本的成功请求', () => {
    const intent = log([startTurn(), prompt()])
    expect(foldAcpEvents(intent)[0]?.completion).toBeUndefined()
    expect(() => foldAcpEvents(log([startTurn(), prompt(), endTurn()]))).toThrow(/缺少远端完成响应/)
    expect(() => foldAcpEvents(log([startTurn(), prompt(), completed(1, 2)]))).toThrow()
    expect(() => foldAcpEvents(log([startTurn(), prompt(), completed(), completed()]))).toThrow()
    expect(() => foldAcpEvents(log([startTurn(), prompt(), start(), completed()]))).toThrow(/须结束消息/)
    expect(() => foldAcpEvents(log([startTurn(), prompt(), completed(), start()]))).toThrow()
    expect(foldAcpEvents(log([startTurn(), prompt(), completed(), endTurn()]))[0]?.completion)
      .toEqual({ seq: 2, outcome: 'completed' })
    expect(foldAcpEvents(log([startTurn(), prompt(), completed(1, 1, 'max-tokens'), endTurn(1, 'max-tokens')]))[0]?.completion)
      .toEqual({ seq: 2, outcome: 'max-tokens' })
  })

  it('候选验证不改变状态，追加成功且结果匹配时才提交', () => {
    const session = Session.create(SessionId('acp-transaction'))
    session.append('turn/start', { turn: 1 })
    session.append('acp/prompt', promptData())
    session.append('acp/message-start', identity())
    let state = createAcpValidationState(session.events)
    const initial = state
    const data = parseAcpEventData('acp/message-delta', { ...identity(), index: 0, text: '一' })
    const transition = prepareAcpEvent(state, { type: 'acp/message-delta', seq: session.seq, time: 0, data })
    expect(state).toBe(initial)
    expect(state.nextSeq).toBe(3)
    expect(transition.next.nextSeq).toBe(4)
    expect(transition.next.messageIds).toBe(state.messageIds)
    expect(() => session.append('acp/message-delta', { ...data, text: undefined } as never)).toThrow()
    expect(session.seq).toBe(3)
    expect(state).toBe(initial)
    const appended = session.append('acp/message-delta', data)
    expect(() => commitAcpEvent(state, transition, { ...appended, data: { ...data, text: '篡改' } }))
      .toThrow(/不一致/)
    state = commitAcpEvent(state, transition, appended)
    expect(state.nextSeq).toBe(4)
    expect(() => commitAcpEvent(state, transition, appended)).toThrow(/过期/)
    expect(() => prepareAcpEvent(state, { type: 'acp/message-delta', seq: session.seq, time: 0, data }))
      .toThrow(/增量顺序/)
    expect(state.nextSeq).toBe(4)
    expect(createAcpValidationState(session.events)).toEqual(state)
  })

  it('增量准备不读取已初始化的历史并共享消息身份索引', () => {
    const history = log([startTurn(), prompt(), start()]) as Record<string, unknown>[]
    let reads = 0
    const first = history[0]!
    Object.defineProperty(first, 'data', {
      enumerable: true,
      get: () => { reads++; return { turn: 1 } },
    })
    let state = createAcpValidationState(history)
    expect(reads).toBe(1)
    const ids = state.messageIds
    for (let index = 0; index < 128; index++) {
      const candidate = { ...delta(index, 'x'), seq: state.nextSeq, time: 0 }
      const transition = prepareAcpEvent(state, candidate)
      state = commitAcpEvent(state, transition, { ...candidate, time: 1 })
      expect(state.messageIds).toBe(ids)
    }
    expect(reads).toBe(1)
    expect(state.nextSeq).toBe(131)
  })

  it('按真实事件顺序还原分段输出，不依赖或改变会话 surface', () => {
    const session = Session.create(SessionId('acp-plain-log'))
    const input = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '提问' }] })
    session.append('turn/start', { turn: 1 })
    session.append('user/message', input, { surfaceOp: 'append' })
    session.append('acp/prompt', parseAcpEventData('acp/prompt', promptData()))
    session.append('acp/message-start', parseAcpEventData('acp/message-start', identity()))
    session.append('acp/message-delta', parseAcpEventData('acp/message-delta', { ...identity(), index: 0, text: '你' }))
    session.append('acp/message-delta', parseAcpEventData('acp/message-delta', { ...identity(), index: 1, text: '好' }))
    session.append('acp/message-end', parseAcpEventData('acp/message-end', { ...identity(), deltaCount: 2, reason: 'completed' }))
    const second = identity(1, 1, 'message-2')
    session.append('acp/message-start', second)
    session.append('acp/message-end', { ...second, deltaCount: 0, reason: 'completed' })
    session.append('acp/prompt-completed', { turn: 1, promptIndex: 1, outcome: 'completed' })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    const projected = foldAcpEvents(session.events)
    expect(projected).toHaveLength(1)
    expect(projected[0]?.completion).toEqual({ seq: 9, outcome: 'completed' })
    expect(projected[0]?.messages).toEqual([
      { ...identity(), startSeq: 3, endSeq: 6, text: '你好', status: 'completed' },
      { ...second, startSeq: 7, endSeq: 8, text: '', status: 'completed' },
    ])
    expect(Object.isFrozen(projected)).toBe(true)
    expect(Object.isFrozen(projected[0]?.messages)).toBe(true)
    expect(session.deriveMessages()).toEqual([input])
    expect(session.surface.nodes).toEqual([1])
    expect(session.events.some(event => event.type === 'assistant/message' || event.type === 'tool/call')).toBe(false)
    const restored = Session.create(SessionId('acp-restored'), session.events)
    expect(foldAcpEvents(restored.events)).toEqual(projected)
    expect(restored.deriveMessages()).toEqual([input])
  })

  it('保留取消与崩溃前已记录文本，不凭空补写成功事件', () => {
    const prefix = [startTurn(), prompt(), start(), delta(0, '已收到')]
    expect(foldAcpEvents(log(prefix))[0]?.messages[0]).toMatchObject({ text: '已收到', status: 'open' })
    expect(foldAcpEvents(log([...prefix, end(1, 'interrupted'), endTurn(1, 'aborted')]))[0]?.messages[0])
      .toMatchObject({ text: '已收到', status: 'interrupted', endSeq: 4 })
    expect(foldAcpEvents(log([...prefix, endTurn(1, 'interrupted')]))[0]?.messages[0])
      .toEqual({ ...identity(), startSeq: 2, text: '已收到', status: 'interrupted' })
    expect(() => foldAcpEvents(log([...prefix, endTurn()]))).toThrow(/未结束/)
  })

  it('可在轮次之间切换渠道并重置提示词序号，同轮不得暗中切换', () => {
    const switched = { ...promptData(2), connectionId: createAcpConnectionId('external-2'), modelId: 'model-b', remoteSessionId: 'remote-2' }
    const events = log([
      startTurn(), prompt(), start(), end(0), completed(),
      prompt(promptData(1, 2)), start(identity(1, 2, 'message-2')), end(0, 'completed', identity(1, 2, 'message-2')), completed(1, 2),
      endTurn(), startTurn(2), prompt(switched), completed(2), endTurn(2),
    ])
    const result = foldAcpEvents(events)
    expect(result.map(item => [item.prompt.turn, item.prompt.promptIndex, item.prompt.connectionId]))
      .toEqual([[1, 1, 'external-1'], [1, 2, 'external-1'], [2, 1, 'external-2']])
    for (const update of [
      { connectionId: createAcpConnectionId('external-2') }, { modelId: 'model-b' }, { remoteSessionId: 'remote-2' },
    ]) {
      expect(() => foldAcpEvents(log([startTurn(), prompt(), completed(), prompt({ ...promptData(1, 2), ...update })])))
        .toThrow(/切换/)
    }
  })

  it('拒绝跨轮、乱序、缺失、重复及未完成消息上的新提示词', () => {
    const cases = [
      [prompt()],
      [startTurn(), prompt(promptData(1, 2))],
      [startTurn(), start()],
      [startTurn(), prompt(), delta(0, '未开始')],
      [startTurn(), prompt(), start(), start(identity(1, 1, 'other'))],
      [startTurn(), prompt(), start(), delta(1, '缺少零')],
      [startTurn(), prompt(), start(), delta(0, 'a'), delta(0, '重复')],
      [startTurn(), prompt(), start(), delta(0, 'a', identity(1, 1, 'other'))],
      [startTurn(), prompt(), start(), delta(0, 'a', identity(2, 1))],
      [startTurn(), prompt(), start(), end(1)],
      [startTurn(), prompt(), start(), end(0), end(0)],
      [startTurn(), prompt(), start(), end(0), start()],
      [startTurn(), prompt(), start(), prompt(promptData(1, 2))],
      [startTurn(), prompt(), start(), endTurn(), startTurn(2), start(identity(2, 1, 'message-2'))],
    ]
    for (const events of cases) expect(() => foldAcpEvents(log(events))).toThrow()
    const corrupted = log([startTurn(), prompt(), start()]) as { seq: number }[]
    corrupted[2]!.seq = 1
    expect(() => foldAcpEvents(corrupted)).toThrow(/不连续/)
    expect(() => foldAcpEvents(log([startTurn(), { type: 'acp/unknown', data: {} }]))).toThrow(/未知事件/)
  })

  it('限制单次提示词的全部投影输出，包含多字节、转义和消息包装', () => {
    const owner = identity()
    const maxText = ACP_PROMPT_OUTPUT_MAX_BYTES - reservedOutputBytes(owner)
    const chunk = 'a'.repeat(800_000)
    const parts: string[] = []
    let remaining = maxText
    while (remaining > 0) {
      const next = chunk.slice(0, Math.min(remaining, chunk.length))
      parts.push(next)
      remaining -= next.length
    }
    const prefix = [startTurn(), prompt(), start(), ...parts.map((part, index) => delta(index, part))]
    const result = foldAcpEvents(log([...prefix, end(parts.length), completed(), endTurn()]))
    expect(result[0]?.messages[0]?.text.length).toBe(maxText)
    expect(() => foldAcpEvents(log([...prefix, delta(parts.length, '界')]))).toThrow(/输出超过字节上限/)
    expect(() => foldAcpEvents(log([...prefix, delta(parts.length, '\n')]))).toThrow(/输出超过字节上限/)
  })

  it('累计所有 ACP 事件及空增量，并在下一次提示词重置预算', () => {
    const first = [prompt(), start(), delta(0, ''), end(1), completed()]
    const unrelated = { type: 'todo/write', data: { todos: [] } }
    const firstState = createAcpValidationState(log([startTurn(), first[0]!, unrelated, ...first.slice(1)]))
    expect(firstState.prompt?.eventCount).toBe(first.length)
    expect(firstState.prompt?.eventBytes).toBe(first.reduce((sum, event) => sum + reservedLogBytes(event), 0))
    const next = [prompt(promptData(1, 2)), completed(1, 2)]
    const state = createAcpValidationState(log([startTurn(), ...first, ...next]))
    expect(state.prompt?.eventCount).toBe(2)
    expect(state.prompt?.eventBytes).toBe(next.reduce((sum, event) => sum + reservedLogBytes(event), 0))
    expect(foldAcpEvents(log([startTurn(), ...first, ...next, endTurn()]))).toHaveLength(2)
  })

  it('单次提示词事件数恰好上限可回放，增加一个空增量则拒绝', () => {
    const events: { type: string; data: unknown }[] = [prompt()]
    let remaining = ACP_PROMPT_EVENT_MAX_COUNT - 10
    let lastCount = 0
    let lastOwner = identity()
    for (let message = 0; message < 4; message++) {
      const owner = identity(1, 1, `count-${message}`)
      const count = Math.min(remaining, ACP_MESSAGE_MAX_DELTAS)
      events.push(start(owner))
      for (let index = 0; index < count; index++) events.push(delta(index, '', owner))
      events.push(end(count, 'completed', owner))
      remaining -= count
      lastCount = count
      lastOwner = owner
    }
    expect(remaining).toBe(0)
    expect(lastCount).toBeLessThan(ACP_MESSAGE_MAX_DELTAS)
    events.push(completed())
    expect(events).toHaveLength(ACP_PROMPT_EVENT_MAX_COUNT)
    const prefix = [startTurn(), ...events.slice(0, -1)]
    const state = createAcpValidationState(log(prefix))
    expect(state.prompt?.eventCount).toBe(ACP_PROMPT_EVENT_MAX_COUNT - 1)
    const finish = { ...completed(), seq: state.nextSeq, time: 1 }
    const transition = prepareAcpEvent(state, finish)
    expect(transition.next.prompt?.eventCount).toBe(ACP_PROMPT_EVENT_MAX_COUNT)
    expect(foldAcpEvents(log([startTurn(), ...events, endTurn()]))[0]?.messages).toHaveLength(4)

    const over = events.slice(0, -2)
    over.push(delta(lastCount, '', lastOwner), end(lastCount + 1, 'completed', lastOwner), completed())
    expect(() => foldAcpEvents(log([startTurn(), ...over, endTurn()]))).toThrow(/事件数量超过上限/)
  })

  it('累计完整事件信封、转义及多字节文本，恰好上限可用而超出拒绝', () => {
    const owner = identity(1, 1, 'm'.repeat(1024))
    const first = [prompt(), start(owner)]
    const chunks: ReturnType<typeof delta>[] = []
    let bytes = first.reduce((sum, event) => sum + reservedLogBytes(event), 0)
    for (let index = 0; index < ACP_MESSAGE_MAX_DELTAS; index++) {
      const chunk = delta(index, '', owner)
      const future = bytes + reservedLogBytes(chunk)
        + reservedLogBytes(end(index + 1, 'completed', owner)) + reservedLogBytes(completed())
      if (future > ACP_PROMPT_EVENT_MAX_BYTES) break
      chunks.push(chunk)
      bytes += reservedLogBytes(chunk)
    }
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.length).toBeLessThan(ACP_MESSAGE_MAX_DELTAS)
    bytes -= reservedLogBytes(chunks.pop()!)
    const count = chunks.length
    const tail = [end(count, 'completed', owner), completed()]
    const remaining = ACP_PROMPT_EVENT_MAX_BYTES - bytes - tail.reduce((sum, event) => sum + reservedLogBytes(event), 0)
    expect(remaining).toBeGreaterThanOrEqual(3)
    const prefix = [startTurn(), ...first, ...chunks.slice(0, -1)]
    const state = createAcpValidationState(log(prefix))
    const advance = (current: typeof state, event: { type: string; data: unknown }) => {
      const candidate = { ...event, seq: current.nextSeq, time: 1 }
      const transition = prepareAcpEvent(current, candidate)
      return commitAcpEvent(current, transition, candidate)
    }
    const multibyte = delta(count - 1, `${'a'.repeat(remaining - 3)}界`, owner)
    const escaped = delta(count - 1, `${'a'.repeat(remaining - 2)}\n`, owner)
    const finish = (candidate: ReturnType<typeof delta>) =>
      tail.reduce(advance, advance(state, candidate))
    expect(finish(multibyte).prompt?.eventBytes).toBe(ACP_PROMPT_EVENT_MAX_BYTES)
    expect(finish(escaped).prompt?.eventBytes).toBe(ACP_PROMPT_EVENT_MAX_BYTES)
    expect(foldAcpEvents(log([...prefix, multibyte, ...tail, endTurn()]))[0]?.completion?.outcome)
      .toBe('completed')
    const over = delta(count - 1, `${multibyte.data.text}a`, owner)
    expect(() => finish(over)).toThrow(/事件累计字节超过上限/)
    expect(() => foldAcpEvents(log([...prefix, over, ...tail, endTurn()])))
      .toThrow(/事件累计字节超过上限/)
    expect(state.prompt?.eventCount).toBe(prefix.length - 1)
  })

  it('限制消息数量和增量数量，包括空文本', () => {
    const manyMessages = Array.from({ length: ACP_PROMPT_MAX_MESSAGES }, (_, index) => {
      const owner = identity(1, 1, `message-${index}`)
      return [start(owner), end(0, 'completed', owner)]
    }).flat()
    expect(foldAcpEvents(log([startTurn(), prompt(), ...manyMessages]))[0]?.messages)
      .toHaveLength(ACP_PROMPT_MAX_MESSAGES)
    expect(() => foldAcpEvents(log([startTurn(), prompt(), ...manyMessages, start(identity(1, 1, 'extra'))])))
      .toThrow(/消息数量/)
    const deltas = Array.from({ length: ACP_MESSAGE_MAX_DELTAS }, (_, index) => delta(index, ''))
    expect(foldAcpEvents(log([startTurn(), prompt(), start(), ...deltas, end(ACP_MESSAGE_MAX_DELTAS)]))[0]?.messages[0]?.text)
      .toBe('')
    expect(() => foldAcpEvents(log([startTurn(), prompt(), start(), ...deltas, delta(ACP_MESSAGE_MAX_DELTAS, '')])))
      .toThrow(/增量数量/)
  })

  it('读取旧原生会话时不改变其消息或格式版本', () => {
    const session = Session.create(SessionId('legacy-native'))
    const answer = createAssistantMessage({ source: { provider: 'native', model: 'original' }, content: [{ type: 'text', text: '旧回答' }] })
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('assistant/message', { turn: 1, step: 1, message: answer }, { surfaceOp: 'append' })
    session.append('step/end', { turn: 1, step: 1 })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(session.header.version).toBe(0)
    expect(foldAcpEvents(session.events)).toEqual([])
    expect(session.deriveMessages()).toEqual([answer])
  })
})
