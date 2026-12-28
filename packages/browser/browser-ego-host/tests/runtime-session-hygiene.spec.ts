/**
 * 覆盖运行时的会话卫生：harness 在 switchTab 后只丢引用、不 detach，
 * 长连接的桌面常驻进程会因此一直堆积死会话，直到端点拒绝新会话。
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

/** 只实现传输层用到的那部分 WebSocket：把出站帧记下来，并允许测试注入入站回包。 */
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

  /** 模拟连接建立。 */
  open(): void {
    this.readyState = FakeSocket.OPEN
    this.dispatch('open', {})
  }

  /** 模拟服务端回包。 */
  reply(frame: Frame): void {
    this.dispatch('message', { data: JSON.stringify(frame) })
  }

  private dispatch(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event)
  }
}

/** 传输层用到的那部分接口；运行时源码是 .mjs，没有类型可继承。 */
interface Transport {
  sendRaw(payload: string): void
  bind(runtime: {
    sendCDPMessage(payload: string): void
    onCDPMessage(text: string): void
    onSendCDPMessageError(message: string, code: string): void
  }): void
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

/** 建好连接并绑定 harness 回调，返回传输对象与收到的入站帧。 */
async function connect(): Promise<{ cdp: Transport; got: string[] }> {
  const pending = connectCdp('ws://127.0.0.1:1/token')
  socket = FakeSocket.instances.at(-1) as FakeSocket
  socket.open()
  const cdp = await pending
  const got: string[] = []
  cdp.bind({
    sendCDPMessage: (payload: string) => { cdp.sendRaw(payload) },
    onCDPMessage: (text: string) => { got.push(text) },
    onSendCDPMessageError: () => {},
  })
  return { cdp, got }
}

describe('运行时的会话卫生', () => {
  it('harness 换绑同一标签时释放被取代的会话', async () => {
    const { cdp, got } = await connect()
    cdp.sendRaw(JSON.stringify({ id: 1, method: 'Target.attachToTarget', params: { targetId: 'tab-1', flatten: true } }))
    socket.reply({ id: 1, result: { sessionId: 'old-session' } })
    cdp.sendRaw(JSON.stringify({ id: 2, method: 'Target.attachToTarget', params: { targetId: 'tab-1', flatten: true } }))
    socket.reply({ id: 2, result: { sessionId: 'new-session' } })

    const detach = socket.sent.find(frame => frame.method === 'Target.detachFromTarget')
    expect(detach?.params).toEqual({ sessionId: 'old-session' })
    // 释放用的是 shim 自己的 id 段，harness 只看到两条 attach 的回复。
    expect(detach?.id).toBeGreaterThanOrEqual(1_000_000)
    expect(got.map(text => (JSON.parse(text) as Frame).id)).toEqual([1, 2])
  })

  it('同页重新绑定后只清理旧会话，当前会话与目标销毁通知仍可让 harness 失效', async () => {
    const { cdp, got } = await connect()
    for (const id of [1, 2]) {
      cdp.sendRaw(JSON.stringify({ id, method: 'Target.attachToTarget', params: { targetId: 'page', flatten: true } }))
      socket.reply({ id, result: { sessionId: `session-${id}` } })
    }
    const detach = socket.sent.find(frame => frame.method === 'Target.detachFromTarget')
    if (detach?.id === undefined) throw new Error('旧页面连接尚未释放')
    socket.reply({ id: detach.id, result: {} })
    const notice = (sessionId: string, targetId: string) => ({
      method: 'Target.detachedFromTarget', params: { sessionId, targetId },
    })
    socket.reply(notice('session-1', 'page'))
    socket.reply(notice('other-session', 'elsewhere'))
    socket.reply(notice('session-2', 'page'))
    const destroyed = { method: 'Target.targetDestroyed', params: { targetId: 'page' } }
    socket.reply(destroyed)
    expect(got.slice(2).map(text => JSON.parse(text) as Frame)).toEqual([
      { method: 'Target.detachedFromTarget', params: { sessionId: 'session-1' } },
      notice('other-session', 'elsewhere'), notice('session-2', 'page'), destroyed,
    ])
    cdp.close()
  })

  it('不同标签的会话互不影响', async () => {
    const { cdp } = await connect()
    cdp.sendRaw(JSON.stringify({ id: 1, method: 'Target.attachToTarget', params: { targetId: 'tab-1', flatten: true } }))
    socket.reply({ id: 1, result: { sessionId: 'session-1' } })
    cdp.sendRaw(JSON.stringify({ id: 2, method: 'Target.attachToTarget', params: { targetId: 'tab-2', flatten: true } }))
    socket.reply({ id: 2, result: { sessionId: 'session-2' } })

    expect(socket.sent.some(frame => frame.method === 'Target.detachFromTarget')).toBe(false)
  })

  it('attach 失败时不记录会话，也不误释放上一个', async () => {
    const { cdp } = await connect()
    cdp.sendRaw(JSON.stringify({ id: 1, method: 'Target.attachToTarget', params: { targetId: 'tab-1', flatten: true } }))
    socket.reply({ id: 1, result: { sessionId: 'session-1' } })
    cdp.sendRaw(JSON.stringify({ id: 2, method: 'Target.attachToTarget', params: { targetId: 'tab-1', flatten: true } }))
    socket.reply({ id: 2, error: { code: -32000, message: 'no such target' } })

    expect(socket.sent.some(frame => frame.method === 'Target.detachFromTarget')).toBe(false)
  })
})
