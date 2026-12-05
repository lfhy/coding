import { beforeEach, describe, expect, it, vi } from 'vitest'
import { runInNewContext } from 'node:vm'
import type { BrowserWindow } from 'electron'
import type { BrowserSessionState } from 'coding-browser'
import { parseBridgeEvent, parseBridgeResponse } from '../../../packages/browser/browser-electron/src/protocol.ts'
import { createBrowserGuestManager } from '../src/browser-guest.ts'
import { allowedUrl } from '../src/browser-guest-state.ts'
import { fitBrowserPng } from '../src/browser-image.ts'

const electron = vi.hoisted(() => ({
  views: [] as Array<{ webContents: ReturnType<typeof fakeContents>; setBounds: ReturnType<typeof vi.fn> }>,
  WebContentsView: vi.fn<(options: Record<string, unknown>) => unknown>(),
  BaseWindow: vi.fn<(options: Record<string, unknown>) => unknown>(),
  createFromBuffer: vi.fn(),
}))

function png(width = 1, height = 1, payload = 0): Buffer {
  const bytes = Buffer.alloc(33 + payload)
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes)
  bytes.writeUInt32BE(13, 8)
  bytes.write('IHDR', 12, 'ascii')
  bytes.writeUInt32BE(width, 16)
  bytes.writeUInt32BE(height, 20)
  bytes[24] = 8
  bytes[25] = 6
  return bytes
}

function fakeContents() {
  const events = new Map<string, (...args: never[]) => void>()
  const listeners = new Map<string, Array<(...args: never[]) => void>>()
  let url = ''
  let destroyed = false
  let loading = false
  let domRevision = 0
  let observerIncomplete = false
  let targetVisible = true
  let targetPosition = { x: 10, y: 10 }
  let targetOpensChooser = false
  let fileEntries: string[] = []
  let uploadFails = false
  const sendCommand = vi.fn(async (command: string, params?: unknown): Promise<unknown> => {
    if (command === 'Page.getFrameTree') return { frameTree: { frame: { id: 'frame' } } }
    if (command === 'Page.createIsolatedWorld') return { executionContextId: 4 }
    if (command === 'Page.captureScreenshot') return { data: png().toString('base64') }
    if (command === 'DOM.setFileInputFiles') {
      if (uploadFails) throw new Error('File not found')
      return {}
    }
    if (command === 'Runtime.evaluate') {
      if ((params as { expression: string }).expression === 'globalThis.__dshGuestReadMutationRevision()') {
        return { result: { value: domRevision } }
      }
      if ((params as { expression: string }).expression.startsWith('({ revision: globalThis.__dshGuestReadMutationRevision()')) {
        return { result: { value: { revision: domRevision, incomplete: observerIncomplete } } }
      }
      // 只有 upload 的句柄解析表达式以 return null 结束；快照脚本本身也提到文件输入。
      if ((params as { expression: string }).expression.includes("el.type !== 'file') return null")) {
        return { result: { objectId: 'file-input-object' } }
      }
      if ((params as { expression: string }).expression.includes('__dshGuestRefs?.get')) {
        if (targetOpensChooser) return { result: { value: { reason: 'element_opens_file_chooser' } } }
        return { result: { value: targetVisible
          ? { ok: true, ...targetPosition }
          : { reason: 'element_covered', blocker: 'div "overlay"' } } }
      }
      return { result: { value: { text: 'Hello', entries: [], fileEntries,
        title: 'Example', href: url.length <= 4096 ? url || 'about:blank' : null, domRevision } } }
    }
    return {}
  })
  const contents = {
    events,
    mutate: () => { domRevision++ },
    changeTarget: () => { targetVisible = false; domRevision++ },
    exposeFileInput: (rows: string[] = ['f1-1 "avatar" (accept=image/png, single, no file selected)']) => {
      fileEntries = rows
    },
    opensFileChooserTarget: () => { targetOpensChooser = true },
    failUpload: () => { uploadFails = true },
    truncateObserver: () => { observerIncomplete = true },
    moveTarget: (x: number, y: number) => { targetPosition = { x, y } },
    startLoading: () => { loading = true; events.get('did-start-loading')?.() },
    pageNavigate: (next: string) => { url = next; events.get('did-navigate-in-page')?.({} as never, next as never, true as never) },
    begin: (next: string) => {
      loading = true
      events.get('did-start-loading')?.()
      events.get('did-start-navigation')?.({ isMainFrame: true, url: next } as never)
      url = next
    },
    commit: (next: string) => {
      contents.begin(next)
      events.get('did-navigate')?.({} as never, next as never)
    },
    domReady: () => events.get('dom-ready')?.(),
    finish: () => { loading = false; events.get('did-stop-loading')?.() },
    debugger: { isAttached: vi.fn(() => true), attach: vi.fn(), sendCommand },
    setBackgroundThrottling: vi.fn(),
    session: {
      setPermissionRequestHandler: vi.fn<(
        handler: (contents: unknown, permission: string, callback: (allowed: boolean) => void) => void,
      ) => void>(),
      setPermissionCheckHandler: vi.fn<(handler: (contents: unknown, permission: string) => boolean) => void>(),
      on: vi.fn<(event: string, handler: (event: { preventDefault(): void }) => void) => void>(),
      webRequest: { onBeforeRequest: vi.fn<(
        filter: { urls: string[] },
        handler: (details: { url: string }, callback: (response: { cancel: boolean }) => void) => void,
      ) => void>() },
    },
    navigationHistory: { canGoBack: vi.fn(() => false), canGoForward: vi.fn(() => false),
      goBack: vi.fn(), goForward: vi.fn() },
    setWindowOpenHandler: vi.fn<(handler: () => { action: 'deny' }) => void>(),
    on: vi.fn((name: string, fn: (...args: never[]) => void) => {
      const callbacks = listeners.get(name) ?? []
      callbacks.push(fn)
      listeners.set(name, callbacks)
      events.set(name, (...args: never[]) => { for (const callback of [...callbacks]) callback(...args) })
    }),
    removeListener: vi.fn((name: string, fn: (...args: never[]) => void) => {
      const callbacks = listeners.get(name)
      if (callbacks) callbacks.splice(callbacks.indexOf(fn), 1)
    }),
    getURL: vi.fn(() => url),
    loadURL: vi.fn(async (next: string) => {
      contents.commit(next)
      contents.finish()
    }),
    stop: vi.fn(() => { loading = false }),
    isLoadingMainFrame: vi.fn(() => loading),
    isLoading: vi.fn(() => loading),
    focus: vi.fn(), executeJavaScript: vi.fn(async () => undefined),
    reload: vi.fn(), sendInputEvent: vi.fn(), insertText: vi.fn(async () => undefined),
    isDestroyed: vi.fn(() => destroyed),
    close: vi.fn(() => { destroyed = true; events.get('destroyed')?.() }),
  }
  return contents
}

vi.mock('electron', () => ({
  WebContentsView: electron.WebContentsView,
  BaseWindow: electron.BaseWindow,
  BrowserWindow: vi.fn(),
  nativeImage: { createFromBuffer: electron.createFromBuffer },
}))

function fixture(hostState: { focused: boolean } = { focused: true }) {
  const children: unknown[] = []
  const window = {
    isDestroyed: vi.fn(() => false), isVisible: vi.fn(() => true),
    isFocused: vi.fn(() => hostState.focused),
    getContentBounds: vi.fn(() => ({ x: 0, y: 0, width: 800, height: 600 })),
    on: vi.fn<(event: string, listener: () => void) => void>(),
    removeListener: vi.fn<(event: string, listener: () => void) => void>(),
    contentView: {
      children, addChildView: vi.fn((view: unknown) => { children.push(view) }),
      removeChildView: vi.fn((view: unknown) => { children.splice(children.indexOf(view), 1) }),
    },
  }
  return window as unknown as BrowserWindow & {
    on: typeof window.on
    removeListener: typeof window.removeListener
    getContentBounds: typeof window.getContentBounds
  }
}

const hostOrigin = 'http://127.0.0.1:12345'

beforeEach(() => {
  vi.clearAllMocks()
  electron.views.length = 0
  electron.BaseWindow.mockImplementation(function () {
    const children: unknown[] = []
    return {
      contentView: { children, addChildView: vi.fn((view: unknown) => { children.push(view) }),
        removeChildView: vi.fn((view: unknown) => { const index = children.indexOf(view); if (index >= 0) children.splice(index, 1) }) },
      setIgnoreMouseEvents: vi.fn(), setBounds: vi.fn(), showInactive: vi.fn(), hide: vi.fn(),
      isVisible: vi.fn(() => false), isDestroyed: vi.fn(() => false), destroy: vi.fn(),
      on: vi.fn(), removeListener: vi.fn(),
    }
  })
  electron.createFromBuffer.mockImplementation((bytes: Buffer) => {
    const size = { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
    return { isEmpty: () => false, getSize: () => size,
      resize: vi.fn((target: { width: number; height: number }) => ({
        toPNG: () => png(target.width, target.height, target.width * target.height * 2),
        getSize: () => target,
      })) }
  })
  electron.WebContentsView.mockImplementation(function () {
    const view = { webContents: fakeContents(), setBounds: vi.fn(), setBackgroundColor: vi.fn() }
    electron.views.push(view)
    return view
  })
})

describe('Electron 实时浏览器 guest', () => {
  it('本地绝对 file URL 允许路径编码，拒绝 authority、凭据和编码分隔符', () => {
    for (const [raw, normalized] of [
      ['file:///tmp/example.html', 'file:///tmp/example.html'],
      ['FILE:///tmp/my document.html', 'file:///tmp/my%20document.html'],
      ['file:///tmp/%E6%B5%8B%E8%AF%95.html', 'file:///tmp/%E6%B5%8B%E8%AF%95.html'],
    ] as const) expect(allowedUrl(raw)).toBe(normalized)
    for (const raw of [
      'file://server/share/page.html', 'file://localhost/tmp/page.html',
      'file:////server/share/page.html', 'file:/tmp/page.html', 'file:tmp/page.html',
      'file:///tmp/\\\\server/share', 'file:///tmp/%2Fshare', 'file:///tmp/%5cshare', 'file:///tmp/%00page',
      'data:text/html,hello', 'javascript:alert(1)', 'about:blank', 'ftp://localhost/page.html',
    ]) expect(() => allowedUrl(raw), raw).toThrow(expect.objectContaining({ code: 'BROWSER_DENIED' }))
    for (const raw of ['not a URL', 'file://user:pass@localhost/tmp/page.html']) {
      expect(() => allowedUrl(raw)).toThrow(expect.objectContaining({ code: 'BROWSER_INVALID_URL' }))
    }
  })

  it('已在传输预算内的 PNG 原字节保留，且不重新编码', async () => {
    const source = png(2560, 1440)
    const result = await fitBrowserPng(source.toString('base64'), 2 * 1024 * 1024)
    expect(Buffer.from(result)).toEqual(source)
    expect(electron.createFromBuffer).toHaveBeenCalledTimes(2)
    const native = electron.createFromBuffer.mock.results[0]?.value as { resize: ReturnType<typeof vi.fn> } | undefined
    expect(native?.resize).not.toHaveBeenCalled()
  })

  it('创建受限的内存 guest，并阻止弹窗、下载与权限请求，同时放行 Host 自身地址', async () => {
    const manager = createBrowserGuestManager(fixture())
    const state = await manager.control('s1', { kind: 'ensure-tab' })
    expect(state?.activeTabId).toBeTruthy()
    expect(electron.WebContentsView.mock.calls[0]?.[0]).toMatchObject({ webPreferences: {
      sandbox: true, contextIsolation: true,
      nodeIntegration: false, webSecurity: true, webviewTag: false, devTools: false,
      backgroundThrottling: false,
    } })
    const guestPreferences = electron.WebContentsView.mock.calls[0]?.[0].webPreferences as { partition: string }
    expect(guestPreferences.partition).toMatch(/^dsh-guest-/)
    const wc = electron.views[0]!.webContents
    expect(wc.setWindowOpenHandler.mock.calls[0]?.[0]()).toEqual({ action: 'deny' })
    // 只有「写入剪贴板」放行，页面的复制按钮可用；读取剪贴板与其它权限继续拒绝。
    const checkHandler = wc.session.setPermissionCheckHandler.mock.calls[0]?.[0]
    expect(checkHandler?.(wc, 'clipboard-sanitized-write')).toBe(true)
    expect(checkHandler?.(wc, 'clipboard-read')).toBe(false)
    expect(checkHandler?.(wc, 'camera')).toBe(false)
    const requestHandler = wc.session.setPermissionRequestHandler.mock.calls[0]?.[0]
    const callback = vi.fn()
    requestHandler?.(wc, 'camera', callback)
    expect(callback).toHaveBeenCalledWith(false)
    const allowed = vi.fn()
    requestHandler?.(wc, 'clipboard-sanitized-write', allowed)
    expect(allowed).toHaveBeenCalledWith(true)
    const download = { preventDefault: vi.fn() }
    wc.session.on.mock.calls[0]?.[1]?.(download)
    expect(download.preventDefault).toHaveBeenCalledOnce()
    // Host 自身地址（含其回环别名）与普通地址一样可导航；本地文件只接受显式工具导航。
    for (const reachable of [hostOrigin + '/private', 'http://localhost:12345/private']) {
      const navigation = { url: reachable, isMainFrame: true, preventDefault: vi.fn() }
      wc.events.get('will-frame-navigate')?.(navigation as never)
      expect(navigation.preventDefault, reachable).not.toHaveBeenCalled()
      const arrived = await manager.execute('s1', { kind: 'navigate', url: reachable })
      expect(arrived.observation.url).toBe(reachable)
    }
    for (const name of ['will-navigate', 'will-frame-navigate', 'will-redirect']) {
      const fileNavigation = { url: 'file:///tmp/another.html', isMainFrame: true, preventDefault: vi.fn() }
      wc.events.get(name)?.(fileNavigation as never)
      expect(fileNavigation.preventDefault, name).toHaveBeenCalledOnce()
      const subframe = { url: 'file:///tmp/private.html', isMainFrame: false, preventDefault: vi.fn() }
      wc.events.get(name)?.(subframe as never)
      expect(subframe.preventDefault, name).toHaveBeenCalledOnce()
      const remoteFile = { url: 'file://server/share/page.html', isMainFrame: true, preventDefault: vi.fn() }
      wc.events.get(name)?.(remoteFile as never)
      expect(remoteFile.preventDefault, name).toHaveBeenCalledOnce()
      const webNavigation = { url: 'https://example.org/page', isMainFrame: true, preventDefault: vi.fn() }
      wc.events.get(name)?.(webNavigation as never)
      expect(webNavigation.preventDefault, name).not.toHaveBeenCalled()
    }
    expect(wc.session.webRequest.onBeforeRequest).not.toHaveBeenCalled()
    const file = await manager.execute('s1', { kind: 'navigate', url: 'file:///tmp/my document.html' })
    expect(file.observation.url).toBe('file:///tmp/my%20document.html')
    expect(wc.loadURL).toHaveBeenLastCalledWith('file:///tmp/my%20document.html')
    const permitted = await manager.execute('s1', { kind: 'navigate', url: 'http://localhost:12346/page' })
    expect(permitted.observation.url).toBe('http://localhost:12346/page')
    await manager.dispose()
  })

  it('页面与画面共用 guest，导航撤销状态及审批目标', async () => {
    const updates: unknown[] = []
    const manager = createBrowserGuestManager(fixture(), { onState: (_id, state, capture) => updates.push({ state, capture }) })
    expect(await manager.prepare('s1')).toEqual({ kind: 'none' })
    const capture = await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/' }, { kind: 'none' })
    expect(capture.observation.url).toBe('https://example.com/')
    expect(electron.views).toHaveLength(1)
    const target = await manager.prepare('s1')
    expect(target.kind).toBe('tab')
    const tabId = capture.observation.tabId
    const window = fixture()
    manager.present({ sessionId: 's1', tabId, visible: false, bounds: { x: 0, y: 0, width: 700, height: 500 } })
    expect(electron.views[0]!.webContents.close).not.toHaveBeenCalled()
    electron.views[0]!.webContents.events.get('did-start-navigation')?.({ isMainFrame: true } as never)
    expect(updates.at(-1)).toMatchObject({ state: { observation: null, hasFrame: false } })
    await expect(manager.execute('s1', { kind: 'snapshot' }, target)).rejects.toMatchObject({ code: 'BROWSER_STALE_REF' })
    expect(window).toBeTruthy()
    await manager.dispose()
  })

  it('租约保留页面呈现，原生覆盖视图阻挡人工输入，释放不改变视口', async () => {
    const window = fixture()
    const manager = createBrowserGuestManager(window)
    const initial = await manager.control('s1', { kind: 'ensure-tab' })
    const id = initial!.activeTabId!
    manager.present({ sessionId: 's1', tabId: id, visible: true,
      bounds: { x: 100, y: 50, width: 900, height: 900 } })
    expect(electron.views[0]!.setBounds).toHaveBeenLastCalledWith({ x: 100, y: 50, width: 700, height: 550 })
    await manager.lease('s1')
    expect(window.contentView.children).toHaveLength(2)
    expect(window.contentView.children[0]).toBe(electron.views[0])
    await expect(manager.control('s1', { kind: 'new-tab' })).rejects.toMatchObject({ code: 'BROWSER_BUSY' })
    const directInput = { preventDefault: vi.fn() }
    electron.views[0]!.webContents.events.get('before-input-event')?.(directInput as never, { type: 'keyDown' } as never)
    expect(directInput.preventDefault).toHaveBeenCalledOnce()
    await manager.release('s1')
    expect(window.contentView.children).toHaveLength(1)
    manager.present({ sessionId: 's1', tabId: id, visible: true,
      bounds: { x: 100, y: 50, width: 900, height: 900 } })
    expect(window.contentView.children).toHaveLength(1)
    const next = await manager.control('s1', { kind: 'new-tab' })
    expect(next!.activeTabId).not.toBe(id)
    expect(electron.views[0]!.webContents.close).not.toHaveBeenCalled()
    expect(window.contentView.children).toHaveLength(0)
    const back = await manager.control('s1', { kind: 'select-tab', tabId: id })
    expect(back!.activeTabId).toBe(id)
    const remaining = await manager.control('s1', { kind: 'close-tab', tabId: id })
    expect(remaining!.activeTabId).toBe(next!.activeTabId)
    await manager.close('s1')
    expect(electron.views.every(view => view.webContents.close.mock.calls.length === 1)).toBe(true)
  })

  it('模型视口用设备度量改写布局，面板重新呈现时恢复并挡住错位的人工点击', async () => {
    let latest: BrowserSessionState | null = null
    const manager = createBrowserGuestManager(fixture(), { onState: (_id, state) => { latest = state } })
    const navigated = await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/' })
    const view = electron.views[0]!
    const wc = view.webContents
    wc.debugger.sendCommand.mockClear()
    const resized = await manager.execute('s1', { kind: 'viewport', width: 390, height: 844 })
    expect(wc.debugger.sendCommand).toHaveBeenCalledWith('Emulation.setDeviceMetricsOverride',
      { width: 390, height: 844, deviceScaleFactor: 0, mobile: false })
    expect(resized.observation.viewport).toEqual({ width: 390, height: 844 })
    expect(latest).toMatchObject({ viewport: { width: 390, height: 844 },
      observation: { viewport: { width: 390, height: 844 }, cursor: null } })
    expect(view.setBounds).toHaveBeenLastCalledWith({ x: 0, y: 0, width: 390, height: 844 })
    // 同一尺寸不再重发设备度量，也不会被后续观测撤销。
    wc.debugger.sendCommand.mockClear()
    await manager.execute('s1', { kind: 'snapshot' })
    await manager.execute('s1', { kind: 'viewport', width: 390, height: 844 })
    expect(wc.debugger.sendCommand).not.toHaveBeenCalledWith('Emulation.setDeviceMetricsOverride', expect.anything())
    expect(wc.debugger.sendCommand).not.toHaveBeenCalledWith('Emulation.clearDeviceMetricsOverride')

    // 面板按自身尺寸重新呈现后，页面恢复面板布局。
    expect(latest!.observation).not.toBeNull()
    manager.present({ sessionId: 's1', tabId: navigated.observation.tabId, visible: true,
      bounds: { x: 0, y: 0, width: 800, height: 600 } })
    expect(wc.debugger.sendCommand).toHaveBeenCalledWith('Emulation.clearDeviceMetricsOverride')
    expect(latest).toMatchObject({ viewport: { width: 800, height: 600 } })

    // 面板显示期间模型设置视口：页面按新尺寸布局，人工点击必须被拒绝而不是落到别的元素上。
    const mobile = await manager.execute('s1', { kind: 'viewport', width: 390, height: 844 })
    const observation = mobile.observation
    await expect(manager.control('s1', { kind: 'click', x: 10, y: 20, target: {
      browserGeneration: latest!.browserGeneration, stateRevision: latest!.stateRevision,
      tabId: observation.tabId, generation: observation.generation, revision: observation.revision,
      viewport: observation.viewport,
    } })).rejects.toMatchObject({ code: 'BROWSER_STALE_REF',
      message: 'browser viewport is controlled by the agent; resize the browser panel to take it over' })
    await manager.dispose()
  })

  it('覆盖层重建时按上次指针位置续接，点击不再从视口中心重新出现', async () => {
    const window = fixture()
    const manager = createBrowserGuestManager(window)
    const navigated = await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/' })
    manager.present({ sessionId: 's1', tabId: navigated.observation.tabId, visible: true,
      bounds: { x: 0, y: 0, width: 500, height: 400 } })
    await manager.lease('s1')
    const first = electron.views[1]!
    expect(decodeURIComponent(first.webContents.loadURL.mock.calls[0]![0])).not.toContain('id="pointer"')
    const capture = await manager.execute('s1', { kind: 'snapshot' })
    // fixture 的目标位置是 (10,10)，点击后成为该标签页的逻辑指针位置。
    await manager.execute('s1', { kind: 'click', ref: 'e1', revision: capture.observation.revision })
    await manager.release('s1')
    expect(first.webContents.close).toHaveBeenCalledOnce()
    await manager.lease('s1')
    const second = electron.views.at(-1)!
    expect(second).not.toBe(first)
    expect(decodeURIComponent(second.webContents.loadURL.mock.calls[0]![0])).not.toContain('id="pointer"')
    await manager.release('s1')
    await manager.dispose()
  })

  it('租约释放后指针留在页面且原生鼠标穿透，下一租约从它续接', async () => {
    const window = fixture()
    const on = window.on
    const removeListener = window.removeListener
    window.getContentBounds.mockReturnValue({ x: 20, y: 30, width: 800, height: 600 })
    const manager = createBrowserGuestManager(window)
    const navigated = await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/' })
    electron.BaseWindow.mockClear()
    manager.present({ sessionId: 's1', tabId: navigated.observation.tabId, visible: true,
      bounds: { x: 0, y: 0, width: 500, height: 400 } })
    await manager.lease('s1')
    const first = electron.views[1]!
    expect(electron.BaseWindow).not.toHaveBeenCalled()
    const capture = await manager.execute('s1', { kind: 'snapshot' })
    await manager.execute('s1', { kind: 'click', ref: 'e1', revision: capture.observation.revision })
    expect(electron.BaseWindow).toHaveBeenCalledOnce()
    const committed = await manager.execute('s1', { kind: 'snapshot' })
    expect(committed.observation.cursor).toBeNull()
    await manager.release('s1')
    expect(first.webContents.close).toHaveBeenCalledOnce()
    expect(window.contentView.children).toEqual([electron.views[0]])
    expect(electron.BaseWindow).toHaveBeenCalledOnce()
    const cursor = electron.BaseWindow.mock.results[0]!.value as {
      setIgnoreMouseEvents: ReturnType<typeof vi.fn>
      setBounds: ReturnType<typeof vi.fn>
      showInactive: ReturnType<typeof vi.fn>
      destroy: ReturnType<typeof vi.fn>
    }
    expect(electron.BaseWindow.mock.calls[0]?.[0]).toMatchObject({
      parent: window, transparent: true, frame: false, focusable: false, show: false,
    })
    expect(cursor.setIgnoreMouseEvents).toHaveBeenCalledWith(true)
    expect(cursor.setBounds).toHaveBeenCalledWith({ x: 20, y: 30, width: 500, height: 400 })
    await vi.waitFor(() => { expect(cursor.showInactive).toHaveBeenCalledOnce() })
    window.getContentBounds.mockReturnValue({ x: 45, y: 65, width: 800, height: 600 })
    const moved = on.mock.calls.find(([name]) => name === 'move')?.[1]
    if (!moved) throw new Error('cursor move listener missing')
    moved()
    expect(cursor.setBounds).toHaveBeenLastCalledWith({ x: 45, y: 65, width: 500, height: 400 })
    await manager.lease('s1')
    const second = electron.views.at(-1)!
    expect(second).not.toBe(first)
    expect(decodeURIComponent(second.webContents.loadURL.mock.calls[0]![0])).not.toContain('id="pointer"')
    expect(cursor.destroy).not.toHaveBeenCalled()
    expect(electron.BaseWindow).toHaveBeenCalledOnce()
    expect(cursor.showInactive).toHaveBeenCalledOnce()
    await manager.release('s1')
    expect(electron.BaseWindow).toHaveBeenCalledOnce()
    expect(cursor.showInactive).toHaveBeenCalledOnce()
    manager.present({ sessionId: 's1', tabId: navigated.observation.tabId, visible: false,
      bounds: { x: 0, y: 0, width: 0, height: 0 } })
    expect(cursor.destroy).toHaveBeenCalledOnce()
    await manager.dispose()
    expect(removeListener).toHaveBeenCalledWith('move', moved)
  })

  it('仅滚动的首个动作也在租约释放后留下指针', async () => {
    const manager = createBrowserGuestManager(fixture())
    const initial = await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/' })
    electron.BaseWindow.mockClear()
    manager.present({ sessionId: 's1', tabId: initial.observation.tabId, visible: true,
      bounds: { x: 0, y: 0, width: 501, height: 401 } })
    await manager.lease('s1')
    const scroll = await manager.execute('s1', { kind: 'scroll', direction: 'down', pixels: 160 })
    expect(scroll.observation.cursor).toMatchObject({ x: 250, y: 200 })
    await manager.release('s1')
    expect(electron.BaseWindow).toHaveBeenCalledOnce()
    const pointer = electron.BaseWindow.mock.results[0]!.value as { setBounds: ReturnType<typeof vi.fn> }
    expect(pointer.setBounds).toHaveBeenCalledWith({ x: 0, y: 0, width: 501, height: 401 })
    await manager.dispose()
  })

  it('奇数视口滚动使用整型光标坐标，桥接观测仍合法', async () => {
    const manager = createBrowserGuestManager(fixture())
    const first = await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/' })
    manager.present({ sessionId: 's1', tabId: first.observation.tabId, visible: true,
      bounds: { x: 0, y: 0, width: 501, height: 401 } })
    await manager.lease('s1')
    const capture = await manager.execute('s1', { kind: 'scroll', direction: 'down', pixels: 160 })
    expect(capture.observation.cursor).toMatchObject({ x: 250, y: 200 })
    parseBridgeResponse({ v: 1, id: 'scroll', ok: true, value: {
      observation: capture.observation, png: Buffer.from(capture.png!).toString('base64'),
    } }, 'execute')
    await manager.release('s1')
    await manager.dispose()
  })

  it('晚到旧会话隐藏不会撤下新会话的租约屏障', async () => {
    const window = fixture()
    const manager = createBrowserGuestManager(window)
    const first = await manager.control('s1', { kind: 'ensure-tab' })
    const second = await manager.control('s2', { kind: 'ensure-tab' })
    const bounds = { x: 0, y: 0, width: 500, height: 400 }
    manager.present({ sessionId: 's1', tabId: first!.activeTabId!, bounds, visible: true })
    await manager.lease('s2')
    manager.present({ sessionId: 's2', tabId: second!.activeTabId!, bounds, visible: true })
    const children = [...window.contentView.children]
    manager.present({ sessionId: 's1', tabId: first!.activeTabId!, bounds, visible: false })
    expect(window.contentView.children).toEqual(children)
    await manager.release('s2')
    expect(window.contentView.children).toEqual([electron.views[1]])
    await manager.dispose()
  })

  it('mousePressed 导航后不向新文档发送 release，并销毁会话收敛按下状态', async () => {
    const manager = createBrowserGuestManager(fixture())
    const first = await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/' })
    const wc = electron.views[0]!.webContents
    const original = wc.debugger.sendCommand.getMockImplementation()!
    wc.debugger.sendCommand.mockImplementation(async (method, params) => {
      if (method === 'Input.dispatchMouseEvent' && (params as { type: string }).type === 'mousePressed') {
        wc.begin('https://example.com/new-document')
        return {}
      }
      return original(method, params)
    })
    await expect(manager.execute('s1', { kind: 'click', ref: 'e1', revision: first.observation.revision }))
      .rejects.toMatchObject({ code: 'BROWSER_STALE_REF' })
    expect(wc.debugger.sendCommand.mock.calls.filter(([method]) => method === 'Input.dispatchMouseEvent')).toHaveLength(1)
    expect(wc.close).toHaveBeenCalledOnce()
    await manager.dispose()
  })

  it('覆盖进程崩溃立即卸载 guest，隐藏与重复租约销毁屏障而不泄漏', async () => {
    const window = fixture()
    const manager = createBrowserGuestManager(window)
    const first = await manager.control('s1', { kind: 'ensure-tab' })
    const presentation = { sessionId: 's1', tabId: first!.activeTabId!, visible: true,
      bounds: { x: 0, y: 0, width: 500, height: 400 } }
    manager.present(presentation)
    await manager.lease('s1')
    const shield = electron.views[1]!
    expect(shield.webContents.focus).toHaveBeenCalled()
    shield.webContents.events.get('render-process-gone')?.()
    expect(window.contentView.children).toHaveLength(0)
    expect(shield.webContents.close).toHaveBeenCalledOnce()
    await manager.release('s1')
    expect(window.contentView.children).toHaveLength(1)
    await manager.lease('s1')
    const nextShield = electron.views[2]!
    manager.present({ ...presentation, visible: false })
    expect(window.contentView.children).toHaveLength(0)
    expect(nextShield.webContents.close).toHaveBeenCalledOnce()
    await manager.release('s1')
    await manager.dispose()
  })

  it('宿主在后台时租约不移交键盘焦点，切回前台才由屏障接管', async () => {
    const hostState = { focused: false }
    const window = fixture(hostState)
    const manager = createBrowserGuestManager(window)
    const first = await manager.control('s1', { kind: 'ensure-tab' })
    const presentation = { sessionId: 's1', tabId: first!.activeTabId!, visible: true,
      bounds: { x: 0, y: 0, width: 500, height: 400 } }
    manager.present(presentation)
    await manager.lease('s1')
    const shield = electron.views[1]!
    // 后台 Agent 操作不得让宿主窗口 makeKeyAndOrderFront：把整个客户端弹到前台。
    expect(shield.webContents.focus).not.toHaveBeenCalled()
    expect(window.contentView.children).toEqual([electron.views[0], shield])
    hostState.focused = true
    const gained = window.on.mock.calls.find(([name]) => name === 'focus')?.[1]
    if (!gained) throw new Error('host focus listener missing')
    gained()
    expect(shield.webContents.focus).toHaveBeenCalledOnce()
    await manager.release('s1')
    expect(shield.webContents.close).toHaveBeenCalledOnce()
    expect(window.removeListener).toHaveBeenCalledWith('focus', gained)
    await manager.dispose()
  })

  it('宿主在后台时模型点击仍经 CDP 落到 guest，不依赖系统焦点', async () => {
    const hostState = { focused: false }
    const window = fixture(hostState)
    const manager = createBrowserGuestManager(window)
    const navigated = await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/' })
    manager.present({ sessionId: 's1', tabId: navigated.observation.tabId, visible: true,
      bounds: { x: 0, y: 0, width: 500, height: 400 } })
    await manager.lease('s1')
    const guest = electron.views[0]!.webContents
    const shield = electron.views[1]!
    const capture = await manager.execute('s1', { kind: 'snapshot' })
    const clicked = await manager.execute('s1', { kind: 'click', ref: 'e1', revision: capture.observation.revision })
    // 模型输入走 guest 自己的 CDP 通道，与屏障是否持有系统键盘焦点无关。
    expect(guest.debugger.sendCommand).toHaveBeenCalledWith('Input.dispatchMouseEvent',
      expect.objectContaining({ type: 'mousePressed' }))
    expect(clicked.observation.cursor).toMatchObject({ kind: 'click' })
    expect(shield.webContents.focus).not.toHaveBeenCalled()
    await manager.release('s1')
    await manager.dispose()
  })

  it('列出文件输入并用 CDP 上传，不派发指针事件', async () => {
    const manager = createBrowserGuestManager(fixture())
    const navigated = await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/' })
    const guest = electron.views[0]!.webContents
    guest.exposeFileInput()
    const capture = await manager.execute('s1', { kind: 'snapshot' })
    expect(capture.observation.snapshot).toContain('File inputs:')
    expect(capture.observation.snapshot).toContain('f1-1 "avatar" (accept=image/png, single, no file selected)')

    const uploaded = await manager.execute('s1', { kind: 'upload', ref: 'f1-1',
      revision: capture.observation.revision, files: ['/tmp/avatar.png'] })
    expect(uploaded.observation.revision).toBe(capture.observation.revision + 1)
    expect(guest.debugger.sendCommand).toHaveBeenCalledWith('DOM.setFileInputFiles', {
      files: ['/tmp/avatar.png'], objectId: 'file-input-object',
    })
    // 上传直接写入控件，不移动鼠标也不点击。
    expect(guest.debugger.sendCommand.mock.calls.some(([command]) => command === 'Input.dispatchMouseEvent')).toBe(false)
    expect(uploaded.observation.cursor).toBeNull()
    expect(navigated.observation.revision).toBeLessThan(capture.observation.revision)
    await manager.dispose()
  })

  it('拒绝点击会弹出文件选择框的目标，并指向 browser_upload', async () => {
    const manager = createBrowserGuestManager(fixture())
    await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/' })
    const guest = electron.views[0]!.webContents
    const capture = await manager.execute('s1', { kind: 'snapshot' })
    guest.opensFileChooserTarget()

    await expect(manager.execute('s1', { kind: 'click', ref: 'e1', revision: capture.observation.revision }))
      .rejects.toThrow(/call browser_upload with the file input ref listed under File inputs/)
    expect(guest.debugger.sendCommand.mock.calls.some(([command]) => command === 'Input.dispatchMouseEvent')).toBe(false)
    await manager.dispose()
  })

  it('上传失败时给出可读原因而不回显主机路径', async () => {
    const manager = createBrowserGuestManager(fixture())
    await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/' })
    const guest = electron.views[0]!.webContents
    guest.exposeFileInput()
    const capture = await manager.execute('s1', { kind: 'snapshot' })
    guest.failUpload()

    await expect(manager.execute('s1', { kind: 'upload', ref: 'f1-1',
      revision: capture.observation.revision, files: ['/tmp/private/secret.txt'] }))
      .rejects.toThrow('browser upload failed: the file could not be read')
    await manager.dispose()
  })

  it('移动动画后按目标当前位置点击，覆盖视图不参与观测', async () => {
    const window = fixture()
    const manager = createBrowserGuestManager(window)
    const first = await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/' })
    manager.present({ sessionId: 's1', tabId: first.observation.tabId, visible: true,
      bounds: { x: 0, y: 0, width: 500, height: 400 } })
    await manager.execute('s1', { kind: 'snapshot' })
    await manager.lease('s1')
    const wc = electron.views[0]!.webContents
    const precursor = await manager.execute('s1', { kind: 'scroll', direction: 'down', pixels: 40 })
    const refreshed = await manager.execute('s1', { kind: 'snapshot' })
    expect(precursor.observation.cursor).toMatchObject({ kind: 'scroll' })
    const cursor = electron.views.at(-1)!.webContents
    const original = cursor.executeJavaScript.getMockImplementation()!
    cursor.executeJavaScript.mockImplementation(async () => {
      wc.moveTarget(80, 80)
      return original()
    })
    // 目标移动本身不是过期：输入前重新命中同一元素，落点取当前位置。
    const clicked = await manager.execute('s1', { kind: 'click', ref: 'e1', revision: refreshed.observation.revision })
    expect(clicked.observation.cursor).toMatchObject({ kind: 'click', x: 80, y: 80 })
    expect(wc.debugger.sendCommand.mock.calls.find(([method, params]) =>
      method === 'Input.dispatchMouseEvent' && (params as { type: string }).type === 'mousePressed')?.[1])
      .toMatchObject({ x: 80, y: 80 })
    expect(electron.views[1]!.webContents.debugger.sendCommand).not.toHaveBeenCalled()
    await manager.release('s1')
    await manager.dispose()
  })

  it('一次批次内顺序填写并提交，只发布一个观测', async () => {
    const manager = createBrowserGuestManager(fixture())
    await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/' })
    const wc = electron.views[0]!.webContents
    const snapshot = await manager.execute('s1', { kind: 'snapshot' })
    const capture = await manager.execute('s1', { kind: 'act', revision: snapshot.observation.revision, steps: [
      { kind: 'fill', ref: 'e1', text: 'alice' },
      { kind: 'fill', ref: 'e1', text: 'secret' },
      { kind: 'click', ref: 'e1' },
    ] })
    expect(wc.debugger.sendCommand.mock.calls.filter(([method]) => method === 'Input.insertText')
      .map(([, params]) => (params as { text: string }).text)).toEqual(['alice', 'secret'])
    expect(capture.steps).toEqual([
      { kind: 'fill', ok: true }, { kind: 'fill', ok: true }, { kind: 'click', ok: true },
    ])
    // 批次只观测一次；模型拿到的 revision 前进一格，旧引用随之失效。
    expect(capture.observation.revision).toBe(snapshot.observation.revision + 1)
    expect(capture.observation.cursor).toMatchObject({ kind: 'click' })
    await manager.dispose()
  })

  it('批次内一步被遮挡即停止，不执行余下步骤', async () => {
    const manager = createBrowserGuestManager(fixture())
    await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/' })
    const wc = electron.views[0]!.webContents
    const snapshot = await manager.execute('s1', { kind: 'snapshot' })
    wc.changeTarget()
    const capture = await manager.execute('s1', { kind: 'act', revision: snapshot.observation.revision, steps: [
      { kind: 'fill', ref: 'e1', text: 'alice' },
      { kind: 'click', ref: 'e1' },
    ] })
    expect(wc.debugger.sendCommand.mock.calls.filter(([method]) => method === 'Input.insertText')).toEqual([])
    expect(capture.steps).toEqual([
      { kind: 'fill', ok: false, reason: 'browser element e1 is covered by another element (div "overlay")' },
    ])
    await manager.dispose()
  })

  it('批次修订版不是当前观测时整体拒绝', async () => {
    const manager = createBrowserGuestManager(fixture())
    await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/' })
    const snapshot = await manager.execute('s1', { kind: 'snapshot' })
    await expect(manager.execute('s1', { kind: 'act', revision: snapshot.observation.revision + 1,
      steps: [{ kind: 'click', ref: 'e1' }] })).rejects.toMatchObject({ code: 'BROWSER_STALE_REF' })
    expect(electron.views[0]!.webContents.debugger.sendCommand.mock.calls
      .some(([method]) => method === 'Input.dispatchMouseEvent')).toBe(false)
    await manager.dispose()
  })

  it('原生页面人工输入撤销旧画面，人工导航可建立会话', async () => {
    const updates: unknown[] = []
    const manager = createBrowserGuestManager(fixture(), { onState: (_id, state) => updates.push(state) })
    const opened = await manager.control('s1', { kind: 'navigate', url: 'https://example.com/' })
    expect(opened).toMatchObject({ observation: null, hasFrame: false, tabs: [{ url: 'https://example.com/' }] })
    const oldRevision = opened!.stateRevision
    electron.views[0]!.webContents.events.get('input-event')?.({ preventDefault: vi.fn() } as never,
      { type: 'mouseDown' } as never)
    expect(updates.at(-1)).toMatchObject({ observation: null, hasFrame: false,
      stateRevision: oldRevision + 1 })
    await manager.dispose()
  })

  it('人工开页在主 frame 提交后返回，脚本未就绪和图片加载不阻塞原生标签', async () => {
    vi.useFakeTimers()
    try {
      const updates: unknown[] = []
      const manager = createBrowserGuestManager(fixture(), { onState: (_id, current) => updates.push(current) })
      let finish!: () => void
      electron.WebContentsView.mockImplementationOnce(function () {
        const view = { webContents: fakeContents(), setBounds: vi.fn(), setBackgroundColor: vi.fn() }
        view.webContents.loadURL.mockImplementationOnce((url: string) => {
          view.webContents.commit(url)
          return new Promise<void>((resolve) => { finish = resolve })
        })
        view.webContents.debugger.sendCommand.mockRejectedValue(new Error('strict observation unavailable'))
        electron.views.push(view)
        return view
      })
      const pending = manager.control('s1', { kind: 'open-url', url: 'https://example.com/slow-image' })
      await vi.advanceTimersByTimeAsync(0)
      const state = await pending
      expect(state).toMatchObject({ observation: null, hasFrame: false,
        tabs: [{ url: 'https://example.com/slow-image', loading: true }] })
      expect(electron.views[0]!.webContents.debugger.sendCommand).not.toHaveBeenCalled()
      expect(electron.views[0]!.webContents.stop).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(12_000)
      expect(electron.views[0]!.webContents.close).not.toHaveBeenCalled()
      electron.views[0]!.webContents.finish()
      expect(updates.at(-1)).toMatchObject({ tabs: [{ url: 'https://example.com/slow-image', loading: false }] })
      expect((updates.at(-1) as { stateRevision: number }).stateRevision).toBeGreaterThan(state!.stateRevision)
      const finished = await manager.control('s1', { kind: 'ensure-tab' })
      expect(finished?.tabs[0]?.loading).toBe(false)
      expect(finished!.stateRevision).toBeGreaterThan(state!.stateRevision)
      finish()
      await manager.dispose()
    } finally { vi.useRealTimers() }
  })

  it('主 frame 已提交但 loadURL 随即拒绝时不承认开页成功', async () => {
    const manager = createBrowserGuestManager(fixture())
    electron.WebContentsView.mockImplementationOnce(function () {
      const view = { webContents: fakeContents(), setBounds: vi.fn(), setBackgroundColor: vi.fn() }
      view.webContents.loadURL.mockImplementationOnce(async (url: string) => {
        view.webContents.commit(url)
        view.webContents.domReady()
        throw new Error('navigation rejected')
      })
      electron.views.push(view)
      return view
    })
    await expect(manager.control('s1', { kind: 'open-url', url: 'https://example.com/' }))
      .rejects.toThrow('navigation rejected')
    expect(electron.views[0]!.webContents.close).toHaveBeenCalledOnce()
    expect(await manager.prepare('s1')).toEqual({ kind: 'none' })
    await manager.dispose()
  })

  it('人工导航只承认本次主 frame 提交，并接受受校验的重定向（含 Host 自身地址）', async () => {
    const manager = createBrowserGuestManager(fixture())
    await manager.control('s1', { kind: 'ensure-tab' })
    const wc = electron.views[0]!.webContents
    wc.loadURL.mockImplementationOnce((url: string) => {
      wc.begin(url)
      wc.events.get('did-navigate')?.({} as never, 'https://example.com/old' as never)
      wc.events.get('did-redirect-navigation')?.({ isMainFrame: true, url: 'https://example.org/landing' } as never)
      wc.events.get('did-navigate')?.({} as never, 'https://example.org/landing' as never)
      wc.getURL.mockReturnValue('https://example.org/landing')
      wc.events.get('did-navigate')?.({} as never, 'https://example.org/landing' as never)
      return new Promise<void>(() => {})
    })
    const landed = await manager.control('s1', { kind: 'navigate', url: 'https://example.com/start' })
    expect(landed?.tabs[0]).toMatchObject({ url: 'https://example.org/landing', loading: true })

    wc.getURL.mockRestore()
    wc.loadURL.mockImplementationOnce((url: string) => {
      wc.begin(url)
      wc.events.get('did-redirect-navigation')?.({ isMainFrame: true, url: hostOrigin + '/private' } as never)
      wc.getURL.mockReturnValue(hostOrigin + '/private')
      wc.events.get('did-navigate')?.({} as never, (hostOrigin + '/private') as never)
      return new Promise<void>(() => {})
    })
    const committed = await manager.control('s1', { kind: 'navigate', url: 'https://example.com/next' })
    expect(committed?.tabs[0]).toMatchObject({ url: hostOrigin + '/private', loading: true })
    await manager.dispose()
  })

  it('网页不得以跳转或重定向自行跨文件，显式导航仍可切换文件', async () => {
    const manager = createBrowserGuestManager(fixture())
    const opened = await manager.control('s1', { kind: 'navigate', url: 'file:///tmp/first.html' })
    expect(opened).toMatchObject({ tabs: [{ url: 'file:///tmp/first.html' }] })
    const wc = electron.views[0]!.webContents
    for (const name of ['will-navigate', 'will-frame-navigate', 'will-redirect']) {
      const details = { url: 'file:///tmp/private.html', isMainFrame: true, preventDefault: vi.fn() }
      wc.events.get(name)?.(details as never)
      expect(details.preventDefault, name).toHaveBeenCalledOnce()
    }
    const explicit = await manager.control('s1', { kind: 'navigate', url: 'file:///tmp/second.html' })
    expect(explicit?.tabs[0]?.url).toBe('file:///tmp/second.html')
    await manager.dispose()
  })

  it('旧页面迟到的 ERR_ABORTED 不会把正在加载的新人工导航误判为失败', async () => {
    vi.useFakeTimers()
    try {
      const manager = createBrowserGuestManager(fixture())
      const initial = await manager.control('s1', { kind: 'ensure-tab' })
      const wc = electron.views[0]!.webContents
      let rejectOld!: (reason: Error) => void
      wc.loadURL.mockImplementationOnce((url: string) => {
        wc.commit(url)
        return new Promise<void>((_resolve, reject) => { rejectOld = reject })
      })
      const firstPending = manager.control('s1', { kind: 'navigate', url: 'https://example.com/first' })
      await vi.advanceTimersByTimeAsync(0)
      const first = await firstPending
      expect(first?.activeTabId).toBe(initial?.activeTabId)
      wc.loadURL.mockImplementationOnce((url: string) => {
        wc.begin(url)
        wc.events.get('did-fail-load')?.({} as never, -3 as never,
          'ERR_ABORTED' as never, 'https://example.com/first' as never, true as never)
        wc.events.get('did-navigate')?.({} as never, 'https://example.com/first' as never)
        rejectOld(new Error('ERR_ABORTED'))
        wc.events.get('did-navigate')?.({} as never, url as never)
        return new Promise<void>(() => {})
      })
      const secondPending = manager.control('s1', { kind: 'navigate', url: 'https://example.com/second' })
      await vi.advanceTimersByTimeAsync(0)
      const second = await secondPending
      expect(second).toMatchObject({ observation: null, hasFrame: false,
        tabs: [{ url: 'https://example.com/second' }] })
      expect(wc.stop).not.toHaveBeenCalled()
      expect(wc.events.get('did-fail-load')).toBeUndefined()
      expect(wc.removeListener).toHaveBeenCalledWith('did-navigate', expect.any(Function))
      await manager.dispose()
    } finally { vi.useRealTimers() }
  })

  it('人工地址栏导航不依赖动态 DOM 的严格观测，并撤销旧模型引用', async () => {
    const manager = createBrowserGuestManager(fixture())
    const old = await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/old' })
    const wc = electron.views[0]!.webContents
    wc.debugger.sendCommand.mockClear()
    wc.debugger.sendCommand.mockRejectedValueOnce(new Error('dynamic DOM'))
    const changed = await manager.control('s1', { kind: 'navigate', url: 'https://example.com/new' })
    expect(changed).toMatchObject({ observation: null, hasFrame: false,
      tabs: [{ url: 'https://example.com/new' }] })
    expect(wc.debugger.sendCommand).not.toHaveBeenCalled()
    await expect(manager.execute('s1', { kind: 'click', ref: 'e1', revision: old.observation.revision }))
      .rejects.toMatchObject({ code: 'BROWSER_STALE_REF' })
    await manager.dispose()
  })

  it('原子开页复用空会话首个 guest，已有会话则创建独立标签并返回原生页面状态', async () => {
    const events: unknown[] = []
    const manager = createBrowserGuestManager(fixture(), { onState: (sessionId, state, capture) => {
      parseBridgeEvent({ v: 1, type: 'state', sessionId, state, ...(capture ? { capture: {
        observation: capture.observation, png: capture.png === null ? null : Buffer.from(capture.png).toString('base64'),
      } } : {}) })
      events.push(state)
    } })
    const first = await manager.control('s1', { kind: 'open-url', url: 'https://example.com/first' })
    expect(electron.views).toHaveLength(1)
    expect(first).toMatchObject({ observation: null, hasFrame: false,
      tabs: [{ url: 'https://example.com/first' }] })
    const second = await manager.control('s1', { kind: 'open-url', url: 'https://example.org/second' })
    expect(electron.views).toHaveLength(2)
    expect(second).toMatchObject({ observation: null, hasFrame: false,
      tabs: [{}, { url: 'https://example.org/second' }] })
    expect(second!.activeTabId).not.toBe(first!.activeTabId)
    expect(second!.tabs.map(tab => tab.url)).toEqual(['https://example.com/first', 'https://example.org/second'])
    expect(electron.views[0]!.webContents.close).not.toHaveBeenCalled()
    expect(electron.views[1]!.webContents.session.setPermissionRequestHandler).not.toHaveBeenCalled()
    expect(electron.views[1]!.webContents.setWindowOpenHandler.mock.calls[0]?.[0]()).toEqual({ action: 'deny' })
    const redirect = { url: hostOrigin + '/private', isMainFrame: true, preventDefault: vi.fn() }
    electron.views[1]!.webContents.events.get('will-redirect')?.(redirect as never)
    expect(redirect.preventDefault).not.toHaveBeenCalled()
    expect(events.at(-1)).toMatchObject({ activeTabId: second!.activeTabId,
      observation: null, hasFrame: false })
    await manager.dispose()
  })

  it('原子开页在导航失败后只关闭新标签，并恢复旧标签与呈现', async () => {
    const window = fixture()
    const manager = createBrowserGuestManager(window)
    const old = await manager.control('s1', { kind: 'open-url', url: 'https://example.com/old' })
    const other = await manager.control('s2', { kind: 'open-url', url: 'https://example.org/' })
    manager.present({ sessionId: 's1', tabId: old!.activeTabId!, visible: true,
      bounds: { x: 0, y: 0, width: 500, height: 400 } })
    expect(window.contentView.children).toHaveLength(1)
    for (const failure of ['navigation', 'main-frame'] as const) {
      electron.WebContentsView.mockImplementationOnce(function () {
        const view = { webContents: fakeContents(), setBounds: vi.fn(), setBackgroundColor: vi.fn() }
        if (failure === 'navigation') view.webContents.loadURL.mockRejectedValueOnce(new Error('navigation failed'))
        else view.webContents.loadURL.mockImplementationOnce(async () => {
          view.webContents.events.get('did-start-navigation')?.({ isMainFrame: true } as never)
          view.webContents.events.get('did-fail-load')?.({} as never, -105 as never,
            'ERR_NAME_NOT_RESOLVED' as never, 'https://example.com/new' as never, true as never)
          throw new Error('ERR_NAME_NOT_RESOLVED')
        })
        electron.views.push(view)
        return view
      })
      await expect(manager.control('s1', { kind: 'open-url', url: 'https://example.com/new' }))
        .rejects.toThrow(failure === 'navigation' ? 'navigation failed' : 'ERR_NAME_NOT_RESOLVED')
      const failed = electron.views.at(-1)!.webContents
      expect(failed.close).toHaveBeenCalledOnce()
      expect(window.contentView.children).toHaveLength(1)
      const restored = await manager.control('s1', { kind: 'ensure-tab' })
      expect(restored).toMatchObject({ activeTabId: old!.activeTabId, tabs: [{ id: old!.activeTabId }] })
      failed.commit('https://example.com/late')
      failed.domReady()
      failed.events.get('page-title-updated')?.({} as never, 'Late title' as never)
      expect(await manager.control('s1', { kind: 'ensure-tab' })).toEqual(restored)
      expect(electron.views[0]!.webContents.close).not.toHaveBeenCalled()
      expect((await manager.control('s2', { kind: 'ensure-tab' }))!.activeTabId).toBe(other!.activeTabId)
    }
    await manager.dispose()
  })

  it('首次原子开页失败不留下空会话；原生导航停稳后回滚刚建的标签', async () => {
    vi.useFakeTimers()
    try {
      const manager = createBrowserGuestManager(fixture())
      electron.WebContentsView.mockImplementationOnce(function () {
        const view = { webContents: fakeContents(), setBounds: vi.fn(), setBackgroundColor: vi.fn() }
        view.webContents.loadURL.mockRejectedValueOnce(new Error('first navigation failed'))
        electron.views.push(view)
        return view
      })
      await expect(manager.control('s1', { kind: 'open-url', url: 'https://example.com/' }))
        .rejects.toThrow('first navigation failed')
      expect(electron.views[0]!.webContents.close).toHaveBeenCalledOnce()
      expect(await manager.prepare('s1')).toEqual({ kind: 'none' })

      const first = await manager.control('s1', { kind: 'open-url', url: 'https://example.com/old' })
      const old = electron.views[1]!.webContents
      electron.WebContentsView.mockImplementationOnce(function () {
        const view = { webContents: fakeContents(), setBounds: vi.fn(), setBackgroundColor: vi.fn() }
        let finish!: () => void
        view.webContents.loadURL.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve }))
        view.webContents.isLoadingMainFrame.mockReturnValue(true)
        view.webContents.stop.mockImplementationOnce(() => {
          view.webContents.isLoadingMainFrame.mockReturnValue(false)
          finish()
        })
        electron.views.push(view)
        return view
      })
      const pending = manager.control('s1', { kind: 'open-url', url: 'https://example.com/slow' })
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(10_000)
      await expect(pending).rejects.toThrow('take a new snapshot')
      expect(electron.views[2]!.webContents.close).toHaveBeenCalledOnce()
      expect(old.close).not.toHaveBeenCalled()
      const restored = await manager.control('s1', { kind: 'ensure-tab' })
      expect(restored).toMatchObject({ activeTabId: first!.activeTabId, tabs: [{ id: first!.activeTabId }] })
      await manager.dispose()
    } finally { vi.useRealTimers() }
  })

  it('原子开页先拒绝非法 URL，且租约或标签上限不产生多余 guest', async () => {
    const manager = createBrowserGuestManager(fixture())
    const freshFile = await manager.control('fresh', { kind: 'open-url', url: 'file:///tmp/my document.html' })
    expect(freshFile).toMatchObject({ observation: null, hasFrame: false,
      tabs: [{ url: 'file:///tmp/my%20document.html' }] })
    await manager.close('fresh')
    expect(electron.views[0]!.webContents.close).toHaveBeenCalledOnce()
    electron.views.length = 0
    // Host 自身地址与普通地址同样可开页，且不额外泄露会话。
    const hostTab = await manager.control('fresh', { kind: 'open-url', url: hostOrigin + '/private' })
    expect(hostTab).toMatchObject({ observation: null, hasFrame: false, tabs: [{ url: hostOrigin + '/private' }] })
    await manager.close('fresh')
    // 关闭会连 guest 一起销毁；后续断言只关心本用例自己开出的会话。
    electron.views.length = 0
    const initial = await manager.control('s1', { kind: 'ensure-tab' })
    for (const [url, code] of [
      ['file://localhost/tmp/unsafe', 'BROWSER_DENIED'],
      ['file:////server/share', 'BROWSER_DENIED'],
      ['file:///tmp/%2fetc', 'BROWSER_DENIED'],
      ['not a URL', 'BROWSER_INVALID_URL'],
    ] as const) {
      await expect(manager.control('s1', { kind: 'open-url', url })).rejects.toMatchObject({ code })
    }
    expect(electron.views).toHaveLength(1)
    expect((await manager.control('s1', { kind: 'ensure-tab' }))!.activeTabId).toBe(initial!.activeTabId)
    await manager.lease('s1')
    await expect(manager.control('s1', { kind: 'open-url', url: 'https://example.com/' }))
      .rejects.toMatchObject({ code: 'BROWSER_BUSY' })
    expect(electron.views).toHaveLength(1)
    await manager.release('s1')
    for (let i = 1; i < 8; i++) await manager.control('s1', { kind: 'new-tab' })
    await expect(manager.control('s1', { kind: 'open-url', url: 'https://example.com/' }))
      .rejects.toMatchObject({ code: 'BROWSER_UNAVAILABLE' })
    expect(electron.views).toHaveLength(8)
    await manager.dispose()
  })

  it('无关 DOM 更新不撤销审批目标和仍可验证的元素引用', async () => {
    const manager = createBrowserGuestManager(fixture())
    const capture = await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/' })
    const target = await manager.prepare('s1')
    const wc = electron.views[0]!.webContents
    wc.mutate()
    await expect(manager.execute('s1', { kind: 'click', ref: 'e1', revision: capture.observation.revision }, target))
      .resolves.toMatchObject({ observation: { cursor: { kind: 'click' } } })
    expect(wc.debugger.sendCommand.mock.calls.filter(([method]) => method === 'Input.dispatchMouseEvent')).toHaveLength(2)
    const later = await manager.prepare('s1')
    wc.mutate()
    await expect(manager.execute('s1', { kind: 'snapshot' }, later)).resolves.toMatchObject({
      observation: { url: 'https://example.com/' },
    })
    await manager.dispose()
  })

  it('拒绝点击时把遮挡原因交给模型，而不是只说过期', async () => {
    const manager = createBrowserGuestManager(fixture())
    const capture = await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/' })
    const wc = electron.views[0]!.webContents
    wc.changeTarget()
    await expect(manager.execute('s1', { kind: 'click', ref: 'e1', revision: capture.observation.revision }))
      .rejects.toMatchObject({ code: 'BROWSER_STALE_REF',
        message: 'browser element e1 is covered by another element (div "overlay")' })
    await manager.dispose()
  })

  it('目标节点断连即使页面其他区域仍活跃也绝不发送点击', async () => {
    const manager = createBrowserGuestManager(fixture())
    const capture = await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/' })
    const wc = electron.views[0]!.webContents
    const target = await manager.prepare('s1')
    wc.changeTarget()
    await expect(manager.execute('s1', { kind: 'click', ref: 'e1', revision: capture.observation.revision }, target))
      .rejects.toMatchObject({ code: 'BROWSER_STALE_REF' })
    expect(wc.sendInputEvent).not.toHaveBeenCalled()
    expect(wc.debugger.sendCommand.mock.calls.some(([method]) => method === 'Input.dispatchMouseEvent')).toBe(false)
    await manager.dispose()
  })

  it('加载指示变化不撤销仍为同标签同 URL 的审批目标', async () => {
    const manager = createBrowserGuestManager(fixture())
    const capture = await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/' })
    const target = await manager.prepare('s1')
    const wc = electron.views[0]!.webContents
    wc.startLoading()
    wc.finish()
    await expect(manager.execute('s1', { kind: 'click', ref: 'e1', revision: capture.observation.revision }, target))
      .resolves.toMatchObject({ observation: { cursor: { kind: 'click' } } })
    await manager.dispose()
  })

  it('history.pushState 的同文档导航立即撤销旧审批和画面', async () => {
    const updates: unknown[] = []
    const manager = createBrowserGuestManager(fixture(), { onState: (_id, state) => updates.push(state) })
    await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/' })
    const target = await manager.prepare('s1')
    const wc = electron.views[0]!.webContents
    wc.events.get('did-navigate-in-page')?.({} as never, 'https://example.com/next' as never, true as never)
    expect(updates.at(-1)).toMatchObject({ observation: null, hasFrame: false })
    await expect(manager.execute('s1', { kind: 'snapshot' }, target)).rejects.toMatchObject({ code: 'BROWSER_STALE_REF' })
    await manager.dispose()
  })

  it('页面制造超长同文档 URL 不会发布非法帧，其他会话及恢复后的本会话仍可用', async () => {
    const updates: Array<{ sessionId: string; state: unknown; capture: unknown }> = []
    const manager = createBrowserGuestManager(fixture(), { onState: (sessionId, state, capture) => {
      const event = { v: 1, type: 'state', sessionId, state, ...(capture ? { capture: {
        observation: capture.observation, png: capture.png === null ? null : Buffer.from(capture.png).toString('base64'),
      } } : {}) } as const
      parseBridgeEvent(event)
      updates.push({ sessionId, state, capture })
    } })
    const first = await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/' })
    const second = await manager.execute('s2', { kind: 'navigate', url: 'https://example.org/' })
    const approved = await manager.prepare('s1')
    const wc = electron.views[0]!.webContents
    wc.pageNavigate('https://example.com/#' + 'a'.repeat(4096))
    const latest = updates.at(-1)!
    expect(latest.sessionId).toBe('s1')
    expect(latest.state).toMatchObject({ observation: null, hasFrame: false,
      tabs: [{ url: 'about:blank#browser-url-exceeds-limit' }] })
    await expect(manager.prepare('s1')).rejects.toMatchObject({ code: 'BROWSER_FAILED' })
    await expect(manager.execute('s1', { kind: 'snapshot' })).rejects.toMatchObject({ code: 'BROWSER_FAILED' })
    await expect(manager.execute('s1', { kind: 'snapshot' }, approved)).rejects.toMatchObject({ code: 'BROWSER_STALE_REF' })
    const independent = await manager.execute('s2', { kind: 'snapshot' })
    expect(independent.observation.tabId).toBe(second.observation.tabId)
    parseBridgeResponse({ v: 1, id: 'independent', ok: true, value: {
      observation: independent.observation, png: independent.png === null ? null : Buffer.from(independent.png).toString('base64'),
    } }, 'execute')
    wc.pageNavigate('https://example.com/#short')
    const recovered = await manager.execute('s1', { kind: 'snapshot' })
    expect(recovered.observation).toMatchObject({ tabId: first.observation.tabId,
      url: 'https://example.com/#short' })
    expect((await manager.prepare('s1'))).toMatchObject({ kind: 'tab', url: 'https://example.com/#short' })
    await manager.dispose()
  })

  it('标题事件刷新标签页但不撤销同页审批和元素引用', async () => {
    const updates: Array<{ state: unknown }> = []
    const manager = createBrowserGuestManager(fixture(), { onState: (_id, state) => updates.push({ state }) })
    await manager.control('s1', { kind: 'navigate', url: 'https://example.com/' })
    const before = await manager.prepare('s1')
    const wc = electron.views[0]!.webContents
    wc.events.get('page-title-updated')?.({} as never, 'New title' as never)
    expect(updates.at(-1)?.state).toMatchObject({ tabs: [{ title: 'New title' }] })
    await expect(manager.execute('s1', { kind: 'snapshot' }, before)).resolves.toMatchObject({
      observation: { url: 'https://example.com/' },
    })
    await manager.dispose()
  })

  it.each(['click', 'scroll', 'type'] as const)('%s 在人工截图目标对应 DOM 移动后拒绝输入', async (kind) => {
    const manager = createBrowserGuestManager(fixture())
    await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/' })
    const capture = await manager.execute('s1', { kind: 'snapshot' })
    const expected = await manager.prepare('s1')
    if (expected.kind !== 'tab') throw new Error('expected active tab')
    const target = { browserGeneration: expected.browserGeneration, stateRevision: expected.stateRevision,
      tabId: expected.tabId, generation: expected.generation, revision: capture.observation.revision,
      viewport: capture.observation.viewport }
    const wc = electron.views[0]!.webContents
    wc.mutate()
    const command = kind === 'scroll' ? { kind, target, x: 10, y: 10, direction: 'down' as const, pixels: 50 }
      : kind === 'type' ? { kind, target, x: 10, y: 10, text: 'unsafe' }
        : { kind, target, x: 10, y: 10 }
    await expect(manager.control('s1', command)).rejects.toMatchObject({ code: 'BROWSER_STALE_REF' })
    expect(wc.sendInputEvent).not.toHaveBeenCalled()
    expect(wc.debugger.sendCommand.mock.calls.some(([method]) => method === 'Input.dispatchMouseEvent')).toBe(false)
    expect(wc.insertText).not.toHaveBeenCalled()
    await manager.dispose()
  })

  it('观测器扫描不完整时不接受人工截图坐标输入', async () => {
    const manager = createBrowserGuestManager(fixture())
    const capture = await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/' })
    const wc = electron.views[0]!.webContents
    manager.present({ sessionId: 's1', tabId: capture.observation.tabId, visible: true,
      bounds: { x: 0, y: 0, width: 500, height: 400 } })
    const current = await manager.execute('s1', { kind: 'snapshot' })
    const approved = await manager.prepare('s1')
    if (approved.kind !== 'tab') throw new Error('expected active tab')
    wc.truncateObserver()
    const target = { browserGeneration: approved.browserGeneration, stateRevision: (await manager.control('s1', {
      kind: 'ensure-tab',
    }))!.stateRevision, tabId: approved.tabId, generation: approved.generation,
    revision: current.observation.revision, viewport: current.observation.viewport }
    await expect(manager.control('s1', { kind: 'click', target, x: 10, y: 10 }))
      .rejects.toMatchObject({ code: 'BROWSER_STALE_REF' })
    expect(wc.sendInputEvent).not.toHaveBeenCalled()
    expect(wc.debugger.sendCommand.mock.calls.some(([method]) => method === 'Input.dispatchMouseEvent')).toBe(false)
    await manager.dispose()
  })

  it('截图观察 open shadow root，并在之后出现新 shadow root 时撤销坐标目标', async () => {
    const manager = createBrowserGuestManager(fixture())
    await manager.control('s1', { kind: 'ensure-tab' })
    const wc = electron.views[0]!.webContents
    await manager.execute('s1', { kind: 'snapshot' })
    const expression = wc.debugger.sendCommand.mock.calls.find(([command, params]) =>
      command === 'Runtime.evaluate' && (params as { expression: string }).expression.includes('const scanRoots'))?.[1] as
      { expression: string }
    expect(expression.expression).toContain('shadowRoot')
    const shadow = { nodes: [] as unknown[] }
    const host = { shadowRoot: shadow, matches: () => false }
    const document = { title: 'Shadow', body: { innerText: '' }, nodes: [host],
      createTreeWalker(tree: { nodes: unknown[] }) {
        let index = -1
        return { currentNode: undefined as unknown,
          nextNode() { index++; this.currentNode = tree.nodes[index]; return index < tree.nodes.length } }
      } }
    const observers: Array<{ target?: unknown; fire(): void; disconnect(): void; takeRecords(): unknown[] }> = []
    class MutationObserver {
      target?: unknown
      constructor(private readonly callback: () => void) { observers.push(this) }
      observe(target: unknown) { this.target = target }
      disconnect() { this.target = undefined }
      takeRecords() { return [] }
      fire() { this.callback() }
    }
    const context = { document, MutationObserver, Node: { ELEMENT_NODE: 1 }, NodeFilter: { SHOW_ELEMENT: 1 },
      location: { href: 'https://example.com/' }, innerWidth: 800, innerHeight: 600 }
    const snapshot = runInNewContext(expression.expression, context) as { domRevision: number }
    const root = context as typeof context & { __dshGuestReadMutationRevision(): number }
    expect(observers.some(observer => observer.target === shadow)).toBe(true)
    observers.find(observer => observer.target === shadow)!.fire()
    expect(root.__dshGuestReadMutationRevision()).toBeGreaterThan(snapshot.domRevision)
    const beforeNewRoot = root.__dshGuestReadMutationRevision()
    host.shadowRoot = { nodes: [] }
    expect(root.__dshGuestReadMutationRevision()).toBeGreaterThan(beforeNewRoot)
    await manager.dispose()
  })

  it('快照把隐藏的文件输入列在 File inputs，并不放进可点击元素', async () => {
    const manager = createBrowserGuestManager(fixture())
    await manager.control('s1', { kind: 'ensure-tab' })
    const wc = electron.views[0]!.webContents
    await manager.execute('s1', { kind: 'snapshot' })
    const expression = (wc.debugger.sendCommand.mock.calls.find(([command, params]) =>
      command === 'Runtime.evaluate' && (params as { expression: string }).expression.includes('const scanRoots'))?.[1] as
      { expression: string }).expression

    const fileInput = {
      tagName: 'INPUT', type: 'file', nodeType: 1, nodeName: 'INPUT', shadowRoot: null, host: undefined,
      form: null, labels: [], multiple: false, files: [], value: '', parentNode: null,
      disabled: false, readOnly: false, innerText: '',
      attributes: [{ name: 'type', value: 'file' }, { name: 'aria-label', value: 'Avatar' }],
      getAttribute: (name: string) => name === 'type' ? 'file' : name === 'aria-label' ? 'Avatar' : null,
      hasAttribute: () => false,
      matches: (selector: string) => selector.includes('input') && !selector.includes(':disabled'),
      closest: () => null,
    }
    const document = { title: 'Upload', body: { innerText: '' }, nodes: [fileInput],
      createTreeWalker(tree: unknown) {
        const nodes = tree === document ? document.nodes : []
        let index = -1
        return { currentNode: undefined as unknown,
          nextNode() { index++; this.currentNode = nodes[index]; return index < nodes.length } }
      } }
    class MutationObserver {
      observe() {}
      disconnect() {}
      takeRecords() { return [] }
    }
    const context = { document, MutationObserver, Node: { ELEMENT_NODE: 1 }, NodeFilter: { SHOW_ELEMENT: 1 },
      location: { href: 'https://example.com/' }, innerWidth: 800, innerHeight: 600 }
    const snapshot = runInNewContext(expression, context) as { entries: string[]; fileEntries: string[] }
    expect(snapshot.entries).toEqual([])
    expect(snapshot.fileEntries[0]).toMatch(/^f1-\S+ "Avatar" \(single, no file selected\)$/)
    const refs = (context as unknown as { __dshGuestRefs: Map<string, { el: unknown }> }).__dshGuestRefs
    expect(refs.get(snapshot.fileEntries[0]!.split(' ')[0]!)?.el).toBe(fileInput)
    await manager.dispose()
  })

  it('隔离世界引用允许旁支更新和目标移动，却拒绝目标改址、断连与遮挡', async () => {
    const manager = createBrowserGuestManager(fixture())
    const capture = await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/' })
    const wc = electron.views[0]!.webContents
    const snapshot = wc.debugger.sendCommand.mock.calls.find(([command, params]) =>
      command === 'Runtime.evaluate' && (params as { expression: string }).expression.includes('const scanRoots'))?.[1] as
      { expression: string }
    await manager.execute('s1', { kind: 'click', ref: 'e1', revision: capture.observation.revision })
    const action = wc.debugger.sendCommand.mock.calls.find(([command, params]) =>
      command === 'Runtime.evaluate' && (params as { expression: string }).expression.includes('const ref = globalThis.__dshGuestRefs?.get'))?.[1] as
      { expression: string }
    const attrs = new Map([['href', '/weather']])
    let connected = true
    let covered = false
    let left = 10
    let base = 'https://example.com/'
    const parentAttrs = new Map<string, string>()
    const parent = { nodeType: 1, parentNode: null as unknown, get attributes() {
      return [...parentAttrs].map(([name, value]) => ({ name, value }))
    } }
    const childAttrs = new Map<string, string>()
    const child = { get attributes() { return [...childAttrs].map(([name, value]) => ({ name, value })) },
      matches: () => false }
    const sibling = {}
    const element = { nodeType: 1, parentNode: parent as unknown, tagName: 'A', innerText: 'Fuzhou weather', value: '', readOnly: false,
      disabled: false, shadowRoot: null,
      form: undefined as undefined | {
        id: string
        action: string
        method: string
        target: string
        enctype: string
        noValidate: boolean
        attributes: Array<{ name: string; value: string }>
      },
      get href() { return attrs.has('href') ? new URL(attrs.get('href')!, base).href : undefined },
      get formAction() { return attrs.has('formaction') ? new URL(attrs.get('formaction')!, base).href : undefined },
      get formMethod() { return attrs.get('formmethod') },
      get formTarget() { return attrs.get('formtarget') },
      get formEnctype() { return attrs.get('formenctype') },
      get formNoValidate() { return attrs.has('formnovalidate') },
      get attributes() { return [...attrs].map(([name, value]) => ({ name, value })) },
      hasAttribute: (key: string) => attrs.has(key),
      matches: (selector: string) => selector !== ':disabled', closest: () => null,
      focus: () => {},
      getAttribute: (key: string) => attrs.get(key) ?? null,
      getBoundingClientRect: () => ({ x: left, y: 10, left, right: left + 60, top: 10, bottom: 30,
        width: 60, height: 20 }), getRootNode: () => document,
      contains: (hit: unknown) => hit === element || hit === child, get isConnected() { return connected } }
    const document = { title: 'Weather', body: { innerText: 'Fuzhou weather' }, activeElement: sibling as unknown,
      createTreeWalker: () => { let index = -1; const nodes = [element, child]
        return { currentNode: undefined as unknown,
          nextNode() { index++; this.currentNode = nodes[index]; return index < nodes.length } } },
      elementFromPoint: () => covered ? {} : child }
    parent.parentNode = document
    const observers: MutationObserver[] = []
    class MutationObserver {
      readonly targets: unknown[] = []
      private records: unknown[] = []
      constructor(readonly callback: () => void) { observers.push(this) }
      observe(target: unknown) { this.targets.push(target) }
      disconnect() { this.targets.length = 0 }
      takeRecords() { return this.records.splice(0) }
      fire(target: unknown) { this.records.push({ target }); this.callback() }
    }
    const context = { document, MutationObserver, Node: { ELEMENT_NODE: 1 }, NodeFilter: { SHOW_ELEMENT: 1 },
      HTMLInputElement: class { type = 'text' }, location: { href: 'https://example.com/' },
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', pointerEvents: 'auto' }),
      innerWidth: 100, innerHeight: 100 }
    const observed = runInNewContext(snapshot.expression, context) as { entries: string[] }
    expect(observed.entries).toHaveLength(1)
    const ref = observed.entries[0]!.split(' ')[0]!
    const expression = action.expression.replace(JSON.stringify('e1'), JSON.stringify(ref))
    const evaluate = () => runInNewContext(expression, context) as
      { ok: true; x: number; y: number } | { reason: string; blocker?: string }
    observers[0]!.fire(sibling)
    expect((context as typeof context & { __dshGuestReadMutationRevision(): number })
      .__dshGuestReadMutationRevision()).toBeGreaterThan(0)
    expect(evaluate()).toEqual({ ok: true, x: 40, y: 20 })
    parentAttrs.set('onclick', 'submit()')
    expect(evaluate()).toEqual({ reason: 'ancestors_changed' })
    parentAttrs.delete('onclick')
    // 包装层的 class/style 随动画与主题抖动，不再是过期信号。
    parentAttrs.set('class', 'is-busy')
    expect(evaluate()).toEqual({ ok: true, x: 40, y: 20 })
    parentAttrs.delete('class')
    observers[0]!.fire(sibling)
    expect(evaluate()).toEqual({ ok: true, x: 40, y: 20 })
    base = 'https://other.example/'
    expect(evaluate()).toEqual({ reason: 'element_changed' })
    base = 'https://example.com/'
    left = 80
    expect(evaluate()).toEqual({ ok: true, x: 90, y: 20 })
    attrs.set('href', '/different')
    expect(evaluate()).toEqual({ reason: 'element_changed' })
    attrs.set('href', '/weather')
    attrs.set('ping', 'https://example.com/track')
    expect(evaluate()).toEqual({ reason: 'element_changed' })
    attrs.delete('ping')
    // 应用自己的数据属性与展示性属性不改变点击含义。
    attrs.set('data-action', 'submit')
    expect(evaluate()).toEqual({ ok: true, x: 90, y: 20 })
    attrs.delete('data-action')
    attrs.set('class', 'btn-primary')
    expect(evaluate()).toEqual({ ok: true, x: 90, y: 20 })
    attrs.delete('class')
    covered = true
    expect(evaluate()).toEqual({ reason: 'element_covered', blocker: '' })
    covered = false
    connected = false
    expect(evaluate()).toEqual({ reason: 'element_left_document' })
    connected = true
    childAttrs.set('data-action', 'submit')
    expect(evaluate()).toEqual({ ok: true, x: 90, y: 20 })
    childAttrs.delete('data-action')
    // 子树里新增事件处理器会改变冒泡含义，仍然作废引用。
    childAttrs.set('onclick', 'track()')
    expect(evaluate()).toEqual({ reason: 'element_changed' })
    childAttrs.delete('onclick')
    element.tagName = 'BUTTON'
    const formAttrs = new Map<string, string>([['id', 'search']])
    element.form = { id: 'search', action: 'https://example.com/parent', method: 'post', target: '',
      enctype: 'application/x-www-form-urlencoded', noValidate: false,
      get attributes() { return [...formAttrs].map(([name, value]) => ({ name, value })) } }
    attrs.delete('href')
    attrs.set('formaction', '/override')
    const button = runInNewContext(snapshot.expression, context) as { entries: string[] }
    const buttonRef = button.entries[0]!.split(' ')[0]!
    const buttonExpression = action.expression.replace(JSON.stringify('e1'), JSON.stringify(buttonRef))
    const evaluateButton = () => runInNewContext(buttonExpression, context) as
      { ok: true; x: number; y: number } | { reason: string; blocker?: string }
    expect(evaluateButton()).toEqual({ ok: true, x: 90, y: 20 })
    element.form.action = 'https://example.com/new-parent'
    expect(evaluateButton()).toEqual({ ok: true, x: 90, y: 20 })
    attrs.set('formaction', '/changed-override')
    expect(evaluateButton()).toEqual({ reason: 'element_changed' })
    attrs.set('formaction', '/override')
    element.form.enctype = 'multipart/form-data'
    expect(evaluateButton()).toEqual({ reason: 'element_changed' })
    element.form.enctype = 'application/x-www-form-urlencoded'
    attrs.set('formenctype', 'text/plain')
    expect(evaluateButton()).toEqual({ reason: 'element_changed' })
    attrs.delete('formenctype')
    attrs.set('formnovalidate', '')
    expect(evaluateButton()).toEqual({ reason: 'element_changed' })
    attrs.delete('formnovalidate')
    const originalForm = element.form
    element.form = { ...originalForm }
    expect(evaluateButton()).toEqual({ reason: 'element_form_changed' })
    element.form = originalForm
    formAttrs.set('onsubmit', 'return false')
    expect(evaluateButton()).toEqual({ reason: 'element_changed' })
    formAttrs.delete('onsubmit')
    formAttrs.set('class', 'is-submitting')
    expect(evaluateButton()).toEqual({ ok: true, x: 90, y: 20 })
    formAttrs.delete('class')
    attrs.set('formenctype', 'text/plain')
    const overridden = runInNewContext(snapshot.expression, context) as { entries: string[] }
    const overriddenRef = overridden.entries[0]!.split(' ')[0]!
    const overriddenExpression = action.expression.replace(JSON.stringify('e1'), JSON.stringify(overriddenRef))
    const evaluateOverridden = () => runInNewContext(overriddenExpression, context) as
      { ok: true; x: number; y: number } | { reason: string; blocker?: string }
    element.form.enctype = 'multipart/form-data'
    expect(evaluateOverridden()).toEqual({ ok: true, x: 90, y: 20 })
    attrs.set('formenctype', 'multipart/form-data')
    expect(evaluateOverridden()).toEqual({ reason: 'element_changed' })
    const inputCapture = await manager.execute('s1', { kind: 'snapshot' })
    await manager.execute('s1', { kind: 'fill', ref: 'e1', revision: inputCapture.observation.revision, text: 'x' })
    const fillAction = wc.debugger.sendCommand.mock.calls.find(([command, params]) =>
      command === 'Runtime.evaluate' && (params as { expression: string }).expression.includes('if (true && (el.disabled'))?.[1] as
      { expression: string }
    element.tagName = 'INPUT'
    element.form = undefined
    element.readOnly = true
    attrs.delete('formaction')
    attrs.set('type', 'text')
    const input = runInNewContext(snapshot.expression, context) as { entries: string[] }
    const inputRef = input.entries[0]!.split(' ')[0]!
    const inputExpression = fillAction.expression.replace(JSON.stringify('e1'), JSON.stringify(inputRef))
    expect(runInNewContext(inputExpression, context)).toEqual({ reason: 'element_not_editable' })
    element.readOnly = false
    const focusSnapshot = runInNewContext(snapshot.expression, context) as { entries: string[] }
    const focusRef = focusSnapshot.entries[0]!.split(' ')[0]!
    const focusAction = wc.debugger.sendCommand.mock.calls.find(([command, params]) =>
      command === 'Runtime.evaluate' && (params as { expression: string }).expression.includes('el.focus();'))?.[1] as
      { expression: string }
    const focusExpression = focusAction.expression.replace(JSON.stringify('e1'), JSON.stringify(focusRef))
    expect(runInNewContext(focusExpression, context)).toBe(false)
    expect(element.value).toBe('')
    await manager.dispose()
  })

  it('超出扫描上限的静止 DOM 不会在每次读取时自行改变修订', async () => {
    const manager = createBrowserGuestManager(fixture())
    await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/' })
    const wc = electron.views[0]!.webContents
    const expression = (wc.debugger.sendCommand.mock.calls.find(([command, params]) =>
      command === 'Runtime.evaluate' && (params as { expression: string }).expression.includes('const scanRoots'))?.[1] as
      { expression: string }).expression
    const node = { shadowRoot: null, matches: () => false }
    const document = { title: '', body: { innerText: '' }, createTreeWalker: () => {
      let scanned = 0
      return { currentNode: node, nextNode() { return scanned++ < 50_002 } }
    } }
    class MutationObserver {
      observe() {}
      disconnect() {}
      takeRecords() { return [] }
    }
    const context = { document, MutationObserver, Node: { ELEMENT_NODE: 1 }, NodeFilter: { SHOW_ELEMENT: 1 },
      location: { href: 'https://example.com/' } }
    const snapshot = runInNewContext(expression, context) as { domRevision: number }
    const root = context as typeof context & { __dshGuestReadMutationRevision(): number }
    expect(root.__dshGuestReadMutationRevision()).toBe(snapshot.domRevision)
    await manager.dispose()
  })

  it('位置查询期间的无关 DOM 更新不会阻止仍可验证的 Agent 点击', async () => {
    const manager = createBrowserGuestManager(fixture())
    const capture = await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/' })
    const wc = electron.views[0]!.webContents
    const original = wc.debugger.sendCommand.getMockImplementation()!
    wc.debugger.sendCommand.mockImplementation((command: string, params?: unknown) => {
      if (command === 'Runtime.evaluate' && (params as { expression: string }).expression.includes('__dshGuestRefs?.get')) {
        wc.mutate()
        return Promise.resolve({ result: { value: { ok: true, x: 10, y: 10 } } })
      }
      return original(command, params)
    })
    await expect(manager.execute('s1', { kind: 'click', ref: 'e1', revision: capture.observation.revision }))
      .resolves.toMatchObject({ observation: { cursor: { kind: 'click' } } })
    expect(wc.debugger.sendCommand.mock.calls.filter(([method]) => method === 'Input.dispatchMouseEvent')).toHaveLength(2)
    await manager.dispose()
  })

  it('先取得空会话租约后新建页面，原生呈现仍被遮蔽至释放', async () => {
    const window = fixture()
    const manager = createBrowserGuestManager(window)
    await manager.lease('s1')
    const capture = await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/' })
    manager.present({ sessionId: 's1', tabId: capture.observation.tabId, visible: true,
      bounds: { x: 0, y: 0, width: 500, height: 400 } })
    expect(window.contentView.children).toHaveLength(2)
    await expect(manager.control('s1', { kind: 'ensure-tab' })).rejects.toMatchObject({ code: 'BROWSER_BUSY' })
    await manager.release('s1')
    expect(window.contentView.children).toHaveLength(1)
    await manager.dispose()
  })

  it('租约期间的呈现尺寸先应用到观测，释放时不撤销刚生成的引用', async () => {
    const manager = createBrowserGuestManager(fixture())
    await manager.lease('s1')
    const first = await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/' })
    manager.present({ sessionId: 's1', tabId: first.observation.tabId, visible: true,
      bounds: { x: 0, y: 0, width: 500, height: 400 } })
    const target = await manager.prepare('s1')
    const capture = await manager.execute('s1', { kind: 'snapshot' }, target)
    expect(capture.observation.viewport).toEqual({ width: 500, height: 400 })
    await manager.release('s1')
    await manager.lease('s1')
    const next = await manager.prepare('s1')
    await expect(manager.execute('s1', { kind: 'click', ref: 'e1', revision: capture.observation.revision }, next))
      .resolves.toMatchObject({ observation: { cursor: { kind: 'click' } } })
    await manager.release('s1')
    await manager.dispose()
  })

  it('每会话上限八个标签页，超限截图不能发布旧观测', async () => {
    const updates: unknown[] = []
    const manager = createBrowserGuestManager(fixture(), { onState: (_id, state) => updates.push(state) })
    let current = await manager.control('s1', { kind: 'ensure-tab' })
    for (let i = 1; i < 8; i++) current = await manager.control('s1', { kind: 'new-tab' })
    await expect(manager.control('s1', { kind: 'new-tab' })).rejects.toMatchObject({ code: 'BROWSER_UNAVAILABLE' })
    const wc = electron.views.at(-1)!.webContents
    manager.present({ sessionId: 's1', tabId: current!.activeTabId!,
      visible: true, bounds: { x: 0, y: 0, width: 500, height: 400 } })
    wc.debugger.sendCommand.mockImplementation(async (command: string, params?: unknown): Promise<unknown> => {
      if (command === 'Page.getFrameTree') return { frameTree: { frame: { id: 'frame' } } }
      if (command === 'Page.createIsolatedWorld') return { executionContextId: 4 }
      if (command === 'Runtime.evaluate') {
        if ((params as { expression: string }).expression === 'globalThis.__dshGuestReadMutationRevision()') {
          return { result: { value: 0 } }
        }
        return { result: { value: { text: '', entries: [], fileEntries: [], title: '', href: 'about:blank', domRevision: 0 } } }
      }
      if (command === 'Page.captureScreenshot') return { data: png(3000, 2000, 2 * 1024 * 1024).toString('base64') }
      return {}
    })
    electron.createFromBuffer.mockImplementation((bytes: Buffer) => ({ isEmpty: () => false,
      getSize: () => ({ width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }),
      resize: vi.fn((target: { width: number; height: number }) => ({
        toPNG: () => png(target.width, target.height, 2 * 1024 * 1024),
        getSize: () => target,
      })) }))
    await expect(manager.execute('s1', { kind: 'snapshot' })).rejects.toThrow('browser screenshot processing failed')
    expect(updates.at(-1)).toMatchObject({ observation: null, hasFrame: false })
    await expect(manager.execute('s1', { kind: 'click', ref: 'old', revision: 1 }))
      .rejects.toMatchObject({ code: 'BROWSER_STALE_REF' })
    await manager.dispose()
  })

  it('高细节高分屏截图经共享缩图策略反复适配并发布有效 PNG', async () => {
    const manager = createBrowserGuestManager(fixture())
    const state = await manager.control('s1', { kind: 'ensure-tab' })
    manager.present({ sessionId: 's1', tabId: state!.activeTabId!, visible: true,
      bounds: { x: 0, y: 0, width: 500, height: 400 } })
    const wc = electron.views[0]!.webContents
    const original = wc.debugger.sendCommand.getMockImplementation()!
    wc.debugger.sendCommand.mockImplementation((command: string, params?: unknown) => {
      if (command === 'Page.captureScreenshot') {
        return Promise.resolve({ data: png(3000, 2000, 2 * 1024 * 1024).toString('base64') })
      }
      return original(command, params)
    })
    const capture = await manager.execute('s1', { kind: 'snapshot' })
    expect(electron.createFromBuffer).toHaveBeenCalled()
    expect(capture.png?.byteLength).toBeLessThanOrEqual(2 * 1024 * 1024)
    expect(capture.png?.byteLength).toBeGreaterThan(33)
    expect(Buffer.from(capture.png!).subarray(0, 8)).toEqual(png().subarray(0, 8))
    await manager.dispose()
  })

  it('截图期间旁支 DOM 更新不使同一文档观测无限失败', async () => {
    const updates: unknown[] = []
    const manager = createBrowserGuestManager(fixture(), { onState: (_id, value) => updates.push(value) })
    const state = await manager.control('s1', { kind: 'ensure-tab' })
    manager.present({ sessionId: 's1', tabId: state!.activeTabId!, visible: true,
      bounds: { x: 0, y: 0, width: 500, height: 400 } })
    const wc = electron.views[0]!.webContents
    const original = wc.debugger.sendCommand.getMockImplementation()!
    wc.debugger.sendCommand.mockImplementation((command: string, params?: unknown) => {
      if (command === 'Page.captureScreenshot') wc.mutate()
      return original(command, params)
    })
    const capture = await manager.execute('s1', { kind: 'snapshot' })
    expect(capture.observation.viewport).toEqual({ width: 500, height: 400 })
    expect(capture.png).toBeInstanceOf(Uint8Array)
    const current = updates.at(-1) as NonNullable<Awaited<ReturnType<typeof manager.control>>>
    const target = { browserGeneration: current.browserGeneration, stateRevision: current.stateRevision,
      tabId: capture.observation.tabId, generation: capture.observation.generation,
      revision: capture.observation.revision, viewport: capture.observation.viewport }
    await expect(manager.control('s1', { kind: 'click', target, x: 10, y: 10 }))
      .rejects.toMatchObject({ code: 'BROWSER_STALE_REF' })
    expect(wc.sendInputEvent).not.toHaveBeenCalled()
    expect(wc.debugger.sendCommand.mock.calls.some(([method]) => method === 'Input.dispatchMouseEvent')).toBe(false)
    await manager.dispose()
  })

  it('拒绝非法 PNG 与超像素截图，不让不可信数据进入原生解码器', async () => {
    const updates: unknown[] = []
    const manager = createBrowserGuestManager(fixture(), { onState: (_id, state) => updates.push(state) })
    const state = await manager.control('s1', { kind: 'ensure-tab' })
    manager.present({ sessionId: 's1', tabId: state!.activeTabId!, visible: true,
      bounds: { x: 0, y: 0, width: 500, height: 400 } })
    const wc = electron.views[0]!.webContents
    const original = wc.debugger.sendCommand.getMockImplementation()!
    for (const data of ['not-base64!', Buffer.alloc(40).toString('base64'), png(10_000, 10_000).toString('base64')]) {
      wc.debugger.sendCommand.mockImplementation((command: string, params?: unknown) => command === 'Page.captureScreenshot'
        ? Promise.resolve({ data }) : original(command, params))
      electron.createFromBuffer.mockClear()
      await expect(manager.execute('s1', { kind: 'snapshot' })).rejects.toMatchObject({ code: 'BROWSER_FAILED' })
      expect(electron.createFromBuffer).not.toHaveBeenCalled()
      expect(updates.at(-1)).toMatchObject({ observation: null, hasFrame: false })
    }
    await manager.dispose()
  })

  it('缩图期间页面导航不发布迟到的截图', async () => {
    const updates: unknown[] = []
    const manager = createBrowserGuestManager(fixture(), { onState: (_id, state) => updates.push(state) })
    const state = await manager.control('s1', { kind: 'ensure-tab' })
    manager.present({ sessionId: 's1', tabId: state!.activeTabId!, visible: true,
      bounds: { x: 0, y: 0, width: 500, height: 400 } })
    const wc = electron.views[0]!.webContents
    const original = wc.debugger.sendCommand.getMockImplementation()!
    wc.debugger.sendCommand.mockImplementation((command: string, params?: unknown) => command === 'Page.captureScreenshot'
      ? Promise.resolve({ data: png(3000, 2000, 2 * 1024 * 1024).toString('base64') })
      : original(command, params))
    electron.createFromBuffer.mockImplementation((bytes: Buffer) => ({ isEmpty: () => false,
      getSize: () => ({ width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }),
      resize: vi.fn((target: { width: number; height: number }) => {
        wc.events.get('did-start-navigation')?.({ isMainFrame: true } as never)
        return { toPNG: () => png(target.width, target.height), getSize: () => target }
      }),
    }))
    await expect(manager.execute('s1', { kind: 'snapshot' })).rejects.toMatchObject({ code: 'BROWSER_STALE_REF' })
    expect(updates.at(-1)).toMatchObject({ observation: null, hasFrame: false })
    await manager.dispose()
  })

  it('未呈现的后台会话仍可读取页面、点击引用并取得显式截图，另一会话不受影响', async () => {
    const window = fixture()
    const manager = createBrowserGuestManager(window)
    await manager.lease('worker-a')
    await manager.lease('worker-b')
    const first = await manager.execute('worker-a', { kind: 'navigate', url: 'https://example.com/a' }, { kind: 'none' })
    const other = await manager.execute('worker-b', { kind: 'navigate', url: 'https://example.com/b' }, { kind: 'none' })
    const snapshot = await manager.execute('worker-a', { kind: 'snapshot' })
    expect(snapshot.observation.url).toBe('https://example.com/a')
    expect(snapshot.observation.snapshot).toContain('Hello')
    const clicked = await manager.execute('worker-a', { kind: 'click', ref: 'e1', revision: snapshot.observation.revision })
    expect(clicked.observation.cursor).toMatchObject({ kind: 'click', x: 10, y: 10 })
    const screenshot = await manager.execute('worker-a', { kind: 'screenshot' })
    expect(Buffer.from(screenshot.png!)).toEqual(png())
    expect((await manager.execute('worker-b', { kind: 'snapshot' })).observation.url).toBe(other.observation.url)
    expect(electron.views[0]!.webContents.debugger.sendCommand.mock.calls.some(([method]) =>
      method === 'Page.captureScreenshot')).toBe(true)
    expect(window.contentView.children).toHaveLength(0)
    expect(electron.views[0]!.setBounds).toHaveBeenLastCalledWith({ x: 0, y: 0, width: 1280, height: 720 })
    expect(electron.views[0]!.webContents.close).not.toHaveBeenCalled()
    expect(first.png).toBeNull()
    await manager.release('worker-a')
    await manager.release('worker-b')
    await manager.dispose()
  })

  it('从未呈现的租约页面导航与快照仅发布 DOM，显式截图可在后台取得画面', async () => {
    const window = fixture()
    const updates: unknown[] = []
    const manager = createBrowserGuestManager(window, { onState: (_id, state, capture) => updates.push({ state, capture }) })
    await manager.lease('s1')
    const first = await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/' }, { kind: 'none' })
    const wc = electron.views[0]!.webContents
    expect(first.observation.snapshot).toContain('Hello')
    expect(first.png).toBeNull()
    expect(updates.at(-1)).toMatchObject({ state: { hasFrame: false, observation: first.observation }, capture: undefined })
    expect(wc.debugger.sendCommand.mock.calls.some(([command]) => command === 'Page.captureScreenshot')).toBe(false)
    const target = await manager.prepare('s1')
    const second = await manager.execute('s1', { kind: 'snapshot' }, target)
    expect(second.observation.tabId).toBe(first.observation.tabId)
    expect(second.observation.revision).toBeGreaterThan(first.observation.revision)
    expect(second.png).toBeNull()
    const hiddenCapture = await manager.execute('s1', { kind: 'screenshot' })
    expect(Buffer.from(hiddenCapture.png!)).toEqual(png())
    expect(window.contentView.children).toHaveLength(0)
    manager.present({ sessionId: 's1', tabId: first.observation.tabId, visible: true,
      bounds: { x: 0, y: 0, width: 500, height: 400 } })
    expect(window.contentView.children).toHaveLength(2)
    await manager.release('s1')
    expect(window.contentView.children).toHaveLength(1)
    await manager.lease('s1')
    expect(window.contentView.children).toHaveLength(2)
    const captured = await manager.execute('s1', { kind: 'snapshot' })
    expect(captured.observation.tabId).toBe(first.observation.tabId)
    expect(Buffer.from(captured.png!)).toEqual(png())
    expect(wc.debugger.sendCommand.mock.calls.some(([command]) => command === 'Page.captureScreenshot')).toBe(true)
    await manager.release('s1')
    await manager.dispose()
  })

  it('已呈现页面 CDP 截图卡住时仅关闭该 Session，迟到截图不能发布', async () => {
    vi.useFakeTimers()
    try {
      const updates: Array<{ sessionId: string; state: unknown; capture: unknown }> = []
      const window = fixture()
      const manager = createBrowserGuestManager(window, { onState: (sessionId, state, capture) =>
        updates.push({ sessionId, state, capture }) })
      const first = await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/' })
      manager.present({ sessionId: 's1', tabId: first.observation.tabId, visible: true,
        bounds: { x: 0, y: 0, width: 500, height: 400 } })
      const independent = await manager.execute('s2', { kind: 'navigate', url: 'https://example.org/' })
      const wc = electron.views[0]!.webContents
      let complete!: (image: { data: string }) => void
      const original = wc.debugger.sendCommand.getMockImplementation()!
      wc.debugger.sendCommand.mockImplementation((command: string, params?: unknown) => command === 'Page.captureScreenshot'
        ? new Promise((resolve) => { complete = resolve }) : original(command, params))
      const pending = manager.execute('s1', { kind: 'snapshot' })
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(5_000)
      await expect(pending).rejects.toThrow('browser screenshot timed out; browser session closed')
      expect(wc.close).toHaveBeenCalledOnce()
      expect(await manager.prepare('s1')).toEqual({ kind: 'none' })
      const count = updates.length
      complete({ data: png().toString('base64') })
      await vi.advanceTimersByTimeAsync(0)
      expect(updates).toHaveLength(count)
      expect((await manager.execute('s2', { kind: 'snapshot' })).observation.tabId).toBe(independent.observation.tabId)
      await manager.dispose()
    } finally { vi.useRealTimers() }
  })

  it('主 frame 已提交但随后拒绝的模型导航不会发布页面', async () => {
    const manager = createBrowserGuestManager(fixture())
    await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/old' })
    const wc = electron.views[0]!.webContents
    wc.loadURL.mockImplementationOnce(async (url: string) => {
      wc.commit(url)
      wc.domReady()
      throw new Error('navigation rejected')
    })
    await expect(manager.execute('s1', { kind: 'navigate', url: 'https://example.com/next' }))
      .rejects.toThrow('navigation rejected')
    await manager.dispose()
  })

  it('DOM 已就绪但页面自行换址时不把旧提交作为模型导航结果', async () => {
    const manager = createBrowserGuestManager(fixture())
    await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/old' })
    const wc = electron.views[0]!.webContents
    wc.loadURL.mockImplementationOnce((url: string) => {
      wc.commit(url)
      wc.begin('https://other.example/changed')
      wc.domReady()
      return Promise.resolve()
    })
    await expect(manager.execute('s1', { kind: 'navigate', url: 'https://example.com/slow' }))
      .rejects.toMatchObject({ code: 'BROWSER_STALE_REF' })
    await manager.dispose()
  })

  it('模型导航在 DOM 就绪后观测，不等待缓慢子资源完成', async () => {
    vi.useFakeTimers()
    try {
      const manager = createBrowserGuestManager(fixture())
      await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/old' })
      const wc = electron.views[0]!.webContents
      wc.loadURL.mockImplementationOnce((url: string) => {
        wc.commit(url)
        wc.domReady()
        return new Promise<void>(() => {})
      })
      const pending = manager.execute('s1', { kind: 'navigate', url: 'https://example.com/slow' })
      await vi.advanceTimersByTimeAsync(0)
      const capture = await pending
      expect(capture.observation.url).toBe('https://example.com/slow')
      expect(wc.stop).not.toHaveBeenCalled()
      await manager.dispose()
    } finally { vi.useRealTimers() }
  })

  it('模型导航主 frame 已提交但资源加载卡住时停止加载并返回新页面观测', async () => {
    vi.useFakeTimers()
    try {
      const manager = createBrowserGuestManager(fixture())
      const first = await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/old' })
      const wc = electron.views[0]!.webContents
      let finish!: () => void
      wc.loadURL.mockImplementationOnce((url: string) => {
        wc.commit(url)
        return new Promise<void>((resolve) => { finish = resolve })
      })
      wc.stop.mockImplementationOnce(() => { wc.finish(); finish() })
      const pending = manager.execute('s1', { kind: 'navigate', url: 'https://example.com/slow' })
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(10_000)
      const capture = await pending
      expect(capture.observation.url).toBe('https://example.com/slow')
      expect(capture.observation.snapshot).toContain('Hello')
      expect(capture.observation.revision).toBeGreaterThan(first.observation.revision)
      expect(wc.stop).toHaveBeenCalledOnce()
      expect(wc.close).not.toHaveBeenCalled()
      await manager.dispose()
    } finally { vi.useRealTimers() }
  })

  it('主 frame 已提交后又换址时，超时停载不能返回后续页面', async () => {
    vi.useFakeTimers()
    try {
      const manager = createBrowserGuestManager(fixture())
      await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/old' })
      const wc = electron.views[0]!.webContents
      let finish!: () => void
      wc.loadURL.mockImplementationOnce((url: string) => {
        wc.commit(url)
        wc.begin('https://other.example/changed')
        return new Promise<void>((resolve) => { finish = resolve })
      })
      wc.stop.mockImplementationOnce(() => { wc.finish(); finish() })
      const pending = manager.execute('s1', { kind: 'navigate', url: 'https://example.com/slow' })
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(10_000)
      await expect(pending).rejects.toThrow('take a new snapshot')
      expect(wc.stop).toHaveBeenCalledOnce()
      expect(wc.close).not.toHaveBeenCalled()
      await manager.dispose()
    } finally { vi.useRealTimers() }
  })

  it('没有租约的呈现不会画出模型光标，直到模型真的动过指针', async () => {
    const window = fixture()
    const manager = createBrowserGuestManager(window)
    const navigated = await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/' })
    electron.BaseWindow.mockClear()
    // 设置页里的登录浏览器就是这样：没有租约，也没有模型指针。
    manager.present({ sessionId: 's1', tabId: navigated.observation.tabId, visible: true,
      bounds: { x: 0, y: 0, width: 500, height: 400 } })
    expect(electron.BaseWindow).not.toHaveBeenCalled()
    await manager.dispose()
  })

  it.each(['model', 'human'] as const)('%s 导航卡住但停止收敛后保留 guest，并撤销旧审批与画面', async (kind) => {
    vi.useFakeTimers()
    try {
      const manager = createBrowserGuestManager(fixture())
      const first = await manager.execute('s1', { kind: 'navigate', url: 'https://example.com/old' })
      const approved = await manager.prepare('s1')
      const wc = electron.views[0]!.webContents
      let finish!: () => void
      wc.loadURL.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve }))
      wc.isLoadingMainFrame.mockReturnValue(true)
      wc.stop.mockImplementationOnce(() => { wc.isLoadingMainFrame.mockReturnValue(false); finish() })
      if (kind === 'model') await manager.lease('s1')
      const pending = kind === 'model'
        ? manager.execute('s1', { kind: 'navigate', url: 'https://example.com/slow' }, approved)
        : manager.control('s1', { kind: 'navigate', url: 'https://example.com/slow' })
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(10_000)
      await expect(pending).rejects.toMatchObject({ code: 'BROWSER_FAILED' })
      await expect(pending).rejects.toThrow('take a new snapshot')
      expect(wc.stop).toHaveBeenCalledOnce()
      expect(wc.close).not.toHaveBeenCalled()
      await expect(manager.execute('s1', { kind: 'snapshot' }, approved))
        .rejects.toMatchObject({ code: 'BROWSER_STALE_REF' })
      const after = await manager.execute('s1', { kind: 'snapshot' })
      expect(after.observation.tabId).toBe(first.observation.tabId)
      expect(after.observation.revision).toBeGreaterThan(first.observation.revision)
      if (kind === 'model') await manager.release('s1')
      await manager.dispose()
    } finally { vi.useRealTimers() }
  })

  it.each(['stop throws', 'load never settles', 'CDP stalls'] as const)('%s 时仅关闭超时 Session，迟到结果不能写回', async (failure) => {
    vi.useFakeTimers()
    try {
      const updates: Array<{ sessionId: string; state: unknown }> = []
      const manager = createBrowserGuestManager(fixture(), { onState: (sessionId, state) => updates.push({ sessionId, state }) })
      await manager.control('s1', { kind: 'ensure-tab' })
      const independent = await manager.execute('s2', { kind: 'navigate', url: 'https://example.org/' })
      const wc = electron.views[0]!.webContents
      let finish!: () => void
      wc.loadURL.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve }))
      wc.isLoadingMainFrame.mockReturnValue(true)
      if (failure === 'stop throws') wc.stop.mockImplementationOnce(() => { throw new Error('stop failed') })
      else if (failure === 'CDP stalls') {
        wc.stop.mockImplementationOnce(() => { wc.isLoadingMainFrame.mockReturnValue(false); finish() })
        wc.debugger.sendCommand.mockImplementationOnce(() => new Promise(() => {}))
      } else wc.stop.mockImplementationOnce(() => { wc.isLoadingMainFrame.mockReturnValue(false) })
      const pending = manager.execute('s1', { kind: 'navigate', url: 'https://example.com/slow' })
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(failure === 'stop throws' ? 10_000 : 13_000)
      await expect(pending).rejects.toMatchObject({ code: 'BROWSER_FAILED' })
      await expect(pending).rejects.toThrow('browser session closed')
      expect(wc.close).toHaveBeenCalledOnce()
      expect(await manager.prepare('s1')).toEqual({ kind: 'none' })
      finish()
      await vi.advanceTimersByTimeAsync(0)
      expect(updates.at(-1)).toMatchObject({ sessionId: 's1', state: null })
      const other = await manager.execute('s2', { kind: 'snapshot' })
      expect(other.observation.tabId).toBe(independent.observation.tabId)
      await manager.dispose()
    } finally { vi.useRealTimers() }
  })
})
