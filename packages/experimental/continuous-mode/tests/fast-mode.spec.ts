import { Context } from '@deepseek-ai/cordis'
import Invariants from 'coding-invariants'
import SessionStore, { Session, SessionId } from 'coding-session'
import { describe, expect, it } from 'vitest'
import { FastMode } from '../src/fast-mode.ts'
import * as companion from '../src/invariant.ts'

describe('快速模式的会话状态', () => {
  it('空白预览不会固化偏好，手动关闭后以会话日志为准', () => {
    const mode = new FastMode()
    const session = Session.create(SessionId('preview'))
    expect(mode.enabled(session, false)).toBe(false)
    expect(mode.enabled(session, true)).toBe(true)
    expect(session.events).toHaveLength(0)
    mode.set(session, false, true)
    expect(new FastMode().enabled(Session.create(session.id, session.events), true)).toBe(false)
    expect(session.events).toMatchObject([{ type: 'fast-mode/change', data: { enabled: false } }])
  })

  it('选择只记录一次，恢复后保留开关，不添加对话消息或影响其他会话', () => {
    const mode = new FastMode()
    const session = Session.create(SessionId('fast'))
    expect(mode.enabled(session)).toBe(false)
    mode.set(session, true)
    mode.set(session, true)
    expect(session.events).toHaveLength(1)
    expect(session.events[0]).toMatchObject({ type: 'fast-mode/change', data: { enabled: true } })
    expect(session.deriveMessages()).toEqual([])
    expect(mode.enabled(Session.create(SessionId('other')))).toBe(false)

    const restored = Session.create(session.id, session.events)
    expect(mode.enabled(restored)).toBe(true)
    mode.set(restored, false)
    expect(new FastMode().enabled(Session.create(session.id, restored.events))).toBe(false)
    expect(mode.enabled(session)).toBe(true)
  })

  it('恢复异常开关值时拒绝解释为开启', () => {
    const session = Session.create(SessionId('invalid'))
    session.append('fast-mode/change', { enabled: 'false' as unknown as boolean })
    expect(() => new FastMode().enabled(session)).toThrow('fast-mode/change at seq 0 requires a boolean enabled')
  })

  it('校验加载前的选择和实时追加的事件', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(SessionStore)
      const first = ctx.sessions.create()
      first.append('fast-mode/change', { enabled: true })
      await ctx.plugin(Invariants, { enabled: true })
      await ctx.plugin(companion)
      const second = ctx.sessions.create()
      second.append('fast-mode/change', { enabled: false })
      expect(() => second.append('fast-mode/change', { enabled: 1 as unknown as boolean }))
        .toThrow('fast-mode/change at seq 1 requires a boolean enabled')
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
