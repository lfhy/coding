/** 用 Coding 的原始序号和真实持久化后端验证官方 v4 投影。 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { createMessage, createUserMessage } from 'coding-llm'
import { foldAcpEvents } from 'coding-agent'
import SessionStore, { Session, SessionId, type SessionEvent } from 'coding-session'
import Jsonl from 'coding-session-persistence-jsonl'
import Sqlite from 'coding-session-persistence-sqlite'
import { CODING_EVENTS, readCodingRecord, verifyCodingRecords } from '../src/kernel-records.ts'
import { readKernelArtifact, restoreKernelHistory } from '../src/kernel-history.ts'
import { textResponse } from './mock-adapter.ts'

const turn = { turn: 1 }
const step = { ...turn, step: 1 }
const result = { ...turn, reason: { kind: 'completed' } } as const
const image = { attachmentId: 'original', width: 24, height: 32, mediaType: 'image/png', bytes: 512 } as const
const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '继续' }] })
const model = { provider: 'local', model: 'global:kimi-k3.2-flash' }
const target = { kind: 'acp', connectionId: 'test-acp', modelId: 'example' }
const prompt = { ...turn, promptIndex: 1 }
const identity = { ...prompt, messageId: 'acp-1' }

function log(id: string, rows: readonly (readonly [string, unknown, object?])[]) {
  const events = rows.map(([type, data, fields], seq) => ({ type, seq, data, time: 1000 + seq, ...fields }))
  return Session.create(SessionId(id), events as unknown as SessionEvent[])
}

function acp() {
  return log('external', [
    ['agent/execution-target', { target }], ['turn/start', turn], ['user/message', message, { surfaceOp: 'append' }],
    ['acp/prompt', { ...prompt, connectionId: target.connectionId, modelId: target.modelId,
      remoteSessionId: 'remote-id', content: message.content }],
    ['acp/message-start', identity],
    ['acp/message-delta', { ...identity, text: '保留原内容', index: 0 }],
    ['acp/message-end', { ...identity, deltaCount: 1, reason: 'completed' }],
    ['acp/prompt-completed', { ...prompt, outcome: 'completed' }],
    ['turn/end', result],
  ])
}

function native() {
  const attachment = { ...image, attachmentId: 'image-1' }
  const first = { ...message, content: [{ type: 'image', attachment }] }
  const answer = createMessage({ role: 'assistant', source: { kind: 'model', ...model }, content: [{ type: 'text', text: '完成' }] })
  const chunks = textResponse('完成')
  return log('native', [
    ['fast-mode/change', { enabled: true }], ['turn/start', turn], ['step/start', step],
    ['user/message', first, { surfaceOp: 'append' }],
    ['vision/request', { ...model, sourceSeq: 3, attachment, system: '描述', promptVersion: 1, maxTokens: 128 }],
    ['vision/description', { ...model, sourceSeq: 3, attachments: [attachment], requestSeqs: [4],
      prompt: '描述', promptVersion: 1, descriptions: ['画布'] }],
    ['user/message', message, { surfaceOp: { op: 'replace', start: 3, end: 3 }, sourceEventSeqs: [3, 5] }],
    ['request/header', { header: { config: model, system: '测试' }, reason: 'initial' }],
    ...chunks.map(chunk => ['assistant/chunk', { ...step, chunk }] as const),
    ['assistant/message', { ...step, message: answer, usage: { inputTokens: 10, outputTokens: 2 } }, {
      surfaceOp: 'append', sourceEventSeqs: chunks.map((_, index) => index + 8),
    }],
    ['status/set', { turn: 1, text: '处理中' }],
    ['step/end', step], ['turn/end', result],
    ['image-gen/created', { item: { ...image, id: String(12 + chunks.length), prompt: '', model: 'import', createdAt: 1000 } }],
    ['image-gen/canvas', { revision: 1, state: { version: 1, nodes: [
      { type: 'image', id: 'n1', imageId: String(12 + chunks.length), x: 0, y: 0, width: 24, height: 32 },
    ] } }],
    ['ppt/project-opened', { sessionId: 'native', dir: '文档' }],
    ['status/set', { turn: 1, text: null }],
  ])
}

describe('Coding 会话与 dsh 内核', () => {
  it('十三类扩展无损往返，官方流式合并和来源重排不改变 Coding 序号', () => {
    const types = new Set<string>()
    for (const session of [native(), acp()]) {
      const original = JSON.stringify(session.events)
      const artifact = restoreKernelHistory(session.header, session.events)
      expect(artifact.header.version).toBe(4)
      const restored = readKernelArtifact(artifact)
      verifyCodingRecords(session.events, restored.events)
      expect(restored).toEqual(artifact)
      for (const event of restored.events) {
        const decoded = readCodingRecord(event)
        if (decoded) {
          types.add(decoded.type)
          expect(decoded).toEqual(session.events[decoded.seq])
          expect(event.ignorable).toBe(true)
          expect(event.surfaceOp).toBeUndefined()
        }
      }
      expect(JSON.stringify(session.events)).toBe(original)
      if (session.id === 'external') {
        expect(restored.events.some(row => row.type === 'step/start')).toBe(false)
        const replay = restored.events.map(event => readCodingRecord(event) ?? event)
        expect(foldAcpEvents(replay)).toEqual(foldAcpEvents(session.events))
      } else {
        expect(restored.events.some(row => row.type === 'assistant/chunk')).toBe(false)
        const replacement = restored.events.filter(row => row.type === 'user/message').at(-1)!
        const source = restored.events.find(row => readCodingRecord(row)?.type === 'vision/description')!
        expect(replacement.sourceEventSeqs).toContain(source.seq)
        expect(source.seq).not.toBe(5)
      }
    }
    expect([...types].sort()).toEqual([...CODING_EVENTS].sort())
  })

  it('重跑标记只允许引用此前的用户消息，其他未知来源字段仍交由内核拒绝', () => {
    const history = (source: unknown) => log('retry', [
      ['turn/start', turn], ['step/start', step],
      ['user/message', message, { surfaceOp: 'append' }],
      ['user/message', { ...message, source }, { surfaceOp: { op: 'replace', start: 2, end: 2 }, sourceEventSeqs: [2] }],
      ['request/header', { header: { config: model }, reason: 'initial' }],
      ['step/end', step], ['turn/end', result],
    ])
    for (const retry of [
      null, { turn: 0, replaceSeq: 2 }, { turn: 1, replaceSeq: 3 }, { turn: 1, replaceSeq: 1 },
      { turn: 1, replaceSeq: 2, unexpected: true },
    ]) {
      const session = history({ kind: 'user', retry })
      expect(() => restoreKernelHistory(session.header, session.events)).toThrow(/重跑标记|重跑目标/)
    }
    const extra = history({ kind: 'user', retry: { turn: 1, replaceSeq: 2 }, unknown: 'value' })
    expect(() => restoreKernelHistory(extra.header, extra.events)).toThrow(/unknown/)
  })

  it('摘要的推理档位和保留重点留在原日志，重新打开时检查点仍能替换历史', () => {
    const owner = { compactionId: 'summary-id', turn: null }
    const summary = [{ type: 'text', text: '检查点' }]
    const history = (extra: object) => log('compact', [
      ['turn/start', turn], ['step/start', step],
      ['user/message', message, { surfaceOp: 'append' }],
      ['request/header', { header: { config: model }, reason: 'initial' }],
      ['step/end', step], ['turn/end', result],
      ['compaction/start', owner],
      ['compaction/summary', {
        ...model, compactionId: owner.compactionId, summary, maxTokens: 8192,
        shadowedRange: { start: 2, end: 2 }, shadowedSeqs: [2], shadowedTokenCount: 12, ...extra,
      }],
      ['user/message', {
        ...message, content: summary, source: { kind: 'plugin', plugin: 'compact', compactionId: owner.compactionId },
      }, { surfaceOp: { op: 'replace', start: 2, end: 2 }, sourceEventSeqs: [6, 7, 2] }],
      ['compaction/end', owner],
    ])
    const extra = { reasoningEffort: 'off', focus: '保留待办' }
    const session = history(extra)
    const restored = readKernelArtifact(restoreKernelHistory(session.header, session.events))
    expect(session.events[7]?.data).toMatchObject(extra)
    expect(restored.events.find(event => event.type === 'compaction/summary')?.data).toMatchObject({ summary, maxTokens: 8192 })
    expect(restored.events.filter(event => event.type === 'user/message').at(-1)?.surfaceOp).toMatchObject({ op: 'replace' })
    for (const invalid of [{ reasoningEffort: '' }, { focus: 1 }, { unknown: true }]) {
      const bad = history(invalid)
      expect(() => restoreKernelHistory(bad.header, bad.events)).toThrow(/推理档位|保留重点|unknown/)
    }
  })

  it('工具的原生语法与 JSON 参数随请求头一同保留，其他语法和额外字段仍会被拒绝', () => {
    const inputFormat = { type: 'grammar', syntax: 'lark', definition: 'start: /.+/', description: '原生参数' }
    const tool = { name: 'edit', description: '修改文件', parameters: { type: 'object' }, inputFormat }
    const session = log('grammar', [
      ['turn/start', turn], ['step/start', step],
      ['request/header', { header: { config: model, system: '编辑', tools: [tool] }, reason: 'initial' }],
      ['step/end', step], ['turn/end', result],
    ])
    const restored = readKernelArtifact(restoreKernelHistory(session.header, session.events))
    expect(restored.events.find(row => row.type === 'request/header')?.data).toMatchObject({ header: { tools: [tool] } })
    for (const malformed of [{ syntax: 'other' }, { definition: '' }, { extra: true }]) {
      const events = structuredClone(session.events)
      const row = events.find(event => event.type === 'request/header')!
      Object.assign(row.data.header.tools![0]!.inputFormat!, malformed)
      expect(() => restoreKernelHistory(session.header, events)).toThrow(/inputFormat/)
    }
  })

  it('旧消息先于首个步骤且已有标题时，标题仍引用同一条输入，原始顺序不变', () => {
    const early = log('early', [
      ['turn/start', turn], ['user/message', message, { surfaceOp: 'append' }],
      ['session/title', { title: '旧标题', messageSeqs: [1], source: { kind: 'fallback' } }],
      ['step/start', step], ['step/end', step], ['turn/end', result],
    ])
    const view = restoreKernelHistory(early.header, early.events)
    const input = view.events.find(row => row.type === 'user/message')
    const title = view.events.find(row => row.type === 'session/title')
    expect(title?.data).toMatchObject({ messageSeqs: [input?.seq] })
    expect(input?.data).toMatchObject({ id: message.id })
    expect(early.events[1]?.type).toBe('user/message')
    expect(early.events[2]?.data).toMatchObject({ messageSeqs: [1] })
  })

  it('原有标题和扩展事件可用于分支，继承边界按合并流式分片后的坐标定位', () => {
    const original = native()
    const id = SessionId('child')
    const prefix = original.events.slice(0, -1)
    const child = Session.create(id, prefix, {
      ...original.header, id, parentSession: original.id, seedLength: prefix.length,
    })
    const view = restoreKernelHistory(child.header, child.events)
    expect(view.header.isSeeded).toBe(true)
    expect(view.events[view.inheritedEventCount]).toMatchObject({ type: 'session/end-seed', data: { inherited: true } })
    expect(readKernelArtifact(view)).toEqual(view)
    verifyCodingRecords(child.events, view.events)
  })

  it('发现错误的图片请求引用时报告原始事件序号，不能只根据附件数量恢复', () => {
    const original = native()
    const rows = JSON.parse(JSON.stringify(original.events)) as SessionEvent[]
    const description = rows[5]
    if (!description) throw new Error('缺少测试记录')
    Object.assign(description.data, { requestSeqs: [1] })
    expect(() => restoreKernelHistory(original.header, rows)).toThrow(/vision\/description.*seq 5/)
  })

  it('不放开未知事件，不接受丢失、伪造、损坏或版本不符的插件事实', () => {
    const source = native()
    const artifact = restoreKernelHistory(source.header, source.events)
    expect(() => { verifyCodingRecords(source.events, artifact.events.slice(1)) }).toThrow(/记录/)
    for (const data of [{ version: 2 }, { type: 'other' }, { value: { enabled: 'true' } }]) {
      const entry = artifact.events[0]!
      expect(() => readCodingRecord({ ...entry, data: { ...entry.data as object, ...data } })).toThrow()
    }
    const unknown = log('unknown', [['not-supported/fact', {}]])
    expect(() => restoreKernelHistory(unknown.header, unknown.events)).toThrow(/unknown/)
    const malformed = log('malformed', [['fast-mode/change', { enabled: 'false' }]])
    expect(() => restoreKernelHistory(malformed.header, malformed.events)).toThrow(/fast-mode/)
    const events = acp().events.map(item => item.type === 'acp/message-delta'
      ? { ...item, data: { ...item.data, index: 5 } } : item)
    expect(() => restoreKernelHistory(acp().header, events)).toThrow(/增量/)
  })

  for (const storage of ['jsonl', 'sqlite'] as const) {
    it(`${storage} 冷启动恢复、投影和续写均不重写旧记录`, async () => {
      const root = await mkdtemp(join(tmpdir(), 'coding-kernel-'))
      async function open() {
        const ctx = new Context()
        await ctx.plugin(SessionStore)
        if (storage === 'jsonl') await ctx.plugin(Jsonl, { root })
        else await ctx.plugin(Sqlite, { path: join(root, 'test.sqlite') })
        return ctx
      }
      const sessions = [native(), acp()]
      let ctx = await open()
      try {
        for (const session of sessions) {
          await ctx.sessionPersistence.create(session.header)
          await ctx.sessionPersistence.append(session.id, session.events)
        }
        await ctx.fiber.dispose()
        ctx = await open()
        for (const session of sessions) {
          const { meta, events } = await ctx.sessionPersistence.load(session.id)
          const artifact = restoreKernelHistory(meta, events)
          expect(artifact.header.version).toBe(4)
          const next = Session.create(session.id, events, meta)
          const title = next.append('session/title', { title: '续写', messageSeqs: [], source: { kind: 'user' } })
          await ctx.sessionPersistence.append(session.id, [title])
        }
        await ctx.fiber.dispose()
        ctx = await open()
        for (const session of sessions) {
          const { meta, events } = await ctx.sessionPersistence.load(session.id)
          expect(meta.version).toBe(0)
          expect(events.slice(0, -1)).toEqual(session.events)
          expect(events.at(-1)?.type).toBe('session/title')
          expect(restoreKernelHistory(meta, events).events.at(-1)?.type).toBe('session/title')
        }
      } finally {
        await ctx.fiber.dispose()
        await rm(root, { force: true, recursive: true })
      }
    })
  }
})
