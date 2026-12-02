/** 主机列表与跨主机命令工具：档案解析、远端目录映射与结果渲染。 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { CallId } from 'coding-llm'
import SystemPrompt from 'coding-system-prompt'
import ToolRuntime from 'coding-tools'
import ShellExecutor from 'coding-shell'
import type { ShellExecRequest, ShellExecSpec, ShellRunResult } from 'coding-shell'
import type { SandboxMode } from 'coding-sandbox'
import { REMOTE_WORKSPACE_MARKER } from 'coding-subprocess'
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
      ...request.sandboxPolicy === undefined ? {} : { sandboxPolicy: request.sandboxPolicy },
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

/** 受限执行器：声明沙箱模式，要求工具把调用方会话策略原样转交。 */
class ConfinedShell extends FakeShell {
  /** 受限执行器的能力事实。 */
  override get sandboxMode(): SandboxMode {
    return 'workspace-write'
  }
}

/** 全局主目录指向临时目录，档案与 marker 都写在里面。 */
let home = ''
const previousHome = { coding: process.env.CODING_HOME, dsh: process.env.DSH_HOME }

async function setup(options: { confined?: boolean; policy?: boolean } = {}) {
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(options.confined === true ? ConfinedShell : FakeShell)
  if (options.policy === true) {
    // 会话解析出的策略是 danger-full-access；部署默认档仍是 workspace-write，两者不能混用。
    ctx.reflect.provide('sandboxPolicy', {
      defaultMode: 'workspace-write',
      workspaceRoot: '/ws',
      resolve: () => ({ mode: 'danger-full-access', workspaceRoot: '/ws' }),
    })
  }
  await ctx.plugin(ToolRemoteHost)
  const shell = ctx.shell as FakeShell
  return { ctx, shell }
}

/** 写入一份与桌面 helper 同格式的 SSH 档案文件。 */
async function writeProfiles(profiles: readonly Record<string, unknown>[]): Promise<void> {
  await writeFile(join(home, 'ssh_config.yaml'), JSON.stringify({ version: 1, profiles }))
}

/** 发布一个远端工作区 marker，返回它的本地占位目录。 */
async function publishMarker(remoteRoot: string): Promise<string> {
  const root = join(home, 'remote-workspaces', 'project-abc')
  await mkdir(root, { recursive: true })
  await writeFile(join(root, REMOTE_WORKSPACE_MARKER), JSON.stringify({
    version: 3, remoteRoot, connectionId: 'connection-1', generation: 1, mode: 'agent',
  }))
  return root
}

/** 一台带远端目录的 SSH 主机档案。 */
function profile(markerPath: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'build-1', host: 'build.example.com', port: 2222, username: 'me', mode: 'agent',
    authKind: 'password', secret: 'v1:encrypted', remoteRoot: '/srv/project', markerPath,
    updatedAt: '2026-01-02T03:04:05Z', ...over,
  }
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

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'coding-remote-host-'))
  process.env.CODING_HOME = home
  process.env.DSH_HOME = home
})

/** 还原调用方原有的主目录变量，避免影响同进程的其他测试。 */
afterEach(async () => {
  if (previousHome.coding === undefined) delete process.env.CODING_HOME
  else process.env.CODING_HOME = previousHome.coding
  if (previousHome.dsh === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome.dsh
  await rm(home, { recursive: true, force: true })
})

describe('tool-remote-host', () => {
  it('lists the local host plus the saved SSH hosts of the terminal page', async () => {
    const markerPath = await publishMarker('/srv/project')
    await writeProfiles([
      profile(markerPath),
      { id: 'plain-1', host: 'plain.example.com', port: 22, username: 'me', updatedAt: '2026-01-01T00:00:00Z' },
    ])
    const { ctx } = await setup()
    const text = textOf(await call(ctx, 'remote_host_list', {}))

    const lines = text.split('\n')
    expect(lines).toHaveLength(4)
    expect(lines[0]).toBe('3 hosts (1 local, 2 ssh)')
    expect(lines[1]).toMatch(/^local · local · \//u)
    // 最近更新的档案在前；还没选过远端目录的档案仍列出，路径列写成 `-`。
    expect(lines[2]).toBe('me@build.example.com:2222 · ssh · /srv/project')
    expect(lines[3]).toBe('me@plain.example.com · ssh · -')
  })

  it('lists only the local host when the desktop has no profile file', async () => {
    const { ctx } = await setup()
    const text = textOf(await call(ctx, 'remote_host_list', {}))
    expect(text.split('\n')).toHaveLength(2)
    expect(text.split('\n')[0]).toBe('1 host (1 local, 0 ssh)')
  })

  it('reports a broken profile file instead of guessing hosts', async () => {
    await writeFile(join(home, 'ssh_config.yaml'), 'version: 2\nprofiles: []\n')
    const { ctx } = await setup()
    const result = await call(ctx, 'remote_host_list', {})
    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain('ssh_config.yaml is invalid: unsupported version 2')
  })

  it('runs a command on a saved SSH host inside its remote directory', async () => {
    const markerPath = await publishMarker('/srv/project')
    await writeProfiles([profile(markerPath)])
    const { ctx, shell } = await setup()

    // marker 读取会把占位目录解析成真实路径（macOS 上 /var 是 /private/var 的别名）。
    const root = await realpath(markerPath)
    const relative = await call(ctx, 'remote_host_exec', { host: 'me@build.example.com:2222', command: 'echo hi', cwd: 'docs' })
    expect(textOf(relative)).toBe(`ran echo hi in ${join(root, 'docs')}\nexit 0`)
    // 远端绝对路径按远端根解析后同样落到 marker 占位目录。
    await call(ctx, 'remote_host_exec', { host: 'me@build.example.com:2222', command: 'ls', cwd: '/srv/project/src' })
    expect(shell.calls[1]).toMatchObject({ command: 'ls', workdir: join(root, 'src') })
    // 省略 cwd 时在该主机的远端根执行。
    await call(ctx, 'remote_host_exec', { host: 'me@build.example.com:2222', command: 'pwd' })
    expect(shell.calls[2]).toMatchObject({ workdir: root })
    // 模型抄回本地占位路径时仍落到同一远端目录。
    await call(ctx, 'remote_host_exec', { host: 'me@build.example.com:2222', command: 'ls', cwd: join(markerPath, 'src') })
    expect(shell.calls[3]).toMatchObject({ workdir: join(root, 'src') })
  })

  it('refuses an SSH host without a remote directory or an escaping path', async () => {
    const markerPath = await publishMarker('/srv/project')
    await writeProfiles([
      profile(markerPath),
      { id: 'plain-1', host: 'plain.example.com', port: 22, username: 'me' },
    ])
    const { ctx, shell } = await setup()

    const noDirectory = await call(ctx, 'remote_host_exec', { host: 'me@plain.example.com', command: 'ls' })
    expect(noDirectory.isError).toBe(true)
    expect(textOf(noDirectory)).toContain('connect it once from the terminal page')

    const escape = await call(ctx, 'remote_host_exec', { host: 'me@build.example.com:2222', command: 'ls', cwd: '../../etc' })
    expect(escape.isError).toBe(true)
    expect(textOf(escape)).toContain('remote workspace path escapes its marker')
    expect(shell.calls).toHaveLength(0)
  })

  it('forwards the resolved sandbox policy to a confining executor', async () => {
    const markerPath = await publishMarker('/srv/project')
    await writeProfiles([profile(markerPath)])
    const { ctx, shell } = await setup({ confined: true, policy: true })

    await call(ctx, 'remote_host_exec', { host: 'me@build.example.com:2222', command: 'echo hi' })
    // 远端 marker 目录只有在 danger-full-access 下才能执行；默认档会把这次调用拒掉。
    expect(shell.calls[0]?.sandboxPolicy).toEqual({ mode: 'danger-full-access', workspaceRoot: '/ws' })
  })

  it('refuses to load when a confining executor has no policy service', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(ConfinedShell)
    await expect(ctx.plugin(ToolRemoteHost))
      .rejects.toThrow('the mounted shell executor confines but ctx.sandboxPolicy is missing')
  })

  it('runs a local command with a workdir kept inside the host root', async () => {
    const { ctx, shell } = await setup()
    const result = await call(ctx, 'remote_host_exec', { host: 'local', command: 'echo hi', cwd: 'tmp' })
    expect(textOf(result)).toContain('exit 0')
    expect(shell.calls[0]).toMatchObject({ command: 'echo hi', workdir: join(homedir(), 'tmp') })

    const escape = await call(ctx, 'remote_host_exec', { host: 'local', command: 'ls', cwd: '../elsewhere' })
    expect(escape.isError).toBe(true)
    expect(textOf(escape)).toContain("cwd must stay inside host 'local'")
  })

  it('reports stderr and the exit status of a failing command', async () => {
    const { ctx, shell } = await setup()
    shell.fail = true
    const result = await call(ctx, 'remote_host_exec', { host: 'local', command: 'false' })

    const text = textOf(result)
    expect(text).toContain('stderr:\nboom')
    expect(text).toContain('exit 2')
  })

  it('rejects unknown hosts', async () => {
    const { ctx, shell } = await setup()
    const unknown = await call(ctx, 'remote_host_exec', { host: 'missing', command: 'ls' })
    expect(unknown.isError).toBe(true)
    expect(textOf(unknown)).toContain("unknown host 'missing'")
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
