import { describe, expect, it, vi } from 'vitest'
import { apply, inject } from '../src/client/index.ts'

interface Entry {
  id?: string
  key?: string
  order?: number
  locale?: string
  inject?: () => Record<string, unknown>
}

describe('ui-video-editor registration', () => {
  it('注册外侧入口与独立页面，并为新空白会话选择视频模式', async () => {
    const entries: Entry[] = []
    const register = vi.fn((options: Entry) => { entries.push(options); return () => {} })
    const localeRegister = vi.fn((_namespace: string) => () => {})
    const select = vi.fn(async () => ({ result: { ok: true as const, value: { agentPreset: 'video' } } }))
    const open = vi.fn()
    const noteAgentPreset = vi.fn()
    const connectHome = vi.fn(async () => 'session-video' as const)
    const togglePage = vi.fn()
    const setPageAssistant = vi.fn()
    const closePage = vi.fn()
    const ctx = {
      effect: (install: () => unknown) => { install() },
      get: () => ({ api: { agentPresets: { select } } }),
      locale: { register: localeRegister },
      slots: { inject: (_name: string, install: () => unknown) => { install() }, register },
      sessions: {
        list: { getSnapshot: () => ({ current: undefined, byId: { 'session-video': { blank: true } } }) },
        open, noteAgentPreset,
      },
      workspaces: {
        connectHome,
        connectWorkspace: vi.fn(async () => 'session-workspace' as const),
        list: { getSnapshot: () => ({ items: [] }) },
      },
      layout: { page: { getSnapshot: () => null }, togglePage, setPageAssistant, closePage },
    }
    apply(ctx as never)

    expect(inject).toEqual(['slots', 'locale', 'layout', 'sessions', 'workspaces', 'connection'])
    expect(localeRegister.mock.calls[0]?.[0]).toBe('video-editor')
    expect(entries[0]).toMatchObject({ id: 'video-editor', order: 15, locale: 'video-editor' })
    expect(entries[1]).toMatchObject({ key: 'video-editor', locale: 'video-editor' })

    const navigation = entries[0]?.inject?.() as { openVideo: () => Promise<void> }
    await navigation.openVideo()
    expect(connectHome).toHaveBeenCalledOnce()
    expect(select).not.toHaveBeenCalled()
    expect(noteAgentPreset).not.toHaveBeenCalled()
    expect(open).toHaveBeenCalledWith('session-video')
    expect(togglePage).toHaveBeenCalledWith('video-editor', 'session-video', undefined)
    expect(setPageAssistant).toHaveBeenCalledWith(false)
  })
})
