// @vitest-environment jsdom
/**
 * AppFrame 使用真实布局 store 和记录型 renderSlot。jsdom 没有布局引擎，
 * 测试通过 getBoundingClientRect 与 ResizeObserver stub 驱动宽高变化。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { Menu } from 'coding-client-ui-primitives'
import { AppFrame } from 'coding-client-ui-layout/src/client/AppFrame.tsx'
import type { AppFrameProps } from 'coding-client-ui-layout/src/client/AppFrame.tsx'
import {
  PAGE_ASSISTANT_DEFAULT,
  PAGE_ASSISTANT_MAX,
  PAGE_ASSISTANT_MIN,
} from 'coding-client-ui-layout/src/client/columns.ts'
import { CONVERSATION_COLUMN_ID } from 'coding-client-ui-layout/src/client/ConversationColumn.tsx'
import type { ConvOwnerProps, ShellPageOwnerProps } from 'coding-client-ui-layout/client'
import {
  DETAILS_MAX,
  DETAILS_MIN,
  SIDEBAR_COLLAPSED,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  WORKBENCH_BOTTOM_MAX,
  WORKBENCH_BOTTOM_MIN,
  WORKBENCH_CONVERSATION_MIN,
  WORKBENCH_MIN,
} from 'coding-client-ui-layout/src/client/columns.ts'
import { createLayoutStore } from 'coding-client-ui-layout/src/client/stores.ts'
import { LayoutController } from 'coding-client-ui-layout/src/client/service.ts'
import type {
  SessionId, SessionListState, WorkspaceListState,
} from 'coding-client-runtime/client'
import type { ThemeSnapshot } from 'coding-client-ui-theme/client'

const FIRST_SESSION = 's-test' as SessionId
const SECOND_SESSION = 's-next' as SessionId
const THIRD_SESSION = 's-third' as SessionId

// SessionProvider 与 useSessions stub 共用的会话选择状态。
const selectedSession = { current: FIRST_SESSION as SessionId | undefined }
const selectedSessionBlank = { current: false }
const baselinesReady = { current: true }
const layoutLabels: Record<string, string> = {
  'workbench.drawer': '右侧工作台',
  'assistant.title': 'AI 助手',
  'assistant.close': '收起 AI 助手',
  'assistant.new': '新对话',
  'floating.open': '继续对话',
  'floating.open.label': '打开悬浮对话',
  'floating.dialog.label': '悬浮对话',
  'floating.minimize.label': '收起悬浮对话',
  'floating.drag.label': '拖拽对话窗口',
  'floating.drag.hint': '当前位置：{position}。左右方向键切换位置，Home 或 End 移至两端。',
  'floating.dock.left': '左下角',
  'floating.dock.center': '底部居中',
  'floating.dock.right': '右下角',
  'shell.theme.light': '切换浅色主题',
  'shell.theme.dark': '切换深色主题',
}

// 生产环境由 renderer 注入；这里保留同一 render-prop 类型以校验 branded id。
const SessionProviderStub: AppFrameProps['SessionProvider'] = ({ children, empty }) =>
  selectedSession.current === undefined ? <>{empty?.() ?? null}</> : <>{children(selectedSession.current)}</>


/** 捕获回调的 ResizeObserver stub，测试可显式触发尺寸变化。 */
let fireResize: (() => void) | null = null
class ResizeObserverStub {
  #cb: ResizeObserverCallback
  constructor(cb: ResizeObserverCallback) { this.#cb = cb }
  observe(): void { fireResize = () => { this.#cb([], this) } }
  unobserve(): void {}
  disconnect(): void { fireResize = null }
}

let frameWidth = 1920
let frameHeight = 1080

/** 测试专用 selector hook，直接订阅框架无关的 store 实例。 */
function hookOf<T>(inst: { subscribe: (fn: () => void) => () => void; getSnapshot: () => T }) {
  return function useSelector<S>(sel: (s: T) => S): S { return sel(useSyncExternalStore(inst.subscribe, inst.getSnapshot)) }
}

/** 用真实 Menu 覆盖 document Escape 监听器与浮窗 React 冒泡之间的时序。 */
function NestedMenu({ portal }: { portal: boolean }) {
  const [open, setOpen] = useState(false)
  return <Menu
    open={open}
    portal={portal}
    keyboardNavigation={portal}
    anchor={<button type="button" aria-label="内部菜单" {...(portal ? { 'aria-haspopup': 'menu' as const, 'aria-expanded': open } : {})}
      onClick={() => { setOpen(current => !current) }}>打开菜单</button>}
    items={[{ id: 'choice', label: '菜单选项' }]}
    onSelect={() => { setOpen(false) }}
    onClose={() => { setOpen(false) }}
  />
}

/** 概览弹层通过 aria-controls 关联根外 region，并在 document 阶段消费 Escape。 */
function ControlledRegion() {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open) return undefined
    const region = document.createElement('section')
    region.id = 'test-controlled-region'
    region.setAttribute('role', 'region')
    region.setAttribute('aria-label', '内部协作弹层')
    document.body.append(region)
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      setOpen(false)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      region.remove()
    }
  }, [open])
  return <button type="button" aria-expanded={open} aria-controls="test-controlled-region"
    onClick={() => { setOpen(value => !value) }}>协作详情</button>
}

function mountFrame(options: {
  workspaceKeyOf?: (id: SessionId) => string
  menuMode?: 'inline-anchor' | 'portal-item'
  controlledRegion?: boolean
} = {}) {
  window.innerWidth = frameWidth
  window.innerHeight = frameHeight
  const rawInstance = createLayoutStore().create()
  const instance = rawInstance
  const publishPage = vi.fn()
  const restoreConversation = vi.fn((sessionId: SessionId) => { selectedSession.current = sessionId })
  const retainWorkbenchViews = vi.fn()
  const pageConversation = { available: false }
  const startPageConversation = vi.fn()
  const consumeEscape = { current: false }
  const slotCalls: { key: string; props: unknown }[] = []
  const renderSlot = ((key: string, owner: object) => {
    slotCalls.push({ key, props: owner })
    if (key === 'sidebar') return <div data-testid="sidebar-content" />
    if (key === 'conversation') return (
      <div data-testid="center-content">
        <textarea aria-label="测试会话草稿" onKeyDown={(event) => {
          if (event.key === 'Escape' && consumeEscape.current) event.preventDefault()
        }} />
        {options.menuMode !== undefined && <NestedMenu portal={options.menuMode === 'portal-item'} />}
        {options.controlledRegion && <ControlledRegion />}
      </div>
    )
    if (key === 'details') return <div data-testid="details-content" />
    if (key === 'workbench') return <div data-testid="workbench-content" />
    if (key === 'workbench.bottom') return <div data-testid="bottom-content" />
    if (key === 'conversation.empty') return <div data-testid="empty-content" />
    if (key === 'shell.page') {
      const { assistantOpen, assistantPanelId, toggleAssistant } = owner as ShellPageOwnerProps
      return <main data-testid="gallery-page">
        <button type="button" aria-expanded={assistantOpen} aria-controls={assistantPanelId}
          onClick={toggleAssistant}>切换 AI 助手</button>
      </main>
    }
    return <div data-testid="other-content" />
  }) as AppFrameProps['renderSlot']
  const blanks = new Map<SessionId, boolean>()
  const sessionSnapshot = (): SessionListState => {
    const current = selectedSession.current
    if (current !== undefined) blanks.set(current, selectedSessionBlank.current)
    const ids = Array.from(new Set([FIRST_SESSION, SECOND_SESSION, THIRD_SESSION, ...(current === undefined ? [] : [current])]))
    return {
      ids,
      byId: Object.fromEntries(ids.map(sessionId => [sessionId, {
        id: sessionId,
        displayTitle: 'Test',
        running: false,
        blank: blanks.get(sessionId) ?? false,
        updatedAt: 1,
      }])),
      current,
      phase: 'ready',
    } as SessionListState
  }
  const useSessions: AppFrameProps['useSessions'] = sel => sel(sessionSnapshot())
  const layout = new LayoutController(sessionSnapshot)
  layout.attachPanels(instance.actions)
  const publishWorkbench = vi.fn((...args: Parameters<LayoutController['publishWorkbench']>) => { layout.publishWorkbench(...args) })
  const workspaceState: WorkspaceListState = {
    items: [], archivedSessionIds: [], state: 'idle', phase: 'ready', error: null,
    baselinesReady: baselinesReady.current, recentWorkspaceId: undefined,
  }
  const workspaceKeyOf = (id: SessionId): string => id
  const theme: ThemeSnapshot = {
    preference: 'light', active: { id: 'light', colorScheme: 'light', tokens: {} }, themes: [], revision: 1,
  }
  const themeSource = { getSnapshot: () => theme, subscribe: () => () => {} }
  const element = () => (
    <AppFrame
      useStore={hookOf(rawInstance)}
      actions={rawInstance.actions}
      renderSlot={renderSlot}
      useSessions={useSessions}
      useWorkspaces={((sel: (s: WorkspaceListState) => unknown) => sel(workspaceState)) as never}
      SessionProvider={SessionProviderStub}
      publishWorkbench={publishWorkbench}
      publishPage={publishPage}
      restoreConversation={restoreConversation}
      retainWorkbenchViews={retainWorkbenchViews}
      workspaceKeyOf={options.workspaceKeyOf ?? workspaceKeyOf}
      useTheme={hookOf(themeSource)}
      usePageConversation={((sel: (available: boolean) => unknown) => sel(pageConversation.available)) as never}
      startPageConversation={startPageConversation}
      openThemeAppearance={() => {}}
      setTheme={() => {}}
      t={(key, params) => Object.entries(params ?? {}).reduce(
        (message, [name, value]) => message.replaceAll(`{${name}}`, String(value)),
        layoutLabels[key] ?? key,
      )}
    />
  )
  const utils = render(element())
  const frame = utils.container.firstElementChild as HTMLElement
  return {
    instance,
    layout,
    frame,
    slotCalls,
    publishWorkbench,
    publishPage,
    restoreConversation,
    consumeEscape,
    pageConversation,
    startPageConversation,
    rerenderFrame: () => { utils.rerender(element()) },
    ownerFor: (key: string) => slotCalls.filter(call => call.key === key).at(-1)?.props,
    ...utils,
  }
}

function tracks(frame: HTMLElement): number[] {
  const m = /^(\d+)px minmax\(0, 1fr\) (\d+)px$/.exec(frame.style.gridTemplateColumns)
  if (m === null) throw new Error(`unexpected template: ${frame.style.gridTemplateColumns}`)
  return [Number(m[1]), Number(m[2])]
}

function rows(frame: HTMLElement): number {
  const match = /^minmax\(0, 1fr\) (\d+)px$/.exec(frame.style.gridTemplateRows)
  if (match === null) throw new Error(`unexpected rows: ${frame.style.gridTemplateRows}`)
  return Number(match[1])
}

function floatingLauncher(frame: HTMLElement): HTMLButtonElement | null {
  return frame.querySelector<HTMLButtonElement>('button[aria-label="打开悬浮对话"]')
}

function launcherVisible(frame: HTMLElement): boolean {
  const launcher = floatingLauncher(frame)
  return launcher !== null && launcher.getAttribute('aria-hidden') !== 'true' && !launcher.hasAttribute('inert')
}

function conversationColumn(content: HTMLElement): HTMLElement | null {
  return content.closest<HTMLElement>('#dsh-layout-floating-conversation')
}

function floatingDialog(frame: HTMLElement): HTMLElement | null {
  return frame.querySelector<HTMLElement>('[role="dialog"][aria-label="悬浮对话"]')
}

function floatingHandle(frame: HTMLElement): HTMLButtonElement {
  const handle = floatingDialog(frame)?.querySelector<HTMLButtonElement>('button[aria-label="拖拽对话窗口"]')
  if (handle === null || handle === undefined) throw new Error('missing floating conversation drag handle')
  return handle
}

function openFloating(b: ReturnType<typeof mountFrame>, bottom = false, workspaceKey = 's-test'): HTMLElement {
  act(() => {
    b.layout.openWorkbench(FIRST_SESSION)
    b.layout.toggleWorkbenchFullscreen(FIRST_SESSION)
    if (bottom) b.instance.actions.toggleWorkbenchBottom(workspaceKey)
  })
  fireEvent.click(floatingLauncher(b.frame)!)
  const dialog = floatingDialog(b.frame)
  if (dialog === null) throw new Error('floating conversation did not open')
  return dialog
}

function moveFloating(handle: Element, toX: number, toY = 390, flushFrame = true): void {
  const rect = handle.closest('#dsh-layout-floating-conversation')!.getBoundingClientRect()
  act(() => {
    handle.dispatchEvent(new PointerEvent('pointerdown', {
      pointerId: 51, button: 0, clientX: rect.left + rect.width / 2,
      clientY: rect.top + 24, bubbles: true,
    }))
    handle.dispatchEvent(new PointerEvent('pointermove', {
      pointerId: 51, clientX: toX, clientY: toY, bubbles: true,
    }))
    if (flushFrame) vi.advanceTimersByTime(20)
  })
}

function finishFloating(handle: Element, toX: number, toY = 390): void {
  act(() => {
    handle.dispatchEvent(new PointerEvent('pointerup', {
      pointerId: 51, clientX: toX, clientY: toY, bubbles: true,
    }))
  })
}

function handleFor(frame: HTMLElement, side: string): HTMLElement {
  const handle = frame.querySelector<HTMLElement>(`[data-side="${side}"]`)
  if (handle === null) throw new Error(`missing ${side} handle`)
  return handle
}

function drag(handle: Element, from: number, to: number, orientation: 'vertical' | 'horizontal' = 'vertical'): void {
  const coordinates = orientation === 'vertical' ? { clientX: from } : { clientY: from }
  const movedCoordinates = orientation === 'vertical' ? { clientX: to } : { clientY: to }
  const down = new PointerEvent('pointerdown', { pointerId: 1, ...coordinates, bubbles: true })
  const move = new PointerEvent('pointermove', { pointerId: 1, ...movedCoordinates, bubbles: true })
  const up = new PointerEvent('pointerup', { pointerId: 1, ...movedCoordinates, bubbles: true })
  act(() => { handle.dispatchEvent(down) })
  act(() => { handle.dispatchEvent(move); vi.advanceTimersByTime(20) })
  act(() => { handle.dispatchEvent(up) })
}

beforeEach(() => {
  frameWidth = 1920
  frameHeight = 1080
  selectedSession.current = 's-test' as SessionId
  selectedSessionBlank.current = false
  baselinesReady.current = true
  vi.useFakeTimers()
  vi.stubGlobal('ResizeObserver', ResizeObserverStub)
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => { cb(0) }, 16) as unknown as number)
  vi.stubGlobal('cancelAnimationFrame', (h: number) => { clearTimeout(h) })
  window.innerWidth = frameWidth
  window.innerHeight = frameHeight
  Element.prototype.getBoundingClientRect = function () {
    if (this.id === 'dsh-layout-floating-conversation') {
      const frame = this.parentElement as HTMLElement
      const sidebar = Number.parseInt(frame.style.getPropertyValue('--layout-sidebar-width'), 10) || 0
      const bottom = Number.parseInt(frame.style.getPropertyValue('--layout-bottom-height'), 10) || 0
      const width = Math.min(640, frameWidth - sidebar - 24)
      const height = Math.min(700, frameHeight - bottom - 24)
      const dock = frame.getAttribute('data-floating-dock')
      const left = dock === 'left' ? sidebar + 12 : dock === 'right'
        ? frameWidth - width - 12 : sidebar + (frameWidth - sidebar - width) / 2
      const top = frameHeight - bottom - height - 12
      return { width, height, top, left, right: left + width, bottom: top + height,
        x: left, y: top, toJSON: () => ({}) }
    }
    return {
      width: frameWidth, height: frameHeight, top: 0, left: 0,
      right: frameWidth, bottom: frameHeight, x: 0, y: 0, toJSON: () => ({}),
    }
  }
  // jsdom 不实现 pointer capture；按元素记录真实 pointer id。
  const captured = new WeakMap<Element, number>()
  Element.prototype.setPointerCapture = function (id: number) { captured.set(this, id) }
  Element.prototype.releasePointerCapture = function () { captured.delete(this) }
  Element.prototype.hasPointerCapture = function (id: number) { return captured.get(this) === id }
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('AppFrame', () => {
  it.each([1920, 768])('hides an inherited right workbench on a new blank at %ipx while preserving bottom and started preferences', (width) => {
    frameWidth = width
    const b = mountFrame({ workspaceKeyOf: () => 'shared' })
    act(() => {
      b.instance.actions.openWorkbench(FIRST_SESSION, true)
      b.instance.actions.toggleWorkbenchFullscreen(FIRST_SESSION)
      b.instance.actions.setWorkbench('shared', 700)
      b.instance.actions.toggleWorkbenchBottom('shared')
    })
    const previous = b.instance.store.getSnapshot().workbench.shared
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(true)
    selectedSession.current = 's-next' as SessionId
    selectedSessionBlank.current = true
    act(() => { b.rerenderFrame() })
    expect(tracks(b.frame)[1]).toBe(0)
    expect(rows(b.frame)).toBe(260)
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(false)
    expect(b.frame.hasAttribute('data-workbench-fullscreen')).toBe(false)
    expect(b.ownerFor('sidebar')).toMatchObject({ welcomeActionsVisible: true })
    expect(b.publishWorkbench).toHaveBeenLastCalledWith(SECOND_SESSION, {
      open: false, fullscreen: false, bottomOpen: true, floating: false,
    })
    expect(b.instance.store.getSnapshot().workbench.shared).toEqual(previous)

    selectedSession.current = 's-test' as SessionId
    selectedSessionBlank.current = false
    act(() => { b.rerenderFrame() })
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(true)
    expect(b.frame.hasAttribute('data-workbench-fullscreen')).toBe(true)
    expect(b.instance.store.getSnapshot().workbench.shared).toEqual(previous)
  })

  it('keeps two blank Hero overrides distinct and resets a reused blank on New Session intent', () => {
    const b = mountFrame({ workspaceKeyOf: () => 'shared' })
    act(() => { b.instance.actions.openWorkbench(FIRST_SESSION, true) })
    selectedSession.current = 's-next' as SessionId
    selectedSessionBlank.current = true
    act(() => { b.rerenderFrame() })
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(false)
    act(() => { b.layout.toggleHeroPanel('shared', 'files', 's-next' as SessionId) })
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(true)
    expect(b.publishWorkbench).toHaveBeenLastCalledWith(SECOND_SESSION, {
      open: true, fullscreen: false, bottomOpen: false, floating: false,
    })
    selectedSession.current = 's-third' as SessionId
    act(() => { b.rerenderFrame() })
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(false)
    expect(b.publishWorkbench).toHaveBeenLastCalledWith(THIRD_SESSION, {
      open: false, fullscreen: false, bottomOpen: false, floating: false,
    })
    act(() => { b.layout.toggleHeroPanel('shared', 'files', 's-third' as SessionId) })
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(true)
    act(() => { b.layout.toggleHeroPanel('shared', 'files', 's-third' as SessionId) })
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(false)
    selectedSession.current = 's-next' as SessionId
    act(() => { b.rerenderFrame() })
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(true)
    act(() => { b.layout.beginNewConversation() })
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(false)
    expect(b.instance.store.getSnapshot().rightWorkbench[FIRST_SESSION]).toEqual({ fullscreen: false })
  })

  it('resets a reused blank even when another started conversation is selected', () => {
    const b = mountFrame({ workspaceKeyOf: () => 'shared' })
    act(() => { b.layout.openWorkbench(FIRST_SESSION) })
    selectedSession.current = 's-next' as SessionId
    selectedSessionBlank.current = true
    act(() => { b.rerenderFrame() })
    act(() => { b.layout.toggleHeroPanel('shared', 'files', 's-next' as SessionId) })
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(true)

    selectedSession.current = 's-test' as SessionId
    selectedSessionBlank.current = false
    act(() => { b.rerenderFrame() })
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(true)
    act(() => { b.layout.beginNewConversation() })
    selectedSession.current = 's-next' as SessionId
    selectedSessionBlank.current = true
    act(() => { b.rerenderFrame() })
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(false)
    selectedSessionBlank.current = false
    act(() => { b.rerenderFrame() })
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(false)
  })

  it('does not reveal an inherited panel if the blank phase ends before layout observes it', () => {
    const b = mountFrame({ workspaceKeyOf: () => 'shared' })
    act(() => { b.layout.openWorkbench(FIRST_SESSION) })
    act(() => { b.layout.beginNewConversation() })
    selectedSession.current = 's-next' as SessionId
    selectedSessionBlank.current = false
    act(() => { b.rerenderFrame() })
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(false)
  })

  it('honors a targeted open made before the blank session first renders', () => {
    const b = mountFrame({ workspaceKeyOf: () => 'shared' })
    act(() => { b.layout.beginNewConversation() })
    selectedSession.current = 's-next' as SessionId
    selectedSessionBlank.current = true
    act(() => { b.layout.openWorkbench(SECOND_SESSION) })
    act(() => { b.rerenderFrame() })
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(true)
    selectedSessionBlank.current = false
    act(() => { b.rerenderFrame() })
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(true)
  })

  it('does not expose an old conversation workbench after the first message in a new conversation', () => {
    const b = mountFrame({ workspaceKeyOf: () => 'shared' })
    act(() => { b.layout.openWorkbench(FIRST_SESSION) })
    act(() => { b.layout.beginNewConversation() })
    selectedSession.current = 's-next' as SessionId
    selectedSessionBlank.current = true
    act(() => { b.rerenderFrame() })
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(false)

    selectedSessionBlank.current = false
    act(() => { b.rerenderFrame() })
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(false)
    expect(b.publishWorkbench).toHaveBeenLastCalledWith(SECOND_SESSION, {
      open: false, fullscreen: false, bottomOpen: false, floating: false,
    })
    act(() => { b.layout.toggleWorkbench(SECOND_SESSION) })
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(true)
    act(() => { b.layout.toggleWorkbench(SECOND_SESSION) })
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(false)
    selectedSession.current = 's-test' as SessionId
    act(() => { b.rerenderFrame() })
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(true)
    selectedSession.current = 's-next' as SessionId
    act(() => { b.rerenderFrame() })
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(false)
  })

  it('shows a workbench opened by the model after the first blank message is accepted', () => {
    const b = mountFrame({ workspaceKeyOf: () => 'shared' })
    act(() => { b.instance.actions.openWorkbench(FIRST_SESSION, true) })
    selectedSession.current = 's-next' as SessionId
    selectedSessionBlank.current = true
    act(() => { b.rerenderFrame() })
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(false)
    act(() => { b.layout.openWorkbench(SECOND_SESSION) })
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(true)
    selectedSessionBlank.current = false
    act(() => { b.rerenderFrame() })
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(true)
    expect(b.publishWorkbench).toHaveBeenLastCalledWith(SECOND_SESSION, {
      open: true, fullscreen: false, bottomOpen: false, floating: false,
    })
  })

  it('lets a blank Hero workbench close from the top bar and reopen without a stale override', () => {
    selectedSessionBlank.current = true
    const b = mountFrame()
    act(() => { b.layout.toggleHeroPanel('s-test', 'files', 's-test' as SessionId) })
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(true)
    act(() => { b.layout.closeWorkbench(FIRST_SESSION) })
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(false)
    expect(b.publishWorkbench).toHaveBeenLastCalledWith('s-test', {
      open: false, fullscreen: false, bottomOpen: false, floating: false,
    })
    act(() => { b.layout.toggleHeroPanel('s-test', 'files', 's-test' as SessionId) })
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(true)
  })

  it('restores a delayed workbench open to its own session without closing the current details', async () => {
    const b = mountFrame({ workspaceKeyOf: () => 'shared' })
    const resource = Promise.withResolvers<undefined>()
    const opened = resource.promise.then(() => { b.layout.openWorkbench(FIRST_SESSION) })

    selectedSession.current = SECOND_SESSION
    act(() => { b.rerenderFrame() })
    act(() => { b.layout.openDetails() })
    const detailsTracks = tracks(b.frame)
    expect(detailsTracks[1]).toBeGreaterThan(0)

    await act(async () => { resource.resolve(undefined); await opened })
    expect(tracks(b.frame)).toEqual(detailsTracks)
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(false)
    expect(b.layout.workbench(SECOND_SESSION).getSnapshot().open).toBe(false)
    act(() => { b.layout.closeDetails() })
    expect(tracks(b.frame)[1]).toBe(0)

    selectedSession.current = FIRST_SESSION
    act(() => { b.rerenderFrame() })
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(true)
  })

  it('keeps a blank session maximized with its floating conversation through a background open', () => {
    selectedSessionBlank.current = true
    const b = mountFrame({ workspaceKeyOf: () => 'shared' })
    const blankSession = 's-test' as SessionId
    const backgroundSession = 's-next' as SessionId
    const center = b.getByTestId('center-content')
    act(() => {
      b.layout.toggleHeroPanel('shared', 'files', blankSession)
      b.layout.toggleWorkbenchFullscreen(blankSession)
      b.layout.showConversation(blankSession)
    })
    const dialog = floatingDialog(b.frame)
    expect(dialog?.contains(center)).toBe(true)
    expect(b.frame.hasAttribute('data-workbench-fullscreen')).toBe(true)
    act(() => { b.layout.openWorkbench(backgroundSession) })
    expect(b.frame.hasAttribute('data-workbench-fullscreen')).toBe(true)
    expect(floatingDialog(b.frame)).toBe(dialog)
    expect(b.instance.store.getSnapshot().rightWorkbench[blankSession]?.fullscreen).toBe(true)

    act(() => { b.layout.openWorkbench(blankSession) })
    expect(b.frame.hasAttribute('data-workbench-fullscreen')).toBe(false)
    expect(floatingDialog(b.frame)).toBeNull()
  })

  it('keeps a blank manually maximized workbench visible while showConversation opens its original floating tree', () => {
    selectedSessionBlank.current = true
    const b = mountFrame()
    const center = b.getByTestId('center-content')
    act(() => {
      b.layout.toggleHeroPanel('s-test', 'files', 's-test' as SessionId)
      b.layout.toggleWorkbenchFullscreen(FIRST_SESSION)
    })
    expect(b.frame.hasAttribute('data-workbench-fullscreen')).toBe(true)
    act(() => { b.layout.showConversation('s-test' as SessionId) })
    expect(floatingDialog(b.frame)?.contains(center)).toBe(true)
    expect(b.frame.hasAttribute('data-workbench-fullscreen')).toBe(true)
  })

  it('keeps the independent bottom open with no selected session or in a new workspace blank', () => {
    const b = mountFrame({ workspaceKeyOf: id => id === 's-next' ? 'new-workspace' : 'old-workspace' })
    act(() => { b.instance.actions.openWorkbench(FIRST_SESSION, true) })
    selectedSession.current = undefined
    act(() => { b.rerenderFrame() })
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(false)
    selectedSession.current = 's-next' as SessionId
    selectedSessionBlank.current = true
    act(() => { b.rerenderFrame() })
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(false)
    act(() => { b.layout.toggleHeroPanel('new-workspace', 'bottom', 's-next' as SessionId) })
    expect(rows(b.frame)).toBe(260)
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(false)
    expect(b.instance.store.getSnapshot().rightWorkbench[SECOND_SESSION]).toBeUndefined()
  })

  it('hides a stale details pane on a blank without mutating its old-session width', () => {
    const b = mountFrame()
    act(() => { b.instance.actions.openDetails() })
    const previous = b.instance.store.getSnapshot().details
    expect(tracks(b.frame)[1]).toBe(previous)
    selectedSessionBlank.current = true
    act(() => { b.rerenderFrame() })
    expect(tracks(b.frame)[1]).toBe(0)
    expect(b.instance.store.getSnapshot().details).toBe(previous)
  })
  it.each([1920, 768])('shows the existing conversation in a %ipx fullscreen workbench without altering its dock or preference', (width) => {
    frameWidth = width
    const b = mountFrame()
    const center = b.getByTestId('center-content')
    const draft = b.getByRole('textbox', { name: '测试会话草稿' }) as HTMLTextAreaElement
    fireEvent.change(draft, { target: { value: '保留草稿' } })
    act(() => {
      b.instance.actions.openWorkbench(FIRST_SESSION, true)
      b.instance.actions.toggleWorkbenchFullscreen(FIRST_SESSION)
    })
    const before = [b.frame.style.gridTemplateColumns, b.frame.style.gridTemplateRows]
    act(() => { b.layout.showConversation('s-test' as SessionId) })
    expect(floatingDialog(b.frame)?.contains(center)).toBe(true)
    expect(b.getByRole('textbox', { name: '测试会话草稿' })).toBe(draft)
    expect(draft.value).toBe('保留草稿')
    expect(b.frame.querySelectorAll('[data-testid="center-content"]')).toHaveLength(1)
    expect(b.frame.getAttribute('data-floating-dock')).toBe('center')
    expect([b.frame.style.gridTemplateColumns, b.frame.style.gridTemplateRows]).toEqual(before)
    expect(b.instance.store.getSnapshot().rightWorkbench[FIRST_SESSION]).toEqual({ fullscreen: true })
    expect(b.instance.store.getSnapshot().conversationRequest).toBeNull()

    fireEvent.keyDown(floatingHandle(b.frame), { key: 'Home' })
    fireEvent.click(b.getByRole('button', { name: '收起悬浮对话' }))
    act(() => { b.layout.showConversation('s-test' as SessionId) })
    expect(floatingDialog(b.frame)).not.toBeNull()
    expect(b.frame.getAttribute('data-floating-dock')).toBe('left')
    expect(b.getByTestId('center-content')).toBe(center)
  })

  it('closes the matching independent page and returns to the original conversation', () => {
    const b = mountFrame()
    const center = b.getByTestId('center-content')
    act(() => {
      b.instance.actions.openWorkbench(FIRST_SESSION, true)
      b.instance.actions.toggleWorkbenchFullscreen(FIRST_SESSION)
      b.instance.actions.openPage('image-gallery', 's-test' as SessionId)
    })
    expect(b.getByTestId('gallery-page')).toBeTruthy()
    act(() => { b.layout.showConversation('s-test' as SessionId) })
    expect(b.queryByTestId('gallery-page')).toBeNull()
    expect(b.getByTestId('center-content')).toBe(center)
    expect(floatingDialog(b.frame)?.contains(center)).toBe(true)
    expect(b.instance.store.getSnapshot().rightWorkbench[FIRST_SESSION]?.fullscreen).toBe(true)
  })

  it('restores the conversation selected before files and gallery without recreating its draft', () => {
    const b = mountFrame()
    const draft = b.getByRole('textbox', { name: '测试会话草稿' }) as HTMLTextAreaElement
    fireEvent.change(draft, { target: { value: '正在处理的内容' } })
    act(() => { b.instance.actions.openPage('managed-files', 's-test' as SessionId) })
    act(() => {
      selectedSession.current = 's-next' as SessionId
      b.instance.actions.openPage('image-gallery', 's-next' as SessionId, 's-test' as SessionId)
      b.rerenderFrame()
    })
    expect(b.getByTestId('gallery-page')).toBeTruthy()
    act(() => { b.instance.actions.closePage() })
    expect(b.restoreConversation).toHaveBeenCalledWith('s-test')
    act(() => { b.rerenderFrame() })
    expect(selectedSession.current).toBe('s-test')
    expect(b.getByRole('textbox', { name: '测试会话草稿' })).toBe(draft)
    expect(draft.value).toBe('正在处理的内容')
  })

  it('does not restore a stale page after the user selects another session', () => {
    const b = mountFrame()
    act(() => { b.instance.actions.openPage('image-gallery', 's-test' as SessionId, 's-next' as SessionId) })
    selectedSession.current = 'other-session' as SessionId
    act(() => { b.rerenderFrame() })
    expect(b.instance.store.getSnapshot().page).toBeNull()
    expect(b.instance.store.getSnapshot().conversationReturn).toBeNull()
    expect(b.restoreConversation).not.toHaveBeenCalled()
  })

  it('leaves an ordinary conversation visible without opening a floating window or changing panels', () => {
    const b = mountFrame()
    const center = b.getByTestId('center-content')
    act(() => { b.instance.actions.openWorkbench(FIRST_SESSION, true) })
    const before = b.instance.store.getSnapshot().rightWorkbench[FIRST_SESSION]
    act(() => { b.layout.showConversation('s-test' as SessionId) })
    expect(floatingDialog(b.frame)).toBeNull()
    expect(conversationColumn(center)?.hasAttribute('inert')).toBe(false)
    expect(b.instance.store.getSnapshot().rightWorkbench[FIRST_SESSION]).toEqual(before)
  })

  it('discards wrong-session and stale requests instead of reopening them after a session change', () => {
    const b = mountFrame({ workspaceKeyOf: () => 'shared-workspace' })
    act(() => {
      b.instance.actions.openWorkbench(FIRST_SESSION, true)
      b.instance.actions.toggleWorkbenchFullscreen(FIRST_SESSION)
      b.layout.showConversation('s-next' as SessionId)
    })
    expect(floatingDialog(b.frame)).toBeNull()
    expect(b.instance.store.getSnapshot().conversationRequest).toBeNull()
    selectedSession.current = 's-next' as SessionId
    act(() => { b.rerenderFrame() })
    expect(floatingDialog(b.frame)).toBeNull()
    selectedSession.current = 's-test' as SessionId
    act(() => { b.rerenderFrame() })
    expect(floatingDialog(b.frame)).toBeNull()
    act(() => { b.layout.showConversation('missing' as SessionId) })
    expect(b.instance.store.getSnapshot().conversationRequest).toBeNull()
    expect(floatingDialog(b.frame)).toBeNull()
  })

  it('does not deliver a queued request after its session is switched away before consumption', () => {
    const b = mountFrame({ workspaceKeyOf: () => 'shared-workspace' })
    act(() => {
      b.instance.actions.openWorkbench(FIRST_SESSION, true)
      b.instance.actions.toggleWorkbenchFullscreen(FIRST_SESSION)
    })
    act(() => {
      b.layout.showConversation('s-test' as SessionId)
      selectedSession.current = 's-next' as SessionId
      b.rerenderFrame()
    })
    expect(floatingDialog(b.frame)).toBeNull()
    expect(b.instance.store.getSnapshot().conversationRequest).toBeNull()
    selectedSession.current = 's-test' as SessionId
    act(() => { b.rerenderFrame() })
    expect(floatingDialog(b.frame)).toBeNull()
  })
  it('hides the sidebar while an independent page fills the frame and restores it on close', () => {
    const b = mountFrame()
    const center = conversationColumn(b.getByTestId('center-content'))
    const sidebarColumn = b.getByTestId('sidebar-content').parentElement!
    act(() => { b.instance.actions.openPage('image-gallery', 's-test' as SessionId) })
    expect(b.getByTestId('gallery-page')).toBeTruthy()
    expect(center?.hasAttribute('inert')).toBe(true)
    expect(b.frame.getAttribute('data-page-open')).toBe('true')
    // 页面覆盖整行，但根布局的侧栏轨道保持原宽度；返回时无需从零重新展开。
    expect(sidebarColumn.hasAttribute('data-hidden')).toBe(true)
    expect(sidebarColumn.hasAttribute('inert')).toBe(true)
    expect(b.getByTestId('sidebar-content')).toBeTruthy()
    expect(tracks(b.frame)[0]).toBe(280)
    expect(b.ownerFor('shell.page')).toMatchObject({ sidebarCollapsed: false, sidebarWidth: 280 })
    const owner = b.ownerFor('shell.page') as { closePage(): void }
    act(() => { owner.closePage() })
    expect(b.queryByTestId('gallery-page')).toBeNull()
    expect(center?.hasAttribute('inert')).toBe(false)
    expect(sidebarColumn.hasAttribute('data-hidden')).toBe(false)
    expect(tracks(b.frame)[0]).toBe(280)
    expect(b.getByTestId('center-content')).toBeTruthy()
  })

  it('宽屏助手复用常驻对话，收起时保留草稿与笔记页', () => {
    const b = mountFrame()
    const input = b.getByRole('textbox', { name: '测试会话草稿' }) as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '助手草稿' } })
    act(() => { b.instance.actions.openPage('notes', 's-test' as SessionId) })
    expect(b.frame.querySelector('[data-page-assistant-track]')).toBeNull()
    act(() => { b.instance.actions.setPageAssistant('auto') })
    const toggle = b.getByRole('button', { name: '切换 AI 助手' })
    const track = b.getByRole('complementary', { name: 'AI 助手' })
    expect(track.id).toBe(toggle.getAttribute('aria-controls'))
    expect(b.getByRole('textbox', { name: '测试会话草稿' })).toBe(input)
    expect(input.value).toBe('助手草稿')
    expect(b.ownerFor('conversation')).toMatchObject({ sidebarCollapsed: false, inPageAssistant: true })
    fireEvent.click(b.getByRole('button', { name: '收起 AI 助手' }))
    expect(b.queryByRole('complementary', { name: 'AI 助手' })).toBeNull()
    expect(document.activeElement).toBe(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(b.getByRole('textbox', { name: '测试会话草稿' })).toBe(input)
    act(() => { (b.ownerFor('shell.page') as { closePage(): void }).closePage() })
    expect(b.frame.querySelector('[data-page-assistant-track]')).toBeNull()
    expect(b.instance.store.getSnapshot().pageAssistant).toBeNull()
    expect(b.getByRole('textbox', { name: '测试会话草稿' })).toBe(input)
  })

  it('页面登记新对话入口后助手头部才显示按钮，点击交给该入口', () => {
    const b = mountFrame()
    act(() => {
      b.instance.actions.openPage('notes', 's-test' as SessionId)
      b.instance.actions.setPageAssistant('auto')
    })
    expect(b.getByRole('complementary', { name: 'AI 助手' })).toBeTruthy()
    expect(b.queryByRole('button', { name: '新对话' })).toBeNull()
    act(() => { b.pageConversation.available = true })
    act(() => { b.rerenderFrame() })
    fireEvent.click(b.getByRole('button', { name: '新对话' }))
    expect(b.startPageConversation).toHaveBeenCalledOnce()
  })

  it('并排的页面助手可以拖拽与键盘调整宽度，宽度写回布局偏好', () => {
    const b = mountFrame()
    act(() => {
      b.instance.actions.openPage('notes', 's-test' as SessionId)
      b.instance.actions.setPageAssistant('auto')
    })
    const handle = handleFor(b.frame, 'assistant')
    expect(handle.getAttribute('aria-orientation')).toBe('vertical')
    expect(handle.getAttribute('aria-controls')).toBe(CONVERSATION_COLUMN_ID)
    expect(handle.getAttribute('aria-valuenow')).toBe(String(PAGE_ASSISTANT_DEFAULT))
    drag(handle, 1920 - PAGE_ASSISTANT_DEFAULT, 1920 - PAGE_ASSISTANT_DEFAULT - 80)
    expect(b.instance.store.getSnapshot().pageAssistantWidth).toBe(PAGE_ASSISTANT_DEFAULT + 80)
    // 拖拽结果进入下一次渲染的 CSS 变量，助手轨随之变宽。
    expect(b.frame.style.getPropertyValue('--layout-page-assistant-width')).toBe(`${PAGE_ASSISTANT_DEFAULT + 80}px`)
    act(() => { handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })) })
    expect(b.instance.store.getSnapshot().pageAssistantWidth).toBe(PAGE_ASSISTANT_DEFAULT + 96)
    act(() => { handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })) })
    expect(b.instance.store.getSnapshot().pageAssistantWidth).toBe(PAGE_ASSISTANT_MIN)
    act(() => { handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })) })
    expect(b.instance.store.getSnapshot().pageAssistantWidth).toBe(PAGE_ASSISTANT_MAX)
  })

  it('助手收起或改用抽屉时不渲染拖拽手柄', () => {
    const b = mountFrame()
    act(() => { b.instance.actions.openPage('notes', 's-test' as SessionId) })
    expect(b.frame.querySelector('[data-side="assistant"]')).toBeNull()
    act(() => { b.instance.actions.setPageAssistant('auto') })
    expect(b.frame.querySelector('[data-side="assistant"]')).not.toBeNull()
    act(() => { b.instance.actions.setPageAssistant(false) })
    expect(b.frame.querySelector('[data-side="assistant"]')).toBeNull()
    frameWidth = 768
    const narrow = mountFrame()
    act(() => {
      narrow.instance.actions.openPage('notes', 's-test' as SessionId)
      narrow.instance.actions.setPageAssistant(true)
    })
    expect(narrow.frame.querySelector('[data-side="assistant"]')).toBeNull()
  })

  it('窄屏默认收起，按需打开抽屉，缩放或关闭不卸载对话', () => {
    frameWidth = 768
    const b = mountFrame({ menuMode: 'inline-anchor' })
    act(() => {
      b.instance.actions.openPage('notes', 's-test' as SessionId)
      b.instance.actions.setPageAssistant('auto')
    })
    const toggle = b.getByRole('button', { name: '切换 AI 助手' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    const drawer = b.getByRole('dialog', { name: 'AI 助手' })
    expect(document.activeElement).toBe(drawer)
    expect(b.getByTestId('gallery-page').closest('[inert]')).not.toBeNull()
    const input = b.getByRole('textbox', { name: '测试会话草稿' })
    frameWidth = 1920
    act(() => { fireResize?.(); vi.advanceTimersByTime(20) })
    expect(b.getByRole('complementary', { name: 'AI 助手' })).toBe(drawer)
    expect(b.getByTestId('gallery-page').closest('[inert]')).toBeNull()
    frameWidth = 768
    act(() => { fireResize?.(); vi.advanceTimersByTime(20) })
    expect(b.getByRole('textbox', { name: '测试会话草稿' })).toBe(input)
    fireEvent.click(b.getByRole('button', { name: '内部菜单' }))
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(b.getByRole('dialog', { name: 'AI 助手' })).toBe(drawer)
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(b.queryByRole('dialog', { name: 'AI 助手' })).toBeNull()
    expect(document.activeElement).toBe(toggle)
    expect(b.getByTestId('gallery-page').closest('[inert]')).toBeNull()
  })

  it.each([1920, 768])('shares sidebar collapse and width across conversation, files, and gallery at %ipx', (width) => {
    frameWidth = width
    const b = mountFrame()
    type PageOwner = { sidebarCollapsed: boolean; sidebarWidth: number }
    const pageOwner = (): PageOwner => b.ownerFor('shell.page') as PageOwner
    const conversationCollapsed = () => (b.ownerFor('sidebar') as { collapsed: boolean }).collapsed
    const expectedWidth = width < 1024 ? SIDEBAR_COLLAPSED : 280

    expect(conversationCollapsed()).toBe(width < 1024)
    act(() => { b.instance.actions.openPage('files', 's-test' as SessionId) })
    expect(pageOwner()).toMatchObject({ sidebarCollapsed: width < 1024, sidebarWidth: expectedWidth })
    expect(tracks(b.frame)[0]).toBe(expectedWidth)
    // 收放由外层导航底部的开关发起，页面只读共享状态。
    act(() => { b.instance.actions.toggleSidebar() })
    const toggledWidth = width < 1024 ? 280 : SIDEBAR_COLLAPSED
    expect(pageOwner()).toMatchObject({ sidebarCollapsed: width >= 1024, sidebarWidth: toggledWidth })
    expect(conversationCollapsed()).toBe(width >= 1024)

    act(() => { b.instance.actions.openPage('image-gallery', 's-test' as SessionId) })
    expect(pageOwner()).toMatchObject({ sidebarCollapsed: width >= 1024, sidebarWidth: toggledWidth })
    expect(tracks(b.frame)[0]).toBe(toggledWidth)
    act(() => { b.instance.actions.closePage() })
    expect(b.ownerFor('conversation')).toEqual({ sidebarCollapsed: width >= 1024 })
    expect(tracks(b.frame)[0]).toBe(toggledWidth)
  })

  it('跨页面折叠并重新展开时恢复用户拖拽的宽度', () => {
    const b = mountFrame()
    act(() => { b.instance.actions.setSidebar(400) })
    act(() => { b.instance.actions.openPage('files', 's-test' as SessionId) })
    const owner = () => b.ownerFor('shell.page') as { sidebarCollapsed: boolean; sidebarWidth: number }
    expect(owner()).toMatchObject({ sidebarCollapsed: false, sidebarWidth: 400 })
    act(() => { b.instance.actions.toggleSidebar() })
    act(() => { b.instance.actions.openPage('image-gallery', 's-test' as SessionId) })
    expect(owner()).toMatchObject({ sidebarCollapsed: true, sidebarWidth: SIDEBAR_COLLAPSED })
    act(() => { b.instance.actions.toggleSidebar() })
    expect(owner()).toMatchObject({ sidebarCollapsed: false, sidebarWidth: 400 })
    act(() => { b.instance.actions.closePage() })
    expect(tracks(b.frame)[0]).toBe(400)
  })

  it('closes a page when navigation selects another session', () => {
    const b = mountFrame()
    act(() => { b.instance.actions.openPage('image-gallery', 's-test' as SessionId) })
    selectedSession.current = 's-next' as SessionId
    b.rerenderFrame()
    expect(b.queryByTestId('gallery-page')).toBeNull()
    expect(b.instance.store.getSnapshot().page).toBeNull()
  })

  it('renders three tracks from store state', () => {
    const { frame } = mountFrame()
    expect(tracks(frame)).toEqual([280, 0])
  })

  it('keeps every session surface mounted with the expected owner shares', () => {
    const { slotCalls, getByTestId } = mountFrame()
    expect(getByTestId('center-content')).toBeTruthy()
    expect(getByTestId('details-content')).toBeTruthy()
    expect(getByTestId('workbench-content')).toBeTruthy()
    expect(getByTestId('bottom-content')).toBeTruthy()
    const keys = slotCalls.map(c => c.key)
    expect(keys).toContain('conversation')
    expect(keys).toContain('details')
    expect(keys).toContain('workbench')
    expect(keys).toContain('workbench.bottom')
    expect(keys).not.toContain('conversation.empty')
    expect(slotCalls.find(c => c.key === 'conversation')!.props).toEqual({ sidebarCollapsed: false })
    expect(slotCalls.find(c => c.key === 'details')!.props).toEqual({})
    expect(slotCalls.find(c => c.key === 'workbench')!.props).toMatchObject({
      shown: false,
      fullscreen: false,
      bottomOpen: false,
    })
    expect(slotCalls.find(c => c.key === 'workbench.bottom')!.props).toEqual({ sessionId: 's-test', shown: false })
  })

  it('keeps the conversation slot mounted while no session is current', () => {
    // 没有当前 Session 时，session-maybe 对话壳自行拥有新建会话视图。
    selectedSession.current = undefined
    const { slotCalls, getByTestId, ownerFor } = mountFrame()
    expect(getByTestId('center-content')).toBeTruthy()
    expect(slotCalls.map(c => c.key)).toContain('conversation')
    expect(ownerFor('sidebar')).toMatchObject({ welcomeActionsVisible: true })
  })

  it('renders both column occupants before baselines settle (no loading gate)', () => {
    // 外壳不增加 loading gate；两个占用者从首帧起保持挂载。
    baselinesReady.current = false
    const { slotCalls } = mountFrame()
    expect(slotCalls.map(c => c.key)).toContain('conversation')
    expect(slotCalls.map(c => c.key)).toContain('details')
  })

  it('closes details on a Session change, including a blank Session', () => {
    const { frame, instance, rerenderFrame } = mountFrame()
    expect(tracks(frame)).toEqual([280, 0])

    act(() => { instance.actions.openDetails() })
    expect(tracks(frame)).toEqual([280, 360])

    selectedSession.current = 's-next' as SessionId
    act(() => { rerenderFrame() })
    expect(tracks(frame)).toEqual([280, 0])

    act(() => { instance.actions.openDetails() })
    selectedSession.current = 's-blank' as SessionId
    selectedSessionBlank.current = true
    act(() => { rerenderFrame() })
    expect(tracks(frame)).toEqual([280, 0])
    expect(instance.getSnapshot().details).toBe(0)

    selectedSession.current = 's-next' as SessionId
    selectedSessionBlank.current = false
    act(() => { rerenderFrame() })
    expect(tracks(frame)).toEqual([280, 0])

    selectedSession.current = undefined
    act(() => { rerenderFrame() })
    expect(tracks(frame)).toEqual([280, 0])
    selectedSession.current = 's-test' as SessionId
    act(() => { rerenderFrame() })
    expect(tracks(frame)).toEqual([280, 0])
  })

  it('keeps details closed when the first Session materializes', () => {
    selectedSession.current = undefined
    const { frame, instance, rerenderFrame } = mountFrame()
    expect(tracks(frame)).toEqual([280, 0])
    expect(instance.getSnapshot().details).toBe(0)

    selectedSession.current = 's-first' as SessionId
    act(() => { rerenderFrame() })
    expect(tracks(frame)).toEqual([280, 0])
  })

  it('sidebar slot receives live concession output as owner props', () => {
    const { slotCalls } = mountFrame()
    expect(slotCalls.find(c => c.key === 'sidebar')!.props).toEqual({
      collapsed: false, width: 280, welcomeActionsVisible: false,
    })
  })

  it('sidebar drag widens through rAF-batched pointer moves', () => {
    const { frame } = mountFrame()
    const handles = frame.querySelectorAll('[data-side]')
    drag(handles[0]!, 280, 350)
    expect(tracks(frame)[0]).toBe(350)
  })

  it('details drag widens leftward (negative dx grows the panel)', () => {
    const { frame, instance } = mountFrame()
    act(() => { instance.actions.openDetails() })
    const handles = frame.querySelectorAll('[data-side]')
    drag(handles[1]!, 1560, 1500)
    expect(tracks(frame)[1]).toBe(420)
  })

  it('drag base is the rendered (concession-clamped) width, not the preference', () => {
    frameWidth = 1250 // 第二级让步把实际详情栏压到 330，偏好仍为 360。
    const { frame, instance } = mountFrame()
    act(() => { instance.actions.openDetails() })
    expect(tracks(frame)).toEqual([280, 330])
    const handles = frame.querySelectorAll('[data-side]')
    drag(handles[1]!, 920, 930) // 从实际宽度缩小 10px。
    expect(instance.getSnapshot().details).toBe(320)
  })

  it('details column stays mounted at zero width', () => {
    const { frame, getByTestId } = mountFrame()
    expect(tracks(frame)).toEqual([280, 0])
    expect(getByTestId('details-content')).toBeTruthy()
    expect(frame.hasAttribute('data-details-collapsed')).toBe(true)
  })

  it('closed sidebar keeps its compact rail with mounted slot content and collapsed owner props', () => {
    const { frame, instance, slotCalls, getByTestId } = mountFrame()
    act(() => { instance.actions.toggleSidebar() })
    expect(tracks(frame)).toEqual([SIDEBAR_COLLAPSED, 0])
    expect(getByTestId('sidebar-content')).toBeTruthy()
    expect(frame.hasAttribute('data-sidebar-collapsed')).toBe(true)
    const lastSidebarCall = slotCalls.filter(c => c.key === 'sidebar').at(-1)!
    expect(lastSidebarCall.props).toEqual({
      collapsed: true, width: SIDEBAR_COLLAPSED, welcomeActionsVisible: false,
    })
  })

  it('viewport shrink triggers the concession chain via ResizeObserver', () => {
    const { frame, instance } = mountFrame()
    act(() => { instance.actions.openDetails() })
    frameWidth = 1250
    act(() => { fireResize?.(); vi.advanceTimersByTime(20) })
    expect(tracks(frame)).toEqual([280, 330])
    frameWidth = 1920
    act(() => { fireResize?.(); vi.advanceTimersByTime(20) })
    expect(tracks(frame)).toEqual([280, 360])
  })

  it('drag handles disappear for collapsed columns', () => {
    const { frame, instance } = mountFrame()
    expect(frame.querySelectorAll('[data-side]')).toHaveLength(1)
    act(() => { instance.actions.openDetails() })
    expect(frame.querySelectorAll('[data-side]')).toHaveLength(2)
    act(() => { instance.actions.closeDetails() })
    expect(frame.querySelectorAll('[data-side]')).toHaveLength(1)
    act(() => { instance.actions.toggleSidebar() })
    expect(frame.querySelectorAll('[data-side]')).toHaveLength(0)
  })
})

describe('AppFrame — fixed workbench', () => {
  it('opens beside the conversation without collapsing navigation', () => {
    const { frame, instance, ownerFor, getByTestId, publishWorkbench } = mountFrame()
    act(() => {
      instance.actions.openDetails()
      instance.actions.openWorkbench(FIRST_SESSION, true)
    })

    expect(tracks(frame)).toEqual([280, 1093])
    expect(rows(frame)).toBe(0)
    expect(frame.hasAttribute('data-workbench-shown')).toBe(true)
    expect(getByTestId('details-content').parentElement?.hasAttribute('inert')).toBe(true)
    expect(getByTestId('workbench-content').parentElement?.hasAttribute('inert')).toBe(false)
    expect(ownerFor('workbench')).toEqual({ shown: true, fullscreen: false, bottomOpen: false })
    expect(publishWorkbench).toHaveBeenLastCalledWith('s-test', {
      open: true, fullscreen: false, bottomOpen: false, floating: false,
    })
  })

  it('closes the right workbench when the header toggle is clicked again', () => {
    const { frame, instance } = mountFrame({ workspaceKeyOf: () => 'shared-workspace' })
    act(() => { instance.actions.openWorkbench(FIRST_SESSION, true) })
    expect(frame.hasAttribute('data-workbench-shown')).toBe(true)
    act(() => { instance.actions.toggleWorkbench(FIRST_SESSION) })
    expect(frame.hasAttribute('data-workbench-shown')).toBe(false)
  })
  it('isolates nonblank sessions in the same workspace and restores each right panel', () => {
    const { frame, instance, rerenderFrame, layout } = mountFrame({ workspaceKeyOf: () => 'shared-workspace' })
    const first = layout.workbench(FIRST_SESSION)
    const second = layout.workbench(SECOND_SESSION)
    act(() => {
      layout.openWorkbench(FIRST_SESSION)
      layout.toggleWorkbenchFullscreen(FIRST_SESSION)
      instance.actions.setWorkbench('shared-workspace', 700)
    })
    expect(first.getSnapshot()).toMatchObject({ open: true, fullscreen: true })
    expect(second.getSnapshot().open).toBe(false)

    selectedSession.current = SECOND_SESSION
    act(() => { rerenderFrame() })
    expect(tracks(frame)).toEqual([280, 0])
    expect(first.getSnapshot().open).toBe(false)
    expect(second.getSnapshot().open).toBe(false)
    act(() => { layout.openWorkbench(SECOND_SESSION) })
    expect(tracks(frame)).toEqual([280, 700])
    expect(second.getSnapshot()).toMatchObject({ open: true, fullscreen: false })

    selectedSession.current = FIRST_SESSION
    act(() => { rerenderFrame() })
    expect(first.getSnapshot()).toMatchObject({ open: true, fullscreen: true })
    selectedSession.current = SECOND_SESSION
    act(() => { rerenderFrame() })
    expect(tracks(frame)).toEqual([280, 700])
    expect(second.getSnapshot()).toMatchObject({ open: true, fullscreen: false })
  })

  it('在默认分栏放不下时抽屉不挤压对话，收起导航后工作台恢复并排', () => {
    frameWidth = 1280
    const b = mountFrame()
    const draft = b.getByRole('textbox', { name: '测试会话草稿' }) as HTMLTextAreaElement
    fireEvent.change(draft, { target: { value: '未发出的消息' } })
    const workbench = b.getByTestId('workbench-content')
    act(() => { b.instance.actions.openWorkbench(FIRST_SESSION, true) })
    const drawer = b.getByRole('dialog', { name: '右侧工作台' })
    expect(drawer.contains(workbench)).toBe(true)
    expect(document.activeElement).toBe(drawer)
    expect(tracks(b.frame)).toEqual([280, 0])
    expect(b.frame.style.getPropertyValue('--layout-workbench-drawer-width')).toBe('667px')
    const sidebar = b.getByTestId('sidebar-content')
    expect(sidebar.closest('[inert]')).not.toBeNull()
    expect(sidebar.closest('[data-hidden]')).toBeNull()
    expect(draft.closest('[inert]')).not.toBeNull()
    expect(draft.closest('[data-hidden]')).toBeNull()
    expect(b.frame.querySelector('[data-side="workbench"]')).toBeNull()
    expect(launcherVisible(b.frame)).toBe(false)
    act(() => { b.instance.actions.toggleSidebar() })
    expect(b.frame.hasAttribute('data-workbench-drawer')).toBe(false)
    expect(tracks(b.frame)).toEqual([SIDEBAR_COLLAPSED, 816])
    expect(sidebar.closest('[inert]')).toBeNull()
    expect(b.getByTestId('workbench-content')).toBe(workbench)
    expect(b.getByRole('textbox', { name: '测试会话草稿' })).toBe(draft)
    expect(draft.value).toBe('未发出的消息')
    expect(draft.closest('[inert]')).toBeNull()
    act(() => { b.instance.actions.toggleSidebar() })
    fireEvent.click(b.frame.querySelector('[data-workbench-mask]')!)
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(false)
    expect(draft.value).toBe('未发出的消息')
  })

  it('抽屉让内层菜单和终端优先消费 Escape，收起时保留底栏和工作台宽度偏好', () => {
    frameWidth = 1110
    const b = mountFrame()
    act(() => {
      b.instance.actions.setWorkbench('s-test', 580)
      b.instance.actions.openWorkbench(FIRST_SESSION, true)
      b.instance.actions.toggleWorkbenchBottom('s-test')
    })
    const dialog = b.getByRole('dialog', { name: '右侧工作台' })
    const popup = document.createElement('div')
    popup.setAttribute('role', 'menu')
    dialog.append(popup)
    fireEvent.keyDown(popup, { key: 'Escape' })
    expect(b.frame.hasAttribute('data-workbench-drawer')).toBe(true)
    popup.removeAttribute('role')
    popup.setAttribute('data-terminal-screen', '')
    fireEvent.keyDown(popup, { key: 'Escape' })
    expect(b.frame.hasAttribute('data-workbench-drawer')).toBe(true)
    popup.remove()
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(false)
    expect(rows(b.frame)).toBe(260)
    expect(b.instance.getSnapshot().workbench['s-test']?.width).toBe(580)
    act(() => { b.layout.openWorkbench(FIRST_SESSION) })
    act(() => { b.layout.showConversation(FIRST_SESSION) })
    expect(b.frame.hasAttribute('data-workbench-shown')).toBe(false)
    expect(launcherVisible(b.frame)).toBe(false)
  })

  it('responds to the external workbench controls for the session and its shared bottom', () => {
    const { frame, instance, ownerFor, getByTestId } = mountFrame()
    act(() => { instance.actions.openWorkbench(FIRST_SESSION, true) })

    act(() => { instance.actions.toggleWorkbenchBottom('s-test') })
    expect(rows(frame)).toBe(260)
    expect(frame.hasAttribute('data-bottom-open')).toBe(true)
    expect(ownerFor('workbench.bottom')).toEqual({ sessionId: 's-test', shown: true })
    expect(getByTestId('bottom-content').parentElement?.hasAttribute('inert')).toBe(false)

    act(() => { instance.actions.toggleWorkbenchFullscreen(FIRST_SESSION) })
    expect(tracks(frame)).toEqual([280, 1640])
    expect(frame.hasAttribute('data-workbench-fullscreen')).toBe(true)
    expect(conversationColumn(getByTestId('center-content'))?.hasAttribute('inert')).toBe(true)
    expect(frame.querySelector('[data-side="workbench"]')).toBeNull()

    act(() => { instance.actions.closeWorkbench(FIRST_SESSION) })
    expect(tracks(frame)).toEqual([280, 0])
    expect(rows(frame)).toBe(260)
    expect(getByTestId('workbench-content').parentElement?.hasAttribute('inert')).toBe(true)
    expect(conversationColumn(getByTestId('center-content'))?.hasAttribute('inert')).toBe(false)
  })

  it('首条消息到达后保留底栏和侧栏状态，并开始接收当前对话的高度下限', () => {
    selectedSessionBlank.current = true
    const { frame, instance, rerenderFrame, ownerFor, publishWorkbench } = mountFrame()
    act(() => {
      instance.actions.toggleSidebar()
      instance.actions.toggleWorkbenchBottom('s-test')
    })
    expect(frame.hasAttribute('data-bottom-open')).toBe(true)
    expect(frame.hasAttribute('data-sidebar-collapsed')).toBe(true)
    expect(ownerFor('sidebar')).toMatchObject({ welcomeActionsVisible: true })
    expect(ownerFor('conversation')).toEqual({ sidebarCollapsed: true })
    expect(publishWorkbench).toHaveBeenLastCalledWith('s-test', expect.objectContaining({ bottomOpen: true }))

    selectedSessionBlank.current = false
    act(() => { rerenderFrame() })
    expect(frame.hasAttribute('data-bottom-open')).toBe(true)
    expect(frame.hasAttribute('data-sidebar-collapsed')).toBe(true)
    expect(ownerFor('sidebar')).toMatchObject({ welcomeActionsVisible: false })
    const conversation = ownerFor('conversation') as ConvOwnerProps
    expect(conversation.sidebarCollapsed).toBe(true)
    expect(conversation.onMinimumHeightChange).toBeTypeOf('function')
  })

  it('opens the right workbench from the Hero files entry and publishes its visibility', () => {
    const { frame, instance, ownerFor, publishWorkbench } = mountFrame()

    act(() => { instance.actions.toggleHeroPanel('s-test', 'files', FIRST_SESSION) })
    expect(tracks(frame)).toEqual([280, 1093])
    expect(instance.getSnapshot().details).toBe(0)
    expect(ownerFor('workbench')).toEqual({ shown: true, fullscreen: false, bottomOpen: false })
    expect(publishWorkbench).toHaveBeenLastCalledWith('s-test', {
      open: true, fullscreen: false, bottomOpen: false, floating: false,
    })

    act(() => { instance.actions.toggleHeroPanel('s-test', 'files', FIRST_SESSION) })
    expect(ownerFor('workbench')).toEqual({ shown: false, fullscreen: false, bottomOpen: false })
    expect(publishWorkbench).toHaveBeenLastCalledWith('s-test', {
      open: false, fullscreen: false, bottomOpen: false, floating: false,
    })
  })

  it('terminal toggle opens only the bottom row from the closed state', () => {
    const { frame, instance, publishWorkbench, getByTestId } = mountFrame()
    act(() => { instance.actions.openDetails() })
    expect(tracks(frame)).toEqual([280, 360])

    act(() => { instance.actions.toggleWorkbenchBottom('s-test') })
    expect(tracks(frame)).toEqual([280, 0])
    expect(rows(frame)).toBe(260)
    expect(conversationColumn(getByTestId('center-content'))?.hasAttribute('inert')).toBe(false)
    expect(getByTestId('workbench-content').parentElement?.hasAttribute('inert')).toBe(true)
    expect(publishWorkbench).toHaveBeenLastCalledWith('s-test', {
      open: false, fullscreen: false, bottomOpen: true, floating: false,
    })
    act(() => { instance.actions.toggleWorkbenchBottom('s-test') })
    expect(tracks(frame)).toEqual([280, 0])
    expect(rows(frame)).toBe(0)
  })

  it('terminal toggle still opens the bottom row when only another session opened its right panel', () => {
    const { frame, instance, rerenderFrame, ownerFor } = mountFrame({
      workspaceKeyOf: () => 'shared-workspace',
    })
    act(() => { instance.actions.openWorkbench(FIRST_SESSION, true) })
    expect(frame.hasAttribute('data-workbench-shown')).toBe(true)

    selectedSession.current = 's-next' as SessionId
    act(() => { rerenderFrame() })
    expect(frame.hasAttribute('data-workbench-shown')).toBe(false)

    act(() => { instance.actions.toggleWorkbenchBottom('shared-workspace') })
    expect(rows(frame)).toBe(260)
    expect(frame.hasAttribute('data-bottom-open')).toBe(true)
    expect(frame.hasAttribute('data-workbench-shown')).toBe(false)
    expect(ownerFor('workbench.bottom')).toEqual({ sessionId: 's-next', shown: true })

    act(() => { instance.actions.toggleWorkbenchBottom('shared-workspace') })
    expect(rows(frame)).toBe(0)
  })

  it('Hero terminal occupies only the bottom row and keeps conversation available on narrow screens', () => {
    frameWidth = 768
    selectedSessionBlank.current = true
    const { frame, instance, getByTestId, ownerFor } = mountFrame()
    act(() => { instance.actions.toggleHeroPanel('s-test', 'bottom', 's-test' as SessionId) })
    expect(tracks(frame)).toEqual([SIDEBAR_COLLAPSED, 0])
    expect(rows(frame)).toBe(260)
    expect(getByTestId('workbench-content').parentElement?.hasAttribute('inert')).toBe(true)
    expect(conversationColumn(getByTestId('center-content'))?.hasAttribute('inert')).toBe(false)
    expect(ownerFor('sidebar')).toMatchObject({ welcomeActionsVisible: true })
    expect(ownerFor('workbench.bottom')).toEqual({ sessionId: 's-test', shown: true })
    act(() => { instance.actions.toggleHeroPanel('s-test', 'files', 's-test' as SessionId) })
    expect(rows(frame)).toBe(0)
    expect(tracks(frame)).toEqual([SIDEBAR_COLLAPSED, 0])
    expect(frame.hasAttribute('data-workbench-drawer')).toBe(true)
    expect(ownerFor('workbench.bottom')).toEqual({ sessionId: 's-test', shown: false })
  })

  it('closing a combined workbench leaves the bottom row visible', () => {
    const { frame, instance, ownerFor, publishWorkbench } = mountFrame()
    act(() => {
      instance.actions.openWorkbench(FIRST_SESSION, true)
      instance.actions.toggleWorkbenchBottom('s-test')
    })
    expect(rows(frame)).toBe(260)
    act(() => { instance.actions.closeWorkbench(FIRST_SESSION) })
    expect(tracks(frame)).toEqual([280, 0])
    expect(rows(frame)).toBe(260)
    expect(ownerFor('workbench.bottom')).toEqual({ sessionId: 's-test', shown: true })
    expect(publishWorkbench).toHaveBeenLastCalledWith('s-test', {
      open: false, fullscreen: false, bottomOpen: true, floating: false,
    })
  })

  it('窄屏保留折叠导航与对话宽度，抽屉实际覆盖对话区域', () => {
    frameWidth = 980
    const { frame, instance, ownerFor, getByTestId } = mountFrame()
    act(() => { instance.actions.openWorkbench(FIRST_SESSION, true) })
    expect(tracks(frame)).toEqual([SIDEBAR_COLLAPSED, 0])
    expect(frame.hasAttribute('data-workbench-drawer')).toBe(true)
    expect(frame.hasAttribute('data-sidebar-collapsed')).toBe(true)
    expect(frame.hasAttribute('data-workbench-fullscreen')).toBe(false)
    expect(conversationColumn(getByTestId('center-content'))?.hasAttribute('inert')).toBe(true)
    expect(ownerFor('workbench')).toMatchObject({ shown: true, fullscreen: false, drawer: true })
    expect(frame.querySelector('[data-side="sidebar"]')).toBeNull()
    expect(frame.querySelector('[data-side="workbench"]')).toBeNull()
  })

  it('drags workbench width and bottom height from their rendered bases', () => {
    const { frame, instance } = mountFrame()
    act(() => { instance.actions.openWorkbench(FIRST_SESSION, true) })
    drag(handleFor(frame, 'workbench'), 1500, 1440)
    expect(instance.getSnapshot().workbench['s-test' as SessionId]?.width).toBe(1153)
    expect(tracks(frame)).toEqual([280, 1153])

    act(() => { instance.actions.toggleWorkbenchBottom('s-test') })
    drag(handleFor(frame, 'bottom'), 820, 760, 'horizontal')
    expect(instance.getSnapshot().workbench['s-test' as SessionId]?.bottomHeight).toBe(320)
    expect(rows(frame)).toBe(320)
  })

  it('并排拖宽工作台时始终给对话留足 400px，缩放窗口不会改写手调宽度', () => {
    frameWidth = 1050
    const { frame, instance } = mountFrame()
    act(() => {
      instance.actions.setWorkbench('s-test', 350)
      instance.actions.openWorkbench(FIRST_SESSION, true)
    })
    expect(tracks(frame)).toEqual([280, 350])
    drag(handleFor(frame, 'workbench'), 700, 600)
    expect(tracks(frame)).toEqual([280, 370])
    frameWidth = 1040
    act(() => { fireResize?.(); vi.advanceTimersByTime(20) })
    expect(frame.hasAttribute('data-workbench-drawer')).toBe(true)
    expect(instance.getSnapshot().workbench['s-test']?.width).toBe(370)
    frameWidth = 1200
    act(() => { fireResize?.(); vi.advanceTimersByTime(20) })
    expect(tracks(frame)).toEqual([280, 370])
  })

  it('对话面板出现时，底栏和拖柄上限一起让出空间，面板消失后恢复原高度', () => {
    frameHeight = 520
    const { frame, instance, ownerFor } = mountFrame()
    act(() => { instance.actions.toggleWorkbenchBottom('s-test') })
    const { onMinimumHeightChange } = ownerFor('conversation') as ConvOwnerProps
    expect(rows(frame)).toBe(260)
    act(() => { onMinimumHeightChange!(312) })
    expect(rows(frame)).toBe(208)
    expect(handleFor(frame, 'bottom').getAttribute('aria-valuemax')).toBe('208')
    expect(instance.getSnapshot().workbench['s-test']?.bottomHeight).toBe(260)
    act(() => { onMinimumHeightChange!(0) })
    expect(rows(frame)).toBe(260)
  })

  it('底栏为较矮的上方工作区让位，窗口变高后恢复偏好', () => {
    frameHeight = 300
    const { frame, instance } = mountFrame()
    act(() => {
      instance.actions.openWorkbench(FIRST_SESSION, true)
      instance.actions.toggleWorkbenchBottom('s-test')
    })
    expect(rows(frame)).toBe(60)
    frameHeight = 1080
    act(() => { fireResize?.(); vi.advanceTimersByTime(20) })
    expect(rows(frame)).toBe(260)
  })

  it('restores each session workbench independently after switching sessions', () => {
    const { frame, instance, rerenderFrame } = mountFrame({ workspaceKeyOf: id => id })
    act(() => { instance.actions.openWorkbench(FIRST_SESSION, true) })
    selectedSession.current = 's-next' as SessionId
    act(() => { rerenderFrame() })
    expect(tracks(frame)).toEqual([280, 0])

    selectedSession.current = 's-test' as SessionId
    act(() => { rerenderFrame() })
    expect(tracks(frame)).toEqual([280, 1093])
  })
})

describe('AppFrame — maximized workbench conversation', () => {
  it('projects the floating conversation onto the workbench state so native content can step aside', () => {
    const b = mountFrame()
    expect(b.publishWorkbench).toHaveBeenLastCalledWith(FIRST_SESSION, {
      open: false, fullscreen: false, bottomOpen: false, floating: false,
    })
    openFloating(b)
    expect(b.frame.hasAttribute('data-workbench-fullscreen')).toBe(true)
    expect(b.publishWorkbench).toHaveBeenLastCalledWith(FIRST_SESSION, {
      open: true, fullscreen: true, bottomOpen: false, floating: true,
    })
    fireEvent.click(b.getByRole('button', { name: '收起悬浮对话' }))
    // 收起后回到胶囊：工作台仍最大化，但内容区不再被浮窗压住。
    expect(b.publishWorkbench).toHaveBeenLastCalledWith(FIRST_SESSION, {
      open: true, fullscreen: true, bottomOpen: false, floating: false,
    })
  })

  it('docks a retained conversation at the nearest of three bottom anchors and reopens its launcher there', () => {
    const b = mountFrame()
    const center = b.getByTestId('center-content')
    const textarea = b.getByRole('textbox', { name: '测试会话草稿' }) as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: '保留的草稿' } })
    const dialog = openFloating(b)
    const handle = floatingHandle(b.frame)
    expect(b.frame.getAttribute('data-floating-dock')).toBe('center')
    expect(handle.tagName).toBe('BUTTON')
    expect(handle.hasAttribute('aria-valuetext') || handle.hasAttribute('aria-describedby')).toBe(true)

    moveFloating(handle, 330)
    finishFloating(handle, 330)
    expect(b.frame.getAttribute('data-floating-dock')).toBe('left')
    expect(floatingDialog(b.frame)).toBe(dialog)
    expect(b.getByTestId('center-content')).toBe(center)
    expect(b.getByRole('textbox', { name: '测试会话草稿' })).toBe(textarea)

    fireEvent.click(b.getByRole('button', { name: '收起悬浮对话' }))
    expect(floatingLauncher(b.frame)?.getAttribute('aria-expanded')).toBe('false')
    expect(b.frame.getAttribute('data-floating-dock')).toBe('left')
    fireEvent.click(floatingLauncher(b.frame)!)
    expect(floatingDialog(b.frame)).toBe(dialog)
    expect(textarea.value).toBe('保留的草稿')

    moveFloating(floatingHandle(b.frame), 1820)
    finishFloating(floatingHandle(b.frame), 1820)
    expect(b.frame.getAttribute('data-floating-dock')).toBe('right')
    moveFloating(floatingHandle(b.frame), 1100)
    finishFloating(floatingHandle(b.frame), 1100)
    expect(b.frame.getAttribute('data-floating-dock')).toBe('center')
    expect(b.frame.querySelectorAll('[data-testid="center-content"]')).toHaveLength(1)
  })

  it('moves among docks with keyboard arrows, Home and End without minimizing', () => {
    const b = mountFrame()
    const dialog = openFloating(b)
    const handle = floatingHandle(b.frame)
    const hint = b.frame.querySelector<HTMLElement>(`#${handle.getAttribute('aria-describedby')}`)
    expect(hint?.textContent).toContain('底部居中')
    expect(hint?.textContent).toContain('方向键')
    for (const [key, dock] of [
      ['ArrowLeft', 'left'], ['ArrowLeft', 'left'], ['ArrowRight', 'center'],
      ['ArrowRight', 'right'], ['ArrowRight', 'right'], ['Home', 'left'], ['End', 'right'],
    ] as const) {
      fireEvent.keyDown(handle, { key })
      expect(b.frame.getAttribute('data-floating-dock')).toBe(dock)
      expect(floatingDialog(b.frame)).toBe(dialog)
    }
    expect(hint?.textContent).toContain('右下角')
  })

  it('only begins a floating drag with the primary pointer on its dedicated handle', () => {
    const b = mountFrame()
    const dialog = openFloating(b)
    const handle = floatingHandle(b.frame)
    act(() => {
      handle.dispatchEvent(new PointerEvent('pointerdown', {
        pointerId: 51, button: 2, clientX: 1100, clientY: 390, bubbles: true,
      }))
      handle.dispatchEvent(new PointerEvent('pointermove', {
        pointerId: 51, clientX: 330, clientY: 390, bubbles: true,
      }))
      handle.dispatchEvent(new PointerEvent('pointerup', {
        pointerId: 51, clientX: 330, clientY: 390, bubbles: true,
      }))
    })
    expect(handle.hasPointerCapture(51)).toBe(false)
    expect(b.frame.getAttribute('data-floating-dock')).toBe('center')
    expect(floatingDialog(b.frame)).toBe(dialog)
    fireEvent.pointerDown(b.getByRole('button', { name: '收起悬浮对话' }), {
      pointerId: 52, button: 0, clientX: 1100, clientY: 390,
    })
    expect(handle.hasPointerCapture(52)).toBe(false)
    expect(floatingDialog(b.frame)).toBe(dialog)
    fireEvent.click(b.getByRole('button', { name: '收起悬浮对话' }))
    expect(floatingDialog(b.frame)).toBeNull()
  })

  it.each(['pointercancel', 'lostpointercapture', 'blur', 'Escape'] as const)(
    '%s cancels an active drag, restores the prior dock, and keeps the dialog open', (reason) => {
      const b = mountFrame()
      const dialog = openFloating(b)
      const handle = floatingHandle(b.frame)
      moveFloating(handle, 330, 120)
      if (reason === 'lostpointercapture') handle.releasePointerCapture(51)
      act(() => {
        if (reason === 'blur') window.dispatchEvent(new Event('blur'))
        else if (reason === 'Escape') fireEvent.keyDown(handle, { key: 'Escape', cancelable: true })
        else handle.dispatchEvent(new PointerEvent(reason, { pointerId: 51, bubbles: true }))
      })
      expect(handle.hasPointerCapture(51)).toBe(false)
      expect(b.frame.getAttribute('data-floating-dock')).toBe('center')
      expect(floatingDialog(b.frame)).toBe(dialog)
      act(() => { vi.runOnlyPendingTimers() })
      expect(b.frame.getAttribute('data-floating-dock')).toBe('center')
      expect(floatingDialog(b.frame)).toBe(dialog)
    },
  )

  it('cancels a pending gesture when its session context changes and releases capture', () => {
    const b = mountFrame({ workspaceKeyOf: () => 'shared-workspace' })
    const dialog = openFloating(b, false, 'shared-workspace')
    const handle = floatingHandle(b.frame)
    moveFloating(handle, 330, 390, false)
    expect(handle.hasPointerCapture(51)).toBe(true)
    selectedSession.current = 's-next' as SessionId
    act(() => { b.rerenderFrame() })
    expect(floatingDialog(b.frame)).toBeNull()
    expect(handle.hasPointerCapture(51)).toBe(false)
    act(() => { vi.runOnlyPendingTimers() })
    expect(b.frame.getAttribute('data-floating-dock')).toBe('center')
    expect(b.queryByTestId('center-content')).not.toBeNull()
    expect(dialog).not.toBe(floatingDialog(b.frame))
  })

  it.each(['page', 'fullscreen', 'workbench'] as const)(
    'releases a pending gesture when %s hides the floating conversation', (context) => {
      const b = mountFrame()
      openFloating(b)
      const handle = floatingHandle(b.frame)
      fireEvent.keyDown(handle, { key: 'Home' })
      moveFloating(handle, 1820, 390, false)
      expect(handle.hasPointerCapture(51)).toBe(true)
      act(() => {
        if (context === 'page') b.instance.actions.openPage('image-gallery', 's-test' as SessionId)
        else if (context === 'fullscreen') b.instance.actions.toggleWorkbenchFullscreen(FIRST_SESSION)
        else b.instance.actions.closeWorkbench(FIRST_SESSION)
      })
      expect(floatingDialog(b.frame)).toBeNull()
      expect(handle.hasPointerCapture(51)).toBe(false)
      act(() => { vi.runOnlyPendingTimers() })
      expect(b.frame.getAttribute('data-floating-dock')).toBe('left')
      expect(b.getByTestId('center-content')).toBeTruthy()
    },
  )

  it('keeps the floating window above a terminal bottom row on a narrow viewport', () => {
    frameWidth = 768
    const b = mountFrame()
    const dialog = openFloating(b, true)
    const handle = floatingHandle(b.frame)
    expect(rows(b.frame)).toBe(260)
    moveFloating(handle, -400, 3000)
    finishFloating(handle, -400, 3000)
    expect(b.frame.getAttribute('data-floating-dock')).toBe('left')
    expect(floatingDialog(b.frame)).toBe(dialog)
    expect(b.getByTestId('bottom-content').parentElement?.hasAttribute('inert')).toBe(false)
    expect(b.frame.style.getPropertyValue('--layout-bottom-height')).toBe('260px')
  })

  it('clamps live drag preview inside the sidebar and terminal bounds, then removes transient coordinates', () => {
    frameWidth = 768
    const b = mountFrame()
    const dialog = openFloating(b, true)
    const handle = floatingHandle(b.frame)
    moveFloating(handle, -3000, -3000)
    expect(dialog.getAttribute('data-floating-dragging')).toBe('true')
    expect(dialog.style.getPropertyValue('--layout-floating-left')).toBe('68px')
    expect(dialog.style.getPropertyValue('--layout-floating-top')).toBe('12px')
    act(() => {
      handle.dispatchEvent(new PointerEvent('pointermove', {
        pointerId: 51, clientX: 3000, clientY: 3000, bubbles: true,
      }))
      vi.advanceTimersByTime(20)
    })
    expect(dialog.style.getPropertyValue('--layout-floating-left')).toBe('116px')
    expect(dialog.style.getPropertyValue('--layout-floating-top')).toBe('108px')
    finishFloating(handle, 3000, 3000)
    expect(b.frame.getAttribute('data-floating-dock')).toBe('right')
    expect(dialog.hasAttribute('data-floating-dragging')).toBe(false)
    expect(dialog.style.getPropertyValue('--layout-floating-left')).toBe('')
    expect(dialog.style.getPropertyValue('--layout-floating-top')).toBe('')
  })

  it('snaps from the final pointerup even when the preview frame is still pending', () => {
    const b = mountFrame()
    const dialog = openFloating(b)
    const handle = floatingHandle(b.frame)
    moveFloating(handle, 330, 390, false)
    expect(handle.hasPointerCapture(51)).toBe(true)
    finishFloating(handle, 330)
    expect(handle.hasPointerCapture(51)).toBe(false)
    expect(b.frame.getAttribute('data-floating-dock')).toBe('left')
    expect(dialog.hasAttribute('data-floating-dragging')).toBe(false)
    act(() => { vi.runOnlyPendingTimers() })
    expect(b.frame.getAttribute('data-floating-dock')).toBe('left')
  })

  it('reclamps an active preview when the sidebar expands and the terminal bottom row opens without pointer movement', () => {
    const b = mountFrame()
    const dialog = openFloating(b)
    const handle = floatingHandle(b.frame)
    moveFloating(handle, -3000, 3000)
    expect(dialog.style.getPropertyValue('--layout-floating-left')).toBe('292px')
    expect(dialog.style.getPropertyValue('--layout-floating-top')).toBe('368px')

    act(() => { b.instance.actions.setSidebar(420) })
    expect(dialog.style.getPropertyValue('--layout-floating-left')).toBe('432px')
    expect(dialog.style.getPropertyValue('--layout-floating-top')).toBe('368px')
    act(() => { b.instance.actions.toggleWorkbenchBottom('s-test') })
    expect(dialog.style.getPropertyValue('--layout-floating-left')).toBe('432px')
    expect(dialog.style.getPropertyValue('--layout-floating-top')).toBe('108px')

    finishFloating(handle, -3000, 3000)
    expect(handle.hasPointerCapture(51)).toBe(false)
    expect(dialog.hasAttribute('data-floating-dragging')).toBe(false)
    expect(b.frame.getAttribute('data-floating-dock')).toBe('left')
  })

  it('reclamps an active preview after ResizeObserver narrows and shortens the frame without pointer movement', () => {
    const b = mountFrame()
    const dialog = openFloating(b)
    const handle = floatingHandle(b.frame)
    moveFloating(handle, 3000, 3000)
    expect(dialog.style.getPropertyValue('--layout-floating-left')).toBe('1268px')
    expect(dialog.style.getPropertyValue('--layout-floating-top')).toBe('368px')

    frameWidth = 980
    act(() => { fireResize?.(); vi.advanceTimersByTime(20) })
    expect(dialog.style.getPropertyValue('--layout-floating-left')).toBe('328px')
    expect(dialog.style.getPropertyValue('--layout-floating-top')).toBe('368px')
    frameHeight = 600
    act(() => { fireResize?.(); vi.advanceTimersByTime(20) })
    expect(dialog.style.getPropertyValue('--layout-floating-left')).toBe('328px')
    expect(dialog.style.getPropertyValue('--layout-floating-top')).toBe('12px')

    finishFloating(handle, 3000, 3000)
    expect(handle.hasPointerCapture(51)).toBe(false)
    expect(dialog.hasAttribute('data-floating-dragging')).toBe(false)
    expect(b.frame.getAttribute('data-floating-dock')).toBe('right')
  })

  it('shows a collapsed launcher only when the workbench actually takes over the conversation', () => {
    const b = mountFrame()
    expect(launcherVisible(b.frame)).toBe(false)
    act(() => { b.instance.actions.openWorkbench(FIRST_SESSION, true) })
    expect(launcherVisible(b.frame)).toBe(false)
    act(() => { b.instance.actions.toggleWorkbenchFullscreen(FIRST_SESSION) })
    const launcher = floatingLauncher(b.frame)
    expect(launcherVisible(b.frame)).toBe(true)
    expect(launcher?.getAttribute('aria-expanded')).toBe('false')
    expect(launcher?.getAttribute('aria-controls')).toBe('dsh-layout-floating-conversation')
    expect(floatingDialog(b.frame)).toBeNull()
    expect(b.getByTestId('center-content').closest('[inert]')).not.toBeNull()

    selectedSession.current = undefined
    act(() => { b.rerenderFrame() })
    expect(launcherVisible(b.frame)).toBe(false)
  })

  it('opens one retained conversation DOM with its draft, without changing the grid or rendering the slot twice', () => {
    const b = mountFrame()
    const center = b.getByTestId('center-content')
    const textarea = b.getByRole('textbox', { name: '测试会话草稿' }) as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: '未发送的草稿' } })
    act(() => {
      b.instance.actions.openWorkbench(FIRST_SESSION, true)
      b.instance.actions.toggleWorkbenchFullscreen(FIRST_SESSION)
    })
    const grid = b.frame.style.gridTemplateColumns
    const gridRows = b.frame.style.gridTemplateRows
    fireEvent.click(floatingLauncher(b.frame)!)

    const dialog = floatingDialog(b.frame)
    expect(dialog).not.toBeNull()
    expect(dialog?.hasAttribute('aria-modal')).toBe(false)
    expect(launcherVisible(b.frame)).toBe(false)
    expect(dialog?.contains(center)).toBe(true)
    expect(center.closest('[inert]')).toBeNull()
    expect(b.frame.querySelectorAll('[data-testid="center-content"]')).toHaveLength(1)
    expect(b.frame.querySelectorAll('textarea[aria-label="测试会话草稿"]')).toHaveLength(1)
    expect(b.getByTestId('center-content')).toBe(center)
    expect(b.getByRole('textbox', { name: '测试会话草稿' })).toBe(textarea)
    expect(textarea.value).toBe('未发送的草稿')
    expect(b.frame.style.gridTemplateColumns).toBe(grid)
    expect(b.frame.style.gridTemplateRows).toBe(gridRows)

    const launcher = floatingLauncher(b.frame)!
    fireEvent.click(b.getByRole('button', { name: '收起悬浮对话' }))
    expect(floatingDialog(b.frame)).toBeNull()
    expect(document.activeElement).toBe(launcher)
    expect(b.getByTestId('center-content')).toBe(center)
    expect(textarea.value).toBe('未发送的草稿')
    expect(center.closest('[inert]')).not.toBeNull()
    expect(floatingLauncher(b.frame)?.getAttribute('aria-expanded')).toBe('false')

    act(() => { b.instance.actions.toggleWorkbenchFullscreen(FIRST_SESSION) })
    expect(launcherVisible(b.frame)).toBe(false)
    expect(b.getByTestId('center-content')).toBe(center)
    expect(textarea.value).toBe('未发送的草稿')
    expect(center.closest('[inert]')).toBeNull()

    act(() => { b.instance.actions.toggleWorkbenchFullscreen(FIRST_SESSION) })
    fireEvent.click(floatingLauncher(b.frame)!)
    expect(floatingDialog(b.frame)).not.toBeNull()
    act(() => { b.instance.actions.toggleWorkbenchFullscreen(FIRST_SESSION) })
    expect(floatingDialog(b.frame)).toBeNull()
    act(() => { b.instance.actions.toggleWorkbenchFullscreen(FIRST_SESSION) })
    expect(launcherVisible(b.frame)).toBe(true)
    expect(floatingLauncher(b.frame)?.getAttribute('aria-expanded')).toBe('false')
  })

  it('窄屏抽屉只在手动最大化后显示悬浮对话入口，底栏始终保持原位', () => {
    frameWidth = 768
    const b = mountFrame()
    act(() => {
      b.instance.actions.openWorkbench(FIRST_SESSION, true)
      b.instance.actions.toggleWorkbenchBottom('s-test')
    })
    expect(b.frame.hasAttribute('data-workbench-drawer')).toBe(true)
    expect(launcherVisible(b.frame)).toBe(false)
    act(() => { b.instance.actions.toggleWorkbenchFullscreen(FIRST_SESSION) })
    expect(b.frame.hasAttribute('data-workbench-drawer')).toBe(false)
    expect(b.frame.hasAttribute('data-workbench-fullscreen')).toBe(true)
    expect(launcherVisible(b.frame)).toBe(true)
    const before = [b.frame.style.gridTemplateColumns, b.frame.style.gridTemplateRows]
    expect(rows(b.frame)).toBe(260)
    expect(b.frame.style.getPropertyValue('--layout-sidebar-width')).toBe(`${SIDEBAR_COLLAPSED}px`)
    expect(b.frame.style.getPropertyValue('--layout-bottom-height')).toBe('260px')
    fireEvent.click(floatingLauncher(b.frame)!)
    expect(floatingDialog(b.frame)).not.toBeNull()
    expect([b.frame.style.gridTemplateColumns, b.frame.style.gridTemplateRows]).toEqual(before)
    expect(b.frame.style.getPropertyValue('--layout-bottom-height')).toBe('260px')
    expect(b.ownerFor('workbench.bottom')).toEqual({ sessionId: 's-test', shown: true })
    expect(b.getByTestId('bottom-content').parentElement?.hasAttribute('inert')).toBe(false)
  })

  it('resets the window when the selected session, page, or workbench context changes', () => {
    const b = mountFrame({ workspaceKeyOf: () => 'shared-workspace' })
    act(() => {
      b.instance.actions.openWorkbench(FIRST_SESSION, true)
      b.instance.actions.toggleWorkbenchFullscreen(FIRST_SESSION)
      b.instance.actions.openWorkbench(SECOND_SESSION, false)
      b.instance.actions.toggleWorkbenchFullscreen(SECOND_SESSION)
    })
    fireEvent.click(floatingLauncher(b.frame)!)
    expect(floatingDialog(b.frame)).not.toBeNull()

    selectedSession.current = 's-next' as SessionId
    act(() => { b.rerenderFrame() })
    expect(floatingDialog(b.frame)).toBeNull()
    expect(floatingLauncher(b.frame)?.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(floatingLauncher(b.frame)!)
    expect(floatingDialog(b.frame)).not.toBeNull()

    act(() => { b.instance.actions.openPage('image-gallery', 's-next' as SessionId) })
    expect(floatingDialog(b.frame)).toBeNull()
    expect(launcherVisible(b.frame)).toBe(false)
    act(() => { b.instance.actions.closePage() })
    expect(floatingLauncher(b.frame)?.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(floatingLauncher(b.frame)!)
    act(() => { b.instance.actions.closeWorkbench(SECOND_SESSION) })
    expect(floatingDialog(b.frame)).toBeNull()
    expect(launcherVisible(b.frame)).toBe(false)
  })

  it('lets an expanded trigger dismiss its controlled portal region before minimizing', () => {
    const b = mountFrame({ controlledRegion: true })
    act(() => {
      b.instance.actions.openWorkbench(FIRST_SESSION, true)
      b.instance.actions.toggleWorkbenchFullscreen(FIRST_SESSION)
    })
    const launcher = floatingLauncher(b.frame)!
    fireEvent.click(launcher)
    const dialog = floatingDialog(b.frame)
    const trigger = b.getByRole('button', { name: '协作详情' })
    fireEvent.click(trigger)
    trigger.focus()
    const region = b.getByRole('region', { name: '内部协作弹层' })
    expect(dialog?.contains(region)).toBe(false)

    fireEvent.keyDown(trigger, { key: 'Escape', cancelable: true })
    expect(b.queryByRole('region', { name: '内部协作弹层' })).toBeNull()
    expect(floatingDialog(b.frame)).toBe(dialog)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')

    fireEvent.keyDown(trigger, { key: 'Escape', cancelable: true })
    expect(floatingDialog(b.frame)).toBeNull()
    expect(document.activeElement).toBe(launcher)
  })

  it('honors a nested Escape dismissal before minimizing; an unclaimed Escape returns focus to the launcher', async () => {
    const b = mountFrame()
    act(() => {
      b.instance.actions.openWorkbench(FIRST_SESSION, true)
      b.instance.actions.toggleWorkbenchFullscreen(FIRST_SESSION)
    })
    const launcher = floatingLauncher(b.frame)!
    fireEvent.click(launcher)
    expect(document.activeElement).toBe(b.getByRole('button', { name: '收起悬浮对话' }))
    const textarea = b.getByRole('textbox', { name: '测试会话草稿' })
    b.consumeEscape.current = true
    fireEvent.keyDown(textarea, { key: 'Escape', cancelable: true })
    expect(floatingDialog(b.frame)).not.toBeNull()

    b.consumeEscape.current = false
    await act(async () => { fireEvent.keyDown(textarea, { key: 'Escape', cancelable: true }) })
    expect(floatingDialog(b.frame)).toBeNull()
    expect(document.activeElement).toBe(launcher)
  })

  it.each([
    { mode: 'inline-anchor' as const, focus: 'anchor' },
    { mode: 'portal-item' as const, focus: 'menuitem' },
  ])('closes a real $mode Menu on Escape from its $focus before minimizing the conversation', async ({ mode }) => {
    const b = mountFrame({ menuMode: mode })
    act(() => {
      b.instance.actions.openWorkbench(FIRST_SESSION, true)
      b.instance.actions.toggleWorkbenchFullscreen(FIRST_SESSION)
    })
    const launcher = floatingLauncher(b.frame)!
    fireEvent.click(launcher)
    const dialog = floatingDialog(b.frame)
    const anchor = b.getByRole('button', { name: '内部菜单' })
    fireEvent.click(anchor)
    expect(b.getByRole('menu')).toBeTruthy()
    const firstTarget = mode === 'portal-item' ? b.getByRole('menuitem', { name: '菜单选项' }) : anchor
    if (mode === 'inline-anchor') anchor.focus()
    expect(document.activeElement).toBe(firstTarget)
    fireEvent.keyDown(firstTarget, { key: 'Escape', cancelable: true })
    expect(b.queryByRole('menu')).toBeNull()
    expect(floatingDialog(b.frame)).toBe(dialog)

    anchor.focus()
    await act(async () => { fireEvent.keyDown(anchor, { key: 'Escape', cancelable: true }) })
    expect(floatingDialog(b.frame)).toBeNull()
    expect(document.activeElement).toBe(launcher)
  })
})

describe('AppFrame — narrow-viewport auto-collapse', () => {
  it('restores rail panel controls when a blank Session workbench covers the welcome page', () => {
    frameWidth = 768
    selectedSessionBlank.current = true
    const { frame, instance, ownerFor } = mountFrame()
    expect(ownerFor('sidebar')).toMatchObject({ welcomeActionsVisible: true })

    act(() => { instance.actions.openWorkbench(FIRST_SESSION, true) })
    expect(frame.hasAttribute('data-workbench-drawer')).toBe(true)
    expect(ownerFor('sidebar')).toMatchObject({ welcomeActionsVisible: false })

    act(() => { instance.actions.closeWorkbench(FIRST_SESSION) })
    expect(ownerFor('sidebar')).toMatchObject({ welcomeActionsVisible: true })
  })

  it('mounts collapsed below the breakpoint with no sidebar handle', () => {
    frameWidth = 980
    const { frame, slotCalls } = mountFrame()
    expect(tracks(frame)).toEqual([SIDEBAR_COLLAPSED, 0])
    expect(frame.hasAttribute('data-sidebar-collapsed')).toBe(true)
    expect(slotCalls.filter(c => c.key === 'sidebar').at(-1)!.props).toEqual({
      collapsed: true, width: SIDEBAR_COLLAPSED, welcomeActionsVisible: false,
    })
    expect(frame.querySelectorAll('[data-side]')).toHaveLength(0)
  })

  it('narrow toggle re-expands over the squeezed center and back', () => {
    frameWidth = 980
    const { frame, instance } = mountFrame()
    act(() => { instance.actions.toggleSidebar() })
    expect(tracks(frame)).toEqual([280, 0])
    expect(frame.hasAttribute('data-sidebar-collapsed')).toBe(false)
    expect(frame.querySelectorAll('[data-side]')).toHaveLength(1)
    act(() => { instance.actions.toggleSidebar() })
    expect(tracks(frame)).toEqual([SIDEBAR_COLLAPSED, 0])
  })

  it('a wide-closed preference re-expands at the contract default while narrow', () => {
    frameWidth = 1920
    const { frame, instance } = mountFrame()
    act(() => { instance.actions.toggleSidebar() }) // 宽屏关闭后偏好为 0。
    frameWidth = 980
    act(() => { fireResize?.(); vi.advanceTimersByTime(20) })
    act(() => { instance.actions.toggleSidebar() })
    expect(tracks(frame)).toEqual([280, 0])
    expect(instance.getSnapshot().sidebar).toBe(0) // 窄屏临时展开不改写偏好。
  })

  it('shrinking across the breakpoint auto-collapses; re-widening restores the drag width', () => {
    const { frame, instance } = mountFrame()
    act(() => { instance.actions.setSidebar(400) })
    frameWidth = 980
    act(() => { fireResize?.(); vi.advanceTimersByTime(20) })
    expect(tracks(frame)).toEqual([SIDEBAR_COLLAPSED, 0])
    frameWidth = 1920
    act(() => { fireResize?.(); vi.advanceTimersByTime(20) })
    expect(tracks(frame)).toEqual([400, 0])
  })
})

describe('AppFrame — guard branches', () => {
  it('exposes keyboard-operable separators for vertical and horizontal resizing', () => {
    const { frame, instance } = mountFrame()
    const sidebar = handleFor(frame, 'sidebar')
    expect(sidebar.getAttribute('role')).toBe('separator')
    expect(sidebar.getAttribute('aria-orientation')).toBe('vertical')
    expect(sidebar.getAttribute('aria-valuemin')).toBe(String(SIDEBAR_MIN))
    expect(sidebar.getAttribute('aria-valuemax')).toBe(String(SIDEBAR_MAX))

    act(() => { sidebar.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })
    expect(instance.getSnapshot().sidebar).toBe(296)
    act(() => { sidebar.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })) })
    expect(instance.getSnapshot().sidebar).toBe(SIDEBAR_MIN)
    act(() => { sidebar.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })) })
    expect(instance.getSnapshot().sidebar).toBe(SIDEBAR_MAX)
    act(() => { sidebar.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(instance.getSnapshot().sidebar).toBe(SIDEBAR_MAX)

    act(() => {
      instance.actions.openWorkbench(FIRST_SESSION, true)
      instance.actions.toggleWorkbenchBottom('s-test')
    })
    const workbench = handleFor(frame, 'workbench')
    // 导航栏已被拖到 420px：主内容 1500px 的自动分配是 1000px，左移一档到 984px。
    act(() => { workbench.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })) })
    expect(instance.getSnapshot().workbench['s-test' as SessionId]?.width).toBe(984)
    act(() => { workbench.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })) })
    expect(instance.getSnapshot().workbench['s-test' as SessionId]?.width).toBe(WORKBENCH_MIN)
    act(() => { workbench.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })) })
    expect(instance.getSnapshot().workbench['s-test' as SessionId]?.width).toBe(frameWidth - SIDEBAR_MAX - WORKBENCH_CONVERSATION_MIN)

    const bottom = handleFor(frame, 'bottom')
    expect(bottom.getAttribute('aria-orientation')).toBe('horizontal')
    act(() => { bottom.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })) })
    expect(instance.getSnapshot().workbench['s-test' as SessionId]?.bottomHeight).toBe(276)
    act(() => { bottom.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) })
    expect(instance.getSnapshot().workbench['s-test' as SessionId]?.bottomHeight).toBe(260)
    act(() => { bottom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })) })
    expect(instance.getSnapshot().workbench['s-test' as SessionId]?.bottomHeight).toBe(WORKBENCH_BOTTOM_MIN)
    act(() => { bottom.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })) })
    expect(instance.getSnapshot().workbench['s-test' as SessionId]?.bottomHeight).toBe(WORKBENCH_BOTTOM_MAX)

    act(() => { instance.actions.openDetails() })
    const details = handleFor(frame, 'details')
    act(() => { details.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })) })
    expect(instance.getSnapshot().details).toBe(376)
    act(() => { details.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })) })
    expect(instance.getSnapshot().details).toBe(DETAILS_MIN)
    act(() => { details.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })) })
    expect(instance.getSnapshot().details).toBe(DETAILS_MAX)
  })

  it('ignores secondary and concurrent pointer starts', () => {
    const { frame, instance } = mountFrame()
    const handle = handleFor(frame, 'sidebar')
    act(() => {
      handle.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, button: 2, clientX: 280, bubbles: true }))
      handle.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 340, bubbles: true }))
      vi.advanceTimersByTime(20)
    })
    expect(instance.getSnapshot().sidebar).toBe(280)

    act(() => {
      handle.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, button: 0, clientX: 280, bubbles: true }))
      handle.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 2, button: 0, clientX: 300, bubbles: true }))
      handle.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 2, bubbles: true }))
      handle.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true }))
    })
    expect(instance.getSnapshot().sidebar).toBe(280)
    expect(frame.hasAttribute('data-dragging')).toBe(false)
  })

  it('lost pointer capture and window blur cancel pending drag frames', () => {
    const { frame, instance } = mountFrame()
    const handle = handleFor(frame, 'sidebar')
    act(() => {
      handle.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: 280, bubbles: true }))
      handle.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 350, bubbles: true }))
      handle.releasePointerCapture(1)
      handle.dispatchEvent(new PointerEvent('lostpointercapture', { pointerId: 1, bubbles: true }))
      vi.advanceTimersByTime(20)
    })
    expect(instance.getSnapshot().sidebar).toBe(280)

    act(() => {
      handle.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 2, clientX: 280, bubbles: true }))
    })
    act(() => {
      handle.dispatchEvent(new PointerEvent('pointermove', { pointerId: 2, clientX: 360, bubbles: true }))
      window.dispatchEvent(new Event('blur'))
      vi.advanceTimersByTime(20)
    })
    expect(instance.getSnapshot().sidebar).toBe(280)
    expect(frame.hasAttribute('data-dragging')).toBe(false)
  })

  it('pointer moves without capture are ignored (no width write)', () => {
    const { frame, instance } = mountFrame()
    const handle = frame.querySelectorAll('[data-side]')[0]!
    const before = instance.getSnapshot().sidebar
    // 没有 pointerdown 的 move 与 up 必须被忽略。
    act(() => {
      handle.dispatchEvent(new PointerEvent('pointermove', { pointerId: 9, clientX: 500, bubbles: true }))
      vi.advanceTimersByTime(20)
      handle.dispatchEvent(new PointerEvent('pointerup', { pointerId: 9, clientX: 500, bubbles: true }))
    })
    expect(instance.getSnapshot().sidebar).toBe(before)
  })

  it('two moves inside one frame coalesce through the pending rAF', () => {
    const { frame, instance } = mountFrame()
    const handle = frame.querySelectorAll('[data-side]')[0]!
    act(() => { handle.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: 280, bubbles: true })) })
    act(() => {
      // 同一帧内的第二次移动复用待处理 rAF，flush 使用最新坐标。
      handle.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 320, bubbles: true }))
      handle.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 340, bubbles: true }))
      vi.advanceTimersByTime(20)
    })
    act(() => { handle.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: 340, bubbles: true })) })
    expect(instance.getSnapshot().sidebar).toBe(340)
  })

  it('pointerup with a pending rAF cancels it and commits the final position', () => {
    const { frame, instance } = mountFrame()
    const handle = frame.querySelectorAll('[data-side]')[0]!
    act(() => { handle.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: 280, bubbles: true })) })
    act(() => {
      handle.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 360, bubbles: true }))
      // 不推进计时器，让 pointerup 在 rAF 仍待处理时到达。
      handle.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: 360, bubbles: true }))
    })
    expect(instance.getSnapshot().sidebar).toBe(360)
  })

  it('zero-width resize reports are ignored (display:none window)', () => {
    const { frame } = mountFrame()
    frameWidth = 0
    act(() => { fireResize?.(); vi.advanceTimersByTime(20) })
    // 轨道继续使用最后一次非零视口尺寸。
    expect(tracks(frame)).toEqual([280, 0])
  })

  it('zero-height and unchanged resize reports preserve the current geometry', () => {
    const { frame } = mountFrame()
    frameHeight = 0
    act(() => { fireResize?.(); vi.advanceTimersByTime(20) })
    expect(rows(frame)).toBe(0)
    frameHeight = 1080
    act(() => { fireResize?.(); vi.advanceTimersByTime(20) })
    expect(tracks(frame)).toEqual([280, 0])
  })
})

describe('AppFrame — unmount with an in-flight resize frame', () => {
  it('cancels the pending rAF on unmount (no post-unmount setState)', () => {
    const { unmount } = mountFrame()
    frameWidth = 800
    act(() => { fireResize?.() }) // rAF 已排队但尚未 flush。
    unmount()
    // 卸载后的 flush 应为空操作，因为待处理帧已经取消。
    expect(() => { vi.advanceTimersByTime(20) }).not.toThrow()
  })

  it('double resize inside one frame rides the pending rAF (??= guard)', () => {
    const { frame, instance } = mountFrame()
    act(() => { instance.actions.openDetails() })
    frameWidth = 1250
    act(() => { fireResize?.(); fireResize?.(); vi.advanceTimersByTime(20) })
    expect(tracks(frame)).toEqual([280, 330])
  })

  it('releases an active pointer and pending drag frame during unmount', () => {
    const { frame, unmount } = mountFrame()
    const handle = handleFor(frame, 'sidebar')
    act(() => {
      handle.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: 280, bubbles: true }))
    })
    act(() => {
      handle.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 360, bubbles: true }))
      unmount()
      vi.advanceTimersByTime(20)
    })
    expect(frame.isConnected).toBe(false)
  })
})
