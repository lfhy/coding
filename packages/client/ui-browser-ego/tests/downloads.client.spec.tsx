// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentBrowserPanel, type AgentBrowserProps } from '../src/client/AgentBrowserPanel.tsx'
import type { WorkbenchExternalTab } from 'coding-client-ui-open-in-app/src/client/store.ts'
import type { BrowserEgoView } from '../src/client/controller.ts'
import {
  downloadsForSurface, mergeDownload, nativeEgoDownloads, parseDownload, type EgoDownloadItem,
  type EgoDownloadsBridge,
} from '../src/client/downloads.ts'
import type { EgoNativeSurface } from '../src/client/native.ts'
import { en } from '../src/client/locales.ts'

const page = { targetId: 'first', title: 'Example', url: 'https://example.com/', active: true,
  viewportW: 400, viewportH: 300, humanCheck: false }
const ready: BrowserEgoView = { phase: 'ready', pages: [page], selectedId: page.targetId,
  frame: null, relayOff: false, pending: false, closing: null,
  status: { running: true, browserConnected: true, pointerVisible: true }, video: { available: false, mime: null }, actions: [] }

/** 面板只读取标签 id 与 targetId；其余字段按工作台第三方标签的完整形状补全。 */
const TAB: WorkbenchExternalTab = { type: 'external', id: 'browser-first', definitionId: 'agent-browser',
  kind: 'browser', name: 'Agent 浏览器', address: 'sidebar://browser', revision: 1, params: { targetId: 'first' } }

/** 同一份视图只换指针可见性：按钮该显示“隐藏”还是“显示”由 Host 状态决定。 */
function viewWith(pointerVisible: boolean): BrowserEgoView {
  return { ...ready, status: { running: true, browserConnected: true, pointerVisible } }
}

const progressing: EgoDownloadItem = { id: 'download-1', filename: '安装包.dmg', state: 'progressing',
  receivedBytes: 40, totalBytes: 100, path: '/tmp/安装包.dmg' }
const completed: EgoDownloadItem = { id: 'download-2', filename: 'report.zip', state: 'completed',
  receivedBytes: 8, totalBytes: 8, path: '/tmp/report.zip' }

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

function bridge(items: EgoDownloadItem[] = [progressing, completed]) {
  let listener: ((item: EgoDownloadItem) => void) | null = null
  const downloads = {
    list: vi.fn(async () => items),
    cancel: vi.fn(async () => true),
    save: vi.fn(async () => ({ ok: true, canceled: false })),
    reveal: vi.fn(async () => undefined),
    open: vi.fn(async () => true),
    subscribe: vi.fn((next: (item: EgoDownloadItem) => void) => { listener = next; return () => { listener = null } }),
  } satisfies EgoDownloadsBridge
  return { downloads, push: (item: EgoDownloadItem) => { listener?.(item) } }
}

function mount(options: {
  downloads: EgoDownloadsBridge | null
  surface?: EgoNativeSurface | null
  setPointer?: (visible: boolean) => Promise<boolean>
  view?: BrowserEgoView
  shown?: boolean
}) {
  const present = vi.fn(async () => undefined)
  const refresh = vi.fn(async () => {})
  const props = { sessionId: 'session-one',
    useTabInfo: () => ({ shown: options.shown ?? true,
      tab: { id: 'browser-first', params: { targetId: 'first' } } }),
    useBrowserEgo: (choose: (snapshot: BrowserEgoView) => unknown) => choose(options.view ?? ready),
    useBrowserEgoSettings: (choose: (snapshot: unknown) => unknown) => choose({ backend: 'auto' }),
    useWorkbenchLayout: (choose: (snapshot: { floating: boolean }) => unknown) => choose({ floating: false }),
    drawFrames: vi.fn(),
    show: vi.fn(), send: vi.fn(async () => true), hover: vi.fn(async () => null),
    resize: vi.fn(async () => true), navigate: vi.fn(async () => true),
    previewViewport: vi.fn(async () => null), resetViewport: vi.fn(async () => false), previewing: () => false,
    previewSize: () => null,
    raiseWindow: vi.fn(async () => true), refresh,
    surface: options.surface === undefined ? { present } : options.surface,
    downloads: options.downloads,
    setPointer: options.setPointer ?? vi.fn(async () => true),
    t: (key: keyof typeof en, params?: Record<string, unknown>) =>
      en[key].replace(/\{(\w+)\}/gu, (match, name: string) => (name in (params ?? {}) ? String(params?.[name]) : match)),
  } as unknown as AgentBrowserProps
  return { ...render(<AgentBrowserPanel {...props} />), props, present, refresh }
}

describe('工作台下载列表', () => {
  it('不足 480px 时把附加操作移入菜单，重新分栏后可直接操作', async () => {
    let width = 479
    const measures: VoidFunction[] = []
    vi.stubGlobal('ResizeObserver', class {
      constructor(refresh: VoidFunction) { measures.push(refresh) }
      observe() {}
      disconnect() {}
    })
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width)
    const setPointer = vi.fn(async () => true)
    mount({ downloads: bridge().downloads, setPointer })
    const more = await screen.findByRole('button', { name: 'More browser actions' })
    expect(more.textContent).toBe('1')
    expect(screen.queryByRole('button', { name: 'Downloads' })).toBeNull()
    fireEvent.click(more)
    fireEvent.click(await screen.findByText('Hide page pointer'))
    await waitFor(() => { expect(setPointer).toHaveBeenCalledWith(false) })
    fireEvent.click(more)
    expect(await screen.findByText('Phone 390 × 844')).toBeTruthy()
    fireEvent.click(screen.getByText('Downloads'))
    expect(await screen.findByRole('group', { name: 'Downloads' })).toBeTruthy()
    width = 480
    act(() => { for (const refresh of measures) refresh() })
    expect(screen.queryByRole('button', { name: 'More browser actions' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Downloads' }).getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('button', { name: 'Page size' })).toBeTruthy()
  })

  it('列出下载的进度与状态，并允许取消进行中的下载', async () => {
    const { downloads, push } = bridge()
    mount({ downloads })
    const button = await screen.findByRole('button', { name: 'Downloads' })
    // 进行中的数量出现在入口角标上。
    expect(button.textContent).toBe('1')
    fireEvent.click(button)
    expect(await screen.findByRole('group', { name: 'Downloads' })).toBeTruthy()
    expect(screen.getByText('安装包.dmg')).toBeTruthy()
    expect(screen.getByText('Downloading')).toBeTruthy()
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('40')
    expect(screen.getByText('report.zip')).toBeTruthy()
    expect(screen.getByText('Completed')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel download' }))
    await waitFor(() => { expect(downloads.cancel).toHaveBeenCalledWith('download-1') })
    await act(async () => {
      push({ ...progressing, state: 'completed', receivedBytes: 100 })
    })
    // 完成后进度条消失，两行都变成可另存为的状态。
    expect(screen.getAllByText('Completed')).toHaveLength(2)
    expect(screen.queryByRole('progressbar')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Cancel download' })).toBeNull()
    expect(screen.getAllByRole('button', { name: 'Save as…' })).toHaveLength(2)
  })

  it('另存为与显示位置交给桌面壳，用户放弃时保持安静', async () => {
    const { downloads } = bridge([completed])
    mount({ downloads })
    fireEvent.click(await screen.findByRole('button', { name: 'Downloads' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Save as…' }))
    await waitFor(() => { expect(downloads.save).toHaveBeenCalledWith('download-2') })
    downloads.save.mockResolvedValueOnce({ ok: false, canceled: true })
    fireEvent.click(screen.getByRole('button', { name: 'Save as…' }))
    await waitFor(() => { expect(downloads.save).toHaveBeenCalledTimes(2) })
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show in folder' }))
    await waitFor(() => { expect(downloads.reveal).toHaveBeenCalledWith('download-2') })
  })

  it('打开下载列表时让出原生视图并在面板里铺满不透明列表，关闭后恢复网页', async () => {
    const { downloads } = bridge()
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect')
      .mockReturnValue({ left: 40, top: 50, width: 500, height: 400, right: 540, bottom: 450, x: 40, y: 50 } as DOMRect)
    const { present } = mount({ downloads })
    // 先确认没有点击时页面是呈现状态：否则「点击后是 false」的断言恒真。
    expect(present).toHaveBeenLastCalledWith(expect.objectContaining({ visible: true }))
    fireEvent.click(await screen.findByRole('button', { name: 'Downloads' }))
    // 原生页面压在 DOM 之上，列表要能点到就必须让页面让位；让出来的地方由面板自己
    // 用不透明底铺满，而不是留一片内容区底色。
    expect(await screen.findByRole('group', { name: 'Downloads' })).toBeTruthy()
    await waitFor(() => {
      expect(present).toHaveBeenLastCalledWith(expect.objectContaining({ visible: false }))
    })
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByRole('group', { name: 'Downloads' })).toBeNull() })
    await waitFor(() => {
      expect(present).toHaveBeenLastCalledWith(expect.objectContaining({ visible: true }))
    })
    rect.mockRestore()
  })

  it('面板隐藏或换页时收起下载列表，不把列表留在别的标签上', async () => {
    const { downloads } = bridge()
    const view = mount({ downloads })
    fireEvent.click(await screen.findByRole('button', { name: 'Downloads' }))
    expect(await screen.findByRole('group', { name: 'Downloads' })).toBeTruthy()
    view.rerender(<AgentBrowserPanel {...view.props} useTabInfo={() => ({ shown: false, tab: TAB,
      tabDomId: 'tab-browser-first', panelDomId: 'panel-browser-first',
      selectTab: () => {}, closeTab: () => {} })} />)
    await waitFor(() => { expect(screen.queryByRole('group', { name: 'Downloads' })).toBeNull() })
  })

  it('指针开关交给 Host，按钮状态由 Host 回报而不是本地乐观状态', async () => {
    const setPointer = vi.fn(async () => true)
    const { refresh } = mount({ downloads: null, setPointer })
    fireEvent.click(screen.getByRole('button', { name: 'Hide page pointer' }))
    await waitFor(() => { expect(setPointer).toHaveBeenCalledWith(false) })
    // 状态住在 Host（运行时状态文件），写成功后回读一次状态再更新按钮。
    await waitFor(() => { expect(refresh).toHaveBeenCalled() })
    setPointer.mockResolvedValueOnce(false)
    fireEvent.click(screen.getByRole('button', { name: 'Hide page pointer' }))
    await waitFor(() => { expect(setPointer).toHaveBeenLastCalledWith(false) })
    expect(await screen.findByText(/Could not switch the page pointer/u)).toBeTruthy()
    // 失败时按钮保持原样：页面里的指针还在，按钮不能说它已经藏起来了。
    expect(screen.getByRole('button', { name: 'Hide page pointer' }).getAttribute('data-pointer')).toBe('shown')
  })

  it('Host 报告指针已隐藏时按钮给出“显示”入口', () => {
    mount({ downloads: null, view: viewWith(false) })
    expect(screen.getByRole('button', { name: 'Show page pointer' }).getAttribute('data-pointer')).toBe('hidden')
  })

  it('没有下载时给出一句话空态，Web 端不显示入口', async () => {
    const { downloads } = bridge([])
    mount({ downloads })
    fireEvent.click(await screen.findByRole('button', { name: 'Downloads' }))
    expect(await screen.findByText('No downloads yet')).toBeTruthy()
    cleanup()
    mount({ downloads: null, surface: null })
    expect(screen.queryByRole('button', { name: 'Downloads' })).toBeNull()
  })

  it('失败的操作只弹一次固定提示，不泄露底层原因', async () => {
    const { downloads } = bridge([completed])
    downloads.save.mockRejectedValueOnce(new Error('EACCES: permission denied'))
    mount({ downloads })
    fireEvent.click(await screen.findByRole('button', { name: 'Downloads' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Save as…' }))
    expect(await screen.findByText(/did not complete/u)).toBeTruthy()
    expect(document.body.textContent).not.toContain('EACCES')
  })
})

describe('下载桥的输入校验', () => {
  it('只接受字段完整且取值合法的记录', () => {
    expect(parseDownload(progressing)).toEqual(progressing)
    expect(parseDownload(null)).toBeNull()
    expect(parseDownload('download')).toBeNull()
    expect(parseDownload({ ...progressing, id: '' })).toBeNull()
    expect(parseDownload({ ...progressing, filename: '' })).toBeNull()
    expect(parseDownload({ ...progressing, state: 'paused' })).toBeNull()
    expect(parseDownload({ ...progressing, receivedBytes: -1 })).toBeNull()
    expect(parseDownload({ ...progressing, totalBytes: 1.5 })).toBeNull()
    expect(parseDownload({ ...progressing, path: 42 })).toBeNull()
  })

  it('合并时同一 id 覆盖并保留最近 50 条', () => {
    expect(mergeDownload([progressing, completed], { ...completed, state: 'canceled' }))
      .toEqual([{ ...completed, state: 'canceled' }, progressing])
    const many = Array.from({ length: 60 }, (_, index) => ({ ...completed, id: `d-${index}` }))
    expect(mergeDownload(many, { ...completed, id: 'new' })).toHaveLength(50)
  })

  it('缺少桌面壳时不提供下载入口', () => {
    expect(nativeEgoDownloads()).toBeNull()
    expect(downloadsForSurface(null)).toBeNull()
    vi.stubGlobal('codingDesktop', { egoBrowser: { downloads: { list: 'nope' } } })
    expect(nativeEgoDownloads()).toBeNull()
  })

  it('桥接层把 IPC 结果归一化，并过滤畸形条目', async () => {
    const list = vi.fn(async () => ({ ok: true, downloads: [completed, { id: '' }] }))
    const cancel = vi.fn(async (id: string) => ({ ok: id === 'download-2' }))
    const save = vi.fn(async () => ({ ok: false, canceled: true }))
    const reveal = vi.fn(async () => undefined)
    const open = vi.fn(async () => ({ ok: true }))
    const subscribe = vi.fn((listener: (payload: unknown) => void) => {
      listener({ kind: 'begin', record: progressing })
      listener({ kind: 'progress', record: { id: '' } })
      return () => {}
    })
    vi.stubGlobal('codingDesktop', { egoBrowser: { downloads: { list, cancel, save, reveal, open, subscribe } } })
    const surface: EgoNativeSurface = { present: vi.fn(async () => undefined) }
    const bridge_ = downloadsForSurface(surface)
    expect(bridge_).not.toBeNull()
    await expect(bridge_!.list()).resolves.toEqual([completed])
    await expect(bridge_!.cancel('download-2')).resolves.toBe(true)
    await expect(bridge_!.save('download-2')).resolves.toEqual({ ok: false, canceled: true })
    const seen: EgoDownloadItem[] = []
    bridge_!.subscribe(item => seen.push(item))
    expect(seen).toEqual([progressing])
  })
})
