import { beforeEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcRenderer: { invoke: vi.fn(async () => 'result'), on: vi.fn(), removeListener: vi.fn() },
}))
vi.mock('electron', () => electron)

type Bridge = {
  remoteSSH: Record<string, (...args: unknown[]) => unknown>
  egoBrowser: Record<string, (...args: unknown[]) => unknown>
  overlay: Record<string, (...args: unknown[]) => unknown>
}

async function preload(): Promise<Bridge> {
  vi.resetModules()
  await import('../src/preload.ts')
  expect(electron.contextBridge.exposeInMainWorld).toHaveBeenCalledWith('codingDesktop', expect.any(Object))
  return electron.contextBridge.exposeInMainWorld.mock.lastCall?.[1] as Bridge
}

describe('Remote-SSH sandbox preload', () => {
  beforeEach(() => vi.clearAllMocks())

  it('仅向页面暴露不可变的 Remote-SSH 入口', async () => {
    const bridge = await preload()
    expect(Object.keys(bridge)).toEqual(['remoteSSH', 'egoBrowser', 'overlay'])
    expect(Object.keys(bridge.remoteSSH)).toEqual([
      'connect', 'cancelConnect', 'listDirectories', 'selectDirectory', 'close', 'rejectHostKey',
      'profiles', 'forgetProfile', 'reconnectWorkspace', 'subscribeProgress',
    ])
    expect(Object.isFrozen(bridge)).toBe(true)
    expect(Object.isFrozen(bridge.remoteSSH)).toBe(true)
    const input = { attemptId: 'attempt-1', mode: 'basic', auth: { secret: 'one-use' } }
    await bridge.remoteSSH.connect!(input)
    await bridge.remoteSSH.cancelConnect!('attempt-1')
    await bridge.remoteSSH.listDirectories!('connection-1', '/srv')
    await bridge.remoteSSH.selectDirectory!('connection-1', '/srv')
    await bridge.remoteSSH.close!('connection-1')
    await bridge.remoteSSH.rejectHostKey!('confirmation-1')
    expect(Object.isFrozen(bridge.egoBrowser)).toBe(true)
    await bridge.egoBrowser.present!({ targetId: 'tab-1', visible: true, bounds: { x: 0, y: 0, width: 100, height: 100 } })
    await bridge.overlay.show!({ id: 'menu', bounds: { x: 10, y: 20, width: 100, height: 80 },
      content: { html: '<div>menu</div>', css: '' } })
    await bridge.overlay.hide!('menu')
    expect(electron.ipcRenderer.invoke.mock.calls).toEqual([
      ['coding:remote-ssh', 'connect', input],
      ['coding:remote-ssh', 'cancelConnect', { attemptId: 'attempt-1' }],
      ['coding:remote-ssh', 'listDirectories', { connectionId: 'connection-1', path: '/srv' }],
      ['coding:remote-ssh', 'selectDirectory', { connectionId: 'connection-1', path: '/srv' }],
      ['coding:remote-ssh', 'close', { connectionId: 'connection-1' }],
      ['coding:remote-ssh', 'rejectHostKey', { confirmationId: 'confirmation-1' }],
      ['coding:ego-present', { targetId: 'tab-1', visible: true, bounds: { x: 0, y: 0, width: 100, height: 100 } }],
      ['coding:desktop-overlay', { action: 'show', request: { id: 'menu',
        bounds: { x: 10, y: 20, width: 100, height: 80 }, content: { html: '<div>menu</div>', css: '' } } }],
      ['coding:desktop-overlay', { action: 'hide', id: 'menu' }],
    ])
    expect(bridge.remoteSSH.invoke).toBeUndefined()
    expect(bridge.remoteSSH.ipcRenderer).toBeUndefined()
    expect((bridge as unknown as Record<string, unknown>).browser).toBeUndefined()
  })

  it('进度监听只订阅独立 channel，并可幂等撤销', async () => {
    const bridge = await preload()
    const listener = vi.fn()
    const dispose = bridge.remoteSSH.subscribeProgress!(listener) as () => void
    expect(electron.ipcRenderer.on).toHaveBeenCalledWith('coding:remote-ssh-progress', expect.any(Function))
    const forward = electron.ipcRenderer.on.mock.lastCall?.[1] as (_event: unknown, value: unknown) => void
    forward({ sender: 'private' }, { attemptId: 'attempt-1', phase: 'ready', message: '' })
    expect(listener).toHaveBeenCalledWith({ attemptId: 'attempt-1', phase: 'ready', message: '' })
    dispose()
    dispose()
    expect(electron.ipcRenderer.removeListener).toHaveBeenCalledOnce()
    expect(electron.ipcRenderer.removeListener).toHaveBeenCalledWith('coding:remote-ssh-progress', forward)
    expect(electron.ipcRenderer.invoke).not.toHaveBeenCalled()
  })
})
