// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { readFlowchart, saveFlowchart } from '../src/client/wire.ts'
import type { FlowchartDocument, FlowchartSnapshot } from '../src/client/wire.ts'

const PATH = '上线.codingflowchart'
const document: FlowchartDocument = {
  version: 1,
  nodes: [
    { id: 'start' as never, text: '开始', shape: 'terminator' },
    { id: 'check' as never, text: '是否通过', shape: 'decision' },
  ],
  edges: [{ id: 'e1' as never, from: 'start' as never, to: 'check' as never, text: '' }],
}
const snapshot: FlowchartSnapshot = { path: PATH, revision: 'v1', document }
const signal = new AbortController().signal

function stub(response: () => Promise<Response>) {
  const http = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(response)
  vi.stubGlobal('fetch', http)
  return http
}

describe('流程图 wire', () => {
  it('读取时只带相对路径，保存时按读取版本提交整份文档', async () => {
    const http = stub(async () => Response.json(snapshot))
    await expect(readFlowchart(PATH, signal)).resolves.toEqual({ kind: 'ready', snapshot })
    expect(http.mock.calls[0]?.[0]).toBe(`/api/notes/flowchart/read?${new URLSearchParams({ path: PATH })}`)
    expect(http.mock.calls[0]?.[1]).toMatchObject({ cache: 'no-store' })

    await expect(saveFlowchart(snapshot, document, signal)).resolves.toEqual({ kind: 'ready', snapshot })
    expect(http.mock.calls[1]).toMatchObject(['/api/notes/flowchart/save', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
    }])
    const body = http.mock.calls[1]?.[1]?.body
    if (typeof body !== 'string') throw new Error('保存请求缺少 JSON 正文')
    expect(JSON.parse(body)).toEqual({ path: PATH, revision: 'v1', document })
  })

  it('把 404 与 409 映射成缺失与冲突，其余失败状态与损坏响应都算失败', async () => {
    const statuses = [404, 409, 500]
    let index = 0
    stub(async () => Response.json({ error: '/private/debug.json' }, { status: statuses[index++] ?? 500 }))
    await expect(readFlowchart(PATH, signal)).resolves.toEqual({ kind: 'missing' })
    await expect(readFlowchart(PATH, signal)).resolves.toEqual({ kind: 'conflict' })
    await expect(readFlowchart(PATH, signal)).resolves.toEqual({ kind: 'failed' })
  })

  it('拒绝不完整或引用不一致的快照，不把未校验内容交给画布', async () => {
    const invalid: unknown[] = [
      null,
      { ...snapshot, path: '另一个.codingflowchart' },
      { ...snapshot, revision: '' },
      { ...snapshot, document: { ...document, version: 2 } },
      { ...snapshot, document: { ...document, nodes: 'nope' } },
      { ...snapshot, document: { ...document, nodes: [{ id: 'a', text: '甲', shape: 'cylinder' }] } },
      { ...snapshot, document: { ...document, nodes: [{ id: 'a', text: '甲', shape: 'process', x: '左侧' }] } },
      { ...snapshot, document: { ...document, nodes: [{ id: '', text: '甲', shape: 'process' }] } },
      { ...snapshot, document: { ...document, edges: [{ id: 'e', from: 'a', to: 'ghost', text: '' }] } },
    ]
    for (const body of invalid) {
      stub(async () => Response.json(body))
      await expect(readFlowchart(PATH, signal)).resolves.toEqual({ kind: 'failed' })
    }
  })

  it('网络失败与非法 JSON 都归为可呈现的失败', async () => {
    stub(async () => { throw new Error('offline') })
    await expect(readFlowchart(PATH, signal)).resolves.toEqual({ kind: 'failed' })
    stub(async () => new Response('not json', { status: 200 }))
    await expect(readFlowchart(PATH, signal)).resolves.toEqual({ kind: 'failed' })
  })
})
