import { afterEach, describe, expect, it, vi } from 'vitest'
import { fileURLToPath } from 'node:url'
import type { SessionNotification } from '@agentclientprotocol/sdk'
import type { SubprocessHandle, SubprocessSpawnSpec } from 'coding-subprocess'
import { spawnSubprocess } from '../../../subprocess/subprocess-local/src/spawn.ts'
import { connectAcpSession, type AcpConnectOptions, type AcpSession } from '../src/index.ts'

const mock = fileURLToPath(new URL('./mock-agent.mjs', import.meta.url))
const sessions = new Set<AcpSession>()

function setup(mode = '', extra: Partial<AcpConnectOptions> = {}) {
  let child: SubprocessHandle | undefined
  let usedSpec: SubprocessSpawnSpec | undefined
  const spawn = (spec: SubprocessSpawnSpec): SubprocessHandle => {
    usedSpec = spec
    child = spawnSubprocess(spec)
    return child
  }
  const base: AcpConnectOptions = {
    spawn,
    spawnSpec: {
      argv: [process.execPath, mock], cwd: process.cwd(),
      stdio: { stdin: 'ignore', stdout: 'inherit', stderr: 'inherit' },
      graceMs: 80, env: { MOCK_MODE: mode },
    },
    eofGraceMs: 80,
    ...extra,
  }
  return {
    connect: async () => {
      const session = await connectAcpSession(base)
      sessions.add(session)
      return session
    },
    child: () => child!,
    spec: () => usedSpec!,
  }
}

afterEach(async () => {
  await Promise.all([...sessions].map(session => session.close()))
  sessions.clear()
  vi.restoreAllMocks()
})

function chunks(updates: SessionNotification[]): string[] {
  return updates.flatMap(({ update }) => update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text' ? [update.content.text] : [])
}

describe('ACP 会话通信', () => {
  it('协商版本、创建会话，保留更新并用同一连接完成多轮文字和图片', async () => {
    const updates: SessionNotification[] = []
    const driver = setup('', { onUpdate: (update) => { updates.push(update) } })
    const session = await driver.connect()
    expect(session.info.sessionId).toBe('remote-1')
    expect(chunks(updates)).toEqual(['created'])
    expect(driver.spec().stdio).toEqual({ stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: 16384 } })
    expect(session.info.configOptions[0]).toMatchObject({ id: 'engine', currentValue: 'small' })
    const image = { type: 'image' as const, mimeType: 'image/png', data: 'AQID' }
    await expect(session.prompt([{ type: 'text', text: '第一轮' }, image])).resolves.toMatchObject({ stopReason: 'end_turn' })
    await expect(session.setModel('engine', 'large')).resolves.toMatchObject([{ currentValue: 'large' }])
    await expect(session.prompt([{ type: 'text', text: '第二轮' }])).resolves.toMatchObject({ stopReason: 'end_turn' })
    const messages = chunks(updates).slice(1).map(text => JSON.parse(text) as unknown)
    expect(messages).toEqual([
      { round: 1, prompt: [{ type: 'text', text: '第一轮' }, image], model: 'small' },
      { round: 2, prompt: [{ type: 'text', text: '第二轮' }], model: 'large' },
    ])
    expect(updates.map(({ update }) => update.sessionUpdate)).toContain('agent_thought_chunk')
    expect(updates.map(({ update }) => update.sessionUpdate)).toContain('tool_call')
    expect(updates.map(({ update }) => update.sessionUpdate)).toContain('plan')
    expect(updates.every(update => update.sessionId === 'remote-1')).toBe(true)
  })

  it('冷恢复使用调用方给定的远端 ID，并实时交付同会话的回放', async () => {
    const updates: SessionNotification[] = []
    const driver = setup('', { sessionId: 'remote-1', onUpdate: (update) => { updates.push(update) } })
    const session = await driver.connect()
    expect(session.info.sessionId).toBe('remote-1')
    expect(updates.map(({ update }) => update.sessionUpdate)).toEqual(['user_message_chunk'])
    await session.prompt([{ type: 'text', text: '继续' }])
    expect((JSON.parse(chunks(updates)[0]!) as { round: number }).round).toBe(1)
  })

  it('只声明 session/resume 的远端也能冷恢复，但不伪造回放', async () => {
    const updates: SessionNotification[] = []
    const session = await setup('resume-only', { sessionId: 'remote-1', onUpdate: (update) => { updates.push(update) } }).connect()
    expect(session.info.sessionId).toBe('remote-1')
    expect(updates).toEqual([])
    await session.prompt([{ type: 'text', text: '继续' }])
    expect(chunks(updates)).toHaveLength(1)
  })

  it('session/load 的空响应按 ACP SDK 语义处理', async () => {
    const session = await setup('load-null', { sessionId: 'remote-1' }).connect()
    expect(session.info.sessionId).toBe('remote-1')
    expect(session.info.configOptions).toEqual([])
  })

  it.each([
    ['new-config-before', undefined, 'large'],
    ['new-config-absent', undefined, 'small'],
    ['load-config-before', 'remote-1', 'large'],
    ['load-config-absent', 'remote-1', 'small'],
  ] as const)('按到达次序处理会话初始配置（%s）', async (mode, sessionId, expected) => {
    const updates: SessionNotification[] = []
    const session = await setup(mode, {
      ...(sessionId === undefined ? {} : { sessionId }),
      onUpdate: (update) => { updates.push(update) },
    }).connect()
    expect(updates.some(({ update }) => update.sessionUpdate === 'config_option_update')).toBe(true)
    expect(session.info.configOptions[0]).toMatchObject({ currentValue: expected })
  })

  it('创建响应之后的配置通知仍可更新模型', async () => {
    const updated = Promise.withResolvers<undefined>()
    const session = await setup('new-config-after', {
      onUpdate: ({ update }) => {
        if (update.sessionUpdate === 'config_option_update') updated.resolve(undefined)
      },
    }).connect()
    await updated.promise
    expect(session.info.configOptions[0]).toMatchObject({ currentValue: 'large' })
  })

  it('不同子进程即使返回相同 ID 也不会交叉分发', async () => {
    const first: SessionNotification[] = []
    const second: SessionNotification[] = []
    const a = await setup('', { onUpdate: (update) => { first.push(update) } }).connect()
    const b = await setup('', { onUpdate: (update) => { second.push(update) } }).connect()
    await a.prompt([{ type: 'text', text: '只给甲' }])
    expect(chunks(first).join()).toContain('只给甲')
    expect(chunks(second)).toEqual(['created'])
    await b.prompt([{ type: 'text', text: '只给乙' }])
    expect(chunks(second).join()).toContain('只给乙')
    expect(chunks(first).join()).not.toContain('只给乙')
  })

  it('模型只能选已公布的值，且必须得到远端回执确认', async () => {
    const session = await setup('no-confirm').connect()
    await expect(session.setModel('engine', 'missing')).rejects.toThrow('模型选项不存在')
    await expect(session.setModel('unknown', 'large')).rejects.toThrow('模型配置不存在')
    await expect(session.setModel('engine', 'large')).rejects.toThrow('未获确认')
    expect(session.info.configOptions[0]).toMatchObject({ currentValue: 'small' })
  })

  it('远端会话配置更新会同步发布并更新当前模型', async () => {
    const updates: SessionNotification[] = []
    const session = await setup('config-update', { onUpdate: (update) => { updates.push(update) } }).connect()
    await session.prompt([{ type: 'text', text: '运行' }])
    expect(updates.map(({ update }) => update.sessionUpdate)).toContain('config_option_update')
    expect(session.info.configOptions[0]).toMatchObject({ currentValue: 'large' })
  })

  it('拒绝未协商的图片、错误版本、无效 ID 和无效配置', async () => {
    const session = await setup('no-image').connect()
    await expect(session.prompt([{ type: 'image', mimeType: 'image/png', data: 'AQID' }])).rejects.toThrow('不支持图片')
    for (const mode of ['version', 'missing-session', 'invalid-session', 'bad-config']) {
      const driver = setup(mode)
      await expect(driver.connect()).rejects.toThrow()
      expect(await driver.child().waitForExit()).toBe(true)
    }
    await expect(setup('', { sessionId: '\n' }).connect()).rejects.toThrow('会话标识无效')
    const unsupported = setup('no-load', { sessionId: 'resume' })
    await expect(unsupported.connect()).rejects.toThrow('不支持恢复')
    expect(await unsupported.child().waitForExit()).toBe(true)
  })
})

describe('ACP 权限与生命周期', () => {
  it('权限默认拒绝，外部选项不得跨会话使用', async () => {
    const callback = vi.fn(async () => 'once')
    const cases = [setup('permission'), setup('permission-wrong-session', { requestPermission: callback })]
    for (const driver of cases) {
      const session = await driver.connect()
      await session.prompt([{ type: 'text', text: '请求权限' }])
      await session.close()
      expect(driver.child().collected.stderr!.readFrom(0).text).toContain('"outcome":"cancelled"')
    }
    expect(callback).not.toHaveBeenCalled()
  })

  it('异步转交权限时只提供一次性选项，任何常驻授权均被拒绝', async () => {
    const callback = vi.fn(async (request: Parameters<NonNullable<AcpConnectOptions['requestPermission']>>[0]) => {
      expect(request.options.map(option => option.kind)).toEqual(['allow_once', 'reject_once'])
      request.options.push({ kind: 'allow_once', optionId: 'always', name: '伪造选项' })
      return 'always'
    })
    const driver = setup('permission', { requestPermission: callback })
    const session = await driver.connect()
    await session.prompt([{ type: 'text', text: '请求权限' }])
    await session.close()
    expect(callback).toHaveBeenCalledOnce()
    expect(driver.child().collected.stderr!.readFrom(0).text).toContain('"outcome":"cancelled"')

    const allow = setup('permission', { requestPermission: async () => 'once' })
    const allowed = await allow.connect()
    await allowed.prompt([{ type: 'text', text: '请求权限' }])
    await allowed.close()
    expect(allow.child().collected.stderr!.readFrom(0).text).toContain('"optionId":"once"')

    const reject = setup('permission', { requestPermission: async () => 'reject' })
    const rejected = await reject.connect()
    await rejected.prompt([{ type: 'text', text: '请求权限' }])
    await rejected.close()
    expect(reject.child().collected.stderr!.readFrom(0).text).toContain('"optionId":"reject"')
  })

  it('轮次结束后的权限请求默认拒绝，即使它紧随响应到达', async () => {
    const answered = Promise.withResolvers<string>()
    const callback = vi.fn(async () => 'once')
    const session = await setup('permission-late', {
      requestPermission: callback,
      onUpdate: ({ update }) => {
        if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text' && update.content.text.includes('"outcome"')) {
          answered.resolve(update.content.text)
        }
      },
    }).connect()
    await session.prompt([{ type: 'text', text: '运行' }])
    expect(await answered.promise).toContain('"outcome":"cancelled"')
    expect(callback).not.toHaveBeenCalled()
  })

  it('重复请求标识会取消原请求，不可能产生两次授权', async () => {
    const seen = Promise.withResolvers<AbortSignal>()
    const driver = setup('permission-duplicate', { requestPermission: async (_request, signal) => {
      seen.resolve(signal)
      return new Promise<string>(() => {})
    } })
    const session = await driver.connect()
    await expect(session.prompt([{ type: 'text', text: '运行' }])).rejects.toThrow('会话已关闭')
    expect((await seen.promise).aborted).toBe(true)
    await session.close()
    expect(driver.child().collected.stderr!.readFrom(0).text).toContain('"outcome":"cancelled"')
  })

  it('取消会回应未决权限、通知远端并等待不配合的进程树退出', async () => {
    const seen = Promise.withResolvers<AbortSignal>()
    const driver = setup('permission-wait', {
      requestPermission: async (_request, signal) => {
        seen.resolve(signal)
        return new Promise<string>(() => {})
      },
    })
    const session = await driver.connect()
    const controller = new AbortController()
    const result = session.prompt([{ type: 'text', text: '运行' }], controller.signal)
    const assertion = expect(result).rejects.toThrow('已取消')
    const permissionSignal = await seen.promise
    const terminate = vi.spyOn(driver.child(), 'terminate')
    controller.abort()
    expect(permissionSignal.aborted).toBe(true)
    await assertion
    await session.closed
    expect(terminate).toHaveBeenCalledOnce()
    expect(await driver.child().waitForExit()).toBe(true)
    const stderr = driver.child().collected.stderr!.readFrom(0).text
    expect(stderr).toContain('cancel')
    expect(stderr).toContain('"outcome":"cancelled"')
  })

  it('远端标准输出 EOF 会触发清理并等待进程树退出', async () => {
    const driver = setup('eof')
    const session = await driver.connect()
    await expect(session.prompt([{ type: 'text', text: '运行' }])).rejects.toThrow()
    await session.closed
    expect(await driver.child().waitForExit()).toBe(true)
    expect(session.close()).toBe(session.close())
  })

  it('轮次信号预先取消时也会等待进程树退出', async () => {
    const driver = setup()
    const session = await driver.connect()
    const controller = new AbortController()
    controller.abort()
    await expect(session.prompt([{ type: 'text', text: '运行' }], controller.signal)).rejects.toThrow('已取消')
    expect(await driver.child().waitForExit()).toBe(true)
  })

  it('进程提供方不能证明退出时，清理不得报告成功', async () => {
    let child: SubprocessHandle | undefined
    const session = await setup('', { spawn: (spec) => {
      child = spawnSubprocess(spec)
      const actual = child
      return { ...actual, waitForExit: async (signal) => {
        if (signal) return false
        await actual.waitForExit()
        return false
      } }
    } }).connect()
    sessions.delete(session)
    await expect(session.close()).rejects.toThrow('无法确认进程树已退出')
    await expect(session.closed).rejects.toThrow('无法确认进程树已退出')
    expect(await child?.waitForExit()).toBe(true)
  })

  it('异步更新回调和启动失败都会清理进程', async () => {
    // 模拟 JavaScript 调用方绕过同步回调类型。
    const asyncUpdate = (async () => {}) as unknown as NonNullable<AcpConnectOptions['onUpdate']>
    const callbackDriver = setup('', { onUpdate: asyncUpdate })
    await expect(callbackDriver.connect()).rejects.toThrow('更新接收方失败')
    expect(await callbackDriver.child().waitForExit()).toBe(true)
    const failure = setup('', { spawnSpec: {
      argv: ['coding-acp-no-such-executable'], cwd: process.cwd(),
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' }, graceMs: 80,
    } })
    await expect(failure.connect()).rejects.toThrow()
    expect(failure.child().pid).toBe(-1)
  })

  it('取消时回收远端启动的后代进程后才兑现', async () => {
    const nested = Promise.withResolvers<number>()
    const driver = setup('tree', { onUpdate: ({ update }) => {
      if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text' && update.content.text.startsWith('nested:')) {
        nested.resolve(Number(update.content.text.slice(7)))
      }
    } })
    const session = await driver.connect()
    const controller = new AbortController()
    const result = session.prompt([{ type: 'text', text: '运行' }], controller.signal)
    const assertion = expect(result).rejects.toThrow('已取消')
    expect(await nested.promise).toBeGreaterThan(0)
    const terminate = vi.spyOn(driver.child(), 'terminate')
    controller.abort()
    await assertion
    expect(terminate).toHaveBeenCalledOnce()
    expect(await driver.child().waitForExit()).toBe(true)
  })

  it('拒绝过大的 UTF-8 帧和无效 JSON，不把原始报文写入日志', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const mode of ['oversize', 'bad-json']) {
      const driver = setup(mode, { maxMessageBytes: 1024 })
      await expect(driver.connect()).rejects.toThrow(mode === 'oversize' ? '超过字节上限' : 'JSON')
      expect(await driver.child().waitForExit()).toBe(true)
    }
    expect(log).not.toHaveBeenCalled()
  })

  it('拒绝超限的出站提示词后连接仍可处理下一轮', async () => {
    const session = await setup('', { maxMessageBytes: 1024 }).connect()
    await expect(session.prompt([{ type: 'text', text: '中'.repeat(500) }])).rejects.toThrow('超过字节上限')
    await expect(session.prompt([{ type: 'text', text: '短消息' }])).resolves.toMatchObject({ stopReason: 'end_turn' })
  })
})
