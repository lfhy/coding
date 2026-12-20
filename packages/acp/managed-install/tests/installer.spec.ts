import { execFile } from 'node:child_process'
import * as syncFs from 'node:fs'
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import * as fs from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ArchiveCleanupError, createManagedInstaller, ProbeStillRunningError } from '../src/index.ts'
import * as probe from '../src/managed-probe.ts'
import * as platform from '../src/platform.ts'
import * as managedFiles from '../src/managed-files.ts'

const fixture = vi.hoisted(() => ({ bytes: undefined as Buffer | undefined, codexBytes: undefined as Buffer | undefined }))

vi.mock('../src/platform.ts', () => ({ isSupportedPlatform: vi.fn(() => true) }))
vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs')>()
  return { ...original, renameSync: vi.fn(original.renameSync) }
})
vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs/promises')>()
  return { ...original, rename: vi.fn(original.rename), rmdir: vi.fn(original.rmdir) }
})
vi.mock('../src/managed-probe.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/managed-probe.ts')>()
  return { ...original, probeManagedExecutable: vi.fn(original.probeManagedExecutable) }
})
vi.mock('../src/managed-files.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/managed-files.ts')>()
  return { ...original, writeRecord: vi.fn(original.writeRecord) }
})
vi.mock('../src/releases.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/releases.ts')>()
  const { createHash } = await import('node:crypto')
  const { tarball } = await import('./fixtures.ts')
  const opencodeExecutable = `#!${process.execPath}\nif (process.env.CODING_TEST_SECRET || process.env.PATH || process.argv[2] !== '--version') process.exit(2)\nprocess.stdout.write('1.19.6\\n')\n`
  const codexExecutable = `#!${process.execPath}\nif (process.env.CODING_TEST_SECRET || process.argv[2] !== '--version') process.exit(2)\nprocess.stdout.write('codex-cli 0.177.4\\n')\n`
  fixture.bytes = tarball([
    { path: 'package/bin/opencode', data: opencodeExecutable, mode: 0o755 },
    { path: 'package/package.json', data: '{"name":"fake-opencode"}' },
  ])
  fixture.codexBytes = tarball([
    { path: 'package/vendor/aarch64-apple-darwin/bin/codex', data: codexExecutable, mode: 0o755 },
    { path: 'package/package.json', data: '{"name":"fake-codex"}' },
  ])
  const integrity = `sha512-${createHash('sha512').update(fixture.bytes).digest('base64')}`
  const codexIntegrity = `sha512-${createHash('sha512').update(fixture.codexBytes).digest('base64')}`
  const codexRelease = {
    cli: { name: '@openai/codex', version: '0.177.4', url: 'https://registry.npmjs.org/@openai/codex/-/codex-0.177.4.tgz', integrity },
    platform: {
      name: '@openai/codex', version: '0.177.4-darwin-arm64',
      url: 'https://registry.npmjs.org/@openai/codex/-/codex-0.177.4-darwin-arm64.tgz', integrity: codexIntegrity,
    },
  }
  const opencodeRelease = {
    cli: { name: 'opencode-ai', version: '1.19.6' },
    platform: { name: 'opencode-darwin-arm64', version: '1.19.6',
      url: 'https://registry.npmjs.org/opencode-darwin-arm64/-/opencode-darwin-arm64-1.19.6.tgz', integrity },
  }
  return {
    ...original,
    createReleaseResolver: vi.fn(() => ({
      latest: vi.fn(async (program: string) => program === 'codex' ? codexRelease : opencodeRelease),
      version: vi.fn(async (program: string) => program === 'codex' ? codexRelease : opencodeRelease),
    })),
  }
})

const realProbe = await vi.importActual<typeof import('../src/managed-probe.ts')>('../src/managed-probe.ts')
const realManagedFiles = await vi.importActual<typeof import('../src/managed-files.ts')>('../src/managed-files.ts')
const realFs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
const realSyncFs = await vi.importActual<typeof import('node:fs')>('node:fs')
let root: string
let previousSecret: string | undefined
beforeEach(async () => {
  root = await mkdtemp(join(process.cwd(), 'packages/acp/managed-install/.installer-test-'))
  previousSecret = process.env.CODING_TEST_SECRET
  process.env.CODING_TEST_SECRET = '仅测试隔离'
  vi.mocked(probe.probeManagedExecutable).mockClear()
})
afterEach(async () => {
  if (previousSecret === undefined) delete process.env.CODING_TEST_SECRET
  else process.env.CODING_TEST_SECRET = previousSecret
  vi.mocked(probe.probeManagedExecutable).mockReset().mockImplementation(realProbe.probeManagedExecutable)
  vi.mocked(managedFiles.writeRecord).mockReset().mockImplementation(realManagedFiles.writeRecord)
  vi.mocked(platform.isSupportedPlatform).mockReset().mockReturnValue(true)
  vi.mocked(fs.rename).mockReset().mockImplementation(realFs.rename)
  vi.mocked(fs.rmdir).mockReset().mockImplementation(realFs.rmdir)
  vi.mocked(syncFs.renameSync).mockReset().mockImplementation(realSyncFs.renameSync)
  await rm(root, { recursive: true, force: true })
})

function fakeFetch(): typeof fetch {
  if (!fixture.bytes || !fixture.codexBytes) throw new Error('测试归档未初始化')
  const opencodeBytes = fixture.bytes
  const codexBytes = fixture.codexBytes
  return vi.fn(async (input) => {
    const bytes = String(input).includes('codex-0.177.4-darwin-arm64') ? codexBytes : opencodeBytes
    return new Response(Uint8Array.from(bytes))
  }) as typeof fetch
}

function installer(fetch: typeof globalThis.fetch = fakeFetch()) {
  return createManagedInstaller({ root, nodePath: process.execPath, fetch })
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

async function readyPath(): Promise<string> {
  const status = await installer().install('opencode')
  if (status.state !== 'ready') throw new Error('测试安装未完成')
  return status.executable
}

async function readyCodexPath(): Promise<string> {
  const status = await installer().install('codex')
  if (status.state !== 'ready') throw new Error('测试 Codex CLI 安装未完成')
  return status.executable
}

describe('受管安装事务', () => {
  it('从固定归档安装 Codex CLI，并与 codex-acp 阻止状态分离', async () => {
    const executable = await readyCodexPath()
    expect(executable.endsWith('/vendor/aarch64-apple-darwin/bin/codex')).toBe(true)
    expect(await installer().status('codex')).toEqual({
      program: 'codex', state: 'ready', version: '0.177.4', executable,
    })
    expect(await installer().status('codex-acp')).toEqual({
      program: 'codex-acp', state: 'blocked', reason: 'unverified-runtime-closure',
    })
  })

  it('从受控归档安装，新实例重新复核并保留登录和配置', async () => {
    await mkdir(join(root, 'auth'), { mode: 0o700 })
    await mkdir(join(root, 'config'), { mode: 0o700 })
    await writeFile(join(root, 'auth', 'keep'), 'auth')
    await writeFile(join(root, 'config', 'keep'), 'config')
    const fetch = fakeFetch()
    const first = await installer(fetch).install('opencode')
    expect(first).toMatchObject({ program: 'opencode', state: 'ready', version: '1.19.6' })
    if (first.state !== 'ready') throw new Error('测试安装未完成')
    expect(first.executable.startsWith(join(root, 'apps', 'opencode', 'releases'))).toBe(true)
    expect(await readFile(first.executable, 'utf8')).toContain('1.19.6')
    const restored = await installer().status('opencode')
    expect(restored).toEqual(first)
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('opencode-darwin-arm64'), expect.anything())
    expect(await readFile(join(root, 'auth', 'keep'), 'utf8')).toBe('auth')
    expect(await readFile(join(root, 'config', 'keep'), 'utf8')).toBe('config')
  })

  it('独立 Host 进程可从磁盘记录重新复核状态', async () => {
    await readyPath()
    const entry = pathToFileURL(join(process.cwd(), 'packages/acp/managed-install/src/index.ts')).href
    const script = [
      "Object.defineProperty(process, 'platform', { value: 'darwin' })",
      "Object.defineProperty(process, 'arch', { value: 'arm64' })",
      `const { createManagedInstaller } = await import(${JSON.stringify(entry)})`,
      `const status = await createManagedInstaller({ root: ${JSON.stringify(root)}, nodePath: ${JSON.stringify(process.execPath)} }).status('opencode')`,
      'process.stdout.write(status.state)',
    ].join(';')
    const { stdout } = await promisify(execFile)(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
      cwd: process.cwd(),
      env: { HOME: root, PATH: '' },
      timeout: 10_000,
    })
    expect(stdout).toBe('ready')
  }, 15_000)

  it('更换版本指针时保留旧文件，校验失败不破坏旧版本', async () => {
    const first = await readyPath()
    const second = await readyPath()
    expect(second).not.toBe(first)
    expect(await readFile(first, 'utf8')).toContain('1.19.6')
    const bad = vi.fn(async () => new Response('损坏归档')) as typeof globalThis.fetch
    await expect(installer(bad).install('opencode')).rejects.toThrow('完整性')
    const status = await installer().status('opencode')
    expect(status).toMatchObject({ state: 'ready', executable: second })
    expect(await readdir(join(root, 'apps', 'opencode', 'releases'))).toHaveLength(2)
  })

  it('握手失败或发行版切换时保留原来的程序和活动版本', async () => {
    const previous = await readyPath()
    const verify = vi.fn(async (candidate: { executable: string; version: string }) => {
      expect(candidate.version).toBe('1.19.6')
      expect(candidate.executable).not.toBe(previous)
      throw new Error('握手失败')
    })
    await expect(installer().install('opencode', undefined, undefined, { version: '1.19.6', verify }))
      .rejects.toThrow('握手失败')
    expect(verify).toHaveBeenCalledOnce()
    await expect(installer().install('opencode', undefined, undefined, { version: '1.19.5' }))
      .rejects.toThrow('版本已经变化')
    expect(await installer().status('opencode')).toMatchObject({ state: 'ready', executable: previous })
    expect(await readdir(join(root, 'apps', 'opencode', 'releases'))).toHaveLength(1)
  })

  it('探测失败不发布候选版本', async () => {
    const previous = await readyPath()
    vi.mocked(probe.probeManagedExecutable).mockRejectedValueOnce(new Error('探测失败'))
    await expect(installer().install('opencode')).rejects.toThrow('探测失败')
    expect(await installer().status('opencode')).toMatchObject({ state: 'ready', executable: previous })
    expect(await readdir(join(root, 'apps', 'opencode', 'releases'))).toHaveLength(1)
  })

  it('无法证明探测进程停稳时保留候选和安装锁', async () => {
    const previous = await readyPath()
    const failure = new ProbeStillRunningError(12345, new Error('模拟无法停稳'))
    vi.mocked(probe.probeManagedExecutable).mockRejectedValueOnce(failure)
    await expect(installer().install('opencode')).rejects.toBe(failure)
    expect(await installer().status('opencode')).toMatchObject({ state: 'ready', executable: previous })
    expect(await readdir(join(root, 'apps', 'opencode', 'releases'))).toHaveLength(2)
    await expect(installer().install('opencode')).rejects.toThrow('需要恢复')
  })

  it('探测期间候选文件变化时不发布', async () => {
    const previous = await readyPath()
    vi.mocked(probe.probeManagedExecutable).mockImplementationOnce(async (path) => { await writeFile(path, '被替换') })
    await expect(installer().install('opencode')).rejects.toThrow('探测时发生更改')
    expect(await installer().status('opencode')).toMatchObject({ state: 'ready', executable: previous })
    expect(await readdir(join(root, 'apps', 'opencode', 'releases'))).toHaveLength(1)
  })

  it('提交指针失败时移除候选版本并保持旧版本', async () => {
    const previous = await readyPath()
    vi.mocked(syncFs.renameSync).mockImplementationOnce(() => { throw new Error('模拟提交失败') })
    await expect(installer().install('opencode')).rejects.toThrow('模拟提交失败')
    expect(await installer().status('opencode')).toMatchObject({ state: 'ready', executable: previous })
    expect(await readdir(join(root, 'apps', 'opencode', 'releases'))).toHaveLength(1)
    expect((await readdir(join(root, 'apps', 'opencode'))).filter(name => name.startsWith('.current-'))).toEqual([])
  })

  it('提交前取消不会替换当前指针', async () => {
    const previous = await readyPath()
    const entered = deferred()
    const proceed = deferred()
    const controller = new AbortController()
    vi.mocked(syncFs.renameSync).mockClear()
    vi.mocked(managedFiles.writeRecord).mockImplementationOnce(realManagedFiles.writeRecord)
      .mockImplementationOnce(async (path, value) => {
        await realManagedFiles.writeRecord(path, value)
        entered.resolve()
        await proceed.promise
      })
    const operation = installer().install('opencode', controller.signal)
    await entered.promise
    controller.abort()
    proceed.resolve()
    await expect(operation).rejects.toMatchObject({ name: 'AbortError' })
    expect(syncFs.renameSync).not.toHaveBeenCalled()
    expect(await installer().status('opencode')).toMatchObject({ state: 'ready', executable: previous })
  })

  it('同步提交开始后取消不回滚已发布版本', async () => {
    const previous = await readyPath()
    const controller = new AbortController()
    vi.mocked(syncFs.renameSync).mockImplementationOnce((from, to) => {
      controller.abort()
      realSyncFs.renameSync(from, to)
    })
    const status = await installer().install('opencode', controller.signal)
    expect(status.state).toBe('ready')
    if (status.state !== 'ready') throw new Error('测试安装未完成')
    expect(status.executable).not.toBe(previous)
    expect(await installer().status('opencode')).toEqual(status)
  })

  it('发布后锁释放失败时保留新版本并允许重试清理', async () => {
    const previous = await readyPath()
    vi.mocked(fs.rmdir).mockRejectedValueOnce(new Error('模拟锁释放失败'))
    let failure: unknown
    try { await installer().install('opencode') } catch (error) { failure = error }
    expect(failure).toBeInstanceOf(ArchiveCleanupError)
    const cleanupError = failure as ArchiveCleanupError
    expect((cleanupError.cause as Error).message).toContain('操作已完成')
    const status = await installer().status('opencode')
    expect(status.state).toBe('ready')
    if (status.state !== 'ready') throw new Error('测试安装未完成')
    expect(status.executable).not.toBe(previous)
    await expect(installer().install('opencode')).rejects.toThrow('安装操作')
    await cleanupError.retryCleanup()
    expect(await installer().status('opencode')).toEqual(status)
  })

  it('取消下载后清理候选版本并保留旧版本', async () => {
    const previous = await readyPath()
    const controller = new AbortController()
    const cancelled = deferred()
    const body = new ReadableStream<Uint8Array>({ cancel() { cancelled.resolve() } })
    const network = vi.fn(async () => new Response(body)) as typeof fetch
    const operation = installer(network).install('opencode', controller.signal)
    await vi.waitFor(() => { expect(body.locked).toBe(true) })
    controller.abort()
    await expect(operation).rejects.toMatchObject({ name: 'AbortError' })
    await cancelled.promise
    expect(await installer().status('opencode')).toMatchObject({ state: 'ready', executable: previous })
    expect(await readdir(join(root, 'apps', 'opencode', 'releases'))).toHaveLength(1)
  })

  it('同一程序并发安装冲突，同时保留可读的旧版本', async () => {
    const previous = await readyPath()
    const entered = deferred()
    const proceed = deferred()
    const bytes = fixture.bytes
    if (!bytes) throw new Error('测试归档未初始化')
    const network = vi.fn(async () => {
      entered.resolve()
      await proceed.promise
      return new Response(Uint8Array.from(bytes))
    }) as typeof fetch
    const first = installer(network).install('opencode')
    await entered.promise
    await expect(installer().install('opencode')).rejects.toThrow('安装操作')
    expect(await installer().status('opencode')).toMatchObject({ state: 'ready', executable: previous })
    proceed.resolve()
    await expect(first).resolves.toMatchObject({ state: 'ready' })
  })

  it('仅接受已发布记录，崩溃遗留锁不会被自动抢占', async () => {
    expect(await installer().status('opencode')).toEqual({ program: 'opencode', state: 'not-installed' })
    const previous = await readyPath()
    await mkdir(join(root, 'apps', 'opencode', 'releases', 'f'.repeat(32)), { mode: 0o700 })
    await mkdir(join(root, 'locks', 'opencode'), { mode: 0o700 })
    await expect(installer().install('opencode')).rejects.toThrow('需要恢复')
    expect(await installer().status('opencode')).toMatchObject({ state: 'ready', executable: previous })
  })

  it('文件被替换或记录被篡改后拒绝探测', async () => {
    const executable = await readyPath()
    const external = join(root, 'outside')
    await writeFile(external, '不应执行')
    await rm(executable)
    await symlink(external, executable)
    vi.mocked(probe.probeManagedExecutable).mockClear()
    expect(await installer().status('opencode')).toEqual({ program: 'opencode', state: 'invalid' })
    expect(probe.probeManagedExecutable).not.toHaveBeenCalled()
    await writeFile(join(root, 'apps', 'opencode', 'current.json'), '{"format":1,"release":"../../outside"}')
    expect(await installer().status('opencode')).toEqual({ program: 'opencode', state: 'invalid' })
  })

  it('已发布的普通文件内容变化后不再执行', async () => {
    const executable = await readyPath()
    await writeFile(executable, '被替换的普通文件')
    vi.mocked(probe.probeManagedExecutable).mockClear()
    expect(await installer().status('opencode')).toEqual({ program: 'opencode', state: 'invalid' })
    expect(probe.probeManagedExecutable).not.toHaveBeenCalled()
  })

  it('闭包未验证时 Codex ACP 在网络请求前关闭', async () => {
    const fetch = fakeFetch()
    expect(await installer(fetch).status('codex-acp')).toEqual({ program: 'codex-acp', state: 'blocked', reason: 'unverified-runtime-closure' })
    await expect(installer(fetch).install('codex-acp')).rejects.toThrow('依赖闭包尚未验证')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('受管根与 Node 路径必须由调用方提供绝对路径', () => {
    expect(() => createManagedInstaller({ root: '.', nodePath: process.execPath })).toThrow('绝对路径')
    expect(() => createManagedInstaller({ root, nodePath: 'node' })).toThrow('绝对路径')
  })

  it('不支持的平台在下载前拒绝安装', async () => {
    const fetch = fakeFetch()
    vi.mocked(platform.isSupportedPlatform).mockReturnValue(false)
    expect(await installer(fetch).status('opencode')).toEqual({ program: 'opencode', state: 'unsupported' })
    await expect(installer(fetch).install('opencode')).rejects.toThrow('平台')
    expect(fetch).not.toHaveBeenCalled()
  })
})
