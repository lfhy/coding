/** 只从官方 npm 元数据解析受管程序，主包与平台归档必须属于同一发行版本。 */
import type { ManagedInstallableProgram } from './installer.ts'

/** 由官方 registry 返回并校验过的归档信息。 */
export interface ArchiveRelease {
  readonly name: string
  readonly version: string
  readonly url: string
  readonly integrity: string
}

/** CLI 主包与对应的 macOS arm64 原生归档。 */
export interface ManagedRelease {
  readonly cli: ArchiveRelease
  readonly platform: ArchiveRelease
}

/** 每个程序独立解析最新发行版，用户也能明确指定官方已发布的稳定版本。 */
export interface ReleaseResolver {
  latest(program: ManagedInstallableProgram, signal?: AbortSignal, refresh?: boolean): Promise<ManagedRelease>
  version(program: ManagedInstallableProgram, version: string, signal?: AbortSignal): Promise<ManagedRelease>
}

const REGISTRY_ORIGIN = 'https://registry.npmjs.org'
const CODEX_PACKAGE = '@openai/codex'
const CODEX_PACKAGE_PATH = '@openai%2Fcodex'
const OPENCODE_PACKAGE = 'opencode-ai'
const OPENCODE_PLATFORM = 'opencode-darwin-arm64'
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u
const INTEGRITY = /^sha512-[A-Za-z0-9+/]{86}==$/u
const MAX_METADATA_BYTES = 512 * 1024
const RELEASE_CACHE_MS = 5 * 60 * 1000

type RecordValue = Record<string, unknown>

function record(value: unknown): RecordValue | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : undefined
}

function version(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= 128 && VERSION.test(value) ? value : undefined
}

function integrity(value: unknown): value is string {
  return typeof value === 'string' && INTEGRITY.test(value)
}

function registryTarball(value: unknown, name: string, expectedVersion: string): string {
  if (typeof value !== 'string' || value.length > 2048) throw new Error('发行元数据归档地址无效')
  let url: URL
  try { url = new URL(value) } catch { throw new Error('发行元数据归档地址无效') }
  if (url.origin !== REGISTRY_ORIGIN || url.protocol !== 'https:' || url.username || url.password
    || url.search || url.hash || !url.pathname.endsWith('.tgz')) {
    throw new Error('发行元数据归档地址不受信任')
  }
  const file = url.pathname.slice(url.pathname.lastIndexOf('/') + 1)
  const expectedFile = `${name.split('/').at(-1)}-${expectedVersion}.tgz`
  if (file !== expectedFile || url.pathname !== `/${name}/-/${expectedFile}`) {
    throw new Error('发行元数据归档地址与版本不匹配')
  }
  return url.toString()
}

function parseRelease(value: unknown, expectedName: string, expectedVersion: string): ArchiveRelease {
  const root = record(value)
  const dist = record(root?.dist)
  if (root?.name !== expectedName || root.version !== expectedVersion || dist === undefined || !integrity(dist.integrity)) {
    throw new Error('发行元数据与请求版本不匹配')
  }
  return Object.freeze({
    name: expectedName,
    version: expectedVersion,
    url: registryTarball(dist.tarball, expectedName, expectedVersion),
    integrity: dist.integrity,
  })
}

async function readMetadata(
  fetcher: typeof globalThis.fetch,
  url: string,
  signal?: AbortSignal,
): Promise<unknown> {
  const response = await fetcher(url, {
    redirect: 'error',
    headers: { accept: 'application/json' },
    ...(signal ? { signal } : {}),
  })
  if (!response.ok || response.body === null) {
    await response.body?.cancel().catch(() => {})
    throw new Error('发行元数据获取失败，HTTP ' + String(response.status))
  }
  const length = response.headers.get('content-length')
  if (length !== null && (!/^\d+$/u.test(length) || Number(length) > MAX_METADATA_BYTES)) {
    await response.body.cancel().catch(() => {})
    throw new Error('发行元数据超过大小上限')
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      signal?.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_METADATA_BYTES) {
        await reader.cancel().catch(() => {})
        throw new Error('发行元数据超过大小上限')
      }
      chunks.push(value)
    }
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  } finally {
    reader.releaseLock()
  }
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)) }
  catch { throw new Error('发行元数据编码无效') }
  try { return JSON.parse(text) as unknown } catch { throw new Error('发行元数据格式无效') }
}

async function resolveRelease(
  program: ManagedInstallableProgram,
  tag: string,
  fetcher: typeof globalThis.fetch,
  signal?: AbortSignal,
): Promise<ManagedRelease> {
  const codex = program === 'codex'
  const name = codex ? CODEX_PACKAGE : OPENCODE_PACKAGE
  const path = codex ? CODEX_PACKAGE_PATH : OPENCODE_PACKAGE
  const metadata = await readMetadata(fetcher, REGISTRY_ORIGIN + '/' + path + '/' + tag, signal)
  const root = record(metadata)
  const expected = tag === 'latest' ? version(root?.version) : tag
  if (!expected) throw new Error('发行版本格式无效')
  const cli = parseRelease(metadata, name, expected)
  if (!codex && record(root?.optionalDependencies)?.[OPENCODE_PLATFORM] !== expected) {
    throw new Error('OpenCode 平台包声明与请求版本不匹配')
  }
  const platformName = codex ? CODEX_PACKAGE : OPENCODE_PLATFORM
  const platformPath = codex ? CODEX_PACKAGE_PATH : OPENCODE_PLATFORM
  const platformVersion = codex ? expected + '-darwin-arm64' : expected
  const platform = parseRelease(
    await readMetadata(fetcher, REGISTRY_ORIGIN + '/' + platformPath + '/' + platformVersion, signal),
    platformName,
    platformVersion,
  )
  return Object.freeze({ cli, platform })
}

/**
 * 解析官方最新版本，按程序合并并发查询。手动刷新会跳过缓存。
 * @param fetcher 由 Host 提供的网络实现。
 * @returns 可解析最新或指定发行版本的 Host 级解析器。
 */
export function createReleaseResolver(fetcher: typeof globalThis.fetch = globalThis.fetch): ReleaseResolver {
  const pending = new Map<ManagedInstallableProgram, {
    result: Promise<ManagedRelease>
    controller: AbortController
    callers: number
  }>()
  const cache = new Map<ManagedInstallableProgram, { release: ManagedRelease; expiresAt: number }>()
  return {
    async latest(program, signal, refresh = false) {
      signal?.throwIfAborted()
      if (refresh) cache.delete(program)
      const current = cache.get(program)
      if (current && current.expiresAt > Date.now()) return current.release
      let operation = pending.get(program)
      if (!operation) {
        const controller = new AbortController()
        const result = resolveRelease(program, 'latest', fetcher, controller.signal)
        operation = { result, controller, callers: 0 }
        pending.set(program, operation)
        void result.then((release) => {
          if (!controller.signal.aborted) cache.set(program, { release, expiresAt: Date.now() + RELEASE_CACHE_MS })
        }, () => {}).finally(() => {
          if (pending.get(program)?.controller === controller) pending.delete(program)
        })
      }
      // 页面切换或取消只释放本次查询，不能中断并发的版本检查或安装。
      operation.callers++
      const cancelled = Promise.withResolvers<never>()
      const abort = (): void => { cancelled.reject(signal?.reason) }
      signal?.addEventListener('abort', abort, { once: true })
      try {
        const release = await Promise.race([operation.result, cancelled.promise])
        signal?.throwIfAborted()
        return release
      } finally {
        signal?.removeEventListener('abort', abort)
        operation.callers--
        if (operation.callers === 0 && pending.get(program) === operation) {
          pending.delete(program)
          operation.controller.abort()
        }
      }
    },
    async version(program, requested, signal) {
      signal?.throwIfAborted()
      // 只允许纯数字稳定版，避免把 dist-tag、包名、路径或平台后缀拼入 URL。
      if (requested.length > 64 || !/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u.test(requested)) {
        throw new Error('请指定完整的稳定发行版本')
      }
      return resolveRelease(program, requested, fetcher, signal)
    },
  }
}

/**
 * 校验受管回执记录的版本字段。
 * @param value 从磁盘读取的未知值。
 * @returns 是否为受支持的 npm 版本格式。
 */
export function isReleaseVersion(value: unknown): value is string {
  return version(value) !== undefined
}
