/** 流程图的磁盘边界：与普通笔记改名和删除共用写入队列。 */
import { constants, type Stats } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { basename, join } from 'node:path'
import {
  applyFlowchartEdits, checkFlowchart, decodeFlowchart, encodeFlowchart, FLOWCHART_MAX_BYTES, flowchartRevision,
  inspectFlowchart, isFlowchartName, newFlowchart, NOTE_FLOWCHART_SUFFIX, parseFlowchartEdits,
} from './flowchart.ts'
import { NoteConflictError, NoteNotFoundError, noteTarget, StaleNoteError, strictNoteParent, type NoteParent } from './note-path.ts'
import { safeName, sameEntry, syncDirectory, writeNoteBytes } from './private-files.ts'
import type { FlowchartDocument, FlowchartSnapshot } from './types.ts'

function fileError(error: unknown): never {
  const { code } = error as NodeJS.ErrnoException
  if (code === 'ENOENT') throw new NoteNotFoundError()
  if (code === 'ELOOP' || code === 'ENOTDIR') throw new TypeError('笔记路径无效')
  throw error
}

async function realFile(target: string): Promise<Stats> {
  const info = await lstat(target).catch(fileError)
  if (!info.isFile() || info.isSymbolicLink()) throw new TypeError('流程图不是真实笔记文件')
  return info
}

async function readFlowchartBytes(target: string): Promise<{ bytes: Buffer; info: Stats }> {
  const expected = await realFile(target)
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  const handle = await open(target, flags).catch(fileError)
  try {
    const info = await handle.stat()
    if (!info.isFile() || !sameEntry(info, expected)) throw new StaleNoteError()
    if (info.size > FLOWCHART_MAX_BYTES) throw new TypeError('draw.io 流程图超过 1 MiB')
    // 文件可在 fstat 后增长，限制从已打开句柄实际读取的字节数。
    const buffer = Buffer.allocUnsafe(FLOWCHART_MAX_BYTES + 1)
    let count = 0
    while (count < buffer.length) {
      const { bytesRead } = await handle.read(buffer, count, buffer.length - count, count)
      if (bytesRead === 0) break
      count += bytesRead
    }
    if (count > FLOWCHART_MAX_BYTES) throw new TypeError('draw.io 流程图超过 1 MiB')
    return { bytes: buffer.subarray(0, count), info }
  } finally { await handle.close() }
}

function nativeName(name: string): string {
  const leaf = safeName(name)
  const stem = isFlowchartName(leaf) ? leaf.slice(0, -NOTE_FLOWCHART_SUFFIX.length) : leaf
  return safeName(`${stem}${NOTE_FLOWCHART_SUFFIX}`)
}

interface LocatedFlowchart {
  rel: string
  parent: NoteParent
  segments: string[]
  target: string
}

/** 文件库内部的流程图存储；所有写入通过笔记存储持有的独占队列。 */
export class FlowchartNotes {
  constructor(
    private readonly root: string,
    private readonly openRoot: () => Promise<string>,
    private readonly write: <T>(action: () => Promise<T>) => Promise<T>,
  ) {}

  private async locate(path: string): Promise<LocatedFlowchart> {
    const { rel, segments, target } = noteTarget(this.root, path)
    const leaf = basename(target)
    if (!isFlowchartName(leaf)) throw new TypeError('流程图扩展名无效')
    const directories = segments.slice(0, -1)
    const parent = await strictNoteParent(await this.openRoot(), directories)
    return { rel, parent, segments: directories, target: join(parent.target, leaf) }
  }

  private async assertParent(parent: NoteParent, segments: readonly string[]): Promise<void> {
    const current = await strictNoteParent(await this.openRoot(), segments)
    if (parent.target !== current.target || !sameEntry(parent.rootInfo, current.rootInfo) || !sameEntry(parent.info, current.info)) {
      throw new NoteConflictError('笔记目录已更换')
    }
  }

  /**
   * 改名或删除前核对同一真实对象，不透过链接提交。
   * @param path - 客户端路径。
   * @param expected - 识别文件类型时获得的条目身份。
   * @returns 经核对的实际文件路径。
   */
  async confirmEntry(path: string, expected: Stats): Promise<string> {
    const { target, parent, segments } = await this.locate(path)
    if (!sameEntry(await realFile(target), expected)) throw new StaleNoteError()
    await this.assertParent(parent, segments)
    return target
  }

  /** 新建没有节点的单页 draw.io XML；画布内容由编辑器或助手随后写入。 */
  async create(name: string, directory: string = ''): Promise<{ path: string }> {
    return this.createFile(nativeName(name), directory, newFlowchart())
  }

  private async createFile(leaf: string, directory: string, document: FlowchartDocument): Promise<{ path: string }> {
    const bytes = encodeFlowchart(document)
    const segments = directory === '' ? [] : noteTarget(this.root, directory).segments
    return this.write(async () => {
      const parent = await strictNoteParent(await this.openRoot(), segments, true)
      try {
        await writeNoteBytes(join(parent.target, leaf), bytes, {
          exclusive: true, beforeCommit: () => this.assertParent(parent, segments),
        })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new NoteConflictError('笔记已存在')
        throw error
      }
      if (parent.target !== parent.root) await syncDirectory(parent.root)
      return { path: [...segments, leaf].join('/') }
    })
  }

  /** 读取磁盘字节和对应的版本；外部直接放入的文件也必须通过结构校验。 */
  async read(path: string): Promise<FlowchartSnapshot> {
    const { rel, target, parent, segments } = await this.locate(path)
    const { bytes } = await readFlowchartBytes(target)
    await this.assertParent(parent, segments)
    const document = decodeFlowchart(bytes)
    const graph = inspectFlowchart(document)
    return { path: rel, revision: flowchartRevision(bytes), document, graph }
  }

  /** 编辑器提交整份文档：先校验载荷，再在锁内核对基准并原子替换。 */
  async save(path: string, revision: string, document: unknown): Promise<FlowchartSnapshot> {
    return this.commit(path, revision, () => checkFlowchart(document))
  }

  /** 助手提交结构化操作：整批通过校验后才写入，任一操作无效都不落盘。 */
  async edit(path: string, revision: string, edits: unknown): Promise<FlowchartSnapshot> {
    const batch = parseFlowchartEdits(edits)
    return this.commit(path, revision, bytes => applyFlowchartEdits(decodeFlowchart(bytes), batch))
  }

  private async commit(
    path: string, revision: string, next: (bytes: Uint8Array) => FlowchartDocument,
  ): Promise<FlowchartSnapshot> {
    if (typeof revision !== 'string' || revision.length === 0 || revision.length > 128) throw new TypeError('流程图版本无效')
    return this.write(async () => {
      const { rel, target, parent, segments } = await this.locate(path)
      const base = await readFlowchartBytes(target)
      if (flowchartRevision(base.bytes) !== revision) throw new StaleNoteError()
      const bytes = encodeFlowchart(next(base.bytes))
      const document = decodeFlowchart(bytes)
      const graph = inspectFlowchart(document)
      await this.assertParent(parent, segments)
      await writeNoteBytes(target, bytes, { beforeCommit: async () => {
        await this.assertParent(parent, segments)
        const current = await readFlowchartBytes(target)
        if (!sameEntry(current.info, base.info) || flowchartRevision(current.bytes) !== revision) throw new StaleNoteError()
        await this.assertParent(parent, segments)
      } })
      if (parent.target !== parent.root) await syncDirectory(parent.root)
      return { path: rel, revision: flowchartRevision(bytes), document, graph }
    })
  }
}
