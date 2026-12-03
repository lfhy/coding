// @vitest-environment jsdom
// ConversationController scope addressing over the runtime's real scope tag:
// TestSessions mints tagged scopes through the production createScope, so the
// service's scopeOf/binding path runs against production resolution (no local
// tag probe).
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { AttachmentId } from 'coding-attachment'
import { makeTranslate, SlotTestRuntime } from 'coding-client-test-runtime'
import { EMPTY_CHAT_SNAPSHOT } from 'coding-client-runtime/client'
import type {
  ConversationSnapshot, QueuedMessage, SessionFace, TurnLocation,
} from 'coding-client-runtime/client'
import { ComposerBlockRegistry } from '../src/client/input/blocks.ts'
import { InputHub } from '../src/client/input/hub.ts'
import { ConversationController, UnsupportedImageMediaTypeError } from '../src/client/service.ts'
import { zh } from '../src/client/locales.ts'

async function bench(readAttachment?: SessionFace['readAttachment'], snapshot?: Partial<ConversationSnapshot>) {
  const runtime = await SlotTestRuntime.create()
  const prompt = vi.fn(() => Promise.resolve({ ok: true as const, value: { accepted: true as const } }))
  const updateQueue = vi.fn(() => Promise.resolve({ ok: true as const, value: { accepted: true as const } }))
  const cancel = vi.fn(() => Promise.resolve({ ok: true as const, value: { accepted: true as const } }))
  const loadOlder = vi.fn(() => Promise.resolve())
  await runtime.sessions.add({
    id: 's1',
    ...(snapshot === undefined ? {} : { snapshot }),
    session: { prompt, updateQueue, cancel, loadOlder, ...(readAttachment === undefined ? {} : { readAttachment }) },
  })
  // config.input is required (the apply shares its hub with the inject
  // factories); the bench passes its own instance explicitly.
  const hub = new InputHub(runtime.ctx, makeTranslate(zh, {}))
  const fiber = runtime.ctx.plugin(ConversationController, {
    input: hub,
    blocks: new ComposerBlockRegistry(),
    focusInput: (id) => { hub.requestFocus(id) },
  })
  await fiber.await()
  const root = runtime.ctx.get('conversation') as ConversationController
  const scoped = runtime.sessions.scope('s1')!.get('conversation') as ConversationController
  const shell = hub.shellFor(runtime.sessions.binding('s1')!)
  return { runtime, fiber, root, scoped, hub, shell, prompt, updateQueue, cancel, loadOlder }
}

/** 失败轮次重发的快照：轮次 1 的开头用户消息是 seq 6，seq 20 属于后面的排队消息。 */
function retryChat(): Partial<ConversationSnapshot> {
  const attachment = {
    attachmentId: AttachmentId('image-1'),
    mediaType: 'image/png' as const,
    bytes: 1,
    width: 1,
    height: 1,
    name: '截图.png',
  }
  const userNode = (seq: number, content: readonly unknown[]) => ({
    key: `user:${seq}`,
    kind: 'user',
    id: `user-${seq}`,
    target: 'chat',
    anchorSeq: seq,
    visibility: 'visible',
    location: { kind: 'session' },
    data: { kind: 'user', seq, time: seq, content, source: { kind: 'user' } },
  })
  // Host 先写 turn/start（seq 5），认领的提示词随后落在该轮内（seq 6）；
  // seq 20 是后面轮次里才认领的排队消息，不属于这次失败。
  // 推理块不属于可重发的用户输入，图片保留附件名。
  const opener = userNode(6, [
    { type: 'text', text: '再来一次' },
    { type: 'reasoning', text: '不该被重发的推理' },
    { type: 'image', attachment },
  ])
  const queued = userNode(20, [{ type: 'text', text: '排队里的下一条' }])
  const nodes = [opener, queued]
  const turn: TurnLocation = {
    turn: 1,
    status: 'closed',
    steps: [],
    start: { seq: 5 } as never,
    end: { seq: 9 } as never,
    data: { get: () => undefined },
  }
  return {
    chat: {
      ...EMPTY_CHAT_SNAPSHOT,
      order: nodes.map(node => node.key),
      nodes: {
        get: key => nodes.find(node => node.key === key),
        values: () => nodes,
      },
      timeline: { turnOrder: [1], turns: new Map([[1, turn]]) },
    },
  } as Partial<ConversationSnapshot>
}

/** 轮次 1 由另一会话投递的消息开启：这条消息不是人类在本会话写下的提示词。 */
function relayChat(): Partial<ConversationSnapshot> {
  const relayed = {
    key: 'user:6',
    kind: 'user',
    id: 'user-6',
    target: 'chat',
    anchorSeq: 6,
    visibility: 'visible',
    location: { kind: 'session' },
    data: {
      kind: 'user',
      seq: 6,
      time: 6,
      content: [{ type: 'text', text: '检查失败的测试' }],
      source: { kind: 'coordinator', form: 'relay', senderSessionId: 'parent-1' },
      relaySender: 'parent-1',
    },
  }
  const nodes = [relayed]
  const turn: TurnLocation = {
    turn: 1,
    status: 'closed',
    steps: [],
    start: { seq: 5 } as never,
    end: { seq: 9 } as never,
    data: { get: () => undefined },
  }
  return {
    chat: {
      ...EMPTY_CHAT_SNAPSHOT,
      order: nodes.map(node => node.key),
      nodes: {
        get: key => nodes.find(node => node.key === key),
        values: () => nodes,
      },
      timeline: { turnOrder: [1], turns: new Map([[1, turn]]) },
    },
  } as Partial<ConversationSnapshot>
}

describe('ConversationController', () => {
  it('公开聚焦动作只通知已装载会话，不触发发送或草稿变更', async () => {
    const b = await bench()
    b.shell.setDraft('preserved')
    b.root.focusInput('s1' as never)
    b.root.focusInput('s1' as never)
    expect(b.shell.focusRequest.getSnapshot()).toBe(2)
    expect(b.shell.snapshot.draft).toBe('preserved')
    expect(b.prompt).not.toHaveBeenCalled()
    expect(() => { b.root.focusInput('missing' as never) }).toThrow('not loaded')
    b.runtime.sessions.clear()
    expect(() => { b.root.focusInput('s1' as never) }).toThrow('not current')
    await b.runtime.sessions.remove('s1')
    expect(() => { b.root.focusInput('s1' as never) }).toThrow('not loaded')
    await b.runtime.dispose()
  })
  it('routes operations through the public Session binding', async () => {
    const b = await bench()
    await b.scoped.send('hello')
    await b.scoped.updateQueue('item-1' as never, { kind: 'remove' })
    await b.scoped.cancel()
    await b.scoped.loadOlder()
    expect(b.prompt).toHaveBeenCalledWith([{ type: 'text', text: 'hello' }], 'queue')
    expect(b.updateQueue).toHaveBeenCalledWith('item-1', { kind: 'remove' })
    expect(b.cancel).toHaveBeenCalledOnce()
    expect(b.loadOlder).toHaveBeenCalledOnce()
    await b.runtime.dispose()
  })

  it('folds Session business failures into callback rejections', async () => {
    const b = await bench()
    b.prompt.mockResolvedValueOnce({ ok: false, error: { code: 'agent-busy', message: 'busy', details: {} } } as never)
    await expect(b.scoped.send('x')).rejects.toThrow('conversation.send failed: agent-busy: busy')
    b.cancel.mockResolvedValueOnce({ ok: false, error: { code: 'internal', message: 'nope', details: {} } } as never)
    await expect(b.scoped.cancel()).rejects.toThrow('conversation.cancel failed: internal: nope')
    b.updateQueue.mockResolvedValueOnce({
      ok: false, error: { code: 'internal', message: 'broken', details: {} },
    } as never)
    await expect(b.scoped.updateQueue('item-1' as never, { kind: 'steer' }))
      .rejects.toThrow('conversation.updateQueue failed: internal: broken')
    await b.runtime.dispose()
  })

  it('treats strict-steer races as converged Queue delivery', async () => {
    const b = await bench()
    b.updateQueue.mockResolvedValueOnce({
      ok: false, error: { code: 'steer-unavailable', message: 'closed', details: {} },
    } as never)
    await expect(b.scoped.updateQueue('item-1' as never, { kind: 'steer' })).resolves.toBeUndefined()
    b.updateQueue.mockResolvedValueOnce({
      ok: false, error: { code: 'queue-item-not-found', message: 'claimed', details: {} },
    } as never)
    await expect(b.scoped.updateQueue('item-2' as never, { kind: 'steer' })).resolves.toBeUndefined()
    b.updateQueue.mockResolvedValueOnce({
      ok: false, error: { code: 'queue-item-not-found', message: 'claimed', details: {} },
    } as never)
    await expect(b.scoped.updateQueue('item-3' as never, { kind: 'remove' }))
      .rejects.toThrow('conversation.updateQueue failed: queue-item-not-found: claimed')
    await b.runtime.dispose()
  })

  it('releases draft previews when their session scope is disposed', async () => {
    const b = await bench()
    const created = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:draft-1')
    const revoked = vi.spyOn(URL, 'revokeObjectURL').mockReturnValue(undefined)
    try {
      const [attachment] = b.root.createDraftImages([
        new File([new Uint8Array(4)], 'a.png', { type: 'image/png' }),
      ])
      if (attachment === undefined) throw new Error('draft attachment missing')
      b.root.input.for(b.runtime.sessions.scope('s1')!).addImages([attachment.id])
      await b.runtime.sessions.remove('s1')
      expect(b.root.draftImages([attachment.id])).toEqual([])
      expect(revoked).toHaveBeenCalledWith('blob:draft-1')
    } finally {
      created.mockRestore()
      revoked.mockRestore()
    }
    await b.runtime.dispose()
  })

  it('validates every MIME type before allocating previews', async () => {
    const b = await bench()
    const created = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:preview')
    expect(() => b.root.createDraftImages([
      new File([Uint8Array.of(1)], 'valid.png', { type: 'image/png' }),
      new File([Uint8Array.of(2)], 'invalid.svg', { type: 'image/svg+xml' }),
    ])).toThrow(UnsupportedImageMediaTypeError)
    expect(created).not.toHaveBeenCalled()
    created.mockRestore()
    await b.runtime.dispose()
  })

  it('invalidates pending historical image loads when the rendered session is released', async () => {
    const read = Promise.withResolvers<Awaited<ReturnType<SessionFace['readAttachment']>>>()
    const b = await bench(() => read.promise)
    const sessionId = b.runtime.sessions.behavior('s1').sessionId
    const attachment = {
      attachmentId: AttachmentId('image-1'), mediaType: 'image/png', bytes: 1, width: 1, height: 1,
    } as const
    const pending = b.root.resolveImage(sessionId, attachment)
    b.root.releaseSessionImages(sessionId)
    read.resolve({ ok: true, value: { attachment, data: Uint8Array.of(1) } })
    await expect(pending).rejects.toThrow('historical image scope was released')
    await b.runtime.dispose()
  })

  it('resends the failed turn opening user message with its images', async () => {
    const attachment = {
      attachmentId: AttachmentId('image-1'),
      mediaType: 'image/png',
      bytes: 1,
      width: 1,
      height: 1,
      name: '截图.png',
    }
    const b = await bench(
      () => Promise.resolve({ ok: true, value: { attachment, data: Uint8Array.of(1, 2) } } as never),
      retryChat(),
    )
    await b.scoped.retryTurn(1)
    expect(b.prompt).toHaveBeenCalledWith([
      { type: 'text', text: '再来一次' },
      { type: 'image', mediaType: 'image/png', data: 'AQI=', name: '截图.png' },
    ], 'queue')
    // Business failures fold into the callback rejection like send.
    b.prompt.mockResolvedValueOnce({ ok: false, error: { code: 'agent-busy', message: 'busy', details: {} } } as never)
    await expect(b.scoped.retryTurn(1)).rejects.toThrow('conversation.retryTurn failed: agent-busy: busy')
    await b.runtime.dispose()
  })

  it('rejects a resend it cannot rebuild instead of sending partial content', async () => {
    const empty = await bench()
    await expect(empty.scoped.retryTurn(1)).rejects.toThrow(/has no user message in the loaded window/)
    expect(empty.prompt).not.toHaveBeenCalled()
    await empty.runtime.dispose()
    const missing = await bench(
      () => Promise.resolve({ ok: false, error: { code: 'attachment-error', message: 'gone', details: {} } } as never),
      retryChat(),
    )
    await expect(missing.scoped.retryTurn(1)).rejects.toThrow('conversation.retryTurn: attachment-error: gone')
    expect(missing.prompt).not.toHaveBeenCalled()
    await missing.runtime.dispose()
  })

  it('never resends a message another session delivered as the turn prompt', async () => {
    const relayed = await bench(undefined, relayChat())
    await expect(relayed.scoped.retryTurn(1)).rejects.toThrow(/has no user message in the loaded window/)
    expect(relayed.prompt).not.toHaveBeenCalled()
    await relayed.runtime.dispose()
  })

  it('fails loudly from the root scope, on an unbound session, or without SessionRuntime', async () => {
    const b = await bench()
    await expect(b.root.send('x')).rejects.toThrow(/requires a session scope/)
    await b.runtime.sessions.remove('s1')
    await expect(b.scoped.send('x')).rejects.toThrow(/resolved no binding/)
    await b.runtime.dispose()
    // No SessionRuntime at all: a bare context (the runtime always provides one).
    const bare = new Context()
    await bare.plugin(ConversationController, {
      input: new InputHub(bare, makeTranslate(zh, {})),
      blocks: new ComposerBlockRegistry(),
    }).await()
    const orphan = bare.get('conversation') as ConversationController
    await expect(orphan.send('x')).rejects.toThrow(/sessions service unavailable/)
  })
})

describe('InputHub queue steering (empty-draft accelerated Enter)', () => {
  const row = (id: string): QueuedMessage => ({
    id: id as never,
    messageId: `message-${id}` as never,
    placement: 'queued',
    content: [{ type: 'text', text: id }],
    preview: id,
    text: id,
  })

  it('steers every queued row in FIFO order and leaves steering rows alone', async () => {
    const b = await bench()
    await b.runtime.sessions.updateSnapshot('s1', (draft) => {
      draft.queue = [row('q-1'), { ...row('q-2'), placement: 'steering' }, row('q-3')]
    })
    b.shell.steerQueue()
    await vi.waitFor(() => {
      expect(b.updateQueue).toHaveBeenCalledTimes(2)
    })
    expect(b.updateQueue).toHaveBeenNthCalledWith(1, 'q-1', { kind: 'steer' })
    expect(b.updateQueue).toHaveBeenNthCalledWith(2, 'q-3', { kind: 'steer' })
    expect(b.shell.notices.getSnapshot()).toBeNull()
    await b.runtime.dispose()
  })

  it('converges silently when the turn closes or a row is claimed mid-steer', async () => {
    const b = await bench()
    await b.runtime.sessions.updateSnapshot('s1', (draft) => {
      draft.queue = [row('q-1'), row('q-2')]
    })
    // The turn closes before the second row: the flush stops, silently.
    b.updateQueue.mockResolvedValueOnce({
      ok: false, error: { code: 'steer-unavailable', message: 'closed', details: {} },
    } as never)
    b.shell.steerQueue()
    await vi.waitFor(() => { expect(b.updateQueue).toHaveBeenCalledTimes(1) })
    expect(b.shell.notices.getSnapshot()).toBeNull()

    // A row the host already claimed (e.g. a repeated empty-draft chord):
    // the duplicate strict steer is a silent no-op.
    await b.runtime.sessions.updateSnapshot('s1', (draft) => {
      draft.queue = [row('q-3')]
    })
    b.updateQueue.mockResolvedValueOnce({
      ok: false, error: { code: 'queue-item-not-found', message: 'claimed', details: {} },
    } as never)
    b.shell.steerQueue()
    await vi.waitFor(() => { expect(b.updateQueue).toHaveBeenCalledTimes(2) })
    expect(b.shell.notices.getSnapshot()).toBeNull()
    await b.runtime.dispose()
  })

  it('surfaces one notice on a genuine steer failure and stops', async () => {
    const b = await bench()
    await b.runtime.sessions.updateSnapshot('s1', (draft) => {
      draft.queue = [row('q-1'), row('q-2')]
    })
    b.updateQueue.mockResolvedValueOnce({
      ok: false, error: { code: 'internal', message: 'broken', details: {} },
    } as never)
    b.shell.steerQueue()
    await vi.waitFor(() => {
      expect(b.shell.notices.getSnapshot()).toEqual(
        expect.objectContaining({ level: 'error', text: '插话发送失败，请重试。' }),
      )
    })
    expect(b.updateQueue).toHaveBeenCalledTimes(1)
    await b.runtime.dispose()
  })

  it('no-ops without queued rows', async () => {
    const b = await bench()
    b.shell.steerQueue()
    expect(b.updateQueue).not.toHaveBeenCalled()
    await b.runtime.dispose()
  })
})
