import { afterEach, describe, expect, it, vi } from 'vitest'
import { fileURLToPath } from 'node:url'
import type { SubprocessHandle, SubprocessSpawnSpec } from 'coding-subprocess'
import { spawnSubprocess } from '../../../subprocess/subprocess-local/src/spawn.ts'
import { connectAcpSession, type AcpConnectOptions, type AcpSession } from '../src/index.ts'

const mock = fileURLToPath(new URL('./mock-auth-agent.mjs', import.meta.url))
const sessions = new Set<AcpSession>()
const secret = 'fixture-secret'

function driver(mode: string, extra: Partial<AcpConnectOptions> = {}) {
  let child: SubprocessHandle | undefined
  let spawnCount = 0
  const spawn = (spec: SubprocessSpawnSpec): SubprocessHandle => {
    spawnCount++
    child = spawnSubprocess(spec)
    return child
  }
  const options: AcpConnectOptions = {
    spawn,
    spawnSpec: {
      argv: [process.execPath, mock], cwd: process.cwd(),
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' },
      env: { MOCK_AUTH_MODE: mode }, graceMs: 80,
    },
    eofGraceMs: 80,
    ...extra,
  }
  return {
    connect: async () => {
      const session = await connectAcpSession(options)
      sessions.add(session)
      return session
    },
    child: () => child!,
    spawnCount: () => spawnCount,
  }
}

const select = async (): Promise<{ methodId: string; _meta: { token: string } }> => ({
  methodId: 'secondary', _meta: { token: secret },
})

afterEach(async () => {
  await Promise.all([...sessions].map(session => session.close()))
  sessions.clear()
  vi.restoreAllMocks()
})

async function waitForAuthentication(child: SubprocessHandle, marker = 'auth-start'): Promise<void> {
  const deadline = Date.now() + 5000
  while (!child.collected.stderr?.readFrom(0).text.includes(marker)) {
    if (Date.now() >= deadline) throw new Error('认证请求未到达测试进程')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

describe('ACP 显式认证', () => {
  it('默认不认证，显式选择跳过时也不认证', async () => {
    const first = await driver('optional').connect()
    expect(first.info.sessionId).toBe('no-auth')
    const second = await driver('optional', { selectAuthentication: async () => undefined }).connect()
    expect(second.info.sessionId).toBe('no-auth')
    const legacy = await driver('optional-malformed').connect()
    expect(legacy.info.sessionId).toBe('no-auth')
  })

  it('只在协商完成后选择已声明的方法，并在新建或恢复之前发送认证', async () => {
    for (const sessionId of [undefined, 'resume-id']) {
      const choose = vi.fn(async (init: Parameters<NonNullable<AcpConnectOptions['selectAuthentication']>>[0], signal: AbortSignal) => {
        expect(init.authMethods).toHaveLength(2)
        expect(signal.aborted).toBe(false)
        return select()
      })
      const extra = sessionId ? { sessionId, selectAuthentication: choose } : { selectAuthentication: choose }
      const session = await driver('required', extra).connect()
      expect(session.info.sessionId).toBe(sessionId ?? 'authenticated')
      expect(choose).toHaveBeenCalledOnce()
    }
    const empty = await driver('empty', { selectAuthentication: select }).connect()
    expect(empty.info.sessionId).toBe('authenticated')
  })

  it('即使选择器修改快照，也不能选择远端未声明的方法', async () => {
    const selectAuthentication: NonNullable<AcpConnectOptions['selectAuthentication']> = async (init) => {
      init.authMethods?.push({ id: secret, name: '伪造' })
      return { methodId: secret }
    }
    const attempt = driver('required', { selectAuthentication })
    const failure: unknown = await attempt.connect().catch((error: unknown) => error)
    expect(String(failure)).toBe('Error: ACP 认证请求无效')
    expect(String(failure)).not.toContain(secret)
    expect(await attempt.child().waitForExit()).toBe(true)
  })

  it('拒绝重复、无效或被 SDK 容错跳过的声明', async () => {
    for (const mode of ['duplicate', 'malformed', 'bad-type', 'invalid-env', 'dropped']) {
      const choose = vi.fn(select)
      const attempt = driver(mode, { selectAuthentication: choose })
      await expect(attempt.connect()).rejects.toThrow('ACP 认证方法声明无效')
      expect(choose).not.toHaveBeenCalled()
      expect(await attempt.child().waitForExit()).toBe(true)
    }
  })

  it('允许协议为环境变量声明省略可选默认字段', async () => {
    const session = await driver('valid-env', { selectAuthentication: async (init) => {
      expect(init.authMethods).toMatchObject([{ id: 'env', type: 'env_var', vars: [{ name: 'EXAMPLE' }] }])
      return undefined
    } }).connect()
    expect(session.info.sessionId).toBe('no-auth')
  })

  it('严格拒绝无效认证响应和 RPC 错误，且不暴露方法或凭据', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const mode of ['bad-null', 'bad-boolean', 'bad-meta', 'bad-extra', 'error']) {
      const attempt = driver(mode, { selectAuthentication: select })
      const failure: unknown = await attempt.connect().catch((error: unknown) => error)
      expect(failure).toBeInstanceOf(Error)
      expect(String(failure)).not.toContain(secret)
      expect(String(failure)).not.toContain('secondary')
      expect(await attempt.child().waitForExit()).toBe(true)
    }
    expect(log).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })

  it('选择回调失败时不传播其中的敏感内容', async () => {
    const attempt = driver('required', { selectAuthentication: async () => { throw new Error(secret) } })
    const failure: unknown = await attempt.connect().catch((error: unknown) => error)
    expect(String(failure)).toContain('ACP 认证选择失败')
    expect(String(failure)).not.toContain(secret)
    expect(await attempt.child().waitForExit()).toBe(true)
  })

  it('拒绝不能序列化的认证请求且不暴露其中内容', async () => {
    const attempt = driver('required', {
      selectAuthentication: async () => ({ methodId: 'secondary', _meta: { value: () => secret } }),
    })
    const failure: unknown = await attempt.connect().catch((error: unknown) => error)
    expect(String(failure)).toContain('ACP 认证请求无效')
    expect(String(failure)).not.toContain(secret)
    expect(await attempt.child().waitForExit()).toBe(true)
  })

  it('支持固定 Codex 的 API key 与显式声明的网关扩展', async () => {
    const api = await driver('codex', { selectAuthentication: async (init) => {
      expect(init.authMethods?.some(method => method.id === 'gateway')).toBe(false)
      return { methodId: 'api-key', _meta: { 'api-key': { apiKey: secret } } }
    } }).connect()
    expect(api.info.sessionId).toBe('authenticated')
    const gateway = await driver('codex', {
      clientCapabilities: { auth: { _meta: { gateway: true } } },
      selectAuthentication: async (init) => {
        expect(init.authMethods?.some(method => method.id === 'gateway')).toBe(true)
        return { methodId: 'gateway', _meta: { gateway: { baseUrl: 'https://example.invalid', headers: { authorization: secret } } } }
      },
    }).connect()
    expect(gateway.info.sessionId).toBe('authenticated')
  })

  it('支持 OpenCode 的终端认证扩展声明，但不执行远端命令', async () => {
    const session = await driver('opencode', {
      clientCapabilities: { _meta: { 'terminal-auth': true } },
      selectAuthentication: async (init) => {
        expect(init.authMethods?.[0]?._meta?.['terminal-auth']).toMatchObject({ command: 'opencode', args: ['auth', 'login'] })
        return { methodId: 'opencode-login' }
      },
    }).connect()
    expect(session.info.sessionId).toBe('authenticated')
  })

  it('能力声明在启动前快照，调用方后续修改不会扩大权限', async () => {
    const capabilities = { auth: { _meta: { gateway: true } } }
    const session = await driver('codex', {
      clientCapabilities: capabilities,
      spawn: (spec) => {
        capabilities.auth._meta.gateway = false
        return spawnSubprocess(spec)
      },
      selectAuthentication: async (init) => {
        expect(init.authMethods?.some(method => method.id === 'gateway')).toBe(true)
        return { methodId: 'gateway', _meta: { gateway: { headers: { authorization: secret } } } }
      },
    }).connect()
    expect(session.info.sessionId).toBe('authenticated')
  })

  it('不允许声明不支持的客户端方法或传入敏感能力值', async () => {
    const invalid = [
      { terminal: true },
      { fs: { readTextFile: true } },
      { elicitation: { url: {} } },
      { _meta: { token: secret } },
      { auth: { terminal: true } },
    ]
    for (const value of invalid) {
      const attempt = driver('optional', { clientCapabilities: value as NonNullable<AcpConnectOptions['clientCapabilities']> })
      await expect(attempt.connect()).rejects.toThrow('ACP 客户端能力声明无效')
      expect(attempt.spawnCount()).toBe(0)
    }
  })

  it('取消未决认证会关闭进程树，并在清理后拒绝', async () => {
    const controller = new AbortController()
    const selected = Promise.withResolvers<AbortSignal>()
    const attempt = driver('hang-tree', { selectAuthentication: async (_init, signal) => {
      selected.resolve(signal)
      return select()
    }, spawnSpec: {
      argv: [process.execPath, mock], cwd: process.cwd(), signal: controller.signal,
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' }, env: { MOCK_AUTH_MODE: 'hang-tree' }, graceMs: 80,
    } })
    const result = attempt.connect()
    const assertion = expect(result).rejects.toThrow('ACP 会话已关闭')
    const signal = await selected.promise
    await waitForAuthentication(attempt.child(), 'nested-start:')
    const nested = attempt.child().collected.stderr?.readFrom(0).text.match(/nested-start:(\d+)/u)
    expect(Number(nested?.[1])).toBeGreaterThan(0)
    const terminate = vi.spyOn(attempt.child(), 'terminate')
    controller.abort()
    expect(signal.aborted).toBe(true)
    await assertion
    expect(terminate).toHaveBeenCalledOnce()
    expect(await attempt.child().waitForExit()).toBe(true)
  })

  it('认证请求进行中遇到远端 EOF 也要等待进程树退出', async () => {
    const attempt = driver('auth-eof', { selectAuthentication: select })
    await expect(attempt.connect()).rejects.toThrow('ACP 会话已关闭')
    expect(await attempt.child().waitForExit()).toBe(true)
  })

  it('取消未决选择或远端 EOF 时，不依赖回调配合即可完成清理', async () => {
    for (const eof of [false, true]) {
      const controller = new AbortController()
      const waiting = Promise.withResolvers<AbortSignal>()
      const mode = eof ? 'selector-eof' : 'hang'
      const attempt = driver(mode, {
        spawnSpec: {
          argv: [process.execPath, mock], cwd: process.cwd(), signal: controller.signal,
          stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' }, env: { MOCK_AUTH_MODE: mode }, graceMs: 80,
        },
        selectAuthentication: async (_init, signal) => {
          waiting.resolve(signal)
          return new Promise(() => {})
        },
      })
      const result = attempt.connect()
      const assertion = expect(result).rejects.toThrow('ACP 会话已关闭')
      const signal = await waiting.promise
      if (eof) attempt.child().stdin?.write('{"jsonrpc":"2.0","method":"test/eof"}\n')
      else controller.abort()
      await assertion
      expect(signal.aborted).toBe(true)
      expect(await attempt.child().waitForExit()).toBe(true)
    }
  })
})
