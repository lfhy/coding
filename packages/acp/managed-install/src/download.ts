import { createHash, timingSafeEqual } from 'node:crypto'
import { mkdtemp, open, rm } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { ArchiveCleanupError, beginCancellation, collectCleanup, retryableCleanup, waitForCancellation } from './cleanup.ts'

/** 调用方必须选择事先固定的发行包，不得把网络响应当成信任根。 */
export interface ArchiveSource {
  readonly url: string
  readonly integrity: string
}

/** 下载只在调用方控制的私有目录中创建临时文件。 */
export interface DownloadArchiveOptions {
  directory: string
  maxBytes: number
  fetch?: typeof globalThis.fetch
  signal?: AbortSignal
  onProgress?: (progress: { readonly downloadedBytes: number; readonly totalBytes?: number }) => void
}

/** 已校验归档由调用方持有，使用完毕后必须释放。 */
export interface VerifiedArchive {
  dispose(): Promise<void>
}

interface ArchiveState {
  file: FileHandle
  digest: Buffer
  maxBytes: number
  busy: boolean
  disposed: boolean
  cleanup: () => Promise<void>
}

const archives = new WeakMap<VerifiedArchive, ArchiveState>()
const MAX_COMPRESSED_BYTES = 512 * 1024 * 1024

function readDigest(integrity: string): Buffer {
  if (!/^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity)) throw new Error('发行包完整性摘要格式无效')
  const digest = Buffer.from(integrity.slice(7), 'base64')
  if (digest.length !== 64 || `sha512-${digest.toString('base64')}` !== integrity) throw new Error('发行包完整性摘要格式无效')
  return digest
}

function checkByteLimit(value: number): void {
  if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_COMPRESSED_BYTES) throw new Error('压缩字节上限无效')
}

async function writeAll(file: FileHandle, chunk: Uint8Array): Promise<void> {
  let offset = 0
  while (offset < chunk.byteLength) {
    const { bytesWritten } = await file.write(chunk, offset, chunk.byteLength - offset)
    if (bytesWritten === 0) throw new Error('写入归档失败')
    offset += bytesWritten
  }
}

async function rejectResponse(body: ReadableStream<Uint8Array> | null, error: Error): Promise<never> {
  if (!body) throw error
  const errors: unknown[] = []
  const cancellation = beginCancellation(() => body.cancel())
  await collectCleanup(() => waitForCancellation(cancellation), errors)
  if (errors.length) throw new ArchiveCleanupError(error, errors, async () => {})
  throw error
}

/**
 * 以流式方式下载并校验固定摘要，失败或取消时移除本次临时文件。
 * 调用方只能传入可信清单，且必须在不再使用归档时调用 `dispose`。
 * 流取消最多等待一秒；清理失败时以 `ArchiveCleanupError` 保留原始错误与可重试清理。
 * @param source - 固定的 HTTPS 地址和 SHA-512 完整性摘要。
 * @param options - 私有暂存目录、压缩字节上限、可注入的网络和取消信号。
 * @returns 只读归档句柄；解包期间不可释放。
 */
export async function downloadVerifiedArchive(source: ArchiveSource, options: DownloadArchiveOptions): Promise<VerifiedArchive> {
  const { directory: root, maxBytes, signal } = options
  const { url, integrity } = source
  if (!isAbsolute(root)) throw new Error('暂存目录必须是绝对路径')
  checkByteLimit(maxBytes)
  const digest = readDigest(integrity)
  if (new URL(url).protocol !== 'https:') throw new Error('发行包地址必须使用 HTTPS')
  signal?.throwIfAborted()

  const response = await (options.fetch ?? globalThis.fetch)(url, {
    redirect: 'error',
    headers: { 'accept-encoding': 'identity' },
    ...(signal ? { signal } : {}),
  })
  if (!response.ok || !response.body) {
    return rejectResponse(response.body, new Error(`发行包下载失败：HTTP ${response.status}`))
  }
  const length = response.headers.get('content-length')
  if (length !== null && (!/^\d+$/.test(length) || !Number.isSafeInteger(Number(length)) || Number(length) > maxBytes)) {
    return rejectResponse(response.body, new Error('发行包下载超过字节上限或长度无效'))
  }
  const totalBytes = length === null ? undefined : Number(length)
  options.onProgress?.(totalBytes === undefined
    ? { downloadedBytes: 0 }
    : { downloadedBytes: 0, totalBytes })

  let directory: string | undefined
  let file: FileHandle | undefined
  const reader = response.body.getReader()
  let readerReleased = false
  const cleanup = retryableCleanup([
    async () => { await file?.close() },
    async () => { if (directory) await rm(directory, { recursive: true, force: true }) },
    () => {
      if (!readerReleased) { reader.releaseLock(); readerReleased = true }
      return Promise.resolve()
    },
  ])
  let cancellation: Promise<void> | undefined
  const requestCancel = (): Promise<void> => {
    cancellation ??= beginCancellation(() => reader.cancel(signal?.reason))
    return cancellation
  }
  const cancelReader = (): void => { void requestCancel() }
  signal?.addEventListener('abort', cancelReader, { once: true })
  try {
    signal?.throwIfAborted()
    directory = await mkdtemp(join(root, '.download-'))
    file = await open(join(directory, 'archive.tgz'), 'wx+', 0o600)
    const hash = createHash('sha512')
    let size = 0
    while (true) {
      signal?.throwIfAborted()
      const { done, value } = await reader.read()
      signal?.throwIfAborted()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) throw new Error('发行包下载超过字节上限')
      hash.update(value)
      await writeAll(file, value)
      options.onProgress?.(totalBytes === undefined
        ? { downloadedBytes: size }
        : { downloadedBytes: size, totalBytes })
    }
    if (length !== null && size !== Number(length)) throw new Error('发行包下载长度不匹配')
    if (!timingSafeEqual(hash.digest(), digest)) throw new Error('发行包完整性校验失败')
    signal?.throwIfAborted()
    reader.releaseLock()
    readerReleased = true

    const state: ArchiveState = { file, digest, maxBytes, busy: false, disposed: false, cleanup }
    const archive: VerifiedArchive = {
      async dispose() {
        if (state.busy) throw new Error('归档正在使用，无法释放')
        state.disposed = true
        await state.cleanup()
      },
    }
    archives.set(archive, state)
    return archive
  } catch (error) {
    const errors: unknown[] = []
    await collectCleanup(() => waitForCancellation(requestCancel()), errors)
    await collectCleanup(cleanup, errors)
    if (errors.length) throw new ArchiveCleanupError(error, errors, cleanup)
    throw error
  } finally {
    signal?.removeEventListener('abort', cancelReader)
  }
}

/** 锁住归档句柄直至单次解包完成。 */
export function acquireArchive(archive: VerifiedArchive): { file: FileHandle; digest: Buffer; maxBytes: number; release(): void } {
  const state = archives.get(archive)
  if (!state || state.disposed) throw new Error('归档不存在或已经释放')
  if (state.busy) throw new Error('归档正在使用')
  state.busy = true
  return { file: state.file, digest: state.digest, maxBytes: state.maxBytes, release: () => { state.busy = false } }
}
