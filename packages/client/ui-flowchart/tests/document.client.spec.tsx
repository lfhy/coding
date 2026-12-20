// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useFlowchartDocument } from '../src/client/useFlowchartDocument.ts'
import type { FlowchartDocument, FlowchartSnapshot } from '../src/client/wire.ts'

const PATH = '上线.codingflowchart'
const document: FlowchartDocument = '<mxfile><diagram><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel></diagram></mxfile>'
const graph = { version: 1 as const, nodes: [], edges: [] }
const snapshot: FlowchartSnapshot = { path: PATH, revision: 'v1', document, graph }
const http = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()

type Api = ReturnType<typeof useFlowchartDocument>
function Probe({ bind }: { bind: (api: Api) => void }) {
  const api = useFlowchartDocument(PATH)
  useEffect(() => { bind(api) })
  return null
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

  it('同版本读取成功后清除上一次失败提示，保存失败不改动读取状态', async () => {
    http.mockResolvedValueOnce(Response.json(snapshot))
      .mockResolvedValueOnce(Response.json({ error: 'unavailable' }, { status: 503 }))
      .mockResolvedValueOnce(Response.json(snapshot))
    const { current } = await mount()
    await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
    expect(current().issue).toBe('failed')
    await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
    expect(current().issue).toBeNull()
    expect(current().snapshot).toEqual(snapshot)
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

  it('自动保存可打断刷新，慢读取不能回退已保存的版本', async () => {
    const delayed = Promise.withResolvers<Response>()
    const saved = { ...snapshot, revision: 'v2' }
    http.mockResolvedValueOnce(Response.json(snapshot)).mockReturnValueOnce(delayed.promise)
      .mockResolvedValueOnce(Response.json(saved))
    const { current } = await mount()
    const reading = current().refresh()
    await act(async () => {
      await current().save(snapshot, document)
      delayed.resolve(Response.json(snapshot))
      await reading
    })
    expect(http.mock.calls[1]?.[1]?.signal?.aborted).toBe(true)
    expect(current().snapshot).toEqual(saved)
    expect(current().activity).toBeNull()
  })
})
