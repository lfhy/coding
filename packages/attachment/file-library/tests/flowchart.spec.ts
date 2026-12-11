/** 流程图在实际私有笔记目录中的准入、事务、格式与预算。 */
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { chmod, lstat, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Storage from 'coding-storage'
import { DomainFacility } from 'coding-storage-domain'
import { SqliteStorageBackend } from 'coding-storage-sqlite'
import FileLibrary, { NOTE_FLOWCHART_SUFFIX, NoteConflictError, NoteNotFoundError } from '../src/index.ts'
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
  return { library: ctx.fileLibrary, root: ctx.fileLibrary.notesRootPath(), home }
}

function node(id: string, text = id, shape: 'process' | 'decision' | 'terminator' | 'io' = 'process') {
  return { id, text, shape }
}

function documentOf(nodes: FlowchartDocument['nodes'], edges: FlowchartDocument['edges'] = []): FlowchartDocument {
  return { version: 1, nodes, edges }
}

describe('流程图笔记文件', () => {
  it('私有新建空画布，进入目录树但不进入 Markdown 入口', async () => {
    const { library, root } = await harness()
    expect(NOTE_FLOWCHART_SUFFIX).toBe('.codingflowchart')
    await library.createNoteDirectory('流程')
    await chmod(join(root, '流程'), 0o755)
    const { path } = await library.createNoteFlowchart(' 上线检查.CODINGFLOWCHART ', '流程')
    expect(path).toBe('流程/上线检查.codingflowchart')
    const snapshot = await library.readNoteFlowchart(path)
    expect(snapshot).toMatchObject({ path, document: { version: 1, nodes: [], edges: [] } })
    expect(snapshot.revision).toMatch(/^[0-9a-f]{64}$/u)
    const tree = await library.notesTree()
    const folder = tree.find(entry => entry.name === '流程')
    expect(folder?.children?.map(entry => entry.kind)).toEqual(['flowchart'])
    expect((await lstat(join(root, path))).mode & 0o077).toBe(0)
    await expect(library.readNote(path)).rejects.toThrow('笔记扩展名无效')
  })

  it('同名不覆盖，且拒绝越界路径与符号链接条目', async () => {
    const { library, root } = await harness()
    await library.createNoteFlowchart('同一张')
    await expect(library.createNoteFlowchart('同一张')).rejects.toThrow(NoteConflictError)
    await expect(library.createNoteFlowchart('目录', '不存在的目录')).rejects.toThrow(NoteNotFoundError)
    await writeFile(join(root, '真实.codingflowchart'), JSON.stringify(documentOf([node('a')])))
    await symlink(join(root, '真实.codingflowchart'), join(root, '链接.codingflowchart'))
    await expect(library.readNoteFlowchart('链接.codingflowchart')).rejects.toThrow(TypeError)
    await expect(library.readNoteFlowchart('../真实.codingflowchart')).rejects.toThrow('笔记路径无效')
  })

  it('读取时拒绝未知字段、重复标识、悬空连线、自连与重复方向', async () => {
    const { library, root } = await harness()
    await library.createNoteFlowchart('校验')
    const target = join(root, '校验.codingflowchart')
    const write = (value: unknown) => writeFile(target, JSON.stringify(value))
    await write({ version: 2, nodes: [], edges: [] })
    await expect(library.readNoteFlowchart('校验.codingflowchart')).rejects.toThrow('版本')
    await write({ version: 1, nodes: [node('a')], edges: [], extra: true })
    await expect(library.readNoteFlowchart('校验.codingflowchart')).rejects.toThrow('字段')
    await write(documentOf([node('a'), node('a')]))
    await expect(library.readNoteFlowchart('校验.codingflowchart')).rejects.toThrow('重复')
    await write(documentOf([node('a')], [{ id: 'e', from: 'a', to: 'b', text: '' }]))
    await expect(library.readNoteFlowchart('校验.codingflowchart')).rejects.toThrow('不存在')
    await write(documentOf([node('a')], [{ id: 'e', from: 'a', to: 'a', text: '' }]))
    await expect(library.readNoteFlowchart('校验.codingflowchart')).rejects.toThrow('自身')
    await write(documentOf([node('a'), node('b')], [
      { id: 'e1', from: 'a', to: 'b', text: '' },
      { id: 'e2', from: 'a', to: 'b', text: '否' },
    ]))
    await expect(library.readNoteFlowchart('校验.codingflowchart')).rejects.toThrow('重复方向')
    await write(documentOf([{ ...node('a'), x: 10 }]))
    await expect(library.readNoteFlowchart('校验.codingflowchart')).rejects.toThrow('位置')
    await write(documentOf([{ ...node('a'), shape: 'cylinder' as 'process' }]))
    await expect(library.readNoteFlowchart('校验.codingflowchart')).rejects.toThrow('形状')
  })

  it('整份保存按版本提交，过期版本不覆盖他人的改动', async () => {
    const { library } = await harness()
    const { path } = await library.createNoteFlowchart('保存')
    const first = await library.readNoteFlowchart(path)
    const saved = await library.saveNoteFlowchart(path, first.revision, documentOf(
      [{ ...node('start', '开始', 'terminator'), x: 40, y: 24 }, node('step', '提交')],
      [{ id: 'e1', from: 'start', to: 'step', text: '' }],
    ))
    expect(saved.document.nodes.map(item => item.text)).toEqual(['开始', '提交'])
    expect(saved.document.nodes[0]).toMatchObject({ x: 40, y: 24 })
    await expect(library.saveNoteFlowchart(path, first.revision, documentOf([]))).rejects.toThrow(NoteConflictError)
    expect((await library.readNoteFlowchart(path)).document.nodes).toHaveLength(2)
    await expect(library.saveNoteFlowchart(path, saved.revision, { version: 1, nodes: [{ id: '' }], edges: [] }))
      .rejects.toThrow(TypeError)
  })

  it('改名保留后缀与大小写，删除只移除文件本身', async () => {
    const { library, root } = await harness()
    const { path } = await library.createNoteFlowchart('旧名')
    expect(await library.renameNote(path, '新名')).toEqual({ path: '新名.codingflowchart' })
    expect(await readdir(root)).toContain('新名.codingflowchart')
    await expect(library.renameNote('新名.codingflowchart', '改名.md')).rejects.toThrow('文件扩展名不可更改')
    await library.deleteNote('新名.codingflowchart')
    expect(await readdir(root)).not.toContain('新名.codingflowchart')
  })
})

describe('流程图编辑事务', () => {
  it('顺序应用操作，未提供位置的节点保持自动排版，删除节点同时移除其连线', async () => {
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
    expect(saved.document.nodes).toEqual([
      { id: 'start', text: '开始', shape: 'terminator' },
      { id: 'check', text: '是否通过', shape: 'decision', x: 120, y: 200 },
    ])
    expect(saved.document.edges.map(edge => edge.text)).toEqual(['', '退回'])
    const removed = await library.editNoteFlowchart(path, saved.revision, [{ op: 'delete_node', id: 'check' }])
    expect(removed.document).toEqual(documentOf([{ id: 'start', text: '开始', shape: 'terminator' }]))
    const cleared = await library.editNoteFlowchart(path, removed.revision, [
      { op: 'add_node', id: 'later', text: '后续', x: 8, y: 8 },
      { op: 'auto_layout' },
    ])
    expect(cleared.document.nodes.every(item => item.x === undefined && item.y === undefined)).toBe(true)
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
    for (const edits of rejected) {
      await expect(library.editNoteFlowchart(path, seeded.revision, edits)).rejects.toThrow(TypeError)
    }
    await expect(library.editNoteFlowchart(path, seeded.revision,
      Array.from({ length: 65 }, (_, index) => ({ op: 'add_node', text: `节点 ${index}` })))).rejects.toThrow('64')
    const unchanged = await library.readNoteFlowchart(path)
    expect(unchanged.revision).toBe(seeded.revision)
    await expect(library.editNoteFlowchart(path, base.revision, [{ op: 'delete_node', id: 'a' }]))
      .rejects.toThrow(NoteConflictError)
  })

  it('限制单批操作数、节点与连线总数和文字长度', async () => {
    const { library } = await harness()
    const { path } = await library.createNoteFlowchart('预算')
    let revision = (await library.readNoteFlowchart(path)).revision
    const nodes = (count: number, offset = 0) =>
      Array.from({ length: count }, (_, index) => ({ op: 'add_node' as const, id: `n${offset + index}`, text: `节点 ${offset + index}` }))
    await expect(library.editNoteFlowchart(path, revision, nodes(65))).rejects.toThrow('64')
    for (const [count, offset] of [[64, 0], [64, 64], [64, 128], [8, 192]] as const) {
      revision = (await library.editNoteFlowchart(path, revision, nodes(count, offset))).revision
    }
    expect((await library.readNoteFlowchart(path)).document.nodes).toHaveLength(200)
    await expect(library.editNoteFlowchart(path, revision, [{ op: 'add_node', text: '溢出' }])).rejects.toThrow('200')
    const first = (await library.readNoteFlowchart(path)).document.nodes[0]!.id
    await expect(library.editNoteFlowchart(path, revision, [{ op: 'update_node', id: first, text: '长'.repeat(201) }]))
      .rejects.toThrow('200 个字符')
    const padded = await library.editNoteFlowchart(path, revision, [{ op: 'update_node', id: first, text: '长'.repeat(200) }])
    expect(padded.document.nodes[0]!.text).toBe('长'.repeat(200))
    revision = padded.revision
    // 同一对节点只能有一条连线，因此 200 个节点足以占满 400 条连线的预算。
    const edges = (count: number, offset: number) => Array.from({ length: count }, (_, index) => {
      const cursor = offset + index
      const from = `n${Math.floor(cursor / 199)}`
      const to = `n${cursor % 199 + (cursor % 199 >= Number(from.slice(1)) ? 1 : 0)}`
      return { op: 'add_edge' as const, from, to, text: '' }
    })
    for (const [count, offset] of [[64, 0], [64, 64], [64, 128], [64, 192], [64, 256], [64, 320], [16, 384]] as const) {
      revision = (await library.editNoteFlowchart(path, revision, edges(count, offset))).revision
    }
    expect((await library.readNoteFlowchart(path)).document.edges).toHaveLength(400)
    await expect(library.editNoteFlowchart(path, revision, [{ op: 'add_edge', from: 'n0', to: 'n198', text: '' }]))
      .rejects.toThrow('400')
    expect((await readFile(join(library.notesRootPath(), path), 'utf8')).endsWith('}\n')).toBe(true)
  })
})
