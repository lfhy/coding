import { createHash } from 'node:crypto'
import { lstat, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createReleaseResolver,
  downloadVerifiedArchive,
  extractVerifiedArchive,
} from '../src/index.ts'
import type { VerifiedArchive } from '../src/index.ts'
import { TarReader } from '../src/tar-reader.ts'
import { tarball } from './fixtures.ts'

let root: string
const held: VerifiedArchive[] = []

beforeEach(async () => { root = await mkdtemp(join(process.cwd(), 'packages/acp/managed-install/.acp-install-test-')) })
afterEach(async () => {
  await Promise.all(held.splice(0).map(archive => archive.dispose()))
  await rm(root, { recursive: true, force: true })
})

function source(bytes: Buffer) {
  return { url: 'https://example.invalid/package.tgz', integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}` }
}

function requestUrl(input: RequestInfo | URL): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

function fakeFetch(bytes: Buffer): typeof fetch {
  return vi.fn(async () => new Response(Uint8Array.from(bytes)))
}

async function download(bytes: Buffer): Promise<VerifiedArchive> {
  const archive = await downloadVerifiedArchive(source(bytes), { directory: root, maxBytes: bytes.length, fetch: fakeFetch(bytes) })
  held.push(archive)
  return archive
}

function extract(archive: VerifiedArchive, overrides: { maxUnpackedBytes?: number; maxEntries?: number; signal?: AbortSignal } = {}) {
  return extractVerifiedArchive(archive, { directory: root, maxUnpackedBytes: 100_000, maxEntries: 50, ...overrides })
}

describe('受管发行包下载', () => {
  it('从 npm latest 元数据解析 Codex，并缓存同一 Host 生命周期的结果', async () => {
    const cliIntegrity = source(Buffer.from('cli')).integrity
    const platformIntegrity = source(Buffer.from('platform')).integrity
    const calls: string[] = []
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input)
      calls.push(url)
      if (url.endsWith('/latest')) return new Response(JSON.stringify({
        name: '@openai/codex', version: '0.177.4',
        dist: { tarball: 'https://registry.npmjs.org/@openai/codex/-/codex-0.177.4.tgz', integrity: cliIntegrity },
      }))
      return new Response(JSON.stringify({
        name: '@openai/codex', version: '0.177.4-darwin-arm64',
        dist: {
          tarball: 'https://registry.npmjs.org/@openai/codex/-/codex-0.177.4-darwin-arm64.tgz',
          integrity: platformIntegrity,
        },
      }))
    }) as typeof globalThis.fetch
    const first = await createReleaseResolver(fetch).latest('codex')
    const resolver = createReleaseResolver(fetch)
    const second = await resolver.latest('codex')
    const third = await resolver.latest('codex')
    expect(first.cli.version).toBe('0.177.4')
    expect(first.platform.version).toBe('0.177.4-darwin-arm64')
    expect(second).toEqual(third)
    expect(calls.filter(url => url.endsWith('/latest'))).toHaveLength(2)
    expect(calls.filter(url => url.endsWith('0.177.4-darwin-arm64'))).toHaveLength(2)
  })

  it('拒绝 registry 返回的非官方地址、错误包名或错误摘要', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({
      name: '@openai/other', version: '0.177.4',
      dist: { tarball: 'https://registry.npmjs.org/@openai/codex/-/codex-0.177.4.tgz', integrity: source(Buffer.from('x')).integrity },
    }))) as typeof globalThis.fetch
    await expect(createReleaseResolver(fetch).latest('codex')).rejects.toThrow('不匹配')

    const badPath = vi.fn(async (input: RequestInfo | URL) => new Response(JSON.stringify({
      name: '@openai/codex', version: requestUrl(input).endsWith('/latest') ? '0.177.4' : '0.177.4-darwin-arm64',
      dist: {
        tarball: 'https://registry.npmjs.org/elsewhere/codex-0.177.4.tgz',
        integrity: source(Buffer.from('x')).integrity,
      },
    }))) as typeof globalThis.fetch
    await expect(createReleaseResolver(badPath).latest('codex')).rejects.toThrow('地址')

    const badIntegrity = vi.fn(async (input: RequestInfo | URL) => new Response(JSON.stringify({
      name: '@openai/codex', version: requestUrl(input).endsWith('/latest') ? '0.177.4' : '0.177.4-darwin-arm64',
      dist: {
        tarball: `https://registry.npmjs.org/@openai/codex/-/${requestUrl(input).endsWith('/latest') ? 'codex-0.177.4.tgz' : 'codex-0.177.4-darwin-arm64.tgz'}`,
        integrity: 'sha512-invalid',
      },
    }))) as typeof globalThis.fetch
    await expect(createReleaseResolver(badIntegrity).latest('codex')).rejects.toThrow('不匹配')
  })

  it('在解析前限制 registry 元数据的声明和实际字节数', async () => {
    const oversizedHeader = vi.fn(async () => new Response('{}', {
      headers: { 'content-length': String(512 * 1024 + 1) },
    })) as typeof globalThis.fetch
    await expect(createReleaseResolver(oversizedHeader).latest('codex')).rejects.toThrow('大小上限')

    const oversizedBody = vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(512 * 1024))
        controller.enqueue(new Uint8Array(1))
        controller.close()
      },
    }))) as typeof globalThis.fetch
    await expect(createReleaseResolver(oversizedBody).latest('codex')).rejects.toThrow('大小上限')
  })

  it('从官方主包绑定同版本 OpenCode 平台包，并支持主动刷新与精确版本', async () => {
    let latest = '1.22.0'
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const [name = '', tag = ''] = new URL(requestUrl(input)).pathname.slice(1).split('/')
      const version = tag === 'latest' ? latest : tag
      return Response.json({
        name, version, optionalDependencies: { 'opencode-darwin-arm64': version },
        dist: { tarball: 'https://registry.npmjs.org/' + name + '/-/' + name + '-' + version + '.tgz',
          integrity: source(Buffer.from('platform')).integrity },
      })
    })
    const resolver = createReleaseResolver(fetch)
    const results = await Promise.all([resolver.latest('opencode'), resolver.latest('opencode')])
    expect(results[0]?.platform).toMatchObject({ name: 'opencode-darwin-arm64', version: latest })
    latest = '1.22.1'
    expect((await resolver.latest('opencode')).cli.version).toBe('1.22.0')
    expect(fetch).toHaveBeenCalledTimes(2)
    expect((await resolver.latest('opencode', undefined, true)).platform.version).toBe(latest)
    expect((await resolver.version('opencode', '1.21.1')).platform.version).toBe('1.21.1')
    expect((await resolver.latest('opencode')).platform.version).toBe(latest)
    for (const tag of ['latest', '../other', '1.2.3-alpha', '1.22.1-darwin-arm64', '1.0.1?x=2']) {
      await expect(resolver.version('opencode', tag)).rejects.toThrow('稳定发行版本')
    }
    expect(fetch).toHaveBeenCalledTimes(6)
  })

  it('取消共享查询的一个调用方不会中断其他调用方', async () => {
    const gate = Promise.withResolvers<undefined>()
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      await gate.promise
      init?.signal?.throwIfAborted()
      const name = requestUrl(input).endsWith('/latest') ? 'opencode-ai' : 'opencode-darwin-arm64'
      return Response.json({
        name, version: '1.23.0', optionalDependencies: { 'opencode-darwin-arm64': '1.23.0' },
        dist: { tarball: 'https://registry.npmjs.org/' + name + '/-/' + name + '-1.23.0.tgz',
          integrity: source(Buffer.from('x')).integrity },
      })
    })
    const resolver = createReleaseResolver(fetch)
    const controller = new AbortController()
    const page = resolver.latest('opencode', controller.signal)
    const install = resolver.latest('opencode')
    controller.abort()
    await expect(page).rejects.toMatchObject({ name: 'AbortError' })
    gate.resolve(undefined)
    expect((await install).cli.version).toBe('1.23.0')
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('拒绝 OpenCode 主包声明的不同版本或缺失的平台依赖', async () => {
    const fetch = vi.fn(async () => Response.json({
      name: 'opencode-ai', version: '1.20.0', optionalDependencies: { 'opencode-darwin-arm64': '1.19.0' },
      dist: { tarball: 'https://registry.npmjs.org/opencode-ai/-/opencode-ai-1.20.0.tgz',
        integrity: source(Buffer.from('x')).integrity },
    }))
    await expect(createReleaseResolver(fetch).latest('opencode')).rejects.toThrow('平台包声明')
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('通过注入的网络获取固定地址，不跟随重定向', async () => {
    const bytes = tarball([{ path: 'package/hello', data: 'ok' }])
    const fetch = fakeFetch(bytes)
    const archive = await downloadVerifiedArchive(source(bytes), { directory: root, maxBytes: bytes.length, fetch })
    held.push(archive)
    expect(fetch).toHaveBeenCalledWith('https://example.invalid/package.tgz', expect.objectContaining({ redirect: 'error', headers: { 'accept-encoding': 'identity' } }))
  })

  it('拒绝错误摘要、过大流、错误的声明长度与 HTTP 失败并清理', async () => {
    const bytes = tarball([{ path: 'package/hello', data: 'ok' }])
    await expect(downloadVerifiedArchive(source(Buffer.from('other')), { directory: root, maxBytes: bytes.length, fetch: fakeFetch(bytes) })).rejects.toThrow('完整性')
    await expect(downloadVerifiedArchive(source(bytes), { directory: root, maxBytes: bytes.length - 1, fetch: fakeFetch(bytes) })).rejects.toThrow('上限')
    const wrongLength = vi.fn(async () => new Response(Uint8Array.from(bytes), { headers: { 'content-length': String(bytes.length + 1) } })) as typeof fetch
    await expect(downloadVerifiedArchive(source(bytes), { directory: root, maxBytes: bytes.length + 1, fetch: wrongLength })).rejects.toThrow('长度')
    const failed = vi.fn(async () => new Response(null, { status: 503 })) as typeof fetch
    await expect(downloadVerifiedArchive(source(bytes), { directory: root, maxBytes: bytes.length, fetch: failed })).rejects.toThrow('503')
    await expect(downloadVerifiedArchive({ ...source(bytes), integrity: 'sha512-invalid' }, { directory: root, maxBytes: bytes.length, fetch: fakeFetch(bytes) })).rejects.toThrow('摘要')
    await expect(downloadVerifiedArchive(source(bytes), { directory: root, maxBytes: 512 * 1024 * 1024 + 1, fetch: fakeFetch(bytes) })).rejects.toThrow('上限')
    expect(await readdir(root)).toEqual([])
  })

  it('取消悬停的响应流并清理未完成的暂存', async () => {
    const controller = new AbortController()
    let started!: () => void
    const reading = new Promise<void>((resolve) => { started = resolve })
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({
      pull() { started() },
      cancel() { cancelled = true },
    })
    const fetch = vi.fn(async () => new Response(stream)) as typeof globalThis.fetch
    const operation = downloadVerifiedArchive(source(Buffer.from('x')), { directory: root, maxBytes: 10, fetch, signal: controller.signal })
    await reading
    controller.abort()
    await expect(operation).rejects.toMatchObject({ name: 'AbortError' })
    expect(cancelled).toBe(true)
    expect(await readdir(root)).toEqual([])
  })
})

describe('受管归档解包', () => {
  it('跨任意字节边界读取文件头、正文和填充', async () => {
    const directory = await mkdtemp(join(root, '.fragment-'))
    const bytes = gunzipSync(tarball([{ path: 'package/bin/tool', data: 'test'.repeat(300) }]))
    const parser = new TarReader(directory, 1)
    for (let offset = 0; offset < bytes.length; offset += 17) {
      await parser.feed(bytes.subarray(offset, offset + 17))
    }
    parser.finish()
    await parser.close()
    expect(await readFile(join(directory, 'bin/tool'), 'utf8')).toBe('test'.repeat(300))
  })

  it('解包普通文件并保留可执行权限，可重复读取后释放', async () => {
    const bytes = tarball([{ path: 'package/bin/', type: '5' }, { path: 'package/bin/tool', data: 'hello', mode: 0o755 }])
    const archive = await download(bytes)
    const first = await extract(archive)
    expect(await readFile(join(first.directory, 'bin/tool'), 'utf8')).toBe('hello')
    expect((await lstat(join(first.directory, 'bin/tool'))).mode & 0o777).toBe(0o700)
    const second = await extract(archive)
    expect(await readFile(join(second.directory, 'bin/tool'), 'utf8')).toBe('hello')
    await first.dispose()
    await second.dispose()
  })

  it.each([
    ['路径穿越', { path: 'package/../../outside', data: 'x' }],
    ['绝对路径', { path: '/package/evil', data: 'x' }],
    ['反斜杠', { path: 'package/..\\outside', data: 'x' }],
    ['符号链接', { path: 'package/link', type: '2', link: '../../outside' }],
    ['硬链接', { path: 'package/link', type: '1', link: '../../outside' }],
    ['扩展头', { path: 'package/PaxHeader', type: 'x', data: 'malicious' }],
  ])('拒绝%s并删除暂存', async (_label, entry) => {
    const archive = await download(tarball([entry]))
    await expect(extract(archive)).rejects.toThrow()
    expect((await readdir(root)).filter(name => name.startsWith('.extract-'))).toEqual([])
    await expect(lstat(join(root, 'outside'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('限制解压后字节和条目数量', async () => {
    const bytes = tarball([{ path: 'package/a', data: 'a'.repeat(5000) }, { path: 'package/b', data: 'b' }])
    const archive = await download(bytes)
    await expect(extract(archive, { maxUnpackedBytes: 1024 })).rejects.toThrow('上限')
    await expect(extract(archive, { maxEntries: 1 })).rejects.toThrow('上限')
    await expect(extract(archive, { maxEntries: 20_001 })).rejects.toThrow('上限')
    const exact = await extract(archive, { maxUnpackedBytes: gunzipSync(bytes).length, maxEntries: 2 })
    await exact.dispose()
    expect((await readdir(root)).filter(name => name.startsWith('.extract-'))).toEqual([])
  })

  it('拒绝损坏的文件头和缺少终止标记的归档', async () => {
    const original = gunzipSync(tarball([{ path: 'package/a', data: 'a' }]))
    const corrupted = Buffer.from(original)
    corrupted[0] = 120
    const badHeader = await download(gzipSync(corrupted))
    await expect(extract(badHeader)).rejects.toThrow('文件头')
    const truncated = await download(gzipSync(original.subarray(0, original.length - 1024)))
    await expect(extract(truncated)).rejects.toThrow('不完整')
  })

  it('再次校验归档内容并拒绝相同路径覆盖', async () => {
    const bytes = tarball([{ path: 'package/a', data: 'before' }])
    const archive = await download(bytes)
    const directory = (await readdir(root)).find(name => name.startsWith('.download-'))!
    await writeFile(join(root, directory, 'archive.tgz'), tarball([{ path: 'package/a', data: 'after!' }]))
    await expect(extract(archive)).rejects.toThrow('完整性')
    const duplicate = await download(tarball([{ path: 'package/a', data: 'one' }, { path: 'package/a', data: 'two' }]))
    await expect(extract(duplicate)).rejects.toThrow()
    expect((await readdir(root)).filter(name => name.startsWith('.extract-'))).toEqual([])
  })

  it('并发解包与释放不会重用同一个归档，取消时清理', async () => {
    const archive = await download(tarball([{ path: 'package/a', data: 'one' }]))
    const controller = new AbortController()
    const pending = extract(archive, { signal: controller.signal })
    await expect(extract(archive)).rejects.toThrow('正在使用')
    await expect(archive.dispose()).rejects.toThrow('正在使用')
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect((await readdir(root)).filter(name => name.startsWith('.extract-'))).toEqual([])
    await Promise.all([archive.dispose(), archive.dispose()])
    await expect(extract(archive)).rejects.toThrow('已经释放')
  })
})
