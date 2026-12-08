// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nativeDesktopOverlay, parseDesktopOverlayEvent } from '../src/desktop-overlay.ts'

afterEach(() => { vi.unstubAllGlobals() })

describe('桌面原生浮层桥', () => {
  it('只接受完整入口，并把命令与关闭原因解析成封闭事件', async () => {
    expect(nativeDesktopOverlay()).toBeNull()
    vi.stubGlobal('codingDesktop', { overlay: { show: () => undefined } })
    expect(nativeDesktopOverlay()).toBeNull()
    let listener: ((value: unknown) => void) | undefined
    const raw = {
      show: vi.fn(async () => ({ ok: true })),
      hide: vi.fn(async () => undefined),
      subscribe: vi.fn((next: (value: unknown) => void) => { listener = next; return () => { listener = undefined } }),
    }
    vi.stubGlobal('codingDesktop', { overlay: raw })
    const overlay = nativeDesktopOverlay()
    expect(overlay).not.toBeNull()
    const request = { id: 'menu', bounds: { x: 10, y: 20, width: 100, height: 80 },
      content: { html: '<div>menu</div>', css: '' } }
    await expect(overlay?.show(request)).resolves.toBe(true)
    expect(raw.show).toHaveBeenCalledWith(request)
    const events: unknown[] = []
    const stop = overlay?.subscribe(event => events.push(event))
    listener?.({ id: 'menu', type: 'command', command: 'mobile' })
    listener?.({ id: 'menu', type: 'dismiss' })
    listener?.({ id: 'bad id', type: 'dismiss' })
    listener?.({ id: 'menu', type: 'command', command: 'bad command' })
    expect(events).toEqual([
      { id: 'menu', type: 'command', command: 'mobile' },
      { id: 'menu', type: 'dismiss' },
    ])
    stop?.()
    await overlay?.hide('menu')
    expect(raw.hide).toHaveBeenCalledWith('menu')
    expect(parseDesktopOverlayEvent({ id: 'menu', type: 'command', command: 'x' }))
      .toEqual({ id: 'menu', type: 'command', command: 'x' })
  })
})
