import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ArchiveCleanupError, downloadVerifiedArchive, extractVerifiedArchive } from '../src/index.ts'
import type { VerifiedArchive } from '../src/index.ts'
import { TarReader } from '../src/tar-reader.ts'
import { tarball } from './fixtures.ts'

vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs/promises')>()
  return { ...original, open: vi.fn(original.open), rm: vi.fn(original.rm) }
})

const realFs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
let root: string
const held: VerifiedArchive[] = []

beforeEach(async () => {
  vi.mocked(fs.rm).mockClear()
  vi.mocked(fs.open).mockClear()
  root = await realFs.mkdtemp(join(process.cwd(), 'packages/acp/managed-install/.acp-cleanup-test-'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.mocked(fs.rm).mockReset().mockImplementation(realFs.rm)
  vi.mocked(fs.open).mockReset().mockImplementation(realFs.open)
  await Promise.all(held.splice(0).map(archive => archive.dispose()))
  await realFs.rm(root, { recursive: true, force: true })
})

function source(bytes: Buffer) {
  return { url: 'https://example.invalid/package.tgz', integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}` }
}

function fetchBytes(bytes: Buffer): typeof fetch {
  return vi.fn(async () => new Response(Uint8Array.from(bytes)))
}

async function download(bytes: Buffer): Promise<VerifiedArchive> {
  const archive = await downloadVerifiedArchive(source(bytes), { directory: root, maxBytes: bytes.length, fetch: fetchBytes(bytes) })
  held.push(archive)
  return archive
}

function injectClose(failFirst: boolean): { calls: () => number; failure: Error } {
  const failure = new Error('模拟 close 失败')
  let calls = 0
  vi.mocked(fs.open).mockImplementationOnce(async (path, flags, mode) => {
    const file = await realFs.open(path, flags, mode)
    const close = file.close.bind(file)
    file.close = async () => {
      calls++
      if (failFirst && calls === 1) throw failure
      await close()
    }
    return file
  })
  return { calls: () => calls, failure }
}

function waitSignal() {
  let resolve!: () => void
  let reject!: (error: Error) => void
  const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

describe('可重试的清理', () => {
  it('报告下载和解包阶段的字节进度', async () => {
    const bytes = tarball([{ path: 'package/a', data: 'a' }])
    const downloadProgress: Array<{ downloadedBytes: number; totalBytes?: number }> = []
    const archive = await downloadVerifiedArchive(source(bytes), {
      directory: root,
      maxBytes: bytes.length,
      fetch: fetchBytes(bytes),
      onProgress: (progress) => { downloadProgress.push(progress) },
    })
    held.push(archive)
    expect(downloadProgress[0]?.downloadedBytes).toBe(0)
    expect(downloadProgress.at(-1)?.downloadedBytes).toBe(bytes.length)
    const unpackProgress: number[] = []
    const extracted = await extractVerifiedArchive(archive, {
      directory: root,
      maxEntries: 5,
      maxUnpackedBytes: 10_000,
      onProgress: (progress) => { unpackProgress.push(progress.unpackedBytes) },
    })
    expect(unpackProgress.length).toBeGreaterThan(0)
    expect(unpackProgress.at(-1)).toBeGreaterThan(0)
    await extracted.dispose()
  })

  it('并发释放共享 close 失败，重试只关闭未完成的句柄', async () => {
    const close = injectClose(true)
    const archive = await download(tarball([{ path: 'package/a', data: 'a' }]))
    const results = await Promise.allSettled([archive.dispose(), archive.dispose()])
    expect(results.map(result => result.status)).toEqual(['rejected', 'rejected'])
    expect(close.calls()).toBe(1)
    expect(fs.rm).toHaveBeenCalledTimes(1)
    await expect(extractVerifiedArchive(archive, { directory: root, maxEntries: 1, maxUnpackedBytes: 10_000 })).rejects.toThrow('已经释放')
    await Promise.all([archive.dispose(), archive.dispose()])
    expect(close.calls()).toBe(2)
    expect(fs.rm).toHaveBeenCalledTimes(1)
  })

  it('删除失败后重试只删除目录，不重复关闭句柄', async () => {
    const close = injectClose(false)
    const archive = await download(tarball([{ path: 'package/a', data: 'a' }]))
    vi.mocked(fs.rm).mockRejectedValueOnce(new Error('模拟 rm 失败'))
    await expect(archive.dispose()).rejects.toBeInstanceOf(AggregateError)
    await Promise.all([archive.dispose(), archive.dispose()])
    expect(close.calls()).toBe(1)
    expect(fs.rm).toHaveBeenCalledTimes(2)
    expect(await realFs.readdir(root)).toEqual([])
  })

  it('下载失败保留完整性主错误及 close、rm 错误，允许重试清理', async () => {
    const close = injectClose(true)
    const removal = new Error('模拟 rm 失败')
    vi.mocked(fs.rm).mockRejectedValueOnce(removal)
    const bytes = tarball([{ path: 'package/a', data: 'a' }])
    let failure: unknown
    try {
      await downloadVerifiedArchive(source(Buffer.from('wrong')), { directory: root, maxBytes: bytes.length, fetch: fetchBytes(bytes) })
    } catch (error) { failure = error }
    expect(failure).toBeInstanceOf(ArchiveCleanupError)
    const cleanupError = failure as ArchiveCleanupError
    expect(cleanupError.cause).toBeInstanceOf(Error)
    expect((cleanupError.cause as Error).message).toContain('完整性')
    expect(cleanupError.cleanupErrors).toEqual([close.failure, removal])
    expect(await realFs.readdir(root)).toHaveLength(1)
    await Promise.all([cleanupError.retryCleanup(), cleanupError.retryCleanup()])
    expect(close.calls()).toBe(2)
    expect(fs.rm).toHaveBeenCalledTimes(2)
    expect(await realFs.readdir(root)).toEqual([])
  })

  it('解包失败保留主错误及 close、rm 错误，允许重试清理', async () => {
    const archive = await download(tarball([{ path: 'package/link', type: '2', link: '../outside' }]))
    const closeFailure = new Error('模拟解包 close 失败')
    const removal = new Error('模拟解包 rm 失败')
    const close = vi.spyOn(TarReader.prototype, 'close').mockRejectedValueOnce(closeFailure)
    vi.mocked(fs.rm).mockRejectedValueOnce(removal)
    let failure: unknown
    try {
      await extractVerifiedArchive(archive, { directory: root, maxEntries: 5, maxUnpackedBytes: 10_000 })
    } catch (error) { failure = error }
    expect(failure).toBeInstanceOf(ArchiveCleanupError)
    const cleanupError = failure as ArchiveCleanupError
    expect((cleanupError.cause as Error).message).toContain('链接')
    expect(cleanupError.cleanupErrors).toEqual([closeFailure, removal])
    await Promise.all([cleanupError.retryCleanup(), cleanupError.retryCleanup()])
    expect(close).toHaveBeenCalledTimes(2)
    expect((await realFs.readdir(root)).filter(name => name.startsWith('.extract-'))).toEqual([])
  })

  it('已解包目录的并发释放失败后可重试', async () => {
    const archive = await download(tarball([{ path: 'package/a', data: 'a' }]))
    const extracted = await extractVerifiedArchive(archive, { directory: root, maxEntries: 5, maxUnpackedBytes: 10_000 })
    vi.mocked(fs.rm).mockRejectedValueOnce(new Error('模拟解包 rm 失败'))
    const results = await Promise.allSettled([extracted.dispose(), extracted.dispose()])
    expect(results.map(result => result.status)).toEqual(['rejected', 'rejected'])
    expect(fs.rm).toHaveBeenCalledTimes(1)
    await extracted.dispose()
    expect(fs.rm).toHaveBeenCalledTimes(2)
    await expect(realFs.lstat(extracted.directory)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

describe('响应流取消', () => {
  it('等待异步取消完成后才释放锁和返回', async () => {
    const abort = new AbortController()
    const cancelled = waitSignal()
    const finish = waitSignal()
    const body = new ReadableStream<Uint8Array>({
      cancel() { cancelled.resolve(); return finish.promise },
    })
    const response = new Response(body)
    const fetch = vi.fn(async () => response) as typeof globalThis.fetch
    const operation = downloadVerifiedArchive(source(Buffer.from('x')), { directory: root, maxBytes: 10, fetch, signal: abort.signal })
    await vi.waitFor(() => { expect(body.locked).toBe(true) })
    abort.abort()
    await cancelled.promise
    let settled = false
    void operation.then(() => { settled = true }, () => { settled = true })
    await Promise.resolve()
    expect(settled).toBe(false)
    expect(body.locked).toBe(true)
    finish.resolve()
    await expect(operation).rejects.toMatchObject({ name: 'AbortError' })
    expect(body.locked).toBe(false)
    expect(await realFs.readdir(root)).toEqual([])
  })

  it('取消超时保留原始取消错误并报告超时，随后释放锁', async () => {
    const abort = new AbortController()
    const cancelled = waitSignal()
    const finish = waitSignal()
    const body = new ReadableStream<Uint8Array>({
      cancel() { cancelled.resolve(); return finish.promise },
    })
    const fetch = vi.fn(async () => new Response(body)) as typeof globalThis.fetch
    const operation = downloadVerifiedArchive(source(Buffer.from('x')), { directory: root, maxBytes: 10, fetch, signal: abort.signal })
    await vi.waitFor(() => { expect(body.locked).toBe(true) })
    abort.abort()
    await cancelled.promise
    let failure: unknown
    try { await operation } catch (error) { failure = error }
    expect(failure).toBeInstanceOf(ArchiveCleanupError)
    const cleanupError = failure as ArchiveCleanupError
    expect(cleanupError.cause).toMatchObject({ name: 'AbortError' })
    expect(cleanupError.cleanupErrors).toHaveLength(1)
    expect(cleanupError.cleanupErrors[0]).toBeInstanceOf(Error)
    expect((cleanupError.cleanupErrors[0] as Error).message).toContain('时限')
    expect(body.locked).toBe(false)
    expect(await realFs.readdir(root)).toEqual([])
    await cleanupError.retryCleanup()
    finish.reject(new Error('超时后的取消失败'))
    await Promise.resolve()
  }, 4000)

  it('读取器取消失败时保留原始取消及清理错误', async () => {
    const abort = new AbortController()
    const cancelError = new Error('模拟读取器取消失败')
    const body = new ReadableStream<Uint8Array>({ cancel() { return Promise.reject(cancelError) } })
    const fetch = vi.fn(async () => new Response(body)) as typeof globalThis.fetch
    const operation = downloadVerifiedArchive(source(Buffer.from('x')), { directory: root, maxBytes: 10, fetch, signal: abort.signal })
    const result = operation.then(() => null, (error: unknown) => error)
    await vi.waitFor(() => { expect(body.locked).toBe(true) })
    abort.abort()
    const failure = await result
    expect(failure).toBeInstanceOf(ArchiveCleanupError)
    const cleanupError = failure as ArchiveCleanupError
    expect(cleanupError.cause).toMatchObject({ name: 'AbortError' })
    expect(cleanupError.cleanupErrors).toEqual([cancelError])
    expect(body.locked).toBe(false)
    expect(await realFs.readdir(root)).toEqual([])
  })

  it('HTTP 失败时也等待异步响应流取消', async () => {
    const cancelled = waitSignal()
    const finish = waitSignal()
    const body = new ReadableStream<Uint8Array>({ cancel() { cancelled.resolve(); return finish.promise } })
    const fetch = vi.fn(async () => new Response(body, { status: 503 })) as typeof globalThis.fetch
    const operation = downloadVerifiedArchive(source(Buffer.from('x')), { directory: root, maxBytes: 10, fetch })
    let settled = false
    void operation.then(() => { settled = true }, () => { settled = true })
    await cancelled.promise
    await Promise.resolve()
    expect(settled).toBe(false)
    finish.resolve()
    await expect(operation).rejects.toThrow('503')
  })

  it('HTTP 失败时保留主错误及响应流取消错误', async () => {
    const cancelError = new Error('模拟流取消失败')
    const body = new ReadableStream<Uint8Array>({ cancel() { return Promise.reject(cancelError) } })
    const fetch = vi.fn(async () => new Response(body, { status: 503 })) as typeof globalThis.fetch
    let failure: unknown
    try {
      await downloadVerifiedArchive(source(Buffer.from('x')), { directory: root, maxBytes: 10, fetch })
    } catch (error) { failure = error }
    expect(failure).toBeInstanceOf(ArchiveCleanupError)
    const cleanupError = failure as ArchiveCleanupError
    expect((cleanupError.cause as Error).message).toContain('503')
    expect(cleanupError.cleanupErrors).toEqual([cancelError])
    await cleanupError.retryCleanup()
  })
})
