import { constants } from 'node:fs'
import { lstat, mkdir, open } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { join } from 'node:path'

const BLOCK = 512
const decoder = new TextDecoder('utf-8', { fatal: true })

function field(header: Buffer, start: number, length: number): string {
  const bytes = header.subarray(start, start + length)
  const end = bytes.indexOf(0)
  return decoder.decode(end < 0 ? bytes : bytes.subarray(0, end))
}

function octal(header: Buffer, start: number, length: number): number {
  const raw = field(header, start, length).trim()
  if (!/^[0-7]+$/.test(raw)) throw new Error('归档数字字段无效')
  const value = Number.parseInt(raw, 8)
  if (!Number.isSafeInteger(value)) throw new Error('归档数字字段超出范围')
  return value
}

function checkHeader(header: Buffer): void {
  const expected = octal(header, 148, 8)
  let actual = 0
  for (let i = 0; i < BLOCK; i++) actual += i >= 148 && i < 156 ? 32 : header.readUInt8(i)
  if (actual !== expected) throw new Error('归档文件头校验失败')
  const magic = field(header, 257, 6)
  if (magic !== 'ustar' && magic !== 'ustar ') throw new Error('不支持此归档格式')
}

function partsFromHeader(header: Buffer, directory: boolean): string[] {
  const name = field(header, 0, 100)
  const prefix = field(header, 345, 155)
  const path = prefix ? `${prefix}/${name}` : name
  if (!path || path.startsWith('/') || path.includes('\\')) throw new Error('归档路径无效')
  const parts = path.split('/')
  if (directory && parts.at(-1) === '') parts.pop()
  if (parts[0] !== 'package' || parts.some(part => !part || part === '.' || part === '..')) {
    throw new Error('归档路径越界')
  }
  if (!directory && parts.length === 1) throw new Error('归档文件路径无效')
  return parts.slice(1)
}

async function ensureDirectories(root: string, parts: string[]): Promise<string> {
  let directory = root
  for (const part of parts) {
    directory = join(directory, part)
    try {
      await mkdir(directory, { mode: 0o700 })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const stat = await lstat(directory)
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('归档目录包含不安全的文件')
    }
  }
  return directory
}

async function writeAll(file: FileHandle, chunk: Uint8Array): Promise<void> {
  let offset = 0
  while (offset < chunk.byteLength) {
    const { bytesWritten } = await file.write(chunk, offset, chunk.byteLength - offset)
    if (bytesWritten === 0) throw new Error('写入解包文件失败')
    offset += bytesWritten
  }
}

/** 只接受普通 USTAR 文件和目录；扩展头与链接必须整体拒绝。 */
export class TarReader {
  private readonly header = Buffer.alloc(BLOCK)
  private headerBytes = 0
  private zeros = 0
  private entries = 0
  private file: FileHandle | undefined
  private remaining = 0
  private padding = 0

  constructor(private readonly root: string, private readonly maxEntries: number) {}

  async feed(chunk: Uint8Array): Promise<void> {
    let offset = 0
    while (offset < chunk.byteLength) {
      if (this.zeros >= 2) {
        if (chunk.subarray(offset).some(byte => byte !== 0)) throw new Error('归档末尾包含额外数据')
        return
      }
      if (this.remaining > 0) {
        const file = this.file
        if (!file) throw new Error('归档写入状态无效')
        const count = Math.min(this.remaining, chunk.byteLength - offset)
        await writeAll(file, chunk.subarray(offset, offset + count))
        offset += count
        this.remaining -= count
        if (this.remaining === 0) {
          await file.close()
          this.file = undefined
        }
        continue
      }
      if (this.padding > 0) {
        const count = Math.min(this.padding, chunk.byteLength - offset)
        offset += count
        this.padding -= count
        continue
      }
      const count = Math.min(BLOCK - this.headerBytes, chunk.byteLength - offset)
      this.header.set(chunk.subarray(offset, offset + count), this.headerBytes)
      this.headerBytes += count
      offset += count
      if (this.headerBytes === BLOCK) {
        this.headerBytes = 0
        await this.acceptHeader()
      }
    }
  }

  private async acceptHeader(): Promise<void> {
    if (this.header.every(byte => byte === 0)) {
      this.zeros++
      return
    }
    if (this.zeros !== 0) throw new Error('归档终止标记无效')
    checkHeader(this.header)
    if (++this.entries > this.maxEntries) throw new Error('归档条目超过上限')
    const type = this.header[156]
    const isDirectory = type === 53
    if (type !== 0 && type !== 48 && !isDirectory) throw new Error('归档包含不支持的条目或链接')
    const parts = partsFromHeader(this.header, isDirectory)
    const size = octal(this.header, 124, 12)
    const mode = octal(this.header, 100, 8)
    if (isDirectory) {
      if (size !== 0) throw new Error('归档目录包含数据')
      await ensureDirectories(this.root, parts)
      return
    }
    const filename = parts.pop()
    if (!filename) throw new Error('归档文件路径无效')
    const parent = await ensureDirectories(this.root, parts)
    this.file = await open(
      join(parent, filename),
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      (mode & 0o111) ? 0o700 : 0o600,
    )
    this.remaining = size
    this.padding = (BLOCK - size % BLOCK) % BLOCK
    if (size === 0) {
      await this.file.close()
      this.file = undefined
    }
  }

  /** 完整终止标记必须在 gzip 流结束前出现。 */
  finish(): void {
    if (this.zeros < 2 || this.remaining || this.padding || this.headerBytes) throw new Error('归档内容不完整')
  }

  /** 中途失败时关闭正在写入的文件。 */
  async close(): Promise<void> {
    await this.file?.close()
    this.file = undefined
  }
}
