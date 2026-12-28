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
