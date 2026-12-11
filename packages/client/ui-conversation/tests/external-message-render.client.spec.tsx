// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup } from '@testing-library/react'
import { LocaleRuntime } from 'coding-client-locale/client'
import { ConversationNodeAssembler } from 'coding-client-runtime/client'
import type { ChatSnapshot, ConversationEventInput, ISession, SessionId } from 'coding-client-runtime/client'
import { SlotTestRuntime, stubSettingsScope } from 'coding-client-test-runtime'
import type { PropsRenderSlots } from 'coding-client-ui-slots'
import { apply, inject } from '../src/client/index.ts'

const SID = 'external-message-render' as SessionId
const identity = { turn: 1, promptIndex: 1, messageId: 'message-one' }

function event(seq: number, type: string, data: unknown): ConversationEventInput {
  return { event: { seq, time: 1000 + seq, type, data } as ConversationEventInput['event'], view: undefined }
}

function Root({ renderSlot }: PropsRenderSlots<'conversation' | 'details'>) {
  return <>{renderSlot('conversation', { sidebarCollapsed: false })}</>
}

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('ResizeObserver', ResizeObserverStub)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('外部消息实际对话渲染', () => {
  it('经已注册节点和对话 slot 渲染增量、中断及冷回放', async () => {
    const runtime = await SlotTestRuntime.create()
    runtime.provide('connection', { api: { settings: {} }, isLoopback: false })
    runtime.provide('remote', { $on: () => () => {} })
    runtime.provide('settingsScope', { bind: () => stubSettingsScope().scope } as never)
    runtime.provide('layout', { openDetails: vi.fn(), closeDetails: vi.fn() })
    const locale = new LocaleRuntime(runtime.ctx)
    runtime.provide('locale', locale)
    runtime.slots.installLocale(locale)
    await runtime.sessions.add({
      id: SID,
      summary: { title: '会话', displayTitle: '会话', cwd: '/project' },
      session: { loadOlder: vi.fn<ISession['loadOlder']>() },
    })
    await runtime.root.declare({
      'conversation': { kind: 'single', scope: 'session-maybe' },
      'details': { kind: 'single', scope: 'session' },
    }, Root)
    const feature = await runtime.mount({ inject: [...inject], apply })
    const assembler = new ConversationNodeAssembler(runtime.ctx.conversationEvents, runtime.ctx.conversationViews)
    const events = [
      event(1, 'turn/start', { turn: 1 }),
      event(2, 'acp/message-start', identity),
      event(3, 'acp/message-delta', { ...identity, index: 0, text: '回复 **重点' }),
      event(4, 'acp/message-delta', { ...identity, index: 1, text: '**' }),
      event(5, 'acp/message-end', { ...identity, deltaCount: 2, reason: 'interrupted' }),
      event(6, 'turn/end', { turn: 1, reason: { kind: 'completed' } }),
    ]
    assembler.replaceWindow(events.slice(0, 3), false)
    assembler.flush()
    const publish = async () => {
      const chat = assembler.snapshot('chat') as ChatSnapshot
      await runtime.sessions.updateSnapshot(SID, (draft) => { Object.assign(draft, { chat }) })
    }
    await publish()
    const view = runtime.renderRoot()
    expect(view.getByText(/回复/)).toBeTruthy()
    const row = view.container.querySelector('[data-chat-flow-kind="external-message"]')!
    expect(row.textContent).toContain('回复')
    expect(row.textContent).not.toContain('message-one')

    assembler.append(events[3]!)
    assembler.flush()
    await publish()
    expect(view.container.querySelector('[data-chat-flow-kind="external-message"]')).toBe(row)
    expect(row.querySelector('strong')?.textContent).toBe('重点')
    assembler.append(events[4]!)
    assembler.append(events[5]!)
    assembler.flush()
    await publish()
    expect(row.textContent).toContain('已停止')
    expect(row.textContent).not.toMatch(/acp|message-one|deltaCount/i)

    assembler.replaceWindow(events, false)
    assembler.flush()
    await publish()
    expect(view.getByText('重点').tagName).toBe('STRONG')
    expect(view.getByText('已停止')).toBeTruthy()
    await feature.dispose()
    expect(runtime.ctx.conversationEvents.entries().some(entry => entry.kind === 'external-message')).toBe(false)
    expect(runtime.slots.entries('conversation.chat.node').some(entry => entry.options.key === 'external-message')).toBe(false)
    await runtime.dispose()
  })
})
