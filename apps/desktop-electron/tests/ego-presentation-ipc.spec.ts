import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { installEgoPresentationIpc } from '../src/ego-presentation-ipc.ts'
import type { EgoPageHostHandle } from '../src/ego-page-host.ts'

const electron = vi.hoisted(() => ({ ipcMain: { handle: vi.fn(), removeHandler: vi.fn() } }))
vi.mock('electron', () => electron)
const origin = 'http://127.0.0.1:45671'
const input = { targetId: 'target-1', visible: true, bounds: { x: 40, y: 50, width: 500, height: 400 } }

function fixture() {
  const frame = { url: `${origin}/` }
  const contents = Object.assign(new EventEmitter(), {
    mainFrame: frame, isDestroyed: () => false, getZoomFactor: vi.fn(() => 1),
  })
  const window = Object.assign(new EventEmitter(), {
    webContents: contents, isDestroyed: () => false,
    getContentBounds: () => ({ x: 0, y: 0, width: 1000, height: 800 }),
  }) as unknown as BrowserWindow
  const present = vi.fn()
  const conceal = vi.fn()
  const raiseOverlay = vi.fn()
  const pages = { present, conceal } as unknown as EgoPageHostHandle
  const dispose = installEgoPresentationIpc({ window, origin, pages, raiseOverlay })
  const handler = (electron.ipcMain.handle.mock.lastCall?.[1]
    ?? (() => {})) as (event: IpcMainInvokeEvent, value: unknown) => void
  const event = { sender: contents, senderFrame: frame } as unknown as IpcMainInvokeEvent
  return { contents, window, frame, present, raiseOverlay, dispose, handler, event }
}

describe('桌面 Agent 页面呈现 IPC', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('按窗口缩放把 CSS 矩形换成原生坐标，左右和上下一律向内取整', () => {
    const { handler, event, contents, present, dispose } = fixture()
    contents.getZoomFactor.mockReturnValue(0.8)
    const scaled = { ...input, bounds: { x: 501, y: 51, width: 746, height: 822 } }
    handler(event, scaled)
    expect(present).toHaveBeenLastCalledWith({
      targetId: input.targetId, visible: true, bounds: { x: 401, y: 41, width: 596, height: 657 },
    })
    contents.getZoomFactor.mockReturnValue(1.25)
    handler(event, input)
    expect(present).toHaveBeenLastCalledWith({
      targetId: input.targetId, visible: true, bounds: { x: 50, y: 63, width: 625, height: 499 },
    })
    expect(() => { handler(event, scaled) }).toThrow('Invalid Agent browser presentation')
    expect(present).toHaveBeenCalledTimes(2)
    dispose()
  })

  it('预览裁剪和滚动偏移跟随窗口缩放，拒绝越界或不完整的显示矩形', () => {
    const { handler, event, contents, present, dispose } = fixture()
    contents.getZoomFactor.mockReturnValue(0.8)
    const crop = { x: 110, y: 50, width: 1280, height: 800 }
    handler(event, { ...input, crop, secondary: true })
    expect(present).toHaveBeenCalledExactlyOnceWith({
      targetId: input.targetId, visible: true, secondary: true,
      bounds: { x: 32, y: 40, width: 400, height: 320 },
      crop: { x: 88, y: 40, width: 1024, height: 640 },
    })
    for (const invalid of [null, [], {}, { ...crop, width: 3850 }, { ...crop, height: 2161 },
      { ...crop, x: -1 }, { ...crop, x: 781 }, { ...crop, y: 401 }, { ...crop, x: 2.5 },
      { ...crop, width: 80 }, { ...crop, width: Infinity }, { ...crop, top: 5 }]) {
      expect(() => { handler(event, { ...input, crop: invalid }) }).toThrow('Invalid Agent browser presentation')
    }
    expect(() => { handler(event, { ...input, visible: false, crop }) }).toThrow('Invalid Agent browser presentation')
    expect(present).toHaveBeenCalledOnce()
    dispose()
  })

  it('把校验过的矩形交给页面宿主，撤回时报告不可见', () => {
    const { handler, event, present, raiseOverlay, dispose } = fixture()
    handler(event, input)
    expect(present).toHaveBeenCalledExactlyOnceWith({ targetId: 'target-1', bounds: input.bounds, visible: true })
    expect(raiseOverlay).toHaveBeenCalledOnce()
    handler(event, { ...input, visible: false, bounds: { x: 0, y: 0, width: 0, height: 0 } })
    expect(present).toHaveBeenLastCalledWith({
      targetId: 'target-1', bounds: { x: 0, y: 0, width: 0, height: 0 }, visible: false,
    })
    dispose()
    expect(electron.ipcMain.removeHandler).toHaveBeenCalledWith('coding:ego-present')
  })

  it('后台标签的隐藏和旧标签迟到的撤回不影响当前页面', () => {
    const { handler, event, present, dispose } = fixture()
    const next = { ...input, targetId: 'target-2' }
    const hide = { visible: false, bounds: { x: 0, y: 0, width: 0, height: 0 } }
    handler(event, input)
    handler(event, { ...hide, targetId: next.targetId })
    expect(present).toHaveBeenCalledExactlyOnceWith(input)

    handler(event, next)
    handler(event, { ...hide, targetId: input.targetId })
    expect(present.mock.calls).toEqual([[input], [next]])
    handler(event, { ...hide, targetId: next.targetId })
    expect(present).toHaveBeenLastCalledWith({ ...hide, targetId: next.targetId })
    dispose()
  })

  it('换栏后的旧撤回无效，窗口重载同时撤回两个停靠位置', () => {
    const { handler, event, contents, present, dispose } = fixture()
    handler(event, input)
    handler(event, { ...input, secondary: true })
    handler(event, { ...input, visible: false })
    expect(present).toHaveBeenCalledTimes(2)
    handler(event, { ...input, targetId: 'target-2' })
    present.mockClear()
    contents.emit('did-start-navigation', {}, { isMainFrame: true, isSameDocument: false })
    expect(present).toHaveBeenCalledTimes(2)
    for (const targetId of ['target-1', 'target-2']) {
      expect(present).toHaveBeenCalledWith(expect.objectContaining({ targetId, visible: false }))
    }
    dispose()
  })

  it('拒绝越界、越权来源与畸形载荷，且不改动现有呈现', () => {
    const { handler, event, present, window, frame, dispose } = fixture()
    for (const candidate of [
      { ...input, targetId: '../other' },
      { ...input, extra: 1 },
      { ...input, secondary: 2 },
      { ...input, secondary: false },
      { ...input, visible: 'true' },
      { ...input, bounds: { ...input.bounds, x: -1 } },
      { ...input, bounds: { ...input.bounds, width: 961 } },
      { ...input, bounds: { ...input.bounds, height: 1.5 } },
      { ...input, bounds: { x: 0, y: 0, width: 0, height: 0 } },
    ]) expect(() => { handler(event, candidate) }).toThrow('Invalid Agent browser presentation')
    expect(present).not.toHaveBeenCalled()
    expect(() => { handler({ ...event, sender: {} } as IpcMainInvokeEvent, input) }).toThrow('unauthorized')
    expect(() => { handler({ ...event, senderFrame: {} } as IpcMainInvokeEvent, input) }).toThrow('unauthorized')
    frame.url = `${origin}.evil.test/`
    expect(() => { handler(event, input) }).toThrow('unauthorized')
    frame.url = `${origin}/`
    ;(window as unknown as { isDestroyed: () => boolean }).isDestroyed = () => true
    expect(() => { handler(event, input) }).toThrow('unauthorized')
    ;(window as unknown as { isDestroyed: () => boolean }).isDestroyed = () => false
    dispose()
  })

  it('换页撤下呈现，卸载后不再接受上报', () => {
    const { handler, event, present, contents, dispose } = fixture()
    handler(event, input)
    present.mockClear()
    contents.emit('did-start-navigation', {}, { isMainFrame: true, isSameDocument: false })
    expect(present).toHaveBeenCalledWith({
      targetId: 'target-1', bounds: { x: 0, y: 0, width: 0, height: 0 }, visible: false,
    })
    dispose()
    expect(() => { handler(event, input) }).toThrow('unauthorized')
    expect(() => { dispose() }).not.toThrow()
  })

  it('只允许回环 Host origin', () => {
    const window = { webContents: new EventEmitter(), isDestroyed: () => false } as unknown as BrowserWindow
    const pages = { present: vi.fn(), conceal: vi.fn() } as unknown as EgoPageHostHandle
    expect(() => installEgoPresentationIpc({ window, origin: 'https://127.0.0.1:45671', pages }))
      .toThrow('Invalid Agent browser presentation origin')
    expect(() => installEgoPresentationIpc({ window, origin: 'http://localhost:45671', pages }))
      .toThrow('Invalid Agent browser presentation origin')
  })
})
