/**
 * 受管程序的发行来源；Codex 版本在 Host 运行时从 npm registry 解析。
 * 下载前仍必须使用 registry 返回的 HTTPS 地址和 SHA-512 摘要，不能把版本或摘要交给浏览器。
 */

export interface ArchiveRelease {
  readonly name: string
  readonly version: string
  readonly url: string
  readonly integrity: string
}

export interface CodexRelease {
  readonly cli: ArchiveRelease
  readonly platform: ArchiveRelease
}

export interface ReleaseResolver {
  latest(signal?: AbortSignal): Promise<CodexRelease>
}

export const RELEASES = Object.freeze({
  opencode: Object.freeze({
    name: 'opencode-darwin-arm64',
    version: '1.19.6',
    url: 'https://registry.npmjs.org/opencode-darwin-arm64/-/opencode-darwin-arm64-1.19.6.tgz',
    integrity: 'sha512-GZjEsOTlr/e8fUF+lsFtTJGNIyHfUZcN9+iN6uXAbsH6t1PJABZrWE+5Lu2raX7g/EUXXCCB9NJ9L0AyMcWkKA==',
  }),
} as const)

const REGISTRY_ORIGIN = 'https://registry.npmjs.org'
const CODEX_PACKAGE = '@openai/codex'
const CODEX_PACKAGE_PATH = '@openai%2Fcodex'
const CODEX_PLATFORM_SUFFIX = 'darwin-arm64'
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
  if (!response.ok || response.body === null) throw new Error(`发行元数据获取失败：HTTP ${response.status}`)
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

async function resolveCodexVersion(
  requestedVersion: string,
  fetcher: typeof globalThis.fetch,
  signal?: AbortSignal,
  metadata?: unknown,
): Promise<CodexRelease> {
  const normalizedVersion = version(requestedVersion)
  if (normalizedVersion === undefined) throw new Error('Codex 版本格式无效')
  const cliMetadata = metadata ?? await readMetadata(
    fetcher,
    `${REGISTRY_ORIGIN}/${CODEX_PACKAGE_PATH}/${normalizedVersion}`,
    signal,
  )
  const cli = parseRelease(cliMetadata, CODEX_PACKAGE, normalizedVersion)
  const platformVersion = `${normalizedVersion}-${CODEX_PLATFORM_SUFFIX}`
  const platform = parseRelease(
    await readMetadata(fetcher, `${REGISTRY_ORIGIN}/${CODEX_PACKAGE_PATH}/${platformVersion}`, signal),
    CODEX_PACKAGE,
    platformVersion,
  )
  return Object.freeze({ cli, platform })
}

/**
 * 从 npm 的 latest 标签和同版本 macOS arm64 平台包元数据解析 Codex。
 * @param fetcher - Host 注入的网络实现；不接受浏览器传入的 URL 或摘要。
 * @param signal - 可选取消信号。
 * @returns 同一 Codex 版本的主包与平台归档信息。
 */
export async function resolveLatestCodexRelease(
  fetcher: typeof globalThis.fetch = globalThis.fetch,
  signal?: AbortSignal,
): Promise<CodexRelease> {
  const latest = await readMetadata(fetcher, `${REGISTRY_ORIGIN}/${CODEX_PACKAGE_PATH}/latest`, signal)
  const latestVersion = version(record(latest)?.version)
  if (latestVersion === undefined) throw new Error('Codex latest 版本格式无效')
  return resolveCodexVersion(latestVersion, fetcher, signal, latest)
}

/**
 * 为一个 Host 生命周期缓存动态发行元数据，避免安装进度轮询重复请求 registry。
 * @param fetcher - Host 注入的网络实现。
 * @returns 可取消、带短期缓存的 Codex 发行解析器。
 */
export function createReleaseResolver(fetcher: typeof globalThis.fetch = globalThis.fetch): ReleaseResolver {
  let latestPending: Promise<CodexRelease> | undefined
  let latestCache: { release: CodexRelease; expiresAt: number } | undefined
  const remember = (release: CodexRelease): CodexRelease => {
    latestCache = { release, expiresAt: Date.now() + RELEASE_CACHE_MS }
    return release
  }
  return {
    async latest(signal) {
      signal?.throwIfAborted()
      const current = latestCache
      if (current !== undefined && current.expiresAt > Date.now()) return current.release
      if (latestPending === undefined) {
        const operation = resolveLatestCodexRelease(fetcher, signal)
        latestPending = operation
        void operation.then((release) => { remember(release) }, () => {})
          .finally(() => { if (latestPending === operation) latestPending = undefined })
      }
      const release = await latestPending
      signal?.throwIfAborted()
      return release
    },
  }
}

/** 供受管记录复核使用的 npm 版本格式判断。 */
export function isReleaseVersion(value: unknown): value is string {
  return version(value) !== undefined
}
