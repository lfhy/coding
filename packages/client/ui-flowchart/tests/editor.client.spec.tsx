// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FlowchartEditor } from '../src/client/FlowchartEditor.tsx'
import { zh } from '../src/client/locales.ts'
import type { FlowchartDocument, FlowchartSnapshot } from '../src/client/wire.ts'

type EditorProps = Parameters<typeof FlowchartEditor>[0]
const PATH = '项目/上线流程.codingflowchart'
const XML: FlowchartDocument = '<mxfile><diagram><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel></diagram></mxfile>'
const snapshot: FlowchartSnapshot = { path: PATH, revision: 'v1', document: XML, graph: { version: 1, nodes: [], edges: [] } }
const http = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()

function translator() {
  return (key: string) => zh[key as keyof typeof zh] ?? key
}

const props: EditorProps = {
  path: PATH, shown: true, sessionId: 'notes-session' as EditorProps['sessionId'],
  useSession: vi.fn(), useSessions: vi.fn(), useWorkspaces: vi.fn(), useProjection: vi.fn(), useInput: vi.fn(),
  inputActions: { setDraft: vi.fn(), addImages: vi.fn(() => false), removeImage: vi.fn(), pruneImages: vi.fn(), submit: vi.fn() },
  t: translator(),
}

beforeEach(() => {
  http.mockReset()
  http.mockImplementation(async () => Response.json(snapshot))
  vi.stubGlobal('fetch', http)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

async function settle() { await act(async () => { await Promise.resolve(); await Promise.resolve() }) }
function message(iframe: HTMLIFrameElement, value: object, origin = window.location.origin,
  source: MessageEventSource | null = iframe.contentWindow) {
  fireEvent(window, new MessageEvent('message', { data: JSON.stringify(value), origin, source }))
}

function saveRequest(init?: RequestInit) {
  if (typeof init?.body !== 'string') throw new Error('流程图保存请求应包含 JSON 正文')
  return JSON.parse(init.body) as { document: string; revision: string; path: string }
}

describe('draw.io 内嵌编辑器', () => {
  it('显示真实 draw.io iframe，初始化后发送 Host XML', async () => {
    render(<FlowchartEditor {...props} />)
    await settle()
    const iframe = screen.getByTitle('draw.io 流程图编辑器') as HTMLIFrameElement
    const post = vi.spyOn(iframe.contentWindow!, 'postMessage').mockImplementation(() => {})
    message(iframe, { event: 'init' })
    await settle()
    const url = new URL(iframe.src)
    expect(url.origin).toBe(window.location.origin)
    expect(url.pathname).toBe('/drawio/index.html')
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      embed: '1', proto: 'json', offline: '1', plugins: '0', pwa: '0', local: '1', stealth: '1',
    })
    expect(post).toHaveBeenCalledWith(JSON.stringify({ action: 'load', xml: XML, autosave: 1, modified: 'unsavedChanges' }), window.location.origin)
    expect(screen.getByRole('status').textContent).toBe(zh.loading)
    message(iframe, { event: 'load' })
    expect(screen.getByRole('status').textContent).toBe('已连接')
  })

  it('只接受当前 iframe 和 draw.io origin 的自动保存消息', async () => {
    let saveBody: { document?: string } | undefined
    http.mockImplementation(async (url, init) => {
      if (url.includes('/read')) return Response.json(snapshot)
      saveBody = saveRequest(init)
      return Response.json({ ...snapshot, revision: 'v2', document: saveBody.document })
    })
    render(<FlowchartEditor {...props} />)
    await settle()
    const iframe = screen.getByTitle('draw.io 流程图编辑器') as HTMLIFrameElement
    vi.spyOn(iframe.contentWindow!, 'postMessage').mockImplementation(() => {})
    message(iframe, { event: 'init' })
    await settle()
    const next = '<mxfile><diagram><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="n" value="开始" vertex="1" parent="1"/></root></mxGraphModel></diagram></mxfile>'
    message(iframe, { event: 'autosave', xml: next })
    expect(saveBody).toBeUndefined()
    message(iframe, { event: 'load' })
    message(iframe, { event: 'autosave', xml: next }, 'https://evil.invalid')
    message(iframe, { event: 'autosave', xml: next }, window.location.origin, null)
    await settle()
    expect(saveBody).toBeUndefined()
    message(iframe, { event: 'autosave', xml: next })
    await settle()
    expect(saveBody?.document).toBe(next)
    expect(http).toHaveBeenCalledTimes(2)
  })

  it('路径文档读取失败时不创建 iframe，并显示可恢复提示', async () => {
    http.mockResolvedValue(new Response('{}', { status: 404 }))
    render(<FlowchartEditor {...props} />)
    await settle()
    expect(screen.queryByTitle('draw.io 流程图编辑器')).toBeNull()
    expect(screen.getByRole('alert').textContent).toContain('这张流程图已被删除或移走。')
  })

  it('隐藏插槽时不渲染嵌入编辑器', () => {
    render(<FlowchartEditor {...props} shown={false} />)
    expect(screen.queryByTitle('draw.io 流程图编辑器')).toBeNull()
  })
})

const canvas = () => screen.getByTitle<HTMLIFrameElement>(zh.canvas)
const updated = (name: string) => XML.replace('<diagram>', `<diagram name="${name}">`)

async function connect() {
  const view = render(<FlowchartEditor {...props} />)
  await settle()
  const frame = canvas()
  const post = vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {})
  message(frame, { event: 'init' })
  message(frame, { event: 'load' })
  return { view, frame, post }
}

describe('draw.io 加载和自动保存', () => {
  it.each(['init', 'load'])('等待 %s 超时后允许重建 iframe，只响应新窗口', async (step) => {
    vi.useFakeTimers()
    render(<FlowchartEditor {...props} />)
    await settle()
    const old = canvas()
    const oldSource = old.contentWindow
    if (step === 'load') message(old, { event: 'init' })
    await act(async () => { await vi.advanceTimersByTimeAsync(15_001) })
    expect(screen.getByRole('alert').textContent).toContain(zh.editorFailed)
    fireEvent.click(screen.getByRole('button', { name: zh.retryOpen }))
    const frame = canvas()
    expect(frame).not.toBe(old)
    const post = vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {})
    message(frame, { event: 'init' }, window.location.origin, oldSource)
    message(frame, { event: 'init' }, 'https://embed.diagrams.net')
    expect(post).not.toHaveBeenCalled()
    message(frame, { event: 'init' })
    expect(post).toHaveBeenCalledOnce()
    message(frame, { event: 'load' })
    expect(screen.getByRole('status').textContent).toBe(zh.ready)
    await act(async () => { await vi.advanceTimersByTimeAsync(16_000) })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('延迟读取成功时才挂载画布，文档加载报错可重试', async () => {
    http.mockResolvedValueOnce(new Response('', { status: 503 }))
    render(<FlowchartEditor {...props} />)
    await settle()
    expect(screen.getByRole('alert').textContent).toContain(zh.loadFailed)
    fireEvent.click(screen.getByRole('button', { name: zh.refresh }))
    await settle()
    const frame = canvas()
    const post = vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {})
    message(frame, { event: 'init' })
    expect(post).toHaveBeenCalledOnce()
    message(frame, { event: 'load', error: 'bad diagram' })
    expect(screen.getByRole('alert').textContent).toContain(zh.editorFailed)
    expect(screen.queryByTitle(zh.canvas)).toBeNull()
  })

  it('保存后只确认状态，连续编辑合并为最新 XML 并使用刚提交的基准', async () => {
    const { frame, post } = await connect()
    const first = Promise.withResolvers<Response>()
    const last = Promise.withResolvers<Response>()
    http.mockReturnValueOnce(first.promise).mockReturnValueOnce(last.promise)
    message(frame, { event: 'autosave', xml: updated('first') })
    message(frame, { event: 'autosave', xml: updated('middle') })
    message(frame, { event: 'save', xml: updated('latest') })
    expect(http).toHaveBeenCalledTimes(2)
    await act(async () => { first.resolve(Response.json({ ...snapshot, revision: 'v2', document: updated('first') })) })
    expect(http).toHaveBeenCalledTimes(3)
    expect(saveRequest(http.mock.calls[2]?.[1])).toEqual({
      path: PATH, revision: 'v2', document: updated('latest'),
    })
    expect(post).toHaveBeenCalledOnce()
    await act(async () => { last.resolve(Response.json({ ...snapshot, revision: 'v3', document: updated('latest') })) })
    expect(post).toHaveBeenCalledTimes(2)
    expect(post).toHaveBeenLastCalledWith(JSON.stringify({ action: 'status', modified: false, message: '' }), window.location.origin)
    expect(screen.getByRole('status').textContent).toBe(zh.ready)
    expect(canvas()).toBe(frame)
  })

  it('保存失败保留排队的新修改，重试时不退回失败的旧版本', async () => {
    const { frame } = await connect()
    const pending = Promise.withResolvers<Response>()
    http.mockReturnValueOnce(pending.promise)
    message(frame, { event: 'autosave', xml: updated('old') })
    message(frame, { event: 'autosave', xml: updated('new') })
    await act(async () => { pending.resolve(new Response('', { status: 503 })) })
    expect(screen.getByRole('alert').textContent).toContain(zh.saveFailed)
    http.mockResolvedValueOnce(Response.json({ ...snapshot, revision: 'v2', document: updated('new') }))
    fireEvent.click(screen.getByRole('button', { name: zh.retry }))
    await settle()
    expect(saveRequest(http.mock.calls[2]?.[1])).toMatchObject({ document: updated('new'), revision: 'v1' })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('冲突后的轮询与后续改动不能绕开版本检查，显式重新加载才接收外部版本', async () => {
    vi.useFakeTimers()
    const { frame, post } = await connect()
    http.mockResolvedValueOnce(new Response('', { status: 409 }))
      .mockImplementation(async () => Response.json({ ...snapshot, revision: 'other', document: updated('remote') }))
    message(frame, { event: 'autosave', xml: updated('local') })
    await settle()
    expect(screen.getByRole('alert').textContent).toContain(zh.conflict)
    await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
    message(frame, { event: 'autosave', xml: updated('more') })
    expect(http.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1)
    expect(post).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: zh.reload }))
    await settle()
    expect(JSON.parse(String(post.mock.calls.at(-1)?.[0]))).toMatchObject({ action: 'load', xml: updated('remote') })
    message(frame, { event: 'load' })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('读取临时失败保留画布，恢复后只接收变更过的版本，文件消失时撤下画布', async () => {
    vi.useFakeTimers()
    const { frame, post } = await connect()
    http.mockResolvedValueOnce(new Response('', { status: 500 }))
      .mockResolvedValueOnce(Response.json({ ...snapshot, revision: 'v2', document: updated('changed') }))
      .mockResolvedValueOnce(new Response('', { status: 404 }))
    const poll = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(4000) }) }
    await poll()
    expect(canvas()).toBe(frame)
    expect(screen.getByRole('alert').textContent).toContain(zh.loadFailed)
    await poll()
    expect(JSON.parse(String(post.mock.calls.at(-1)?.[0]))).toMatchObject({ xml: updated('changed') })
    message(frame, { event: 'load' })
    await poll()
    expect(screen.queryByTitle(zh.canvas)).toBeNull()
    expect(screen.getByRole('alert').textContent).toContain(zh.missing)
  })
})
