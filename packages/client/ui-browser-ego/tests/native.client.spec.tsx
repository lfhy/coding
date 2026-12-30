// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  DesktopOverlayBridge, DesktopOverlayEvent, DesktopOverlayRequest,
} from 'coding-client-ui-primitives'
import { AgentBrowserPanel, type AgentBrowserProps } from '../src/client/AgentBrowserPanel.tsx'
import type { WorkbenchExternalTab } from 'coding-client-ui-open-in-app/src/client/store.ts'
import type { BrowserEgoView } from '../src/client/controller.ts'
import type { EgoNativeSurface, EgoSurfaceRequest } from '../src/client/native.ts'
import { concealEgoSurface, nativeEgoSurface } from '../src/client/native.ts'
import { en } from '../src/client/locales.ts'

const page = { targetId: 'first', title: 'Example', url: 'https://example.com/', active: true,
  viewportW: 400, viewportH: 300, humanCheck: false }
const frame = { targetId: 'first', src: 'data:image/jpeg;base64,YWJj', width: 400, height: 300, ts: 1 }
// 面板只读标签 id 与其 targetId 参数，其余字段按工作台标签的完整形状补全。
const TAB: WorkbenchExternalTab = { type: 'external', id: 'browser-first', definitionId: 'agent-browser',
  kind: 'browser', name: '浏览器', address: 'sidebar://browser', revision: 1, params: { targetId: 'first' } }
const ready: BrowserEgoView = { phase: 'ready', pages: [page], selectedId: page.targetId,
  frame, relayOff: false, pending: false, closing: null,
  status: { running: true, browserConnected: true, pointerVisible: true }, video: { available: false, mime: null }, actions: [] }

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function mount(view: BrowserEgoView, { shown = true, surface, floating, overlay = null, preview = null, container }: {
  shown?: boolean
  container?: HTMLElement
  surface: EgoNativeSurface | null
  floating?: boolean
  overlay?: DesktopOverlayBridge | null
  preview?: { width: number; height: number } | null
}) {
  const show = vi.fn()
  const drawFrames = vi.fn()
  const props = { sessionId: 'session-one',
    useTabInfo: () => ({ shown, panel: { isFloating: false }, tab: { ...TAB, actions: { bindCommands: vi.fn() } } }),
    useBrowserEgo: (choose: (snapshot: BrowserEgoView) => unknown) => choose(view),
    useBrowserEgoSettings: (choose: (snapshot: unknown) => unknown) => choose({ backend: 'auto' }),
    useWorkbenchLayout: (choose: (snapshot: { floating: boolean }) => unknown) => choose({ floating: floating ?? false }),
    show, drawFrames, send: vi.fn(async () => true), hover: vi.fn(async () => null),
    resize: vi.fn(async () => true), navigate: vi.fn(async () => true),
    previewViewport: vi.fn(async () => null), resetViewport: vi.fn(async () => false),
    previewing: () => preview !== null,
    previewSize: () => preview,
    raiseWindow: vi.fn(async () => true), refresh: vi.fn(async () => {}),
    surface, overlay,
    t: (key: keyof typeof en, params?: Record<string, unknown>) =>
      en[key].replace(/\{(\w+)\}/gu, (match, name: string) => (name in (params ?? {}) ? String(params?.[name]) : match)),
  } as unknown as AgentBrowserProps
  return { ...render(<AgentBrowserPanel {...props} />, container ? { container } : {}), props, drawFrames }
}

/** 浮层关闭后的原生视图恢复需要等 120ms 去抖。 */
async function settle(change: () => void): Promise<void> {
  await act(async () => {
    change()
    await new Promise(resolve => setTimeout(resolve, 160))
  })
}

describe('桌面端原生呈现', () => {
  it('桌面壳提供入口时不再渲染画面与窗口按钮，并把矩形交给桌面壳', () => {
    const present = vi.fn(async () => undefined)
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect')
      .mockReturnValue({ left: 40, top: 50, width: 500, height: 400, right: 540, bottom: 450, x: 40, y: 50 } as DOMRect)
    const view = mount(ready, { surface: { present } })
    expect(screen.queryByAltText('Current page view')).toBeNull()
    expect(screen.queryByRole('button', { name: /Open in a browser window/u })).toBeNull()
    // 画面由原生视图占据时，控制器不该再向 Host 取帧。
    expect(view.drawFrames).toHaveBeenCalledWith(false)
    expect(present).toHaveBeenCalledWith({
      targetId: 'first', visible: true, bounds: { x: 40, y: 50, width: 500, height: 400 },
    })
    rect.mockRestore()
  })

  it('隐藏或换页时撤回呈现，不把旧页面留在窗口里', () => {
    const present = vi.fn(async () => undefined)
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect')
      .mockReturnValue({ left: 0, top: 0, width: 600, height: 500, right: 600, bottom: 500, x: 0, y: 0 } as DOMRect)
    const view = mount(ready, { surface: { present } })
    expect(present).toHaveBeenCalled()
    rect.mockRestore()
    view.rerender(<AgentBrowserPanel {...view.props} useTabInfo={() => ({ ...view.props.useTabInfo(), shown: false })} />)
    expect(present).toHaveBeenCalledWith({
      targetId: 'first', visible: false, bounds: { x: 0, y: 0, width: 0, height: 0 },
    })
  })

  it('Web 端没有入口时保留帧流画面', () => {
    const view = mount(ready, { surface: null })
    expect(screen.getByAltText('Current page view')).toBeTruthy()
    // 没有原生视图可让位，画面始终由面板自己画。
    expect(view.drawFrames).toHaveBeenCalledWith(true)
  })

  it('整屏浮层打开时撤下原生视图，关闭后重新呈现', async () => {
    const present = vi.fn(async () => undefined)
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect')
      .mockReturnValue({ left: 40, top: 50, width: 500, height: 400, right: 540, bottom: 450, x: 40, y: 50 } as DOMRect)
    mount(ready, { surface: { present } })
    expect(present).toHaveBeenLastCalledWith(expect.objectContaining({ visible: true }))
    // 原图预览等整屏浮层叠在网页之上；原生视图不认 z-index，必须先让出窗口。
    const lightbox = document.createElement('div')
    lightbox.setAttribute('role', 'dialog')
    lightbox.setAttribute('aria-modal', 'true')
    await settle(() => { document.body.append(lightbox) })
    expect(present).toHaveBeenLastCalledWith(expect.objectContaining({
      targetId: 'first', visible: false, bounds: { x: 0, y: 0, width: 0, height: 0 },
    }))
    await settle(() => { lightbox.remove() })
    expect(present).toHaveBeenLastCalledWith(expect.objectContaining({
      targetId: 'first', visible: true, bounds: { x: 40, y: 50, width: 500, height: 400 },
    }))
    rect.mockRestore()
  })

  it('对话浮窗压在工作台上时撤下原生视图，改由面板自己画画面', () => {
    const present = vi.fn(async () => undefined)
    const view = mount(ready, { surface: { present }, floating: true })
    // 原生视图始终画在网页之上，留着它会把浮窗整个盖住。
    expect(present).toHaveBeenCalledWith({
      targetId: 'first', visible: false, bounds: { x: 0, y: 0, width: 0, height: 0 },
    })
    expect(view.drawFrames).toHaveBeenCalledWith(true)
    // 让位期间内容区由帧流画面填住，浮窗压在它上面。
    expect(screen.getByAltText('Current page view')).toBeTruthy()
  })

  it('页面尺寸菜单交给透明原生浮层，不再让网页视图闪烁', async () => {
    const present = vi.fn(async () => undefined)
    let listener: ((event: DesktopOverlayEvent) => void) | undefined
    const show = vi.fn<(request: DesktopOverlayRequest) => Promise<boolean>>(async () => true)
    const hide = vi.fn(async () => undefined)
    const overlay: DesktopOverlayBridge = {
      show, hide,
      subscribe: (next) => { listener = next; return () => { listener = undefined } },
    }
    const buttonRect = { left: 939.5, right: 1019.5, top: 59.75, bottom: 87.75, width: 80, height: 28, x: 940, y: 60 }
    const stageRect = { left: 40, top: 50, width: 500, height: 400, right: 540, bottom: 450, x: 40, y: 50 }
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: Element) {
        return (this instanceof HTMLButtonElement ? buttonRect : stageRect) as DOMRect
      })
    const view = mount(ready, { surface: { present }, overlay })
    await settle(() => { fireEvent.click(screen.getByRole('button', { name: 'Page size' })) })
    const request = show.mock.calls[0]?.[0]
    expect(request?.id).toMatch(/^browser-viewport-menu-[\w-]+$/u)
    if (!request) throw new Error('缺少页面尺寸菜单')
    expect(Object.values(request.bounds).every(Number.isInteger)).toBe(true)
    expect(request.content.html).toContain('Responsive')
    expect(request.content.html).toContain('Phone 390 × 844')
    // 浮层盖在原生页面上；网页视图不需要撤回，也不会切回帧流。
    expect(present).not.toHaveBeenCalledWith(expect.objectContaining({ visible: false }))
    expect(view.drawFrames).toHaveBeenLastCalledWith(false)
    expect(screen.queryByAltText('Current page view')).toBeNull()
    await settle(() => {
      listener?.({ id: request.id, type: 'command', command: 'mobile' })
      listener?.({ id: request.id, type: 'command', command: 'mobile' })
    })
    expect(hide).toHaveBeenCalledWith(request.id)
    expect(view.props.previewViewport).toHaveBeenCalledOnce()
    expect(view.props.previewViewport).toHaveBeenCalledWith('first', 390, 844)
    rect.mockRestore()
  })

  it('预览期间把完整的可用区域上报桌面壳，切换目标尺寸不重挂视图', () => {
    const present = vi.fn(async () => undefined)
    const stageRect = { left: 40, top: 50, width: 1000, height: 600, right: 1040, bottom: 650, x: 40, y: 50 }
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(stageRect as DOMRect)
    const view = mount(ready, { surface: { present }, preview: { width: 390, height: 844 } })
    expect(present).toHaveBeenCalledWith({
      targetId: 'first', visible: true, bounds: { x: 40, y: 50, width: 1000, height: 600 },
    })
    // 桌面壳持有页面度量，内容区不变时无需再次发送。
    view.rerender(<AgentBrowserPanel {...view.props} previewing={() => true}
      previewSize={() => ({ width: 768, height: 1024, devicePixelRatio: 1 })} />)
    expect(present).toHaveBeenCalledOnce()
    expect(present).not.toHaveBeenCalledWith(expect.objectContaining({ visible: false }))
    rect.mockRestore()
  })

  it('底栏升高时立即按工作台可见范围向内取整，不能让旧矩形遮住底栏', () => {
    const present = vi.fn(async () => undefined)
    const panel = document.createElement('div')
    panel.setAttribute('role', 'tabpanel')
    document.body.appendChild(panel)
    let height = 650.7
    const area = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return (this === panel ? { left: 80, top: 0, width: 560, height }
        : { left: 80.5, top: 91.6, width: 550, height: 780 }) as DOMRect
    })
    mount(ready, { surface: { present }, preview: { width: 390, height: 844 }, container: panel })
    expect(present).toHaveBeenLastCalledWith({
      targetId: 'first', visible: true, bounds: { x: 81, y: 92, width: 549, height: 558 },
    })
    height = 420.9
    fireEvent.resize(window)
    expect(present).toHaveBeenLastCalledWith({
      targetId: 'first', visible: true, bounds: { x: 81, y: 92, width: 549, height: 328 },
    })
    area.mockRestore()
  })

  it('右侧抽屉只做位移时在动画结束或被中断后校准原生网页位置', () => {
    const present = vi.fn(async (_request: EgoSurfaceRequest) => undefined)
    const column = document.createElement('div')
    column.id = 'dsh-layout-workbench'
    const panel = document.createElement('div')
    panel.setAttribute('role', 'tabpanel')
    column.append(panel)
    document.body.append(column)
    let x = 480
    const measure = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(x, 80, 480, 400))
    try {
      mount(ready, { surface: { present }, container: panel })
      expect(present.mock.lastCall?.[0].bounds.x).toBe(480)
      x = 464
      fireEvent.animationEnd(panel)
      expect(present.mock.lastCall?.[0].bounds.x).toBe(480)
      fireEvent.animationEnd(column)
      expect(present.mock.lastCall?.[0].bounds.x).toBe(464)
      x = 430
      fireEvent(column, new Event('animationcancel'))
      expect(present.mock.lastCall?.[0].bounds.x).toBe(430)
    } finally {
      measure.mockRestore()
      column.remove()
    }
  })

  it('底栏开始展开时先预留最终高度和分隔条，面板还在旧尺寸也不压住终端', async () => {
    const present = vi.fn(async (_request: EgoSurfaceRequest) => undefined)
    const frame = document.createElement('div')
    frame.dataset.windowFrame = ''
    frame.innerHTML = '<div id="dsh-layout-workbench"><div role="tabpanel"></div></div>'
      + '<div id="dsh-layout-workbench-bottom"></div>'
      + '<div role="separator" aria-controls="dsh-layout-workbench-bottom"></div>'
    document.body.appendChild(frame)
    const panel = frame.querySelector<HTMLElement>('[role="tabpanel"]')!
    let edge = 758
    const measure = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this === frame) return new DOMRect(0, 8, 960, 750)
      if (this.id === 'dsh-layout-workbench-bottom') return new DOMRect(0, edge, 960, 758 - edge)
      if (this.getAttribute('role') === 'separator') return new DOMRect(0, edge - 4, 960, 8)
      return new DOMRect(300, 96, 660, 662)
    })
    try {
      mount(ready, { surface: { present }, container: panel })
      const height = () => present.mock.lastCall?.[0].bounds.height
      expect(height()).toBe(662)
      await act(async () => {
        frame.style.setProperty('--layout-bottom-height', '260px')
        frame.setAttribute('data-bottom-open', 'true')
      })
      expect(height()).toBe(398)
      edge = 442
      await act(async () => { frame.style.setProperty('--layout-bottom-height', '316px') })
      expect(height()).toBe(342)
      // 收缩时实际边界暂时落后于目标高度。
      await act(async () => { frame.style.setProperty('--layout-bottom-height', '200px') })
      expect(height()).toBe(342)
      edge = 558
      fireEvent.resize(window)
      expect(height()).toBe(458)
      await act(async () => { frame.removeAttribute('data-bottom-open') })
      expect(height()).toBe(662)
    } finally {
      measure.mockRestore()
      frame.remove()
    }
  })

  it('收到尺寸改变后立即更新边界，重复尺寸不重复发送', () => {
    const present = vi.fn(async () => undefined)
    let height = 600
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 60, 500, height))
    const callbacks: (() => void)[] = []
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { callbacks.push(callback) }
      observe() {}
      disconnect() {}
    })
    try {
      mount(ready, { surface: { present } })
      height = 390
      for (const callback of callbacks) callback()
      expect(present).toHaveBeenLastCalledWith(expect.objectContaining({ bounds: { x: 0, y: 60, width: 500, height } }))
      for (const callback of callbacks) callback()
      expect(present).toHaveBeenCalledTimes(2)
    } finally { rect.mockRestore() }
  })

  it('面板被隐藏或工作台列退出可访问树时不再占据窗口', async () => {
    const present = vi.fn(async () => undefined)
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect')
      .mockReturnValue({ left: 40, top: 50, width: 500, height: 400, right: 540, bottom: 450, x: 40, y: 50 } as DOMRect)
    const view = mount(ready, { surface: { present } })
    await settle(() => { view.container.setAttribute('inert', '') })
    expect(present).toHaveBeenLastCalledWith(expect.objectContaining({ visible: false }))
    rect.mockRestore()
  })

  it('面板收窄到放不下页面时撤回，不把旧矩形留在窗口上', async () => {
    const present = vi.fn(async () => undefined)
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect')
      .mockReturnValue({ left: 40, top: 50, width: 120, height: 90, right: 160, bottom: 140, x: 40, y: 50 } as DOMRect)
    mount(ready, { surface: { present } })
    expect(present).toHaveBeenLastCalledWith(expect.objectContaining({
      targetId: 'first', visible: false, bounds: { x: 0, y: 0, width: 0, height: 0 },
    }))
    rect.mockRestore()
  })
})

describe('原生入口探测', () => {
  it('只接受桌面壳提供的异步 present 方法', () => {
    expect(nativeEgoSurface()).toBeNull()
    vi.stubGlobal('codingDesktop', { egoBrowser: { present: 'nope' } })
    expect(nativeEgoSurface()).toBeNull()
    const present = vi.fn(async () => undefined)
    vi.stubGlobal('codingDesktop', { egoBrowser: { present } })
    const surface = nativeEgoSurface()
    expect(surface).not.toBeNull()
    void surface?.present({ targetId: 'first', visible: true, bounds: { x: 0, y: 0, width: 1, height: 1 } })
    expect(present).toHaveBeenCalledOnce()
  })

  it('撤回缺失目标时什么也不做', () => {
    const present = vi.fn(async () => undefined)
    concealEgoSurface({ present }, null)
    concealEgoSurface({ present }, undefined)
    expect(present).not.toHaveBeenCalled()
    concealEgoSurface({ present }, 'first')
    expect(present).toHaveBeenCalledWith({ targetId: 'first', visible: false,
      bounds: { x: 0, y: 0, width: 0, height: 0 } })
  })
})
