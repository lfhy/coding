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
  t: translator() as EditorProps['t'],
}

beforeEach(() => {
  http.mockReset()
  http.mockResolvedValue(Response.json(snapshot))
  vi.stubGlobal('fetch', http)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function settle() { await act(async () => { await Promise.resolve(); await Promise.resolve() }) }
function message(iframe: HTMLIFrameElement, value: object, origin = 'https://embed.diagrams.net', source: MessageEventSource | null = iframe.contentWindow) {
  fireEvent(window, new MessageEvent('message', { data: JSON.stringify(value), origin, source }))
}

describe('draw.io 内嵌编辑器', () => {
  it('显示真实 draw.io iframe，初始化后发送 Host XML', async () => {
    render(<FlowchartEditor {...props} />)
    await settle()
    const iframe = screen.getByTitle('draw.io 流程图编辑器') as HTMLIFrameElement
    const post = vi.spyOn(iframe.contentWindow!, 'postMessage').mockImplementation(() => {})
    message(iframe, { event: 'init' })
    await settle()
    expect(iframe.src).toContain('https://embed.diagrams.net/')
    expect(post).toHaveBeenCalledWith(JSON.stringify({ action: 'load', xml: XML, autosave: 1, modified: 'unsavedChanges' }), 'https://embed.diagrams.net')
    expect(screen.getByRole('status').textContent).toBe('已连接')
  })

  it('只接受当前 iframe 和 draw.io origin 的自动保存消息', async () => {
    let saveBody: { document?: string } | undefined
    http.mockImplementation(async (url, init) => {
      if (url.includes('/read')) return Response.json(snapshot)
      saveBody = JSON.parse(String(init?.body)) as { document?: string }
      return Response.json({ ...snapshot, revision: 'v2', document: saveBody.document })
    })
    render(<FlowchartEditor {...props} />)
    await settle()
    const iframe = screen.getByTitle('draw.io 流程图编辑器') as HTMLIFrameElement
    vi.spyOn(iframe.contentWindow!, 'postMessage').mockImplementation(() => {})
    message(iframe, { event: 'init' })
    await settle()
    const next = '<mxfile><diagram><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="n" value="开始" vertex="1" parent="1"/></root></mxGraphModel></diagram></mxfile>'
    message(iframe, { event: 'autosave', xml: next }, 'https://evil.invalid')
    message(iframe, { event: 'autosave', xml: next }, 'https://embed.diagrams.net', null)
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
