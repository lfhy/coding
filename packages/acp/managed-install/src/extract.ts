import { createHash, timingSafeEqual } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { Readable, Transform, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import { ArchiveCleanupError, collectCleanup, retryableCleanup } from './cleanup.ts'
import { acquireArchive } from './download.ts'
import type { VerifiedArchive } from './download.ts'
import { TarReader } from './tar-reader.ts'

/** 解包上限包括全部解压后的 tar 头、填充和文件内容。 */
export interface ExtractArchiveOptions {
  directory: string
  maxUnpackedBytes: number
  maxEntries: number
  signal?: AbortSignal
  onProgress?: (progress: { readonly unpackedBytes: number }) => void
}

/** 成功解包后，调用方持有暂存目录并负责释放或发布。 */
export interface ExtractedArchive {
  directory: string
  dispose(): Promise<void>
}

function positiveInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0
}

/**
 * 在独立暂存目录内解包已验证归档，并在返回前再次校验压缩数据。
 * 只接受 USTAR 普通文件和目录，拒绝链接、路径穿越及扩展格式；失败时移除暂存目录。
 * 清理失败时以 `ArchiveCleanupError` 保留原始错误与可重试清理。
 * @param archive - 由 `downloadVerifiedArchive` 返回且尚未释放的句柄。
 * @param options - 私有暂存目录、解压字节和条目上限以及取消信号。
 * @returns 暂存目录及其释放函数；不会执行或发布其中的文件。
 */
export async function extractVerifiedArchive(archive: VerifiedArchive, options: ExtractArchiveOptions): Promise<ExtractedArchive> {
  const { directory: root, maxUnpackedBytes, maxEntries, signal } = options
  if (!isAbsolute(root)) throw new Error('暂存目录必须是绝对路径')
  if (!positiveInteger(maxUnpackedBytes) || maxUnpackedBytes > 1024 * 1024 * 1024 || !positiveInteger(maxEntries) || maxEntries > 20_000) {
    throw new Error('解包上限无效')
  }
  signal?.throwIfAborted()
  const source = acquireArchive(archive)
  let directory: string | undefined
  let reader: TarReader | undefined
  let pending: Promise<void> = Promise.resolve()
  let pendingRead: Promise<unknown> = Promise.resolve()
  const cleanup = retryableCleanup([
    async () => { await reader?.close() },
    async () => { if (directory) await rm(directory, { recursive: true, force: true }) },
  ])
  try {
    directory = await mkdtemp(join(root, '.extract-'))
    const tarReader = new TarReader(directory, maxEntries)
    reader = tarReader
    const hash = createHash('sha512')
    let compressedBytes = 0
    let unpackedBytes = 0
    const verify = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        compressedBytes += chunk.length
        if (compressedBytes > source.maxBytes) {
          done(new Error('发行包超过字节上限'))
          return
        }
        hash.update(chunk)
        done(null, chunk)
      },
      flush(done) {
        if (!timingSafeEqual(hash.digest(), source.digest)) {
          done(new Error('发行包完整性校验失败'))
          return
        }
        done()
      },
    })
    const sink = new Writable({
      write(chunk: Buffer, _encoding, done) {
        unpackedBytes += chunk.length
        if (unpackedBytes > maxUnpackedBytes) {
          done(new Error('解压内容超过字节上限'))
          return
        }
        options.onProgress?.({ unpackedBytes })
        pending = tarReader.feed(chunk)
        pending.then(
          () => { done() },
          (error: unknown) => { done(error instanceof Error ? error : new Error(String(error))) },
        )
      },
    })
    // pipeline 失败时会销毁输入流；不要让它关闭可重试的归档句柄。
    const input = Readable.from((async function* () {
      let position = 0
      while (true) {
        const buffer = Buffer.allocUnsafe(64 * 1024)
        const operation = source.file.read(buffer, 0, buffer.length, position)
        pendingRead = operation
        const { bytesRead } = await operation
        if (!bytesRead) return
        position += bytesRead
        yield buffer.subarray(0, bytesRead)
      }
    })(), { objectMode: false })
    await pipeline(
      input,
      verify,
      createGunzip(),
      sink,
      signal ? { signal } : {},
    )
    tarReader.finish()
    signal?.throwIfAborted()
    const resultDirectory = directory
    return {
      directory: resultDirectory,
      dispose: cleanup,
    }
  } catch (error) {
    const errors: unknown[] = []
    try { await pending } catch (pendingError) { if (pendingError !== error) errors.push(pendingError) }
    try { await pendingRead } catch (readError) { if (readError !== error) errors.push(readError) }
    await collectCleanup(cleanup, errors)
    if (errors.length) throw new ArchiveCleanupError(error, errors, cleanup)
    throw error
  } finally {
    await pendingRead.catch(() => {})
    source.release()
  }
}
