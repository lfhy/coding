import { tmpdir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { detectSystemCli } from '../src/system-cli.ts'

const fixture = vi.hoisted(() => ({ failProbeCleanup: false }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...original,
    rm: async (...args: Parameters<typeof original.rm>) => {
      if (fixture.failProbeCleanup && typeof args[0] === 'string'
        && basename(args[0]).startsWith('coding-acp-cli-')) {
        throw new Error('/private/path cleanup-secret')
      }
      await original.rm(...args)
    },
  }
})

const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
let root: string
const leftoverHomes: string[] = []

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'coding-acp-cli-test-'))
  vi.stubEnv('PATH', root)
  vi.stubEnv('CODING_TEST_SECRET', 'private-secret')
})

afterEach(async () => {
  fixture.failProbeCleanup = false
  vi.unstubAllEnvs()
  await Promise.all(leftoverHomes.splice(0).map(home => fs.rm(home, { recursive: true, force: true })))
  await fs.rm(root, { recursive: true, force: true })
})

async function fakeCli(program: 'codex' | 'opencode', body: string): Promise<void> {
  await fs.writeFile(join(root, program), `#!/usr/bin/env node\n${body}\n`, { mode: 0o700 })
}

async function readMarker(path: string): Promise<{ home: string; cwd?: string; pid?: number; mode?: number; secret?: string }> {
  return JSON.parse(await fs.readFile(path, 'utf8')) as {
    home: string
    cwd?: string
    pid?: number
    mode?: number
    secret?: string
  }
}

describe.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')('本机 CLI 探测进程', () => {
  it('在私有 HOME 和工作目录运行固定版本探测，清理目录且不继承密钥', async () => {
    const marker = join(root, 'environment.json')
    await fakeCli('codex', [
      "const fs = require('node:fs')",
      `fs.writeFileSync(${JSON.stringify(marker)}, JSON.stringify({`,
      '  home: process.env.HOME, cwd: process.cwd(),',
      '  mode: fs.statSync(process.cwd()).mode & 0o777, secret: process.env.CODING_TEST_SECRET,',
      '}))',
      "process.stdout.write('codex-cli 0.172.0\\n')",
    ].join('\n'))

    await expect(detectSystemCli('codex')).resolves.toEqual({
      program: 'codex', state: 'installed', version: '0.172.0',
    })
    const observed = await readMarker(marker)
    expect(isAbsolute(observed.home)).toBe(true)
    expect(basename(observed.cwd as string)).toBe(basename(observed.home))
    expect(observed.home).not.toBe(root)
    expect(observed.mode).toBe(0o700)
    expect(observed.secret).toBeUndefined()
    await expect(fs.access(observed.home)).rejects.toMatchObject({ code: 'ENOENT' })
  }, 8000)

  it('超量输出时拒绝版本并清理目录，不回显原始输出', async () => {
    const marker = join(root, 'oversized.json')
    await fakeCli('opencode', [
      `require('node:fs').writeFileSync(${JSON.stringify(marker)}, JSON.stringify({ home: process.env.HOME }))`,
      "process.stdout.write('private-output-secret'.repeat(2000))",
    ].join('\n'))

    const result = await detectSystemCli('opencode')
    expect(result).toEqual({ program: 'opencode', state: 'probe-failed' })
    expect(JSON.stringify(result)).not.toMatch(/private|secret/u)
    const observed = await readMarker(marker)
    await expect(fs.access(observed.home)).rejects.toMatchObject({ code: 'ENOENT' })
  }, 8000)

  it('取消时等待忽略 SIGTERM 的同组后代退出', async () => {
    const marker = join(root, 'descendant.json')
    const descendant = [
      "process.on('SIGTERM', () => {})",
      `require('node:fs').writeFileSync(${JSON.stringify(marker)}, JSON.stringify({ home: process.env.HOME, pid: process.pid }))`,
      'setInterval(() => {}, 1000)',
    ].join(';')
    await fakeCli('codex', [
      "const { spawn } = require('node:child_process')",
      `spawn(process.execPath, ['-e', ${JSON.stringify(descendant)}], { stdio: 'ignore' }).unref()`,
      'setInterval(() => {}, 1000)',
    ].join('\n'))
    const controller = new AbortController()
    const operation = detectSystemCli('codex', controller.signal)
    const outcome = operation.then(() => undefined, (error: unknown) => error)
    let observed: Awaited<ReturnType<typeof readMarker>> | undefined
    let stopped = false
    try {
      await vi.waitFor(async () => {
        observed = await readMarker(marker)
        expect(observed.pid).toBeGreaterThan(0)
      }, { timeout: 5000 })
      controller.abort(new Error('/private/path cancellation-secret'))
      const error = await outcome
      expect(error).toMatchObject({ name: 'AbortError' })
      expect(String(error)).not.toMatch(/private|secret/u)
      expect(() => process.kill(observed?.pid as number, 0)).toThrow()
      await expect(fs.access(observed?.home as string)).rejects.toMatchObject({ code: 'ENOENT' })
      stopped = true
    } finally {
      controller.abort()
      await outcome
      if (!stopped && observed?.pid !== undefined) {
        try { process.kill(observed.pid, 'SIGKILL') } catch { /* 测试后代已退出。 */ }
      }
      if (!stopped && observed?.home !== undefined) leftoverHomes.push(observed.home)
    }
  }, 10000)

  it('达到生产探测时限后终止进程并清理目录', async () => {
    const marker = join(root, 'timeout.json')
    await fakeCli('opencode', [
      `require('node:fs').writeFileSync(${JSON.stringify(marker)}, JSON.stringify({ home: process.env.HOME }))`,
      'setInterval(() => {}, 1000)',
    ].join('\n'))

    await expect(detectSystemCli('opencode')).resolves.toEqual({ program: 'opencode', state: 'probe-failed' })
    const observed = await readMarker(marker)
    await expect(fs.access(observed.home)).rejects.toMatchObject({ code: 'ENOENT' })
  }, 20000)

  it('临时目录清理失败时拒绝且不暴露路径或底层错误', async () => {
    const marker = join(root, 'cleanup.json')
    await fakeCli('codex', [
      `require('node:fs').writeFileSync(${JSON.stringify(marker)}, JSON.stringify({ home: process.env.HOME }))`,
      "process.stdout.write('codex-cli 0.172.0\\n')",
    ].join('\n'))
    fixture.failProbeCleanup = true

    const failure: unknown = await detectSystemCli('codex').catch((error: unknown) => error)
    const observed = await readMarker(marker)
    leftoverHomes.push(observed.home)
    expect(failure).toBeInstanceOf(Error)
    expect(String(failure)).not.toMatch(/private|secret|coding-acp-cli-/u)
    await expect(fs.access(observed.home)).resolves.toBeUndefined()
  }, 8000)
})
