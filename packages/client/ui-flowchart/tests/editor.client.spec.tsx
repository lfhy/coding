// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FlowchartEditor } from '../src/client/FlowchartEditor.tsx'
import { en, zh } from '../src/client/locales.ts'
import type { FlowchartDocument, FlowchartEdgeId, FlowchartNodeId } from '../src/client/wire.ts'

type EditorProps = Parameters<typeof FlowchartEditor>[0]
const PATH = '项目/上线流程.codingflowchart'
const id = (value: string) => value as FlowchartNodeId
const edgeId = (value: string) => value as FlowchartEdgeId
const http = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()
/** jsdom 的 SVGElement 没有指针捕获方法，测试环境补一个可断言的替身。 */
let pointerCapture = vi.fn<(pointerId: number) => void>()

const initial: FlowchartDocument = {
  version: 1,
  nodes: [
    { id: id('start'), text: '开始', shape: 'terminator' },
    { id: id('check'), text: '是否通过', shape: 'decision' },
  ],
  edges: [{ id: edgeId('e1'), from: id('start'), to: id('check'), text: '提交' }],
}

/** 一个最小的流程图 Host：读写共用同一份状态，保存时才推进版本。 */
function server(source: FlowchartDocument = initial) {
  const state = {
    document: source,
    revision: 'v1',
    saves: [] as { revision: string; document: FlowchartDocument }[],
    failure: undefined as 'failed' | 'missing' | undefined,
    /** 挂起读取，用于观察刷新期间的状态文案。 */
    holdReads: null as Promise<void> | null,
    /** 模拟他人写入：版本前进但不动保存计数。 */
    touch(next: FlowchartDocument) {
      state.document = next
      state.revision = `v${Number(state.revision.slice(1)) + 1}`
    },
  }
  http.mockImplementation(async (url, init) => {
    if (url.startsWith('/api/notes/flowchart/read')) {
      if (state.holdReads !== null) await state.holdReads
      if (state.failure === 'missing') return Response.json({ error: '/private/debug.json' }, { status: 404 })
      if (state.failure === 'failed') return Response.json({ error: '/private/debug.json' }, { status: 503 })
      return Response.json({ path: PATH, revision: state.revision, document: state.document })
    }
    if (!url.startsWith('/api/notes/flowchart/save')) throw new Error(`unexpected ${url}`)
    if (state.failure === 'failed') return Response.json({ error: '/private/debug.json' }, { status: 503 })
    const raw = init?.body
    if (typeof raw !== 'string') throw new Error('预期 JSON 正文')
    const body = JSON.parse(raw) as { revision: string; document: FlowchartDocument }
    state.saves.push(body)
    if (body.revision !== state.revision) return Response.json({ error: 'stale' }, { status: 409 })
    state.document = body.document
    state.revision = `v${Number(state.revision.slice(1)) + 1}`
    return Response.json({ path: PATH, revision: state.revision, document: state.document })
  })
  return state
}

function translator(dict: Readonly<Partial<Record<string, string>>>): EditorProps['t'] {
  return (key, params) => (dict[key] ?? key).replace('{name}', typeof params?.name === 'string' ? params.name : '')
}

const props: EditorProps = {
  path: PATH, shown: true, sessionId: 'notes-session' as EditorProps['sessionId'],
  useSession: vi.fn(), useSessions: vi.fn(), useWorkspaces: vi.fn(), useProjection: vi.fn(), useInput: vi.fn(),
  inputActions: { setDraft: vi.fn(), addImages: vi.fn(() => false), removeImage: vi.fn(), pruneImages: vi.fn(), submit: vi.fn() },
  t: translator(zh),
}

const canvas = () => within(screen.getByRole('region', { name: '流程图画布' }))
const toolbar = () => within(screen.getByRole('group', { name: '流程图操作' }))
const node = (name: string) => canvas().getByRole('button', { name })
const action = (name: string) => toolbar().getByRole<HTMLButtonElement>('button', { name })

async function mount(initialProps: EditorProps = props) {
  const rendered = render(<FlowchartEditor {...initialProps} />)
  await act(async () => { await Promise.resolve() })
  return rendered
}

/** 等到防抖保存完成（默认 600 ms）。 */
async function settle() {
  await act(async () => { await vi.advanceTimersByTimeAsync(600) })
}

async function poll() {
  await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
}

beforeEach(() => {
  vi.useFakeTimers()
  http.mockReset()
  pointerCapture = vi.fn<(pointerId: number) => void>()
  Object.defineProperty(SVGElement.prototype, 'setPointerCapture', {
    value: pointerCapture, configurable: true, writable: true,
  })
  vi.stubGlobal('fetch', http)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('笔记中的流程图编辑', () => {
  it('打开后绘制节点与连线，添加节点时按形状与文字整份保存', async () => {
    const state = server()
    await mount()
    expect(http.mock.calls[0]?.[0]).toBe('/api/notes/flowchart/read?path=%E9%A1%B9%E7%9B%AE%2F%E4%B8%8A%E7%BA%BF%E6%B5%81%E7%A8%8B.codingflowchart')
    // 连线画在节点下面，因此按渲染顺序先取到连线。
    expect(canvas().getAllByRole('button').map(button => button.getAttribute('aria-label')))
      .toEqual(['提交', '开始', '是否通过'])

    fireEvent.click(action('添加节点'))
    fireEvent.click(screen.getByRole('menuitem', { name: '判断' }))
    const text = screen.getByRole<HTMLInputElement>('textbox', { name: '节点文字' })
    expect(document.activeElement).toBe(text)
    fireEvent.change(text, { target: { value: '是否上线' } })
    await settle()
    expect(state.saves).toHaveLength(1)
    const saved = state.saves[0]!.document
    expect(saved.nodes.at(-1)).toMatchObject({ text: '是否上线', shape: 'decision' })
    expect(state.saves[0]!.revision).toBe('v1')
    expect(toolbar().getByRole('status').textContent).toBe('已保存')
    expect(node('是否上线')).toBeTruthy()
  })

  it('连线模式下依次点击起点与终点生成连线，重复方向给出提示', async () => {
    const state = server()
    await mount()
    fireEvent.click(action('连接节点'))
    expect(action('连接节点').getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('选择起点节点，再选择终点节点。')).toBeTruthy()
    fireEvent.click(node('是否通过'))
    fireEvent.click(node('开始'))
    await settle()
    expect(state.saves[0]!.document.edges.at(-1)).toMatchObject({ from: 'check', to: 'start' })
    // 连线模式保持开启：同向再次连接会被界面拦下，不会产生空保存。
    fireEvent.click(node('开始'))
    fireEvent.click(node('是否通过'))
    expect(screen.getByText('这两个节点已经有连线。')).toBeTruthy()
    expect(state.saves).toHaveLength(1)
  })

  it('拖动节点写入手动坐标，重新布局后清除', async () => {
    const state = server()
    await mount()
    const target = node('开始')
    fireEvent.pointerDown(target, { button: 0, clientX: 100, clientY: 100, pointerId: 1 })
    fireEvent.pointerMove(target, { clientX: 160, clientY: 180, pointerId: 1 })
    fireEvent.pointerUp(target, { pointerId: 1 })
    await settle()
    const moved = state.saves[0]!.document.nodes[0]!
    expect(moved).toMatchObject({ id: 'start' })
    expect(typeof moved.x).toBe('number')
    expect(typeof moved.y).toBe('number')
    expect(moved.y).toBeGreaterThan(0)
    fireEvent.click(action('重新布局'))
    await settle()
    expect(state.saves[1]!.document.nodes[0]).toEqual({ id: id('start'), text: '开始', shape: 'terminator' })
  })

  it('删除节点时同时删除它的连线', async () => {
    const state = server()
    await mount()
    fireEvent.pointerDown(node('是否通过'), { button: 0, clientX: 10, clientY: 10, pointerId: 1 })
    fireEvent.click(screen.getByRole('button', { name: '删除节点' }))
    await settle()
    expect(state.saves[0]!.document.nodes.map(item => item.id)).toEqual([id('start')])
    expect(state.saves[0]!.document.edges).toEqual([])
    expect(canvas().queryByRole('button', { name: '是否通过' })).toBeNull()
  })

  it('选中连线后可改标签或删除', async () => {
    const state = server()
    await mount()
    fireEvent.pointerDown(canvas().getByRole('button', { name: '提交' }))
    const label = screen.getByRole<HTMLInputElement>('textbox', { name: '连线文字' })
    fireEvent.change(label, { target: { value: '提交申请' } })
    await settle()
    expect(state.saves[0]!.document.edges[0]?.text).toBe('提交申请')
    fireEvent.click(screen.getByRole('button', { name: '删除连线' }))
    await settle()
    expect(state.saves[1]!.document.edges).toEqual([])
  })

  it('没有未保存内容时自动接管助手写入的版本', async () => {
    const state = server()
    await mount()
    state.touch({ ...initial, nodes: [...initial.nodes, { id: id('extra'), text: '助手新增', shape: 'process' }] })
    await poll()
    expect(node('助手新增')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('有未保存改动时提示冲突，重新加载后读取最新内容', async () => {
    const state = server()
    await mount()
    fireEvent.pointerDown(node('开始'), { button: 0, clientX: 10, clientY: 10, pointerId: 1 })
    fireEvent.change(screen.getByRole('textbox', { name: '节点文字' }), { target: { value: '准备' } })
    state.touch({ ...initial, nodes: [{ ...initial.nodes[0]!, text: '外部更新' }, initial.nodes[1]!] })
    await poll()
    expect(screen.getByRole('alert').textContent).toContain('已在别处更新')
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: '重新加载' }))
    await act(async () => { await Promise.resolve() })
    expect(node('外部更新')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    // 冲突的那次写入被 Host 拒绝，磁盘内容没有被覆盖。
    expect(state.saves).toHaveLength(1)
    expect(state.document.nodes[0]?.text).toBe('外部更新')
  })

  it('保存失败时保留编辑并允许重试，文件被删除后不再显示画布', async () => {
    const state = server()
    await mount()
    fireEvent.pointerDown(node('开始'), { button: 0, clientX: 10, clientY: 10, pointerId: 1 })
    fireEvent.change(screen.getByRole('textbox', { name: '节点文字' }), { target: { value: '准备' } })
    state.failure = 'failed'
    await settle()
    expect(screen.getByRole('alert').textContent).toContain('无法保存更改')
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: '节点文字' }).value).toBe('准备')
    state.failure = undefined
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: '重试保存' }))
    await settle()
    expect(state.saves).toHaveLength(1)
    state.failure = 'missing'
    await poll()
    expect(screen.getByText('这张流程图已被删除或移走。')).toBeTruthy()
    expect(screen.queryByRole('region')).toBeNull()
    expect(screen.queryByText('/private/debug.json')).toBeNull()
  })

  it('空画布给出引导文案，隐藏时不渲染画布', async () => {
    server({ version: 1, nodes: [], edges: [] })
    const view = await mount()
    expect(screen.getByText(/画布还没有节点/u)).toBeTruthy()
    view.rerender(<FlowchartEditor {...props} shown={false} />)
    expect(screen.queryByRole('region')).toBeNull()
  })

  it('保存请求带上当前版本，过期基准不会覆盖对方的写入', async () => {
    const state = server()
    await mount()
    const target = node('是否通过')
    fireEvent.pointerDown(target, { button: 0, clientX: 10, clientY: 10, pointerId: 1 })
    fireEvent.pointerMove(target, { clientX: 40, clientY: 60, pointerId: 1 })
    fireEvent.pointerUp(target, { pointerId: 1 })
    // 保存前对方写入同一文件：本次基准过期，Host 拒绝覆盖。
    state.document = { ...initial, edges: [] }
    state.revision = 'v9'
    await settle()
    expect(state.saves[0]!.revision).not.toBe('v9')
    expect(screen.getByRole('alert').textContent).toContain('已在别处更新')
  })

  it('英语文案下仍可用菜单添加节点', async () => {
    server()
    await mount({ ...props, t: translator(en) })
    fireEvent.click(within(screen.getByRole('group', { name: 'Flowchart actions' })).getByRole('button', { name: 'Add node' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Start or end' }))
    expect(screen.getByRole('textbox', { name: 'Node text' })).toBeTruthy()
    expect(within(screen.getByRole('region', { name: 'Flowchart canvas' }))
      .getByRole('button', { name: 'Untitled node' })).toBeTruthy()
  })

  it('连线模式下再次点击起点取消选择，点击空白处清除选中', async () => {
    server()
    await mount()
    fireEvent.click(action('连接节点'))
    fireEvent.click(node('开始'))
    expect(screen.getByRole('textbox', { name: '节点文字' })).toBeTruthy()
    fireEvent.click(node('开始'))
    // 取消起点后连线模式仍在，但没有待连接的起点。
    expect(action('连接节点').getAttribute('aria-pressed')).toBe('true')
    fireEvent.pointerDown(screen.getByRole('group', { name: '流程图画布' }))
    expect(screen.queryByRole('textbox', { name: '节点文字' })).toBeNull()
  })

  it('选中节点后可以用形状菜单换形状，菜单可关闭', async () => {
    const state = server()
    await mount()
    fireEvent.pointerDown(node('是否通过'), { button: 0, clientX: 10, clientY: 10, pointerId: 1 })
    const shape = screen.getByRole('button', { name: '判断' })
    fireEvent.click(shape)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(shape)
    fireEvent.click(screen.getByRole('menuitem', { name: '输入或输出' }))
    await settle()
    expect(state.saves[0]!.document.nodes[1]?.shape).toBe('io')
    expect(screen.getByRole('button', { name: '输入或输出' })).toBeTruthy()
  })

  it('轮询失败时保留画布，手动刷新期间显示进度并接管最新内容', async () => {
    const state = server()
    await mount()
    state.failure = 'failed'
    await poll()
    expect(screen.getByText('暂时无法取得最新内容，正在重试。')).toBeTruthy()
    expect(node('开始')).toBeTruthy()

    const gate = Promise.withResolvers<null>()
    state.failure = undefined
    state.holdReads = gate.promise.then(() => undefined)
    state.touch({ ...initial, nodes: [{ ...initial.nodes[0]!, text: '外部更新' }, initial.nodes[1]!] })
    fireEvent.click(action('刷新流程图'))
    expect(toolbar().getByRole('status').textContent).toBe('正在刷新…')
    await act(async () => { gate.resolve(null) })
    expect(node('外部更新')).toBeTruthy()
  })

  it('保存进行中继续编辑时，用新版本再次提交', async () => {
    const state = server()
    const inner = http.getMockImplementation()!
    let release: (() => void) | undefined
    http.mockImplementation(async (url, init) => {
      if (url.includes('/save') && release === undefined) {
        await new Promise<void>((resolve) => { release = resolve })
      }
      return inner(url, init)
    })
    await mount()
    fireEvent.pointerDown(node('开始'), { button: 0, clientX: 10, clientY: 10, pointerId: 1 })
    const field = screen.getByRole<HTMLInputElement>('textbox', { name: '节点文字' })
    fireEvent.change(field, { target: { value: '准备' } })
    await settle()
    const saves = () => http.mock.calls.filter(call => call[0].includes('/save')).length
    expect(saves()).toBe(1)
    fireEvent.change(field, { target: { value: '准备中' } })
    await settle()
    // 第一次写入还在途中，第二次编辑不会并行发出请求。
    expect(saves()).toBe(1)
    await act(async () => { release?.() })
    await settle()
    expect(saves()).toBe(2)
    expect(state.saves[1]!.revision).toBe('v2')
    expect(state.saves[1]!.document.nodes[0]?.text).toBe('准备中')
    expect(toolbar().getByRole('status').textContent).toBe('已保存')
  })

  it('长标签截断显示，空节点与无标签连线仍有可访问名称', async () => {
    server({
      version: 1,
      nodes: [
        { id: id('a'), text: '', shape: 'io' },
        { id: id('b'), text: '甲', shape: 'terminator' },
      ],
      edges: [{ id: edgeId('e1'), from: id('a'), to: id('b'), text: '一二三四五六七八九十一二三四五' }],
    })
    await mount()
    expect(canvas().getByRole('button', { name: '未命名节点' })).toBeTruthy()
    expect(canvas().getByRole('button', { name: '一二三四五六七八九十一二三四五' })).toBeTruthy()
    expect(canvas().getByText('一二三四五六七八九十一二…')).toBeTruthy()
    server({ version: 1, nodes: [{ id: id('a'), text: '甲', shape: 'process' }, { id: id('b'), text: '乙', shape: 'process' }],
      edges: [{ id: edgeId('e1'), from: id('a'), to: id('b'), text: '' }] })
    cleanup()
    await mount()
    expect(canvas().getByRole('button', { name: '连线文字' })).toBeTruthy()
  })

  it('键盘回车选中节点与连线，再次点击加号菜单可收起', async () => {
    server()
    await mount()
    fireEvent.click(action('添加节点'))
    expect(screen.getByRole('menu')).toBeTruthy()
    fireEvent.click(action('添加节点'))
    expect(screen.queryByRole('menu')).toBeNull()

    const start = node('开始')
    start.focus()
    fireEvent.keyDown(start, { key: 'Enter' })
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: '节点文字' }).value).toBe('开始')
    const edge = canvas().getByRole('button', { name: '提交' })
    fireEvent.keyDown(edge, { key: 'a' })
    fireEvent.keyDown(edge, { key: ' ' })
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: '连线文字' }).value).toBe('提交')
    fireEvent.keyDown(start, { key: 'a' })
  })

  it('右键与连线模式下的按下不算拖动，微小位移也不写入坐标', async () => {
    const state = server()
    await mount()
    const target = node('开始')
    fireEvent.pointerDown(target, { button: 2, clientX: 10, clientY: 10, pointerId: 1 })
    fireEvent.pointerMove(target, { clientX: 90, clientY: 90, pointerId: 1 })
    await settle()
    expect(state.saves).toEqual([])

    // 指针经过节点但没有按下时不算拖动。
    fireEvent.pointerMove(target, { clientX: 90, clientY: 90, pointerId: 1 })
    fireEvent.pointerDown(target, { button: 0, clientX: 10, clientY: 10, pointerId: 1 })
    fireEvent.pointerMove(target, { clientX: 11, clientY: 11, pointerId: 1 })
    fireEvent.pointerUp(target, { pointerId: 1 })
    await settle()
    expect(state.saves).toEqual([])
  })

  it('连线模式下的按下只选中，不开始拖动', async () => {
    const state = server()
    await mount()
    fireEvent.click(action('连接节点'))
    const target = node('开始')
    fireEvent.pointerDown(target, { button: 0, clientX: 10, clientY: 10, pointerId: 1 })
    fireEvent.pointerMove(target, { clientX: 80, clientY: 80, pointerId: 1 })
    fireEvent.pointerUp(target, { pointerId: 1 })
    await settle()
    expect(state.saves).toEqual([])
    fireEvent.click(target)
    expect(screen.getByRole('textbox', { name: '节点文字' })).toBeTruthy()
  })

  it('指针捕获可用时交给节点接管，多行文字逐行绘制', async () => {
    server({
      version: 1,
      nodes: [{ id: id('a'), text: '一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十', shape: 'process' }],
      edges: [],
    })
    await mount()
    const target = node('一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十')
    fireEvent.pointerDown(target, { button: 0, clientX: 10, clientY: 10, pointerId: 7 })
    expect(pointerCapture).toHaveBeenCalledWith(7)
    expect(target.querySelectorAll('tspan')).toHaveLength(3)
    // 其它按键既不激活节点也不改动选中项。
    fireEvent.keyDown(target, { key: 'a' })
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: '节点文字' }).value)
      .toBe('一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十')
  })

  it('首次读取失败时提示可重试，并可以手动刷新恢复', async () => {
    const state = server()
    state.failure = 'failed'
    await mount()
    expect(screen.getByRole('alert').textContent).toBe('无法打开流程图，请刷新后重试。')
    expect(action('添加节点').disabled).toBe(true)
    state.failure = undefined
    fireEvent.click(action('刷新流程图'))
    await act(async () => { await Promise.resolve() })
    expect(node('开始')).toBeTruthy()
  })

  it('刷新拿到失败结果时保留当前画布，加号菜单可用 Escape 收起', async () => {
    const state = server()
    await mount()
    fireEvent.click(action('添加节点'))
    expect(screen.getByRole('menu')).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()

    state.failure = 'failed'
    fireEvent.click(action('刷新流程图'))
    await act(async () => { await Promise.resolve() })
    expect(node('开始')).toBeTruthy()
  })
})
