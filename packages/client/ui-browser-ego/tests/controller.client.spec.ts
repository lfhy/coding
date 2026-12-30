import { describe, expect, it, vi } from 'vitest'
import { BrowserEgoController } from '../src/client/controller.ts'

const first = { targetId: 'first', title: 'First', url: 'https://example.com/', active: true,
  viewportW: 400, viewportH: 300, humanCheck: false }
const second = { ...first, targetId: 'second', title: 'Second', active: false }

class FakeStream extends EventTarget {
  closed = false
  constructor(readonly url: string) { super() }
  emit(name: string, payload: unknown): void {
    this.dispatchEvent(new MessageEvent(name, { data: JSON.stringify(payload) }))
  }
  close(): void { this.closed = true }
}

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>

function overview(url: string): Response | null {
  if (url.startsWith('/api/ego/status')) {
    return Response.json({ ok: true, running: true, browserConnected: true, spaces: 2 })
  }
  if (url.startsWith('/api/ego/history')) return Response.json({ ok: true, actions: [] })
  return null
}

function fixture(fetcher: Fetcher = vi.fn(async (url: string) => overview(url)
  ?? Response.json({ ok: true, spaces: [first, second] }))) {
  const streams: FakeStream[] = []
  const activities: FakeStream[] = []
  const controller = new BrowserEgoController('session-one', fetcher,
    (url) => { const stream = new FakeStream(url); streams.push(stream); return stream as unknown as EventSource },
    (url) => { const stream = new FakeStream(url); activities.push(stream); return stream as unknown as EventSource })
  return { controller, fetcher, streams, activities }
}

describe('会话画面与人工输入', () => {
  it('空面板选预设只创建一次，目录确认后只调整新页面', async () => {
    let created = false
    const post: string[] = []
    const { controller } = fixture(async (url, init) => {
      if (init?.method === 'POST') post.push(url)
      if (url === '/api/ego/pages') {
        created = true
        return Response.json({ ok: true, targetId: 'first' })
      }
      if (url === '/api/ego/viewport') {
        if (typeof init?.body !== 'string') throw new Error('尺寸请求缺少 JSON 正文')
        expect(JSON.parse(init.body)).toMatchObject({ targetId: 'first', width: 390, height: 844 })
        return Response.json({ ok: true, viewport: { width: 390, height: 844, devicePixelRatio: 1 } })
      }
      return overview(url) ?? Response.json({ ok: true, spaces: created ? [first] : [] })
    })
    controller.show(true)
    await vi.waitFor(() => { expect(controller.view.getSnapshot().phase).toBe('ready') })
    expect(post).toEqual([])
    expect(await controller.previewViewport(null, 20, 844)).toBeNull()
    const opening = controller.previewViewport(null, 390, 844)
    expect(await controller.previewViewport(null, 390, 844)).toBeNull()
    expect(await opening).toEqual({ width: 390, height: 844, devicePixelRatio: 1 })
    expect(post).toEqual(['/api/ego/pages', '/api/ego/viewport'])
    expect(controller.view.getSnapshot().pending).toBe(false)
    controller.dispose()
  })

  it('创建预览期间切走，迟到的页面不能调整其它标签', async () => {
    const pending = Promise.withResolvers<Response>()
    const fetcher = vi.fn(async (url: string) => url === '/api/ego/pages'
      ? pending.promise : overview(url) ?? Response.json({ ok: true, spaces: [] }))
    const { controller } = fixture(fetcher)
    controller.show(true)
    await vi.waitFor(() => { expect(controller.view.getSnapshot().phase).toBe('ready') })
    const opening = controller.previewViewport(null, 390, 844)
    controller.show(false)
    pending.resolve(Response.json({ ok: true, targetId: 'first' }))
    expect(await opening).toBeNull()
    expect(fetcher.mock.calls.some(([url]) => url === '/api/ego/viewport')).toBe(false)
    controller.dispose()
  })

  it('只在可见期间连接同一会话的目录和 SSE，隐藏后丢弃旧事件', async () => {
    const { controller, fetcher, streams } = fixture(vi.fn(async (url: string) => url.startsWith('/api/ego/frame?')
      ? new Response(null, { status: 404 }) : Response.json({ ok: true, spaces: [first, second] })))
    controller.show(true)
    await vi.waitFor(() => { expect(controller.view.getSnapshot().phase).toBe('ready') })
    expect(fetcher).toHaveBeenCalledWith('/api/ego/spaces?sessionId=session-one', expect.any(Object))
    expect(streams[0]?.url).toBe('/api/ego/stream?sessionId=session-one')
    streams[0]?.emit('frame', { targetId: 'other', data: 'YWJj', vw: 400, vh: 300, ts: 1 })
    expect(controller.view.getSnapshot().frame).toBeNull()
    streams[0]?.emit('frame', { targetId: 'first', data: 'YWJj', vw: 400, vh: 300, ts: 1 })
    expect(controller.view.getSnapshot().frame?.targetId).toBe('first')
    streams[0]?.emit('frame', { targetId: 'first', data: 'YWJj', vw: 400, vh: 300, ts: 0 })
    expect(controller.view.getSnapshot().frame?.ts).toBe(1)
    streams[0]?.emit('spaces', [first, { ...second, active: true }])
    // 活动页变化不抢走用户正在查看的旧页；仍可从服务端请求该页最新画面。
    expect(controller.view.getSnapshot().selectedId).toBe('first')
    expect(controller.view.getSnapshot().frame?.targetId).toBe('first')
    controller.show(false)
    expect(streams[0]?.closed).toBe(true)
    streams[0]?.emit('spaces', [first])
    expect(controller.view.getSnapshot().pages).toEqual([])
    controller.show(true)
    await vi.waitFor(() => { expect(controller.view.getSnapshot().phase).toBe('ready') })
    expect(streams[1]?.url).toBe('/api/ego/stream?sessionId=session-one')
    controller.show(false)
  })

  it('只读取当前会话画面上的网页悬停，隐藏后忽略晚到响应', async () => {
    let resolveHover: ((response: Response) => void) | undefined
    const fetcher = vi.fn(async (url: string) => {
      if (url === '/api/ego/hover') return await new Promise<Response>((resolve) => { resolveHover = resolve })
      if (url.startsWith('/api/ego/frame?')) return new Response(null, { status: 404 })
      return overview(url) ?? Response.json({ ok: true, spaces: [first, second] })
    })
    const { controller, streams } = fixture(fetcher)
    controller.show(true, 'first')
    await vi.waitFor(() => { expect(controller.view.getSnapshot().phase).toBe('ready') })
    streams[0]?.emit('frame', { targetId: 'first', data: 'YWJj', vw: 400, vh: 300, ts: 1 })
    expect(await controller.hover('second', 5, 10)).toBeNull()
    const reading = controller.hover('first', 5, 10)
    await vi.waitFor(() => { expect(resolveHover).toBeDefined() })
    expect(fetcher).toHaveBeenCalledWith('/api/ego/hover', expect.objectContaining({
      body: JSON.stringify({ sessionId: 'session-one', targetId: 'first', x: 5, y: 10 }),
    }))
    controller.show(false, 'first')
    resolveHover?.(Response.json({ ok: true, targetId: 'first', cursor: 'pointer', title: 'Link', href: 'https://example.com/' }))
    expect(await reading).toBeNull()
  })

  it('并排显示的页面复用长连接，各自选页、过滤帧和独立释放', async () => {
    const { controller, streams, activities } = fixture(async url => url.startsWith('/api/ego/frame?')
      ? new Response(null, { status: 404 }) : overview(url) ?? Response.json({ ok: true, spaces: [first, second] }))
    const peer = controller.fork()
    controller.show(true, 'first')
    peer.show(true, 'second')
    await vi.waitFor(() => { expect(peer.view.getSnapshot().selectedId).toBe('second') })
    expect(streams).toHaveLength(1)
    expect(activities).toHaveLength(1)
    streams[0]?.emit('frame', { targetId: 'first', data: 'YWJj', vw: 400, vh: 300, ts: 1 })
    streams[0]?.emit('frame', { targetId: 'second', data: 'YWJj', vw: 400, vh: 300, ts: 1 })
    expect(controller.view.getSnapshot().frame?.targetId).toBe('first')
    expect(peer.view.getSnapshot().frame?.targetId).toBe('second')
    controller.show(false, 'first')
    expect(streams[0]?.closed).toBe(false)
    expect(activities[0]?.closed).toBe(false)
    streams[0]?.emit('spaces', [{ ...second, title: '已更新' }])
    expect(controller.view.getSnapshot().pages).toEqual([])
    expect(peer.view.getSnapshot().pages[0]?.title).toBe('已更新')
    peer.dispose(true)
    expect(streams[0]?.closed).toBe(true)
    expect(activities[0]?.closed).toBe(true)
    controller.dispose()
  })

  it('多个视图共用会话流，切换页面丢弃旧帧，最后一个视图隐藏才断开', async () => {
    const { controller, streams, activities } = fixture(vi.fn(async (url: string) =>
      url.startsWith('/api/ego/frame?') ? new Response(null, { status: 404 })
        : overview(url) ?? Response.json({ ok: true, spaces: [first, second] })))
    controller.show(true, 'first')
    await vi.waitFor(() => { expect(controller.view.getSnapshot().selectedId).toBe('first') })
    expect(streams).toHaveLength(1)
    expect(activities).toHaveLength(1)
    streams[0]?.emit('frame', { targetId: 'first', data: 'YWJj', vw: 400, vh: 300, ts: 1 })
    expect(controller.view.getSnapshot().frame?.targetId).toBe('first')

    controller.show(true, 'second')
    expect(controller.view.getSnapshot().selectedId).toBe('second')
    expect(controller.view.getSnapshot().frame).toBeNull()
    streams[0]?.emit('frame', { targetId: 'first', data: 'YWJj', vw: 400, vh: 300, ts: 2 })
    expect(controller.view.getSnapshot().frame).toBeNull()
    streams[0]?.emit('frame', { targetId: 'second', data: 'YWJj', vw: 400, vh: 300, ts: 3 })
    expect(controller.view.getSnapshot().frame?.targetId).toBe('second')
    controller.show(false, 'second')
    expect(controller.view.getSnapshot().selectedId).toBe('first')
    expect(controller.view.getSnapshot().frame).toBeNull()
    expect(streams).toHaveLength(1)
    expect(activities).toHaveLength(1)
    expect(streams[0]?.closed).toBe(false)
    expect(activities[0]?.closed).toBe(false)
    controller.show(false, 'first')
    expect(streams[0]?.closed).toBe(true)
    expect(activities[0]?.closed).toBe(true)
    expect(controller.view.getSnapshot().pages).toEqual([])
    streams[0]?.emit('frame', { targetId: 'first', data: 'YWJj', vw: 400, vh: 300, ts: 4 })
    expect(controller.view.getSnapshot().frame).toBeNull()
  })

  it('保持更新 SSE 列表的权威性，并拒绝目标外、画面外或隐藏时人工输入', async () => {
    const { controller, fetcher, streams } = fixture(vi.fn(async (url: string, _init?: RequestInit) => {
      if (url === '/api/ego/input') return Response.json({ ok: true })
      if (url.startsWith('/api/ego/frame?')) return new Response(null, { status: 404 })
      return Response.json({ ok: true, spaces: [first, second] })
    }))
    controller.show(true)
    await vi.waitFor(() => { expect(controller.view.getSnapshot().phase).toBe('ready') })
    streams[0]?.emit('frame', { targetId: 'first', data: 'YWJj', vw: 400, vh: 300, ts: 1 })
    const click = { type: 'mousePressed', x: 12, y: 15, button: 'left', buttons: 1, clickCount: 1 } as const
    expect(await controller.send('other', click)).toBe(false)
    expect(await controller.send('first', { ...click, x: 400 })).toBe(false)
    expect(await controller.send('first', click)).toBe(true)
    expect(fetcher).toHaveBeenCalledWith('/api/ego/input', expect.objectContaining({
      body: JSON.stringify({ sessionId: 'session-one', targetId: 'first', ...click }),
    }))
    expect(await controller.send('first', { ...click, type: 'mouseReleased', buttons: 0 })).toBe(true)
    streams[0]?.emit('spaces', [second])
    expect(controller.view.getSnapshot().frame).toBeNull()
    expect(await controller.send('first', click)).toBe(false)
    controller.show(false)
    expect(await controller.send('first', click)).toBe(false)
  })

  it('把面板尺寸上报给 Host，同一页面同一尺寸只发一次且越界或隐藏时拒绝', async () => {
    const { controller, fetcher, streams } = fixture(vi.fn(async (url: string, _init?: RequestInit) => {
      if (url === '/api/ego/viewport') {
        const payload = JSON.parse(_init?.body as string) as { width: number; height: number }
        return Response.json({ ok: true, viewport: { width: payload.width, height: payload.height } })
      }
      if (url.startsWith('/api/ego/frame?')) return new Response(null, { status: 404 })
      return Response.json({ ok: true, spaces: [first, second] })
    }))
    expect(await controller.resize('first', 900, 640)).toBe(false)
    controller.show(true)
    await vi.waitFor(() => { expect(controller.view.getSnapshot().phase).toBe('ready') })
    streams[0]?.emit('frame', { targetId: 'first', data: 'YWJj', vw: 400, vh: 300, ts: 1 })
    expect(await controller.resize('other', 900, 640)).toBe(false)
    expect(await controller.resize('first', 100, 640)).toBe(false)
    expect(await controller.resize('first', 900, 640)).toBe(true)
    expect(fetcher).toHaveBeenCalledWith('/api/ego/viewport', expect.objectContaining({
      body: JSON.stringify({ sessionId: 'session-one', targetId: 'first', width: 900, height: 640, pixelRatio: 1 }),
    }))
    const calls = (fetcher as unknown as { mock: { calls: unknown[][] } }).mock.calls.filter(call => call[0] === '/api/ego/viewport')
    expect(calls).toHaveLength(1)
    expect(await controller.resize('first', 900, 640)).toBe(true)
    expect((fetcher as unknown as { mock: { calls: unknown[][] } }).mock.calls.filter(call => call[0] === '/api/ego/viewport')).toHaveLength(1)
    streams[0]?.emit('spaces', [{ ...first, url: 'https://new.example.test/', viewportW: 900, viewportH: 640 }, second])
    expect(await controller.resize('first', 900, 640)).toBe(true)
    expect((fetcher as unknown as { mock: { calls: unknown[][] } }).mock.calls.filter(call => call[0] === '/api/ego/viewport')).toHaveLength(2)
    streams[0]?.emit('spaces', [{ ...first, url: 'https://new.example.test/', viewportW: 400, viewportH: 300 }, second])
    expect(await controller.resize('first', 900, 640)).toBe(true)
    expect((fetcher as unknown as { mock: { calls: unknown[][] } }).mock.calls.filter(call => call[0] === '/api/ego/viewport')).toHaveLength(3)
    expect(await controller.resize('first', 1000, 700)).toBe(true)
    controller.show(false)
    expect(await controller.resize('first', 1100, 700)).toBe(false)
  })

  it('Host 回应的实际视口不匹配时允许同一尺寸再次同步', async () => {
    let accepted = false
    const fetcher = vi.fn(async (url: string) => url === '/api/ego/viewport'
      ? Response.json({ ok: true, viewport: { width: accepted ? 380 : 500, height: 700 } })
      : url.startsWith('/api/ego/frame?') ? new Response(null, { status: 404 })
        : overview(url) ?? Response.json({ ok: true, spaces: [first] }))
    const { controller } = fixture(fetcher)
    controller.show(true)
    await vi.waitFor(() => { expect(controller.view.getSnapshot().phase).toBe('ready') })
    expect(await controller.resize('first', 380, 700)).toBe(false)
    accepted = true
    expect(await controller.resize('first', 380, 700)).toBe(true)
    expect(fetcher.mock.calls.filter(([path]) => path === '/api/ego/viewport')).toHaveLength(2)
    controller.show(false)
  })

  it('按显示器像素比上报采集比例，越界或读不到时退回 1', async () => {
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/ego/viewport') {
        const payload = JSON.parse(init?.body as string) as { width: number; height: number }
        return Response.json({ ok: true, viewport: { width: payload.width, height: payload.height } })
      }
      if (url.startsWith('/api/ego/frame?')) return new Response(null, { status: 404 })
      return Response.json({ ok: true, spaces: [first] })
    })
    const { controller } = fixture(fetcher)
    controller.show(true)
    await vi.waitFor(() => { expect(controller.view.getSnapshot().phase).toBe('ready') })
    const ratios: Array<[unknown, number]> = [[undefined, 1], [Number.NaN, 1], [0.5, 1], [4, 3], [1.5, 1.5], [2, 2]]
    let width = 900
    for (const [stub, expected] of ratios) {
      vi.stubGlobal('devicePixelRatio', stub)
      expect(await controller.resize('first', width++, 640)).toBe(true)
      const body = JSON.parse(fetcher.mock.calls.at(-1)?.[1]?.body as string) as { pixelRatio: number }
      expect(body.pixelRatio).toBe(expected)
    }
    vi.unstubAllGlobals()
    controller.show(false)
  })

  it('手动预览使用目标页尺寸，复位后恢复面板原尺寸并清理状态', async () => {
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/ego/viewport') {
        const payload = JSON.parse(init?.body as string) as { width: number; height: number; mobile?: boolean; reset?: boolean }
        return Response.json({ ok: true, viewport: { width: payload.width, height: payload.height, devicePixelRatio: 1 } })
      }
      if (url.startsWith('/api/ego/frame?')) return new Response(null, { status: 404 })
      return overview(url) ?? Response.json({ ok: true, spaces: [first] })
    })
    const { controller } = fixture(fetcher)
    controller.show(true)
    await vi.waitFor(() => { expect(controller.view.getSnapshot().phase).toBe('ready') })
    expect(controller.previewing('first')).toBe(false)
    expect(await controller.previewViewport('other', 390, 844)).toBeNull()
    expect(await controller.previewViewport('first', 100, 844)).toBeNull()
    expect(await controller.previewViewport('first', 390, 844)).toEqual({ width: 390, height: 844, devicePixelRatio: 1 })
    expect(controller.previewing('first')).toBe(true)
    expect(fetcher).toHaveBeenCalledWith('/api/ego/viewport', expect.objectContaining({
      body: JSON.stringify({ sessionId: 'session-one', targetId: 'first', width: 390, height: 844, mobile: false }),
    }))
    expect(await controller.resetViewport('first')).toBe(true)
    expect(controller.previewing('first')).toBe(false)
    const reset = fetcher.mock.calls.filter(([path, init]) => path === '/api/ego/viewport'
      && (JSON.parse(init?.body as string) as { reset?: boolean }).reset === true)
    expect(reset).toHaveLength(1)
    expect(JSON.parse(reset[0]?.[1]?.body as string)).toMatchObject({ width: 400, height: 300, reset: true })
    await controller.previewViewport('first', 390, 844)
    controller.show(true, 'second')
    expect(controller.previewing('first')).toBe(true)
    expect(controller.previewing('second')).toBe(false)
    controller.dispose()
    expect(controller.previewing('first')).toBe(false)
    controller.show(false)
  })

  it('目录先报出预览宽度时，后续自动尺寸调整不会覆盖仍在途的手动预览', async () => {
    const preview = Promise.withResolvers<Response>()
    const requests: { width: number; height: number; reset?: true }[] = []
    const { controller, streams } = fixture(async (url, init) => {
      if (url === '/api/ego/viewport') {
        const size = JSON.parse(init?.body as string) as { width: number; height: number; reset?: true; mobile?: boolean }
        requests.push(size)
        if (size.mobile !== undefined) return preview.promise
        return Response.json({ ok: true, viewport: { width: size.width, height: size.height, devicePixelRatio: 1 } })
      }
      return overview(url) ?? Response.json({ ok: true, spaces: [first] })
    })
    controller.show(true)
    await vi.waitFor(() => { expect(controller.view.getSnapshot().phase).toBe('ready') })
    const manual = controller.previewViewport('first', 390, 844)
    streams[0]?.emit('spaces', [{ ...first, viewportW: 390, viewportH: 844 }])
    const automatic = controller.resize('first', 575, 340)
    expect(requests).toHaveLength(1)
    preview.resolve(Response.json({ ok: true, viewport: { width: 390, height: 844, devicePixelRatio: 1 } }))
    await manual
    await automatic
    expect(requests).toHaveLength(1)
    expect(await controller.resetViewport('first')).toBe(true)
    expect(requests.at(-1)).toMatchObject({ width: 575, height: 340, reset: true })
    controller.dispose()
  })

  it('预览时拖动底栏只更新待恢复区域，复位请求携带最新尺寸', async () => {
    const requests: unknown[] = []
    const { controller } = fixture(async (url, init) => {
      if (url === '/api/ego/viewport') {
        const payload = JSON.parse(init?.body as string) as { width: number; height: number }
        requests.push(payload)
        return Response.json({ ok: true, viewport: { width: payload.width, height: payload.height, devicePixelRatio: 1 } })
      }
      if (url.startsWith('/api/ego/frame?')) return new Response(null, { status: 404 })
      return overview(url) ?? Response.json({ ok: true, spaces: [first] })
    })
    controller.show(true)
    await vi.waitFor(() => { expect(controller.view.getSnapshot().phase).toBe('ready') })
    await controller.resize('first', 600, 740)
    await controller.previewViewport('first', 200, 900)
    await controller.resize('first', 480, 330)
    expect(requests).toHaveLength(2)
    expect(controller.previewSize('first')).toMatchObject({ width: 200, height: 900 })
    expect(await controller.resetViewport('first')).toBe(true)
    expect(requests.at(-1)).toMatchObject({ width: 480, height: 330, reset: true })
    controller.dispose()
  })

  it('预览尺寸已经生效时，后续目录刷新失败不把操作判成失败', async () => {
    let refreshDown = false
    const fetcher = vi.fn((url: string, init?: RequestInit) => {
      if (url === '/api/ego/viewport') {
        const payload = JSON.parse(init?.body as string) as { width: number; height: number }
        return Promise.resolve(Response.json({ ok: true,
          viewport: { width: payload.width, height: payload.height, devicePixelRatio: 1 } }))
      }
      if (refreshDown) throw new Error('refresh transport down')
      if (url.startsWith('/api/ego/frame?')) return Promise.resolve(new Response(null, { status: 404 }))
      return Promise.resolve(overview(url) ?? Response.json({ ok: true, spaces: [first] }))
    })
    const { controller } = fixture(fetcher)
    controller.show(true)
    await vi.waitFor(() => { expect(controller.view.getSnapshot().phase).toBe('ready') })
    refreshDown = true
    expect(await controller.previewViewport('first', 390, 844))
      .toEqual({ width: 390, height: 844, devicePixelRatio: 1 })
    expect(controller.previewing('first')).toBe(true)
    controller.show(false)
  })

  it('连续输入保持画面可聚焦，按顺序投递点击和文字', async () => {
    const pending: Array<() => void> = []
    const sent: string[] = []
    const fetcher = vi.fn((url: string, init?: RequestInit) => {
      if (url === '/api/ego/input') {
        const payload = JSON.parse(init?.body as string) as { type: string; text?: string }
        sent.push(payload.text ?? payload.type)
        return new Promise<Response>((resolve) => { pending.push(() => { resolve(Response.json({ ok: true })) }) })
      }
      return Promise.resolve(url.startsWith('/api/ego/frame?')
        ? new Response(null, { status: 404 }) : overview(url) ?? Response.json({ ok: true, spaces: [first] }))
    })
    const { controller, streams } = fixture(fetcher)
    controller.show(true)
    await vi.waitFor(() => { expect(controller.view.getSnapshot().selectedId).toBe('first') })
    streams[0]?.emit('frame', { targetId: 'first', data: 'YWJj', vw: 400, vh: 300, ts: 1 })
    const down = controller.send('first', { type: 'mousePressed', x: 12, y: 15, button: 'left', buttons: 1, clickCount: 1 })
    const up = controller.send('first', { type: 'mouseReleased', x: 12, y: 15, button: 'left', buttons: 0, clickCount: 1 })
    const text = controller.send('first', { type: 'insertText', text: 'Hi' })
    expect(controller.view.getSnapshot().pending).toBe(false)
    await vi.waitFor(() => { expect(sent).toEqual(['mousePressed']) })
    pending.shift()?.()
    expect(await down).toBe(true)
    await vi.waitFor(() => { expect(sent).toEqual(['mousePressed', 'mouseReleased']) })
    pending.shift()?.()
    expect(await up).toBe(true)
    await vi.waitFor(() => { expect(sent).toEqual(['mousePressed', 'mouseReleased', 'Hi']) })
    pending.shift()?.()
    expect(await text).toBe(true)
    controller.show(false)
  })

  it('换页后取消未投递的旧页按键', async () => {
    let finish!: (value: Response) => void
    const fetcher = vi.fn((url: string) => url === '/api/ego/input'
      ? new Promise<Response>((resolve) => { finish = resolve })
      : Promise.resolve(url.startsWith('/api/ego/frame?')
        ? new Response(null, { status: 404 }) : overview(url) ?? Response.json({ ok: true, spaces: [first, second] })))
    const { controller, streams } = fixture(fetcher)
    controller.show(true, 'first')
    await vi.waitFor(() => { expect(controller.view.getSnapshot().selectedId).toBe('first') })
    streams[0]?.emit('frame', { targetId: 'first', data: 'YWJj', vw: 400, vh: 300, ts: 1 })
    const firstInput = controller.send('first', { type: 'insertText', text: 'first' })
    const oldInput = controller.send('first', { type: 'insertText', text: 'old' })
    await vi.waitFor(() => { expect(fetcher.mock.calls.filter(([path]) => path === '/api/ego/input')).toHaveLength(1) })
    controller.show(true, 'second')
    finish(Response.json({ ok: true }))
    expect(await firstInput).toBe(false)
    expect(await oldInput).toBe(false)
    expect(fetcher.mock.calls.filter(([path]) => path === '/api/ego/input')).toHaveLength(1)
    controller.show(false, 'second')
    controller.show(false, 'first')
  })

  it('只允许当前可见且有匹配画面的页面发送白名单按键与文字', async () => {
    const fetcher = vi.fn(async (url: string) => url === '/api/ego/input'
      ? Response.json({ ok: true }) : url.startsWith('/api/ego/frame?')
        ? new Response(null, { status: 404 })
        : overview(url) ?? Response.json({ ok: true, spaces: [first, second] }))
    const { controller, streams } = fixture(fetcher)
    controller.show(true, 'first')
    await vi.waitFor(() => { expect(controller.view.getSnapshot().selectedId).toBe('first') })
    const key = { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 } as const
    expect(await controller.send('first', key)).toBe(false)
    expect(fetcher.mock.calls.filter(([path]) => path === '/api/ego/input')).toHaveLength(0)
    streams[0]?.emit('frame', { targetId: 'first', data: 'YWJj', vw: 400, vh: 300, ts: 1 })
    for (const invalid of [
      { ...key, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
      { ...key, key: 'r', code: 'KeyR', windowsVirtualKeyCode: 82 },
      { ...key, code: 'NumpadEnter' },
      { ...key, windowsVirtualKeyCode: 256 },
    ]) expect(await controller.send('first', invalid)).toBe(false)
    expect(await controller.send('first', { type: 'insertText', text: '' })).toBe(false)
    expect(fetcher.mock.calls.filter(([path]) => path === '/api/ego/input')).toHaveLength(0)
    expect(await controller.send('first', key)).toBe(true)
    expect(await controller.send('first', { ...key, type: 'keyUp' })).toBe(true)
    expect(await controller.send('first', { type: 'insertText', text: '你好' })).toBe(true)
    expect(fetcher.mock.calls.filter(([path]) => path === '/api/ego/input')).toHaveLength(3)
    expect(fetcher).toHaveBeenCalledWith('/api/ego/input', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ sessionId: 'session-one', targetId: 'first', ...key }),
    }))

    controller.show(true, 'second')
    expect(await controller.send('first', key)).toBe(false)
    expect(await controller.send('second', key)).toBe(false)
    streams[0]?.emit('frame', { targetId: 'first', data: 'YWJj', vw: 400, vh: 300, ts: 2 })
    expect(await controller.send('second', key)).toBe(false)
    expect(fetcher.mock.calls.filter(([path]) => path === '/api/ego/input')).toHaveLength(3)
    controller.show(false, 'second')
    controller.show(false, 'first')
    expect(await controller.send('first', key)).toBe(false)
  })

  it('页面视口变更后拒绝旧帧坐标与按键，直到新尺寸画面到达', async () => {
    const fetcher = vi.fn(async (url: string) => url === '/api/ego/input'
      ? Response.json({ ok: true }) : url.startsWith('/api/ego/frame?')
        ? new Response(null, { status: 404 })
        : overview(url) ?? Response.json({ ok: true, spaces: [first] }))
    const { controller, streams } = fixture(fetcher)
    controller.show(true, 'first')
    await vi.waitFor(() => { expect(controller.view.getSnapshot().selectedId).toBe('first') })
    streams[0]?.emit('frame', { targetId: 'first', data: 'YWJj', vw: 400, vh: 300, ts: 1 })
    streams[0]?.emit('spaces', [{ ...first, viewportW: 600 }])
    expect(await controller.send('first', { type: 'insertText', text: 'a' })).toBe(false)
    expect(fetcher.mock.calls.filter(([path]) => path === '/api/ego/input')).toHaveLength(0)
    streams[0]?.emit('frame', { targetId: 'first', data: 'YWJj', vw: 600, vh: 300, ts: 2 })
    expect(await controller.send('first', { type: 'insertText', text: 'a' })).toBe(true)
    controller.show(false, 'first')
  })

  it('忽略比实时流更旧的目录结果并保留最新画面', async () => {
    let resolve!: (value: Response) => void
    const fetcher = vi.fn((url: string) => {
      if (url.startsWith('/api/ego/frame?')) return Promise.resolve(new Response(null, { status: 404 }))
      if (url.startsWith('/api/ego/spaces')) return new Promise<Response>((done) => { resolve = done })
      return Promise.resolve(new Response(null, { status: 503 }))
    })
    const { controller, streams } = fixture(fetcher)
    controller.show(true)
    streams[0]?.emit('spaces', [first])
    streams[0]?.emit('frame', { targetId: 'first', data: 'YWJj', vw: 400, vh: 300, ts: 1 })
    resolve(Response.json({ ok: true, spaces: [second] }))
    await vi.waitFor(() => { expect(controller.view.getSnapshot().frame?.targetId).toBe('first') })
    expect(controller.view.getSnapshot().pages.map(page => page.targetId)).toEqual(['first'])
    controller.show(false)
  })

  it('手动选择非活动页并刷新单帧，拒绝迟到的旧页与隐藏画面', async () => {
    const replies: Array<(value: Response) => void> = []
    const fetcher = vi.fn((url: string, _init?: RequestInit) => url.startsWith('/api/ego/frame?')
      ? new Promise<Response>((done) => { replies.push(done) })
      : Promise.resolve(overview(url) ?? Response.json({ ok: true, spaces: [first, second] })))
    const { controller, streams } = fixture(fetcher)
    controller.show(true)
    await vi.waitFor(() => { expect(controller.view.getSnapshot().pages).toHaveLength(2) })
    controller.select('second')
    expect(controller.view.getSnapshot().selectedId).toBe('second')
    expect(controller.view.getSnapshot().frame).toBeNull()
    await vi.waitFor(() => {
      expect(fetcher).toHaveBeenCalledWith('/api/ego/frame?sessionId=session-one&targetId=second', expect.any(Object))
    })
    const firstReply = replies.at(-1)
    controller.select('first')
    firstReply?.(Response.json({ targetId: 'second', data: 'YWJj', vw: 400, vh: 300, ts: 3 }))
    await Promise.resolve()
    expect(controller.view.getSnapshot().frame?.targetId).not.toBe('second')
    controller.select('second')
    const selectedReply = replies.at(-1)
    selectedReply?.(Response.json({ targetId: 'second', data: 'YWJj', vw: 400, vh: 300, ts: 4 }))
    await vi.waitFor(() => { expect(controller.view.getSnapshot().frame?.targetId).toBe('second') })
    await controller.refresh()
    expect(fetcher).toHaveBeenCalledWith('/api/ego/frame?sessionId=session-one&targetId=second', expect.any(Object))
    const pending = replies.at(-1)
    controller.show(false)
    pending?.(Response.json({ targetId: 'second', data: 'YWJj', vw: 400, vh: 300, ts: 5 }))
    expect(controller.view.getSnapshot().frame).toBeNull()
    streams[0]?.emit('frame', { targetId: 'first', data: 'YWJj', vw: 400, vh: 300, ts: 6 })
    expect(controller.view.getSnapshot().pages).toEqual([])
  })

  it('拒绝跨页旧帧及视口不匹配的流和单帧，不让它们覆盖当前画面', async () => {
    const fetcher = vi.fn(async (url: string) => url.startsWith('/api/ego/frame?')
      ? Response.json({ targetId: 'second', data: 'YWJj', vw: 401, vh: 300, ts: 10 })
      : overview(url) ?? Response.json({ ok: true, spaces: [first, second] }))
    const { controller, streams } = fixture(fetcher)
    controller.show(true, 'first')
    await vi.waitFor(() => { expect(controller.view.getSnapshot().selectedId).toBe('first') })
    streams[0]?.emit('frame', { targetId: 'first', data: 'YWJj', vw: 400, vh: 300, ts: 1 })
    controller.show(true, 'second')
    expect(controller.view.getSnapshot().frame).toBeNull()
    await vi.waitFor(() => {
      expect(fetcher).toHaveBeenCalledWith('/api/ego/frame?sessionId=session-one&targetId=second', expect.any(Object))
    })
    streams[0]?.emit('frame', { targetId: 'first', data: 'YWJj', vw: 400, vh: 300, ts: 11 })
    streams[0]?.emit('frame', { targetId: 'second', data: 'YWJj', vw: 401, vh: 300, ts: 12 })
    expect(controller.view.getSnapshot().frame).toBeNull()
    streams[0]?.emit('frame', { targetId: 'second', data: 'YWJj', vw: 400, vh: 301, ts: 13 })
    expect(controller.view.getSnapshot().frame).toBeNull()
    streams[0]?.emit('frame', { targetId: 'second', data: 'YWJj', vw: 400, vh: 300, ts: 2 })
    expect(controller.view.getSnapshot().frame?.ts).toBe(2)
    await controller.refresh()
    expect(controller.view.getSnapshot().frame?.ts).toBe(2)
    controller.show(false, 'second')
    controller.show(false, 'first')
  })

  it('只向本会话目录中的目标 POST 地址、后退、前进与刷新', async () => {
    const fetcher = vi.fn(async (url: string) => url === '/api/ego/navigation'
      ? Response.json({ ok: true }) : url.startsWith('/api/ego/frame?')
        ? new Response(null, { status: 404 })
        : overview(url) ?? Response.json({ ok: true, spaces: [first, second] }))
    const { controller } = fixture(fetcher)
    expect(await controller.navigate('first', 'reload')).toBe('failed')
    controller.show(true, 'second')
    await vi.waitFor(() => { expect(controller.view.getSnapshot().selectedId).toBe('second') })
    const url = 'https://example.org/path?from=address'
    for (const [action, address] of [['navigate', url], ['back', undefined], ['forward', undefined],
      ['reload', undefined]] as const) {
      expect(await controller.navigate('second', action, address)).toBe('ok')
      expect(fetcher).toHaveBeenCalledWith('/api/ego/navigation', expect.objectContaining({
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'session-one', targetId: 'second', action,
          ...(address === undefined ? {} : { url: address }) }),
      }))
    }
    expect(fetcher.mock.calls.filter(([path]) => path === '/api/ego/navigation')).toHaveLength(4)
    expect(controller.view.getSnapshot().pending).toBe(false)
    controller.show(false, 'second')
  })

  it('拒绝未知、非法与跨会话目标，不能无目标导航已有页面', async () => {
    const fetcher = vi.fn(async (url: string) => url.startsWith('/api/ego/frame?')
      ? new Response(null, { status: 404 })
      : overview(url) ?? Response.json({ ok: true, spaces: [first] }))
    const { controller } = fixture(fetcher)
    controller.show(true)
    await vi.waitFor(() => { expect(controller.view.getSnapshot().phase).toBe('ready') })
    for (const targetId of ['other-session-page', 'bad id', '']) {
      expect(await controller.navigate(targetId, 'navigate', 'https://example.org/')).toBe('failed')
      expect(await controller.navigate(targetId, 'back')).toBe('failed')
    }
    expect(await controller.navigate(undefined, 'navigate', 'https://example.org/')).toBe('failed')
    expect(await controller.navigate(undefined, 'reload')).toBe('failed')
    expect(fetcher.mock.calls.filter(([path]) => path === '/api/ego/navigation')).toHaveLength(0)
    controller.show(false)
    expect(await controller.navigate('first', 'reload')).toBe('failed')
  })

  it('空白会话仅向 Host 发送无 targetId 的新建导航，不能无目标前进后退或刷新', async () => {
    const fetcher = vi.fn(async (url: string) => url === '/api/ego/navigation'
      ? Response.json({ ok: true })
      : overview(url) ?? Response.json({ ok: true, spaces: [] }))
    const { controller } = fixture(fetcher)
    controller.show(true)
    await vi.waitFor(() => { expect(controller.view.getSnapshot().phase).toBe('ready') })
    for (const action of ['back', 'forward', 'reload'] as const) {
      expect(await controller.navigate(undefined, action)).toBe('failed')
    }
    expect(await controller.navigate('missing', 'navigate', 'https://example.org/')).toBe('failed')
    expect(await controller.navigate(undefined, 'navigate', 'https://example.org/')).toBe('ok')
    expect(fetcher.mock.calls.filter(([path]) => path === '/api/ego/navigation')).toHaveLength(1)
    expect(fetcher).toHaveBeenCalledWith('/api/ego/navigation', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ sessionId: 'session-one', action: 'navigate', url: 'https://example.org/' }),
    }))
    controller.show(false)
  })

  it('Host 拒绝非法地址或失败的历史导航时返回失败并解除等待', async () => {
    const fetcher = vi.fn(async (url: string) => url === '/api/ego/navigation'
      ? new Response(null, { status: 400 }) : url.startsWith('/api/ego/frame?')
        ? new Response(null, { status: 404 })
        : overview(url) ?? Response.json({ ok: true, spaces: [first] }))
    const { controller } = fixture(fetcher)
    controller.show(true)
    await vi.waitFor(() => { expect(controller.view.getSnapshot().phase).toBe('ready') })
    expect(await controller.navigate('first', 'navigate', 'javascript:alert(1)')).toBe('failed')
    expect(await controller.navigate('first', 'back')).toBe('failed')
    expect(controller.view.getSnapshot().pending).toBe(false)
    expect(fetcher.mock.calls.filter(([path]) => path === '/api/ego/navigation')).toHaveLength(2)
    controller.show(false)
  })

  it('读取运行状态与最近动作，状态不可用时保持中性', async () => {
    const { controller } = fixture(vi.fn(async (url: string) => {
      if (url.startsWith('/api/ego/status')) {
        return Response.json({ ok: true, running: false, browserConnected: false, spaces: 2 })
      }
      if (url.startsWith('/api/ego/history')) return Response.json({ ok: true, actions: [
        { tool: 'browser_navigate', at: 10 }, { tool: 'ego_captcha', at: 20 }, { tool: 'raw_unknown', at: 30 },
      ] })
      if (url.startsWith('/api/ego/frame?')) return new Response(null, { status: 404 })
      return Response.json({ ok: true, spaces: [first, second] })
    }))
    controller.show(true)
    await vi.waitFor(() => {
      expect(controller.view.getSnapshot().actions).toHaveLength(3)
      expect(controller.view.getSnapshot().status).not.toBeNull()
    })
    expect(controller.view.getSnapshot().status).toEqual({ running: false, browserConnected: false, pointerVisible: true })
    expect(controller.view.getSnapshot().actions).toEqual([
      { kind: 'navigate', at: 10 }, { kind: 'verify', at: 20 }, { kind: 'other', at: 30 },
    ])
    controller.show(false)
  })

  it('状态接口不可用时只保留空状态', async () => {
    const { controller } = fixture(vi.fn(async (url: string) => {
      if (url.startsWith('/api/ego/status')) return new Response(null, { status: 503 })
      if (url.startsWith('/api/ego/history')) return new Response(null, { status: 503 })
      if (url.startsWith('/api/ego/frame?')) return new Response(null, { status: 404 })
      return Response.json({ ok: true, spaces: [first] })
    }))
    controller.show(true)
    await vi.waitFor(() => { expect(controller.view.getSnapshot().phase).toBe('ready') })
    expect(controller.view.getSnapshot().status).toBeNull()
    expect(controller.view.getSnapshot().actions).toEqual([])
    controller.show(false)
  })

  it('关闭页面成功后刷新目录，失败或未知目标不改动列表', async () => {
    let spacesCalls = 0
    const fetcher = vi.fn(async (url: string) => {
      if (url === '/api/ego/close') return Response.json({ ok: true })
      if (url.startsWith('/api/ego/frame?')) return new Response(null, { status: 404 })
      const status = overview(url)
      if (status !== null) return status
      spacesCalls += 1
      return Response.json({ ok: true, spaces: spacesCalls === 1 ? [first, second] : [first] })
    })
    const { controller } = fixture(fetcher)
    controller.show(true)
    await vi.waitFor(() => { expect(controller.view.getSnapshot().pages).toHaveLength(2) })
    expect(await controller.close('second')).toBe(true)
    expect(fetcher).toHaveBeenCalledWith('/api/ego/close', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ sessionId: 'session-one', targetId: 'second' }),
    }))
    expect(controller.view.getSnapshot().pages.map(page => page.targetId)).toEqual(['first'])
    expect(controller.view.getSnapshot().closing).toBeNull()
    expect(await controller.close('missing')).toBe(false)
    controller.show(false)
  })

  it('关闭失败时保留页面并结束关闭状态', async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url === '/api/ego/close') return Response.json({ ok: false }, { status: 503 })
      if (url.startsWith('/api/ego/frame?')) return new Response(null, { status: 404 })
      return overview(url) ?? Response.json({ ok: true, spaces: [first, second] })
    })
    const { controller } = fixture(fetcher)
    controller.show(true)
    await vi.waitFor(() => { expect(controller.view.getSnapshot().pages).toHaveLength(2) })
    expect(await controller.close('second')).toBe(false)
    expect(controller.view.getSnapshot().pages).toHaveLength(2)
    expect(controller.view.getSnapshot().closing).toBeNull()
    controller.show(false)
  })

  it('只在面板可见时请求打开浏览器窗口，并只发送本会话身份', async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url === '/api/ego/window') return Response.json({ ok: true })
      if (url.startsWith('/api/ego/frame?')) return new Response(null, { status: 404 })
      return overview(url) ?? Response.json({ ok: true, spaces: [first] })
    })
    const { controller } = fixture(fetcher)
    expect(await controller.raiseWindow()).toBe(false)
    expect(fetcher).not.toHaveBeenCalledWith('/api/ego/window', expect.anything())
    controller.show(true)
    expect(await controller.raiseWindow()).toBe(true)
    expect(fetcher).toHaveBeenCalledWith('/api/ego/window', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ sessionId: 'session-one' }),
    }))
    controller.show(false)
  })

  it('读取视频后端状态，隐藏后回到不可用', async () => {
    const mime = 'video/mp4; codecs="avc1.42E01E"'
    const { controller } = fixture(vi.fn(async (url: string) => {
      if (url === '/api/ego/video/status') return Response.json({ ok: true, backend: 'ffmpeg', mime })
      if (url.startsWith('/api/ego/frame?')) return new Response(null, { status: 404 })
      return overview(url) ?? Response.json({ ok: true, spaces: [first, second] })
    }))
    controller.show(true)
    await vi.waitFor(() => { expect(controller.view.getSnapshot().video.available).toBe(true) })
    expect(controller.view.getSnapshot().video.mime).toBe(mime)
    controller.show(false)
    expect(controller.view.getSnapshot().video).toEqual({ available: false, mime: null })
  })

  it('视频后端没有 JPEG 帧时仍按页面视口发送点击与滚动', async () => {
    const mime = 'video/mp4; codecs="avc1.42E01E"'
    const fetcher = vi.fn(async (url: string) => {
      if (url === '/api/ego/video/status') return Response.json({ ok: true, backend: 'ffmpeg', mime })
      if (url.startsWith('/api/ego/frame?')) return new Response(null, { status: 404 })
      if (url === '/api/ego/input') return Response.json({ ok: true })
      return overview(url) ?? Response.json({ ok: true, spaces: [first, second] })
    })
    const { controller } = fixture(fetcher)
    controller.show(true)
    await vi.waitFor(() => { expect(controller.view.getSnapshot().video.available).toBe(true) })
    expect(controller.view.getSnapshot().frame).toBeNull()
    expect(await controller.send('first', { type: 'mousePressed', x: 12, y: 15, button: 'left', buttons: 1, clickCount: 1 })).toBe(true)
    expect(await controller.send('first', { type: 'mouseWheel', x: 12, y: 15, deltaX: 0, deltaY: 120 })).toBe(true)
    expect(fetcher).toHaveBeenCalledWith('/api/ego/input', expect.objectContaining({
      body: JSON.stringify({ sessionId: 'session-one', targetId: 'first', type: 'mousePressed',
        x: 12, y: 15, button: 'left', buttons: 1, clickCount: 1 }),
    }))
    expect(await controller.send('first', { type: 'mousePressed', x: 400, y: 15, button: 'left', buttons: 1, clickCount: 1 })).toBe(false)
    controller.show(false)
  })

  it('视频状态不可用时保持不可用投影，单帧画面不受影响', async () => {
    const { controller, streams } = fixture(vi.fn(async (url: string) => {
      if (url === '/api/ego/video/status') return new Response(null, { status: 503 })
      if (url.startsWith('/api/ego/frame?')) return new Response(null, { status: 404 })
      return overview(url) ?? Response.json({ ok: true, spaces: [first] })
    }))
    controller.show(true)
    await vi.waitFor(() => { expect(controller.view.getSnapshot().phase).toBe('ready') })
    expect(controller.view.getSnapshot().video).toEqual({ available: false, mime: null })
    streams[0]?.emit('frame', { targetId: 'first', data: 'YWJj', vw: 400, vh: 300, ts: 1 })
    expect(controller.view.getSnapshot().frame?.targetId).toBe('first')
    controller.show(false)
  })

  it('只把本会话的活动追加到最近动作，隐藏后停止监听', async () => {
    const { controller, activities } = fixture(vi.fn(async (url: string) => {
      if (url.startsWith('/api/ego/frame?')) return new Response(null, { status: 404 })
      return overview(url) ?? Response.json({ ok: true, spaces: [first, second] })
    }))
    controller.show(true)
    await vi.waitFor(() => { expect(controller.view.getSnapshot().phase).toBe('ready') })
    expect(activities[0]?.url).toBe('/api/ego/activity')
    activities[0]?.emit('tool-call', { count: 1, sessionId: 'other', tool: 'browser_click', at: 5 })
    expect(controller.view.getSnapshot().actions).toEqual([])
    activities[0]?.emit('tool-call', { count: 2, sessionId: 'session-one', tool: 'ego_click', at: 6 })
    activities[0]?.emit('tool-call', { count: 3, sessionId: 'session-one', tool: 'browser_click', at: 6 })
    expect(controller.view.getSnapshot().actions).toEqual([{ kind: 'click', at: 6 }])
    activities[0]?.emit('tool-call', { count: 4, sessionId: 'session-one', data: 'frame' })
    expect(controller.view.getSnapshot().actions).toHaveLength(1)
    controller.show(false)
    expect(activities[0]?.closed).toBe(true)
    expect(controller.view.getSnapshot().actions).toEqual([])
  })
})

describe('桌面端直接显示页面', () => {
  it('隐藏再显示保留手机预览，复位时接受原生内容区在途变化后的实测尺寸', async () => {
    const fetcher: Fetcher = async (url, init) => {
      if (url !== '/api/ego/viewport') return overview(url) ?? Response.json({ ok: true, spaces: [first] })
      const request = JSON.parse(init?.body as string) as { reset?: boolean; width: number; height: number }
      const size = request.reset ? { width: 492, height: 455 } : { width: request.width, height: request.height }
      return Response.json({ ok: true, viewport: { ...size, devicePixelRatio: 1 } })
    }
    const { controller } = fixture(fetcher)
    controller.drawFrames(false)
    controller.show(true)
    await vi.waitFor(() => { expect(controller.view.getSnapshot().phase).toBe('ready') })
    await controller.resize('first', 700, 540)
    await controller.previewViewport('first', 390, 844)
    controller.show(false)
    controller.show(true)
    await vi.waitFor(() => { expect(controller.view.getSnapshot().phase).toBe('ready') })
    expect(controller.previewSize('first')).toMatchObject({ width: 390, height: 844 })
    expect(await controller.resetViewport('first')).toBe(true)
    expect(controller.previewing('first')).toBe(false)
    controller.dispose()
  })

  it('不请求帧、不订阅画面事件，也不调整采集视口', async () => {
    const fetcher = vi.fn(async (url: string) => overview(url)
      ?? Response.json({ ok: true, spaces: [first, second] }))
    const streams: FakeStream[] = []
    const controller = new BrowserEgoController('session-one', fetcher,
      (url) => { const stream = new FakeStream(url); streams.push(stream); return stream as unknown as EventSource },
      url => new FakeStream(url) as unknown as EventSource, true)
    controller.show(true)
    await vi.waitFor(() => { expect(controller.view.getSnapshot().phase).toBe('ready') })
    // 原生视图仍接收目录更新，但不让 Host 启动画面采集。
    expect(fetcher.mock.calls.map(call => call[0])).toEqual([
      '/api/ego/spaces?sessionId=session-one', '/api/ego/status?sessionId=session-one',
      '/api/ego/history?sessionId=session-one', '/api/ego/video/status',
    ])
    expect(streams[0]?.url).toBe('/api/ego/stream?sessionId=session-one&frames=off')
    streams[0]?.emit('frame', { targetId: 'first', data: 'YWJj', vw: 400, vh: 300, ts: 1 })
    expect(controller.view.getSnapshot().frame).toBeNull()
    // 只记住退出预览要恢复的原尺寸；原生呈现不需要 Host 调整采集视口。
    await expect(controller.resize('first', 800, 600)).resolves.toBe(true)
    expect(fetcher).toHaveBeenCalledTimes(4)
    streams[0]?.emit('spaces', [first, { ...second, active: true }])
    expect(controller.view.getSnapshot().pages).toHaveLength(2)
    expect(controller.view.getSnapshot().frame).toBeNull()
    controller.show(false)
  })

  it('浮层压在页面上时改回帧流，收起后重新交回原生视图', async () => {
    const fetcher = vi.fn(async (url: string) => overview(url)
      ?? (url.startsWith('/api/ego/frame?')
        ? Response.json({ targetId: 'first', data: 'YWJj', vw: 400, vh: 300, ts: 2 })
        : Response.json({ ok: true, spaces: [first, second] })))
    const streams: FakeStream[] = []
    const controller = new BrowserEgoController('session-one', fetcher,
      (url) => { const stream = new FakeStream(url); streams.push(stream); return stream as unknown as EventSource },
      url => new FakeStream(url) as unknown as EventSource, true)
    controller.show(true)
    await vi.waitFor(() => { expect(controller.view.getSnapshot().phase).toBe('ready') })
    expect(streams[0]?.url).toBe('/api/ego/stream?sessionId=session-one&frames=off')

    controller.drawFrames(true)
    // 让位期间由面板自己画：重新订阅时不再关闭帧推送，页面目录与选中页保持不变。
    expect(streams[0]?.closed).toBe(true)
    expect(streams[1]?.url).toBe('/api/ego/stream?sessionId=session-one')
    expect(controller.view.getSnapshot().selectedId).toBe('first')
    streams[1]?.emit('frame', { targetId: 'first', data: 'YWJj', vw: 400, vh: 300, ts: 3 })
    expect(controller.view.getSnapshot().frame?.ts).toBe(3)

    controller.drawFrames(false)
    expect(streams[1]?.closed).toBe(true)
    expect(streams[2]?.url).toBe('/api/ego/stream?sessionId=session-one&frames=off')
    // 交回原生视图后不保留旧帧，免得停在切换前的尺寸上。
    expect(controller.view.getSnapshot().frame).toBeNull()

    // 再次让位时已经没有旧帧可清，订阅照样重开；同一绘制方式重复设置不重开。
    controller.drawFrames(true)
    expect(streams[3]?.url).toBe('/api/ego/stream?sessionId=session-one')
    controller.drawFrames(false)
    const opened = streams.length
    controller.drawFrames(false)
    expect(streams).toHaveLength(opened)

    // 面板隐藏时只记住下次的绘制方式，不保留任何订阅。
    controller.show(false)
    controller.drawFrames(true)
    expect(streams).toHaveLength(opened)
  })
})
