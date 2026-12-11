import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { probeManagedExecutable } from '../src/managed-probe.ts'
import { ProbeStillRunningError } from '../src/probe-error.ts'

let root: string
beforeEach(async () => { root = await mkdtemp(join(process.cwd(), 'packages/acp/managed-install/.probe-test-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

async function executable(body: string): Promise<string> {
  const path = join(root, 'fake-program')
  await writeFile(path, `#!${process.execPath}\n${body}\n`, { mode: 0o700 })
  return path
}

describe.skipIf(process.platform === 'win32')('受管程序探测', () => {
  it('拒绝版本不匹配和过量输出，不暴露进程输出', async () => {
    const wrong = await executable("process.stdout.write('unexpected-private-output')")
    await expect(probeManagedExecutable(wrong, '1.19.6', root, process.execPath)).rejects.toThrow('版本探测失败')
    const large = await executable("process.stdout.write('x'.repeat(20000))")
    await expect(probeManagedExecutable(large, '1.19.6', root, process.execPath)).rejects.toThrow('输出过大')
    expect((await readdir(root)).filter(name => name.startsWith('.probe-'))).toEqual([])
  })

  it('取消已经启动的探测并清理私有 HOME', async () => {
    const marker = join(root, 'started')
    const script = [
      "import { writeFileSync } from 'node:fs'",
      `writeFileSync(${JSON.stringify(marker)}, 'yes')`,
      'setInterval(() => {}, 1000)',
    ].join('\n')
    const path = await executable(script)
    const controller = new AbortController()
    const operation = probeManagedExecutable(path, '1.19.6', root, process.execPath, controller.signal)
    const outcome = operation.then(() => null, (error: unknown) => error)
    try {
      await vi.waitFor(async () => { expect(await readFile(marker, 'utf8')).toBe('yes') }, { timeout: 5000 })
      controller.abort()
      expect(await outcome).toMatchObject({ name: 'AbortError' })
    } finally {
      controller.abort()
      await outcome
    }
    expect((await readdir(root)).filter(name => name.startsWith('.probe-'))).toEqual([])
  }, 8000)

  it('取消时不会因直接子进程退出而遗留忽略 SIGTERM 的后代', async () => {
    const marker = join(root, 'descendant')
    const descendant = [
      "process.on('SIGTERM', () => {})",
      `require('node:fs').writeFileSync(${JSON.stringify(marker)}, String(process.pid))`,
      'setInterval(() => {}, 1000)',
    ].join(';')
    const script = [
      "import { spawn } from 'node:child_process'",
      `spawn(process.execPath, ['-e', ${JSON.stringify(descendant)}], { stdio: 'ignore' })`,
      'setInterval(() => {}, 1000)',
    ].join('\n')
    const path = await executable(script)
    const controller = new AbortController()
    const operation = probeManagedExecutable(path, '1.19.6', root, process.execPath, controller.signal)
    const outcome = operation.then(() => null, (error: unknown) => error)
    let pid: number | undefined
    let stopped = false
    try {
      await vi.waitFor(async () => {
        pid = Number(await readFile(marker, 'utf8'))
        expect(pid).toBeGreaterThan(0)
      }, { timeout: 5000 })
      controller.abort()
      expect(await outcome).toMatchObject({ name: 'AbortError' })
      expect(() => process.kill(pid as number, 0)).toThrow()
      stopped = true
    } finally {
      controller.abort()
      if (pid && !stopped) { try { process.kill(pid, 'SIGKILL') } catch { /* 后代已退出 */ } }
      await outcome
    }
    expect((await readdir(root)).filter(name => name.startsWith('.probe-'))).toEqual([])
  }, 10_000)

  it('版本探测成功也必须先结束同组后代', async () => {
    const marker = join(root, 'success-descendant')
    const descendant = [
      "process.on('SIGTERM', () => {})",
      `require('node:fs').writeFileSync(${JSON.stringify(marker)}, String(process.pid))`,
      'setInterval(() => {}, 1000)',
    ].join(';')
    const script = [
      "import { spawn } from 'node:child_process'",
      "import { existsSync } from 'node:fs'",
      `spawn(process.execPath, ['-e', ${JSON.stringify(descendant)}], { stdio: 'ignore' }).unref()`,
      'const timer = setInterval(() => {',
      `  if (existsSync(${JSON.stringify(marker)})) {`,
      "    clearInterval(timer); process.stdout.write('1.19.6\\n')",
      '  }',
      '}, 10)',
    ].join('\n')
    const path = await executable(script)
    let pid: number | undefined
    let stopped = false
    try {
      await probeManagedExecutable(path, '1.19.6', root, process.execPath)
      pid = Number(await readFile(marker, 'utf8'))
      expect(pid).toBeGreaterThan(0)
      expect(() => process.kill(pid as number, 0)).toThrow()
      stopped = true
    } finally {
      if (!pid) { try { pid = Number(await readFile(marker, 'utf8')) } catch { /* 尚未启动后代 */ } }
      if (pid && !stopped) { try { process.kill(pid, 'SIGKILL') } catch { /* 后代已退出 */ } }
    }
  }, 10_000)

  it('无法证明进程组停稳时保留探测目录并报告进程组', async () => {
    const path = await executable("process.stdout.write('1.19.6\\n')")
    const actualKill = process.kill.bind(process)
    const kill = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (signal === 0) return true
      return actualKill(pid, signal)
    })
    try {
      let failure: unknown
      try { await probeManagedExecutable(path, '1.19.6', root, process.execPath) } catch (error) { failure = error }
      expect(failure).toBeInstanceOf(ProbeStillRunningError)
      expect((failure as ProbeStillRunningError).processGroup).toBeGreaterThan(0)
      expect((await readdir(root)).filter(name => name.startsWith('.probe-'))).toHaveLength(1)
    } finally {
      kill.mockRestore()
    }
  }, 8000)

  it('在创建探测目录期间取消会清理临时目录', async () => {
    const path = await executable('setInterval(() => {}, 1000)')
    const controller = new AbortController()
    const operation = probeManagedExecutable(path, '1.19.6', root, process.execPath, controller.signal)
    controller.abort()
    await expect(operation).rejects.toMatchObject({ name: 'AbortError' })
    expect((await readdir(root)).filter(name => name.startsWith('.probe-'))).toEqual([])
  })
})
