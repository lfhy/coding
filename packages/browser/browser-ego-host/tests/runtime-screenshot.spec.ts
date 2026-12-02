/**
 * 覆盖运行时的截图裁剪：Chromium 带 clip 的 Page.captureScreenshot 会临时调整原生视图尺寸，
 * 在有窗口的运行时里表现为页面整块闪一下。覆盖整个视口的 clip 与"整张 surface"等价，
 * 运行时把它换成不带 clip 的请求；元素截图、整页截图和读不到视口时仍按原参数下发。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Frame = {
  id?: number
  method?: string
  params?: Record<string, unknown>
  result?: Record<string, unknown>
  error?: { code: number; message: string }
  sessionId?: string
}

/** 只实现传输层用到的那部分 WebSocket：记录出站帧，并允许测试注入入站回包。 */
class FakeSocket {
  static OPEN = 1
  static instances: FakeSocket[] = []
  readyState = 0
  binaryType = 'blob'
  sent: Frame[] = []
  private readonly listeners = new Map<string, ((event: unknown) => void)[]>()

  constructor(readonly url: string) {
    FakeSocket.instances.push(this)
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const bucket = this.listeners.get(type) ?? []
    bucket.push(listener)
    this.listeners.set(type, bucket)
  }

  send(text: string): void {
    if (this.readyState !== FakeSocket.OPEN) throw new Error('socket is not open')
    this.sent.push(JSON.parse(text) as Frame)
  }

  close(): void { this.readyState = 3 }

  open(): void {
    this.readyState = FakeSocket.OPEN
    this.dispatch('open', {})
  }

  reply(frame: Frame): void {
    this.dispatch('message', { data: JSON.stringify(frame) })
  }

  private dispatch(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event)
  }
}

interface Transport {
  sendRaw(payload: string): void
  close(): void
}

let connectCdp: (url: string) => Promise<Transport>
let socket: FakeSocket

beforeEach(async () => {
  FakeSocket.instances = []
  vi.stubGlobal('WebSocket', FakeSocket)
  ;({ connectCdp } = await import('../runtime/ego-linux/src/transport.mjs'))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/** 连上假 socket 并返回传输对象。 */
async function connect(): Promise<Transport> {
  const pending = connectCdp('ws://127.0.0.1:1/token')
  socket = FakeSocket.instances.at(-1) as FakeSocket
  socket.open()
  return await pending
}

/** 等异步改写把帧送到 socket 上。 */
async function waitForFrame(predicate: (frame: Frame) => boolean): Promise<Frame> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const frame = socket.sent.find(predicate)
    if (frame) return frame
    await new Promise(resolve => setTimeout(resolve, 1))
  }
  throw new Error('timed out waiting for an outbound frame')
}

function requestId(frame: Frame): number {
  if (typeof frame.id !== 'number') throw new Error('outbound request is missing a numeric id')
  return frame.id
}

/** 让改写路径读到给定视口尺寸，返回 shim 发出的那一次 Runtime.evaluate。 */
async function answerViewport(width: number, height: number): Promise<Frame> {
  const probe = await waitForFrame(frame => frame.method === 'Runtime.evaluate')
  socket.reply({ id: requestId(probe), result: { result: { type: 'string', value: `[${width},${height}]` } } })
  return probe
}

/** 覆盖整个视口的截图参数，即 harness 里 page.screenshot 在未滚动、像素比 1 时的形态。 */
function viewportShot(clip: { x: number; y: number; width: number; height: number; scale: number }): string {
  return JSON.stringify({
    id: 7,
    sessionId: 'session-1',
    method: 'Page.captureScreenshot',
    params: { format: 'png', captureBeyondViewport: false, clip },
  })
}

describe('浏览器运行时的截图裁剪', () => {
  it('覆盖整个视口的 clip 换成整张 surface', async () => {
    const cdp = await connect()
    cdp.sendRaw(viewportShot({ x: 0, y: 0, width: 1440, height: 900, scale: 1 }))
    const probe = await answerViewport(1440, 900)

    const shot = await waitForFrame(frame => frame.method === 'Page.captureScreenshot')
    expect(probe.sessionId).toBe('session-1')
    expect(shot.params).toEqual({ format: 'png', captureBeyondViewport: false })
    expect(shot.id).toBe(7)
    expect(shot.sessionId).toBe('session-1')
  })

  it('裁到视口一部分的 clip 原样下发', async () => {
    const cdp = await connect()
    cdp.sendRaw(viewportShot({ x: 0, y: 0, width: 600, height: 400, scale: 1 }))
    await answerViewport(1440, 900)

    const shot = await waitForFrame(frame => frame.method === 'Page.captureScreenshot')
    expect(shot.params?.clip).toEqual({ x: 0, y: 0, width: 600, height: 400, scale: 1 })
  })

  it('元素截图不读视口，同步下发', async () => {
    const cdp = await connect()
    cdp.sendRaw(viewportShot({ x: 24, y: 32, width: 200, height: 120, scale: 1 }))

    const shot = socket.sent.find(frame => frame.method === 'Page.captureScreenshot')
    expect(shot?.params?.clip).toEqual({ x: 24, y: 32, width: 200, height: 120, scale: 1 })
    expect(socket.sent.some(frame => frame.method === 'Runtime.evaluate')).toBe(false)
  })

  it('整页截图保留原参数', async () => {
    const cdp = await connect()
    cdp.sendRaw(JSON.stringify({
      id: 8,
      sessionId: 'session-1',
      method: 'Page.captureScreenshot',
      params: {
        format: 'png',
        captureBeyondViewport: true,
        clip: { x: 0, y: 0, width: 1440, height: 3200, scale: 1 },
      },
    }))

    const shot = socket.sent.find(frame => frame.method === 'Page.captureScreenshot')
    expect(shot?.params?.captureBeyondViewport).toBe(true)
    expect(shot?.params?.clip).toEqual({ x: 0, y: 0, width: 1440, height: 3200, scale: 1 })
    expect(socket.sent.some(frame => frame.method === 'Runtime.evaluate')).toBe(false)
  })

  it('读不到视口时按原参数截图', async () => {
    const cdp = await connect()
    cdp.sendRaw(viewportShot({ x: 0, y: 0, width: 1440, height: 900, scale: 1 }))
    const probe = await waitForFrame(frame => frame.method === 'Runtime.evaluate')
    socket.reply({ id: requestId(probe), error: { code: -32000, message: 'no execution context' } })

    const shot = await waitForFrame(frame => frame.method === 'Page.captureScreenshot')
    expect(shot.params?.clip).toEqual({ x: 0, y: 0, width: 1440, height: 900, scale: 1 })
  })
})
