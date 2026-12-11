import { Context } from '@deepseek-ai/cordis'
import { MessageId, createUserMessage } from 'coding-llm'
import SessionStore, { Session, SessionId } from 'coding-session'
import { lstat, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import JsonlSessionPersistence from 'coding-session-persistence-jsonl'
import { foldAcpEvents, parseAcpEventData } from '../src/acp-events.ts'
import { createAcpConnectionId } from '../src/execution-target.ts'

/** 只在工作区内的依赖目录创建本测试独占的临时目录。 */
async function createWorkspaceTemp(): Promise<string> {
  const workspace = await realpath(process.cwd())
  const parent = await realpath(join(workspace, 'node_modules'))
  const location = relative(workspace, parent)
  if (location === '..' || location.startsWith(`..${sep}`) || isAbsolute(location)) {
    throw new Error('测试临时目录必须位于工作区内')
  }
  return mkdtemp(join(parent, '.acp-test-tmp-'))
}

/** 只清理本测试创建的真实目录，拒绝跟随被替换的符号链接。 */
async function removeWorkspaceTemp(root: string): Promise<void> {
  const info = await lstat(root)
  if (!info.isDirectory() || info.isSymbolicLink() || await realpath(root) !== root
    || !root.startsWith(join(dirname(root), '.acp-test-tmp-'))) {
    throw new Error('拒绝清理不属于本测试的临时目录')
  }
  await rm(root, { recursive: true })
}

describe('ACP 事件的 JSONL 持久化', () => {
  it('关闭写入 Context 后冷加载五种日志事件，并对损坏顺序明确报错', async () => {
    const root = await createWorkspaceTemp()
    const writer = new Context()
    const reader = new Context()
    try {
      await writer.plugin(SessionStore)
      await writer.plugin(JsonlSessionPersistence, { root, compression: 'none' })
      const id = SessionId('acp-persistence-roundtrip')
      const session = writer.sessions.create(id)
      const userMessage = createUserMessage({
        source: { kind: 'user' }, content: [{ type: 'text', text: '请回答' }],
      })
      const prompt = parseAcpEventData('acp/prompt', {
        turn: 1, promptIndex: 1, connectionId: createAcpConnectionId('acp-channel'),
        modelId: 'vendor/model', remoteSessionId: 'remote-session',
        content: [
          { type: 'text', text: '请回答' },
          { type: 'image', attachment: {
            attachmentId: `sha256:${'a'.repeat(64)}`,
            mediaType: 'image/png', bytes: 16, width: 2, height: 2, name: '图片.png',
          } },
        ],
      })
      const identity = { turn: 1, promptIndex: 1, messageId: MessageId('local-message-1') }
      session.append('turn/start', { turn: 1 })
      session.append('user/message', userMessage, { surfaceOp: 'append' })
      session.append('acp/prompt', prompt)
      session.append('acp/message-start', identity)
      session.append('acp/message-delta', { ...identity, index: 0, text: '第一段' })
      session.append('acp/message-delta', { ...identity, index: 1, text: '🙂第二段' })
      session.append('acp/message-end', { ...identity, deltaCount: 2, reason: 'completed' })
      session.append('acp/prompt-completed', { turn: 1, promptIndex: 1, outcome: 'completed' })
      session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      const expectedEvents = session.events
      expect(await writer.sessions.flush(session)).toBe(true)
      const location = writer.sessionPersistence.locate(session.header)
      expect(location?.kind).toBe('jsonl')
      if (location === undefined) throw new Error('JSONL 持久化未提供日志位置')
      const onDisk = (await readFile(location.path, 'utf8')).trimEnd().split('\n')
        .map(line => JSON.parse(line) as { type: string; version?: number })
      expect(onDisk[0]).toMatchObject({ type: 'session', version: 0 })
      expect(onDisk.slice(1).map(event => event.type)).toEqual(expectedEvents.map(event => event.type))

      const damaged = writer.sessions.create(SessionId('acp-persistence-invalid'))
      damaged.append('turn/start', { turn: 1 })
      damaged.append('acp/prompt', prompt)
      damaged.append('acp/message-start', identity)
      damaged.append('acp/message-delta', { ...identity, index: 1, text: '缺少前序增量' })
      damaged.append('acp/message-end', { ...identity, deltaCount: 1, reason: 'completed' })
      damaged.append('acp/prompt-completed', { turn: 1, promptIndex: 1, outcome: 'completed' })
      damaged.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      expect(await writer.sessions.flush(damaged)).toBe(true)

      await writer.fiber.dispose()
      await reader.plugin(SessionStore)
      await reader.plugin(JsonlSessionPersistence, { root, compression: 'none' })
      expect(reader.sessions.get(id)).toBeUndefined()
      const loaded = await reader.sessionPersistence.load(id)
      expect(loaded.meta.version).toBe(0)
      expect(loaded.events).toEqual(expectedEvents)
      const acpEvents = loaded.events.filter(event => event.type.startsWith('acp/'))
      expect(acpEvents.map(event => event.type)).toEqual([
        'acp/prompt', 'acp/message-start', 'acp/message-delta', 'acp/message-delta',
        'acp/message-end', 'acp/prompt-completed',
      ])
      for (const event of acpEvents) {
        expect(Object.hasOwn(event, 'surfaceOp')).toBe(false)
        expect(Object.hasOwn(event, 'sourceEventSeqs')).toBe(false)
        expect(Object.hasOwn(event, 'ignorable')).toBe(false)
      }
      expect(foldAcpEvents(loaded.events)).toEqual([{
        seq: 2, prompt,
        completion: { seq: 7, outcome: 'completed' },
        messages: [{ ...identity, startSeq: 3, endSeq: 6, text: '第一段🙂第二段', status: 'completed' }],
      }])
      const restored = Session.create(id, loaded.events, loaded.meta)
      expect(restored.header.version).toBe(0)
      expect(restored.deriveMessages()).toEqual([userMessage])
      expect(loaded.events.some(event => [
        'assistant/chunk', 'assistant/message', 'tool/call', 'tool/result', 'step/start', 'step/end',
        'request/header', 'request/context',
      ].includes(event.type))).toBe(false)

      const invalid = await reader.sessionPersistence.load(damaged.id)
      expect(() => foldAcpEvents(invalid.events)).toThrow(/增量顺序/)
    } finally {
      try {
        await reader.fiber.dispose()
      } finally {
        try {
          await writer.fiber.dispose()
        } finally {
          await removeWorkspaceTemp(root)
        }
      }
    }
  })
})
