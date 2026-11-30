/**
 * shell 读命令作为观测来源的测试：真实本地后端 + 直接派发 `tools/result`，
 * 断言后续写入决策是否拿到该命令打印过的文件的版本基准。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { LocalFileSystem } from 'coding-fs-local'
import { FsTargetKey } from 'coding-fs'
import type { FsWriteIntent } from 'coding-fs'
import type { ToolExecution, ToolExecutionResult } from 'coding-tools'
import * as FsPolicy from 'coding-fs-observation-policy'

let dir: string
let ctx: Context
let fiber: Awaited<ReturnType<Context['plugin']>>

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dsh-fs-shell-read-'))
  await writeFile(join(dir, 'README.md'), 'hello\n')
  await mkdir(join(dir, 'docs'))
  await writeFile(join(dir, 'docs', 'NOTES.md'), 'notes\n')
  ctx = new Context()
  await ctx.plugin(LocalFileSystem, { cwd: dir })
  fiber = await ctx.plugin(FsPolicy)
})
afterEach(async () => {
  await fiber.dispose()
  await rm(dir, { recursive: true, force: true })
})

/** 一次 shell 调用；`agent.session` 同时是该观测的归属。 */
function shellExec(args: Record<string, unknown>, name = 'bash'): ToolExecution {
  return {
    name,
    arguments: args,
    agent: { session: { header: { cwd: dir } } },
    signal: new AbortController().signal,
  } as unknown as ToolExecution
}

/** 该调用之后，写这个文件的决策。 */
async function intentFor(exec: ToolExecution, path = 'README.md'): Promise<FsWriteIntent | undefined> {
  const target = await ctx.fs.resolve(path, { cwd: dir })
  return ctx.waterfall('fs/write-intent', target, exec, () => undefined)
}

/** 后端此刻报告的版本。 */
async function currentVersion(path = 'README.md'): Promise<string> {
  const target = await ctx.fs.resolve(path, { cwd: dir })
  const info = await ctx.fs.stat(target)
  if (info === undefined) throw new Error('missing fixture')
  return String(info.version)
}

/**
 * 派发一次成功的工具结果，并等到观察者把它记成已观测。
 * 观测在 `tools/result` 之后异步补齐，因此这里等状态而不是等固定时长。
 */
async function reportObserved(exec: ToolExecution, path = 'README.md'): Promise<void> {
  ctx.emit('tools/result', exec, { isError: false } as unknown as ToolExecutionResult)
  await vi.waitFor(async () => {
    expect((await intentFor(exec, path))?.kind).toBe('replaceIfVersion')
  })
}

/** 派发一次工具结果并留出观察者的运行时间；用于断言「不该产生观测」。 */
async function reportSettled(exec: ToolExecution, isError = false): Promise<void> {
  ctx.emit('tools/result', exec, { isError } as unknown as ToolExecutionResult)
  await new Promise(resolve => setTimeout(resolve, 20))
}

describe('shell 读命令算作已观测', () => {
  it('cat 之后写入按命令结束时的版本守卫', async () => {
    const exec = shellExec({ command: 'cat README.md' })
    await reportObserved(exec)
    expect(await intentFor(exec)).toEqual({ kind: 'replaceIfVersion', version: await currentVersion() })
  })

  it('head/tail 的窗口读取与 read 的窗口读取同等对待', async () => {
    const head = shellExec({ command: 'head -n 2 README.md' })
    await reportObserved(head)
    const tail = shellExec({ command: 'tail -1 README.md' })
    await reportObserved(tail)
    expect(await intentFor(tail)).toEqual({ kind: 'replaceIfVersion', version: await currentVersion() })
  })

  it('相对 workdir 以会话工作区为基准', async () => {
    const exec = shellExec({ command: 'cat NOTES.md', workdir: 'docs' })
    await reportObserved(exec, 'docs/NOTES.md')
    expect(await intentFor(exec, 'docs/NOTES.md'))
      .toEqual({ kind: 'replaceIfVersion', version: await currentVersion('docs/NOTES.md') })
  })

  it('Codex 预设改名的 exec_command 同样识别', async () => {
    const exec = shellExec({ command: 'cat README.md' }, 'exec_command')
    await reportObserved(exec)
    expect(await intentFor(exec)).toEqual({ kind: 'replaceIfVersion', version: await currentVersion() })
  })

  it('命令之后文件被改过就按陈旧版本处理，写入仍会被 CAS 拒绝', async () => {
    const exec = shellExec({ command: 'cat README.md' })
    const observed = await currentVersion()
    await reportObserved(exec)
    await writeFile(join(dir, 'README.md'), 'changed by someone else\n')
    expect(await intentFor(exec)).toEqual({ kind: 'replaceIfVersion', version: observed })
    expect(await currentVersion()).not.toBe(observed)
  })
})

describe('不构成观测的命令', () => {
  it('管道会把内容交给别的命令', async () => {
    const exec = shellExec({ command: 'cat README.md | head -1' })
    await reportSettled(exec)
    expect(await intentFor(exec)).toEqual({ kind: 'createIfAbsent' })
  })

  it('执行失败的命令', async () => {
    const exec = shellExec({ command: 'cat README.md' })
    await reportSettled(exec, true)
    expect(await intentFor(exec)).toEqual({ kind: 'createIfAbsent' })
  })

  it('后台执行：输出不在本次结果里', async () => {
    const exec = shellExec({ command: 'cat README.md', run_in_background: true })
    await reportSettled(exec)
    expect(await intentFor(exec)).toEqual({ kind: 'createIfAbsent' })
  })

  it('交互式终端同理', async () => {
    const exec = shellExec({ command: 'cat README.md', tty: true })
    await reportSettled(exec)
    expect(await intentFor(exec)).toEqual({ kind: 'createIfAbsent' })
  })

  it('不是 shell 工具的调用', async () => {
    const exec = shellExec({ command: 'cat README.md' }, 'read')
    await reportSettled(exec)
    expect(await intentFor(exec)).toEqual({ kind: 'createIfAbsent' })
  })

  it('目录不会被记成已存在的文件', async () => {
    const exec = shellExec({ command: 'cat docs' })
    await reportSettled(exec)
    expect(await intentFor(exec)).toEqual({ kind: 'createIfAbsent' })
  })
})

describe('没有 fs 服务时', () => {
  it('缺少 ctx.fs 只是少了这条来源，既不抛出也不产生观测', async () => {
    const bare = new Context()
    await bare.plugin(FsPolicy)
    const exec = {
      name: 'bash',
      arguments: { command: 'cat README.md' },
      agent: { session: {} },
      signal: new AbortController().signal,
    }
    bare.emit('tools/result', exec as unknown as ToolExecution, { isError: false } as unknown as ToolExecutionResult)
    await new Promise(resolve => setTimeout(resolve, 20))
    const target = { targetKey: FsTargetKey('/x'), displayPath: '/x' }
    expect(await bare.waterfall('fs/write-intent', target, exec, () => undefined))
      .toEqual({ kind: 'createIfAbsent' })
  })
})
