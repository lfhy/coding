// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useFlowchartDocument } from '../src/client/useFlowchartDocument.ts'
import type { FlowchartDocument, FlowchartSnapshot } from '../src/client/wire.ts'

const PATH = '上线.codingflowchart'
const document: FlowchartDocument = { version: 1, nodes: [], edges: [] }
const snapshot: FlowchartSnapshot = { path: PATH, revision: 'v1', document }
const http = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()

type Api = ReturnType<typeof useFlowchartDocument>

/** 只把 hook 的当前返回值交给测试，不渲染界面。 */
function Probe({ bind }: { bind: (api: Api) => void }) {
  const api = useFlowchartDocument(PATH)
  useEffect(() => { bind(api) })
  return null
}

async function mount() {
  let api: Api | undefined
  const view = render(<Probe bind={(next) => { api = next }} />)
  await act(async () => { await Promise.resolve() })
  const current = () => {
    if (api === undefined) throw new Error('hook 尚未挂载')
    return api
  }
  return { view, current }
}

beforeEach(() => {
  vi.useFakeTimers()
  http.mockReset()
  vi.stubGlobal('fetch', http)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('流程图文档请求', () => {
  it('挂载即读取，读取未完成时不再发起第二次轮询', async () => {
    const gate = Promise.withResolvers<Response>()
    http.mockReturnValueOnce(gate.promise)
    const { current } = await mount()
    await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
    expect(http).toHaveBeenCalledTimes(1)
    await act(async () => { gate.resolve(Response.json(snapshot)) })
    expect(current().snapshot).toEqual(snapshot)
    expect(current().issue).toBeNull()
  })

  it('刷新抢占在途轮询，迟到的读取结果被忽略', async () => {
    const poll = Promise.withResolvers<Response>()
    const refresh = Promise.withResolvers<Response>()
    http.mockReturnValueOnce(poll.promise).mockReturnValueOnce(refresh.promise)
    const { current } = await mount()
    const refreshed = current().refresh()
    expect(http.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
    await act(async () => { refresh.resolve(Response.json({ ...snapshot, revision: 'v2' })) })
    await refreshed
    expect(current().snapshot?.revision).toBe('v2')
    await act(async () => { poll.resolve(Response.json(snapshot)) })
    expect(current().snapshot?.revision).toBe('v2')
  })

  it('同版本的读取成功后清除上一次的失败提示', async () => {
    http.mockResolvedValueOnce(Response.json(snapshot))
      .mockResolvedValueOnce(Response.json({ error: '/private/debug.json' }, { status: 503 }))
      .mockResolvedValueOnce(Response.json(snapshot))
    const { current } = await mount()
    await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
    expect(current().issue).toBe('failed')
    await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
    expect(current().issue).toBeNull()
    expect(current().snapshot).toEqual(snapshot)
  })

  it('写入失败不改动读取状态，并发的第二次写入直接放弃', async () => {
    http.mockResolvedValueOnce(Response.json(snapshot))
    const first = Promise.withResolvers<Response>()
    http.mockReturnValueOnce(first.promise)
    const { current } = await mount()
    const pending = current().save(snapshot, document)
    await expect(current().save(snapshot, document)).resolves.toBeUndefined()
    await act(async () => { first.resolve(Response.json({ error: 'x' }, { status: 500 })) })
    await pending
    expect(current().snapshot).toEqual(snapshot)
    expect(current().issue).toBeNull()
    expect(current().activity).toBeNull()
  })

  it('卸载时取消在途写入，迟到的保存结果不再发布', async () => {
    http.mockResolvedValueOnce(Response.json(snapshot))
    const gate = Promise.withResolvers<Response>()
    http.mockReturnValueOnce(gate.promise)
    const { view, current } = await mount()
    const pending = current().save(snapshot, document)
    view.unmount()
    await act(async () => { gate.resolve(Response.json({ ...snapshot, revision: 'v2' })) })
    await expect(pending).resolves.toBeUndefined()
    expect(current().snapshot?.revision).toBe('v1')
  })

  it('卸载时取消在途读取，不再发布结果', async () => {
    const gate = Promise.withResolvers<Response>()
    http.mockReturnValueOnce(gate.promise)
    const { view, current } = await mount()
    const signal = http.mock.calls[0]?.[1]?.signal
    view.unmount()
    expect(signal?.aborted).toBe(true)
    await act(async () => { gate.resolve(Response.json(snapshot)) })
    expect(current().snapshot).toBeNull()
  })
})
