/** 显式指定免费模型后，通过真实 Web Host 和系统 OpenCode 验证 ACP 选模与重启续聊。 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it, vi } from 'vitest'

const bin = fileURLToPath(new URL('../lib/bin.js', import.meta.url))
const model = process.env.DSH_OPENCODE_ACP_FREE_MODEL
const target = { program: 'opencode', profile: { kind: 'isolated' } }
const provider = 'acp:opencode-system-isolated'

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Host 响应缺少对象')
  return value as Record<string, unknown>
}

function records(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new Error('Host 响应缺少数组')
  return value.map(record)
}

/** 两次启动只复用临时目录。子进程不继承调用方的账号、密钥、工作区和用户级配置。 */
async function withHost(root: string, sessionId: string, run: (host: {
  acp: (name: string, body: object) => Promise<Record<string, unknown>>
  session: (name: string, body?: object) => Promise<Record<string, unknown>>
}) => Promise<void>): Promise<void> {
  const child = spawn(process.execPath, [bin, 'web', '--port', '0', '--no-open'], {
    cwd: root,
    env: {
      PATH: process.env.PATH, HOME: join(root, 'home'), DSH_HOME: join(root, 'profile'),
      DSH_AGENTS_HOME: join(root, 'agents'), DSH_TELEMETRY_DISABLED: '1',
      XDG_DATA_HOME: join(root, 'data'), XDG_CONFIG_HOME: join(root, 'config'),
      XDG_CACHE_HOME: join(root, 'cache'), XDG_STATE_HOME: join(root, 'state'),
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const exited = new Promise<undefined>((resolve) => { child.once('close', () => { resolve(undefined) }) })
  let origin: string | undefined
  let output = ''
  const read = (chunk: Buffer): void => {
    if (origin) return
    output = (output + chunk.toString()).slice(-4096)
    origin = /dsh web: (http:\/\/127\.0\.0\.1:\d+)\s/u.exec(output)?.[1]
  }
  child.stdout.on('data', read)
  child.stderr.on('data', read)
  try {
    const base = await vi.waitFor(() => {
      if (!origin) throw new Error('Web Host 未启动，请先运行 pnpm run build')
      return origin
    }, { timeout: 30_000 })
    const post = async (name: string, body: object) => {
      const response = await fetch(base + '/api/' + name, {
        method: 'POST', headers: { origin: base, 'content-type': 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(45_000),
      })
      const result = record(await response.json())
      expect(response.status, name).toBe(200)
      return result
    }
    await run({
      async acp(name, body) {
        const result = await post('acp/' + name, body)
        expect(result.ok, name).toBe(true)
        return record(result.value)
      },
      async session(name, body = {}) {
        const method = 'session.' + name
        const rpcId = randomUUID()
        const response = await post(method, { type: 'client-request', rpcId, method, payload: { sessionId, ...body } })
        expect(response.rpcId).toBe(rpcId)
        const result = record(response.result)
        expect(result.ok, method).toBe(true)
        return record(result.value)
      },
    })
  } finally {
    child.kill('SIGINT')
    const timer = setTimeout(() => { child.kill('SIGKILL') }, 8_000)
    try { await exited } finally { clearTimeout(timer) }
  }
}

it.skipIf(!model)('OpenCode 匿名免费模型在 Host 重启后沿用所选模型和远端会话', {
  timeout: 320_000, retry: 0,
}, async () => {
  if (!model || !/^opencode\/[a-zA-Z0-9._-]+-free$/u.test(model)) throw new Error('仅允许 opencode/ 下带 -free 后缀的模型')
  const root = await realpath(await mkdtemp(join(tmpdir(), 'coding-open-acp-free-')))
  const sessionId = randomUUID()
  const code = 'PEAR-' + randomUUID().slice(0, 8).toUpperCase()
  let remote: unknown
  try {
    for (const dir of ['home', 'profile', 'workspace']) await mkdir(join(root, dir), { mode: 0o700 })
    for (const turn of [1, 2]) {
      await withHost(root, sessionId, async ({ acp, session }) => {
        if (turn === 1) {
          const { directory } = await acp('profile', target)
          const expected = join(root, 'profile', 'acp', 'profiles', 'opencode')
          expect(directory).toBe(expected)
          await writeFile(join(expected, 'opencode.json'), JSON.stringify({
            $schema: 'https://opencode.ai/config.json', enabled_providers: ['opencode'],
            small_model: model, permission: 'deny', share: 'disabled', autoupdate: false,
          }))
          const info = await acp('connect', { ...target, source: 'system' })
          expect(records(info.models).map(item => item.id)).toContain(model)
          await session('create', { cwd: join(root, 'workspace') })
          const group = records((await session('models')).groups).find(item => item.id === provider)
          expect(group?.kind).toBe('acp')
          expect(records(group?.models).map(item => item.id)).toContain(model)
          await session('selectModel', { provider, model })
        }
        expect(await session('models')).toMatchObject({ routable: true, current: { provider, model } })
        const text = turn === 1 ? '记住测试代号 ' + code + '，只回复完整代号，不使用工具。'
          : '上次消息里的测试代号是什么？只回复完整代号，不使用工具。'
        await session('prompt', { mode: 'queue', content: [{ type: 'text', text }] })
        const events = await vi.waitFor(async () => {
          const entries = records((await session('history')).events).map(item => record(item.event))
          expect(entries.filter(item => item.type === 'turn/end')).toHaveLength(turn)
          return entries
        }, { interval: 500, timeout: 90_000 })
        expect(events.at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'completed' } } })
        expect(events.some(item => item.type === 'request/header')).toBe(false)
        const prompts = events.filter(item => item.type === 'acp/prompt')
        expect(prompts).toHaveLength(turn)
        const data = record(prompts.at(-1)?.data)
        expect(data).toMatchObject({ connectionId: 'opencode-system-isolated', modelId: model })
        if (turn === 1) {
          expect(data.remoteSessionId).toBeTypeOf('string')
          remote = data.remoteSessionId
        } else expect(data.remoteSessionId).toBe(remote)
        const answer = events.filter(item => item.type === 'acp/message-delta').map(item => record(item.data))
          .filter(item => item.turn === turn).map(item => item.text).join('')
        expect(answer).toContain(code)
      })
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
