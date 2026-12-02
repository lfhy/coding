/** 主机列表与跨主机命令工具：主机解析、工作目录边界与结果渲染。 */
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { CallId } from 'coding-llm'
import SystemPrompt from 'coding-system-prompt'
import ToolRuntime from 'coding-tools'
import ShellExecutor from 'coding-shell'
import type { ShellExecRequest, ShellExecSpec, ShellRunResult } from 'coding-shell'
import * as ToolRemoteHost from 'coding-tool-remote-host'

/** 记录调用并返回固定结果的执行器替身。 */
class FakeShell extends ShellExecutor {
  readonly calls: ShellExecSpec[] = []
  fail = false

  resolve(request: ShellExecRequest): ShellExecSpec {
    return {
      command: request.command,
      workdir: request.workdir ?? '/home/tester',
      timeoutMs: request.timeoutMs ?? 1_000,
      stdoutMaxBytes: 65_536,
      sandboxPolicy: undefined,
      ...request.signal === undefined ? {} : { signal: request.signal },
    }
  }

  async run(spec: ShellExecSpec): Promise<ShellRunResult> {
    this.calls.push(spec)
    return {
      exitCode: this.fail ? 2 : 0,
      signal: null,
      timedOut: false,
      aborted: false,
      timeoutMs: spec.timeoutMs,
      stdout: { text: `ran ${spec.command} in ${spec.workdir}`, truncated: false },
      stderr: { text: this.fail ? 'boom' : '', truncated: false },
    }
  }

  start(): never {
    throw new Error('background runs are not part of this seam test')
  }
}

async function setup() {
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(FakeShell)
  ctx.reflect.provide('workspaceRegistry', {
    list: () => [{ id: 'ws-1', path: '/repo', title: 'Repo' }],
  })
  await ctx.plugin(ToolRemoteHost)
  const shell = ctx.shell as FakeShell
  return { ctx, shell }
}

/** 读取工具结果里的文本内容。 */
function textOf(result: { content: readonly { type: string; text?: string }[] }): string {
  const block = result.content[0]
  return block?.type === 'text' ? block.text ?? '' : ''
}

const signal = new AbortController().signal
let callNumber = 0
function call(ctx: Context, name: string, args: unknown) {
  return ctx.tools.execute({ signal, callId: CallId(`remote-host-${++callNumber}`), name, arguments: args })
}

describe('tool-remote-host', () => {
  it('lists the local host and every registered workspace', async () => {
    const { ctx } = await setup()
    const result = await call(ctx, 'remote_host_list', {})

    expect(result.content[0]).toMatchObject({ type: 'text' })
    const text = result.content[0]?.type === 'text' ? result.content[0].text : ''
    const lines = text.split('\n')
    // 首行是主机数量，其后一行一台主机，界面按同一份清单展示。
    expect(lines).toHaveLength(3)
    expect(lines[0]).toBe('2 hosts (1 local, 1 workspace)')
    expect(lines[1]).toMatch(/^local · local · Local host · /u)
    expect(lines[2]).toBe('ws-1 · workspace · Repo · /repo')
  })

  it('runs a command in a workspace and renders the bounded output', async () => {
    const { ctx, shell } = await setup()
    const result = await call(ctx, 'remote_host_exec', { host: 'ws-1', command: 'echo hi', cwd: 'docs' })

    expect(shell.calls[0]).toMatchObject({ command: 'echo hi', workdir: '/repo/docs' })
    const text = result.content[0]?.type === 'text' ? result.content[0].text : ''
    expect(text).toBe('ran echo hi in /repo/docs\nexit 0')
  })

  it('reports stderr and the exit status of a failing command', async () => {
    const { ctx, shell } = await setup()
    shell.fail = true
    const result = await call(ctx, 'remote_host_exec', { host: 'local', command: 'false' })

    const text = result.content[0]?.type === 'text' ? result.content[0].text : ''
    expect(text).toContain('stderr:\nboom')
    expect(text).toContain('exit 2')
  })

  it('rejects unknown hosts and paths outside the host root', async () => {
    const { ctx, shell } = await setup()
    const unknown = await call(ctx, 'remote_host_exec', { host: 'missing', command: 'ls' })
    expect(unknown.isError).toBe(true)
    expect(unknown.content[0]).toMatchObject({ type: 'text' })
    expect(textOf(unknown)).toContain("unknown host 'missing'")

    const escape = await call(ctx, 'remote_host_exec', { host: 'ws-1', command: 'ls', cwd: '../elsewhere' })
    expect(escape.isError).toBe(true)
    expect(textOf(escape)).toContain("cwd must stay inside host 'ws-1'")
    expect(shell.calls).toHaveLength(0)
  })

  it('bounds oversized output to the configured byte limit', async () => {
    const { ctx } = await setup()
    const long = 'x'.repeat(1_000)
    expect(ToolRemoteHost.boundText(long, 64).length).toBeLessThanOrEqual(64)
    expect(ToolRemoteHost.boundText('short', 64)).toBe('short')
    expect(ctx.tools.get('remote_host_exec')?.presentCall?.({ host: 'local', command: 'ls' }))
      .toMatchObject({ title: 'Run on local' })
  })
})
