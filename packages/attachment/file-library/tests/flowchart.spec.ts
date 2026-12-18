/** 流程图在实际私有笔记目录中的 draw.io XML 准入、事务和预算。 */
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { chmod, lstat, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import Storage from 'coding-storage'
import { DomainFacility } from 'coding-storage-domain'
import { SqliteStorageBackend } from 'coding-storage-sqlite'
import FileLibrary, { NOTE_FLOWCHART_SUFFIX, NoteConflictError, NoteNotFoundError } from '../src/index.ts'
import { applyFlowchartEdits, decodeFlowchart, inspectFlowchart, newFlowchart } from '../src/flowchart.ts'
import type { FlowchartDocument, FlowchartEdit } from '../src/index.ts'

const contexts: Context[] = []
const homes: string[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true })
})

async function harness() {
  const home = await mkdtemp(join(tmpdir(), 'coding-file-library-flowchart-'))
  homes.push(home)
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('sqlite', new SqliteStorageBackend({ path: join(home, 'files.sqlite'), journalMode: 'wal' }))
  ctx.provide('storageDomain', new DomainFacility(ctx, { backend: 'sqlite' }))
  await ctx.plugin(FileLibrary, { root: join(home, 'files') })
  return { library: ctx.fileLibrary, root: ctx.fileLibrary.notesRootPath() }
}

function drawio(edits: readonly FlowchartEdit[] = []): FlowchartDocument {
  return edits.length === 0 ? newFlowchart() : applyFlowchartEdits(newFlowchart(), edits)
}

function graph(xml: FlowchartDocument) { return inspectFlowchart(xml) }

describe('流程图笔记文件', () => {
  it('私有新建空 draw.io 画布，进入目录树但不进入 Markdown 入口', async () => {
    const { library, root } = await harness()
    expect(NOTE_FLOWCHART_SUFFIX).toBe('.codingflowchart')
    await library.createNoteDirectory('流程')
    await chmod(join(root, '流程'), 0o755)
    const { path } = await library.createNoteFlowchart(' 上线检查.CODINGFLOWCHART ', '流程')
    expect(path).toBe('流程/上线检查.codingflowchart')
    const snapshot = await library.readNoteFlowchart(path)
    expect(snapshot.document).toMatch(/^<mxfile[ >]/u)
    expect(snapshot.graph).toEqual({ version: 1, nodes: [], edges: [] })
    expect(snapshot.revision).toMatch(/^[0-9a-f]{64}$/u)
    const tree = await library.notesTree()
    const folder = tree.find(entry => entry.name === '流程')
    expect(folder?.children?.map(entry => entry.kind)).toEqual(['flowchart'])
    expect((await lstat(join(root, path))).mode & 0o077).toBe(0)
    await expect(library.readNote(path)).rejects.toThrow('笔记扩展名无效')
  })

  it('读取并编辑 draw.io object 包装节点，保留其内部 mxCell 结构', async () => {
    const wrapped = '<mxfile><diagram><mxGraphModel><root>'
      + '<mxCell id="0"/><mxCell id="1" parent="0"/>'
      + '<object id="start" label="开始"><mxCell style="shape=ellipse;html=1" vertex="1" parent="1">'
      + '<mxGeometry x="20" y="30" width="120" height="60" as="geometry"/></mxCell></object>'
      + '<object id="end" label="结束"><mxCell style="shape=ellipse;html=1" vertex="1" parent="1">'
      + '<mxGeometry x="200" y="30" width="120" height="60" as="geometry"/></mxCell></object>'
      + '<mxCell id="edge" edge="1" parent="1" source="start" target="end">'
      + '<mxGeometry relative="1" as="geometry"/></mxCell>'
      + '</root></mxGraphModel></diagram></mxfile>'
    const graph = inspectFlowchart(wrapped)
    expect(graph.nodes.map(node => node.id)).toEqual(['start', 'end'])
    expect(graph.edges).toEqual([{ id: 'edge', from: 'start', to: 'end', text: '' }])
    const edited = applyFlowchartEdits(wrapped, [{ op: 'update_node', id: 'start', text: '启动' }])
    expect(inspectFlowchart(edited).nodes[0]?.text).toBe('启动')
    expect(edited).toContain('<object id="start" label="启动">')
  })

  it('展开 draw.io 压缩页面并拒绝多页文档', () => {
    const model = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel>'
    const encoded = deflateRawSync(Buffer.from(encodeURIComponent(model), 'utf8')).toString('base64')
    expect(inspectFlowchart(`<mxfile><diagram>${encoded}</diagram></mxfile>`)).toEqual({ version: 1, nodes: [], edges: [] })
    expect(() => decodeFlowchart(Buffer.from('<mxfile><diagram/><diagram/></mxfile>'))).toThrow('只有一个页面')
  })
  it('同名不覆盖，且拒绝越界路径与符号链接条目', async () => {
    const { library, root } = await harness()
    await library.createNoteFlowchart('同一张')
    await expect(library.createNoteFlowchart('同一张')).rejects.toThrow(NoteConflictError)
    await expect(library.createNoteFlowchart('目录', '不存在的目录')).rejects.toThrow(NoteNotFoundError)
    await writeFile(join(root, '真实.codingflowchart'), newFlowchart())
    await symlink(join(root, '真实.codingflowchart'), join(root, '链接.codingflowchart'))
    await expect(library.readNoteFlowchart('链接.codingflowchart')).rejects.toThrow(TypeError)
    await expect(library.readNoteFlowchart('../真实.codingflowchart')).rejects.toThrow('笔记路径无效')
  })

  it('读取时拒绝 JSON、DTD 和缺少 mxGraphModel 的 XML', async () => {
    const { library, root } = await harness()
    await library.createNoteFlowchart('校验')
    const target = join(root, '校验.codingflowchart')
    const write = (value: string) => writeFile(target, value)
    await write(JSON.stringify({ version: 1, nodes: [], edges: [] }))
    await expect(library.readNoteFlowchart('校验.codingflowchart')).rejects.toThrow(TypeError)
    await write('<!DOCTYPE mxfile SYSTEM "https://example.invalid/x"><mxfile/>')
    await expect(library.readNoteFlowchart('校验.codingflowchart')).rejects.toThrow(TypeError)
    await write('<mxfile><diagram name="Page-1"/></mxfile>')
    await expect(library.readNoteFlowchart('校验.codingflowchart')).rejects.toThrow(TypeError)
  })

  it('整份保存按版本提交，过期版本不覆盖他人的改动', async () => {
    const { library } = await harness()
    const { path } = await library.createNoteFlowchart('保存')
    const first = await library.readNoteFlowchart(path)
    const content = drawio([
      { op: 'add_node', id: 'start', text: '开始', shape: 'terminator', x: 40, y: 24 },
      { op: 'add_node', id: 'step', text: '提交' },
      { op: 'add_edge', id: 'e1', from: 'start', to: 'step' },
    ])
    const saved = await library.saveNoteFlowchart(path, first.revision, content)
    expect(saved.graph.nodes.map(item => item.text)).toEqual(['开始', '提交'])
    expect(saved.graph.nodes[0]).toMatchObject({ x: 40, y: 24 })
    await expect(library.saveNoteFlowchart(path, first.revision, newFlowchart())).rejects.toThrow(NoteConflictError)
    expect((await library.readNoteFlowchart(path)).graph.nodes).toHaveLength(2)
    await expect(library.saveNoteFlowchart(path, saved.revision, '<mxfile/>')).rejects.toThrow(TypeError)
  })

  it('改名保留后缀，删除只移除文件本身', async () => {
    const { library, root } = await harness()
    const { path } = await library.createNoteFlowchart('旧名')
    expect(await library.renameNote(path, '新名')).toEqual({ path: '新名.codingflowchart' })
    expect(await readdir(root)).toContain('新名.codingflowchart')
    await expect(library.renameNote('新名.codingflowchart', '改名.md')).rejects.toThrow('文件扩展名不可更改')
    await library.deleteNote('新名.codingflowchart')
    expect(await readdir(root)).not.toContain('新名.codingflowchart')
  })
})

describe('流程图 draw.io 编辑事务', () => {
  it('顺序应用助手操作，删除节点同时移除其连线', async () => {
    const { library } = await harness()
    const { path } = await library.createNoteFlowchart('编辑')
    const base = await library.readNoteFlowchart(path)
    const edits: FlowchartEdit[] = [
      { op: 'add_node', id: 'start', text: '开始', shape: 'terminator' },
      { op: 'add_node', id: 'check', text: '是否通过', shape: 'decision' },
      { op: 'add_edge', id: 'e1', from: 'start', to: 'check' },
      { op: 'add_edge', id: 'e2', from: 'check', to: 'start', text: '否' },
      { op: 'update_node', id: 'check', x: 120, y: 200 },
      { op: 'update_edge', id: 'e2', text: '退回' },
    ]
    const saved = await library.editNoteFlowchart(path, base.revision, edits)
    expect(saved.graph.nodes).toEqual([
      { id: 'start', text: '开始', shape: 'terminator', x: 80, y: 80 },
      { id: 'check', text: '是否通过', shape: 'decision', x: 120, y: 200 },
    ])
    expect(saved.graph.edges.map(edge => edge.text)).toEqual(['', '退回'])
    const removed = await library.editNoteFlowchart(path, saved.revision, [{ op: 'delete_node', id: 'check' }])
    expect(removed.graph).toEqual({ version: 1, nodes: [{ id: 'start', text: '开始', shape: 'terminator', x: 80, y: 80 }], edges: [] })
    const cleared = await library.editNoteFlowchart(path, removed.revision, [
      { op: 'add_node', id: 'later', text: '后续', x: 8, y: 8 },
      { op: 'auto_layout' },
    ])
    expect(cleared.graph.nodes).toEqual([
      { id: 'start', text: '开始', shape: 'terminator', x: 80, y: 80 },
      { id: 'later', text: '后续', shape: 'process', x: 260, y: 80 },
    ])
  })

  it('任一无效操作都不提交，包括未知节点、自连、重复方向与超量批次', async () => {
    const { library } = await harness()
    const { path } = await library.createNoteFlowchart('拒绝')
    const base = await library.readNoteFlowchart(path)
    const seeded = await library.editNoteFlowchart(path, base.revision, [
      { op: 'add_node', id: 'a', text: '甲' },
      { op: 'add_node', id: 'b', text: '乙' },
      { op: 'add_edge', id: 'e1', from: 'a', to: 'b' },
    ])
    const rejected: unknown[] = [
      [{ op: 'add_edge', from: 'a', to: 'ghost' }],
      [{ op: 'add_edge', from: 'a', to: 'a' }],
      [{ op: 'add_edge', from: 'a', to: 'b' }],
      [{ op: 'delete_node', id: 'ghost' }],
      [{ op: 'update_node', id: 'a' }],
      [{ op: 'add_node', id: 'a', text: '重复标识' }],
      [{ op: 'add_node', text: '坐标缺失', x: 1 }],
      [{ op: 'add_node', text: '坐标越界', x: 1, y: 100_001 }],
      [{ op: 'add_node', text: '未知字段', color: 'red' }],
      [{ op: 'add_node', text: '空批次' }, { op: 'bogus' }],
      [],
    ]
    for (const edits of rejected) await expect(library.editNoteFlowchart(path, seeded.revision, edits)).rejects.toThrow(TypeError)
    await expect(library.editNoteFlowchart(path, seeded.revision,
      Array.from({ length: 33 }, (_, index) => ({ op: 'add_node', text: `节点 ${index}` })))).rejects.toThrow('32')
    const unchanged = await library.readNoteFlowchart(path)
    expect(unchanged.revision).toBe(seeded.revision)
  })

  it('保留节点、连线和文字预算', async () => {
    const { library } = await harness()
    const { path } = await library.createNoteFlowchart('预算')
    let revision = (await library.readNoteFlowchart(path)).revision
    const nodes = (count: number, offset = 0) => Array.from({ length: count }, (_, index) =>
      ({ op: 'add_node' as const, id: `n${offset + index}`, text: `节点 ${offset + index}` }))
    for (const [count, offset] of [[32, 0], [32, 32], [32, 64], [32, 96], [32, 128], [32, 160], [8, 192]] as const) {
      revision = (await library.editNoteFlowchart(path, revision, nodes(count, offset))).revision
    }
    expect((await library.readNoteFlowchart(path)).graph.nodes).toHaveLength(200)
    await expect(library.editNoteFlowchart(path, revision, [{ op: 'add_node', text: '溢出' }])).rejects.toThrow('超过 200')
    const first = (await library.readNoteFlowchart(path)).graph.nodes[0]!.id
    await expect(library.editNoteFlowchart(path, revision, [{ op: 'update_node', id: first, text: '长'.repeat(201) }]))
      .rejects.toThrow('200')
    const padded = await library.editNoteFlowchart(path, revision, [{ op: 'update_node', id: first, text: '长'.repeat(200) }])
    expect(graph(padded.document).nodes[0]!.text).toBe('长'.repeat(200))
    expect((await readFile(join(library.notesRootPath(), path), 'utf8')).endsWith('\n')).toBe(true)
  })
})
