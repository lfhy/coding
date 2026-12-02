// @vitest-environment jsdom
/** 主题外观页面：基础外观、七套内置主题与切换动作。 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createSnapshotStore, type SessionListState, type WorkspaceListState } from 'coding-client-runtime/client'
import { bindSnapshotSelector } from 'coding-client-test-runtime'
import { ThemeGallery, type ThemeGalleryComponentProps } from '../src/client/ThemeGallery.tsx'
import type { ThemeGalleryInjected } from '../src/client/controller.ts'
import { createThemeGalleryStore, type ThemeGallerySnapshot } from '../src/client/gallery-store.ts'
import { zh } from '../src/client/locales.ts'

afterEach(cleanup)

const t = (key: string, params?: Record<string, unknown>): string => {
  const template = (zh as Record<string, string>)[key] ?? key
  if (params === undefined) return template
  return Object.entries(params).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
    template,
  )
}

function emptySessions() {
  const store = createSnapshotStore<SessionListState>(
    { ids: [], byId: {}, current: undefined, phase: 'ready', subagentsByParent: {}, jobsBySession: {}, currentAddress: undefined })
  return bindSnapshotSelector(store)
}

function emptyWorkspaces() {
  const store = createSnapshotStore<WorkspaceListState>({
    items: [], archivedSessionIds: [], state: 'idle', phase: 'ready', error: null,
    baselinesReady: true, recentWorkspaceId: undefined,
  })
  return bindSnapshotSelector(store)
}

/** 组装页面；注入面用 spy，断言点击到底走了哪条写操作。 */
function mount(patch: Partial<ThemeGallerySnapshot> = {}) {
  const store = createThemeGalleryStore().create()
  act(() => {
    store.actions.sync({ preference: 'system', activeId: 'light', scheme: 'light', ...patch }, 0)
  })
  const injected: ThemeGalleryInjected = { selectTheme: vi.fn() }
  const props: ThemeGalleryComponentProps = {
    close: () => {},
    useSessions: emptySessions(),
    useWorkspaces: emptyWorkspaces(),
    useStore: bindSnapshotSelector(store),
    actions: store.actions,
    t,
    ...injected,
  }
  render(<ThemeGallery {...props} />)
  return { store, injected }
}

describe('ThemeGallery', () => {
  it('renders the base choices and every built-in theme grouped by source', () => {
    mount()
    expect(screen.getByText('主题外观')).toBeDefined()
    expect(screen.getByRole('button', { name: '跟随系统' })).toBeDefined()
    expect(screen.getByText('默认主题')).toBeDefined()
    expect(screen.getByText('轴伊')).toBeDefined()
    expect(screen.getByText('dsh-Go')).toBeDefined()
    expect(screen.getByText('轴伊 · 花语')).toBeDefined()
    expect(screen.getByText('竹韵青瓷')).toBeDefined()
    expect(screen.getByText('琥珀咖啡馆')).toBeDefined()
  })

  it('switches to a base appearance', () => {
    const { injected } = mount()
    fireEvent.click(screen.getByRole('button', { name: '深色' }))
    expect(injected.selectTheme).toHaveBeenCalledWith('dark')
  })

  it('switches to a built-in theme and marks the current one', () => {
    const { injected } = mount({ preference: 'joi-flowers', activeId: 'joi-flowers' })
    fireEvent.click(screen.getByRole('button', { name: /竹韵青瓷/ }))
    expect(injected.selectTheme).toHaveBeenCalledWith('go-bamboo-celadon')
    const current = screen.getByRole('button', { name: /轴伊 · 花语/ })
    expect(current.getAttribute('aria-pressed')).toBe('true')
    expect(current.textContent).toContain('使用中')
  })

  it('shows thumbnails for the ported themes and glyph swatches for dsh-Go', () => {
    mount()
    const images = Array.from(document.querySelectorAll('img'))
    expect(images).toHaveLength(2)
    expect(images.every(image => image.getAttribute('src')?.startsWith('data:image/jpeg'))).toBe(true)
    expect(screen.getByText('墨')).toBeDefined()
    expect(screen.getByText('竹')).toBeDefined()
  })
})
