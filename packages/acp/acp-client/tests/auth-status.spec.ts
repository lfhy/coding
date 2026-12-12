import { PassThrough, Writable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SubprocessHandle, SubprocessOutcome, SubprocessSpawnSpec } from 'coding-subprocess'
import { connectAcpSession, type AcpConnectOptions, type AcpSession } from '../src/index.ts'

const AUTH_STATUS_BYTES = 16 * 1024
const SECRET = 'sensitive@example.invalid'
type WireMessage = Record<string, unknown>
type AuthStatus = { supported: boolean; state: string }
type EarlyPosition = 'before' | 'after' | undefined

type AgentOptions = {
  capability?: unknown
  wrongCapability?: unknown
  holdInitialize?: boolean
  early?: EarlyPosition
  earlyStatus?: unknown
}

/** 用内存 stdin/stdout 模拟 ACP 进程，只实现握手和认证状态扩展。 */
class MemoryAgent {
  readonly stdout = new PassThrough()
  readonly messages: WireMessage[] = []
  readonly completion = Promise.withResolvers<SubprocessOutcome>()
  readonly terminate = vi.fn()
  readonly waitForExit: SubprocessHandle['waitForExit'] = vi.fn(async () => true)
  readonly initializeResponseSent = { value: false }
  readonly stdin: Writable
  readonly handle: SubprocessHandle
  private buffer = ''
  private readonly options: AgentOptions
  private disposed = false

  constructor(options: AgentOptions = {}) {
    this.options = options
    this.stdin = new Writable({
      write: (chunk: Buffer, _encoding, done) => {
        this.buffer += chunk.toString('utf8')
        while (this.buffer.includes('\n')) {
          const end = this.buffer.indexOf('\n')
          const line = this.buffer.slice(0, end)
          this.buffer = this.buffer.slice(end + 1)
          if (line) this.receive(JSON.parse(line) as WireMessage)
        }
        done()
      },
    })
    const getPid = (): number => this.disposed ? -1 : 123
    this.handle = {
      get pid() { return getPid() },
      stdin: this.stdin,
      stdout: this.stdout,
      stderr: undefined,
      collected: {},
      done: this.completion.promise,
      terminate: this.terminate,
      waitForExit: signal => this.waitForExit(signal),
    }
    agents.add(this)
  }

  private receive(message: WireMessage): void {
    this.messages.push(message)
    if (message.method === 'initialize') {
      if (this.options.holdInitialize) return
      const response = {
        protocolVersion: 1,
        agentCapabilities: this.options.wrongCapability === undefined
          ? this.options.capability === undefined
            ? {}
            : { auth: { status: this.options.capability } }
          : { authStatus: this.options.wrongCapability },
      }
      if (this.options.early === 'before') this.sendStatus(this.options.earlyStatus ?? { state: 'authenticated' })
      this.initializeResponseSent.value = true
      this.send({ id: message.id, result: response })
      if (this.options.early === 'after') this.sendStatus(this.options.earlyStatus ?? { state: 'authenticated' })
      return
    }
    if (message.method === 'session/new') {
      this.send({ id: message.id, result: { sessionId: 'memory-session' } })
    }
  }

  send(message: WireMessage): void {
    if (!this.stdout.destroyed) this.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
  }

  sendRaw(frame: string): void {
    if (!this.stdout.destroyed) this.stdout.write(`${frame}\n`)
  }

  sendStatus(value: unknown): void {
    this.send({ method: 'auth/status_update', params: value })
  }

  sendStatusRaw(frame: string): void {
    this.sendRaw(frame)
  }

  respond(id: unknown, result: unknown): void {
    this.send({ id, result })
  }

  respondError(id: unknown, message: string): void {
    this.send({ id, error: { code: -32000, message, data: { accounts: SECRET, _meta: SECRET } } })
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.completion.resolve({ exitCode: 0, signal: null })
    this.stdin.destroy()
    this.stdout.destroy()
  }
}

const agents = new Set<MemoryAgent>()
const sessions = new Set<AcpSession>()

afterEach(async () => {
  await Promise.all([...sessions].map(session => session.close().catch(() => {})))
  for (const agent of agents) agent.dispose()
  sessions.clear()
  agents.clear()
  vi.restoreAllMocks()
})

function setup(options: AgentOptions = {}, extra: Partial<AcpConnectOptions> = {}) {
  const agent = new MemoryAgent(options)
  const spawn = (_spec: SubprocessSpawnSpec): SubprocessHandle => agent.handle
  const connect = async (): Promise<AcpSession> => {
    const session = await connectAcpSession({
      spawn,
      spawnSpec: {
        argv: ['memory-agent'], cwd: process.cwd(),
        stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' },
        graceMs: 10,
      },
      eofGraceMs: 10,
      ...extra,
    })
    sessions.add(session)
    return session
  }
  return { agent, connect }
}

async function waitForMessage(agent: MemoryAgent, predicate: (message: WireMessage) => boolean): Promise<WireMessage> {
  return vi.waitFor(() => {
    const message = agent.messages.find(predicate)
    if (!message) throw new Error('等待 ACP 消息')
    return message
  }, { timeout: 1000, interval: 1 })
}

function frame(method: string, payload: unknown, id?: number): string {
  return JSON.stringify({
    jsonrpc: '2.0',
    ...(id === undefined ? { method, params: payload } : { id, result: payload }),
  })
}

function sizedFrame(bytes: number, method: string, _payloadKey: 'params' | 'result' = 'params', id?: number): string {
  const base = frame(method, { state: 'authenticated', unknownField: '' }, id)
  const remaining = bytes - Buffer.byteLength(base)
  if (remaining < 0) throw new Error(`无法构造 ${bytes} 字节认证状态帧`)
  const extra = '中'.repeat(Math.floor(remaining / 3)) + 'x'.repeat(remaining % 3)
  return frame(method, { state: 'authenticated', unknownField: extra }, id)
}

function statuses(events: Array<AuthStatus>): string {
  return JSON.stringify(events)
}

describe('ACP 连接级认证状态', () => {
  it('只信任原始 initialize 的 agentCapabilities.auth.status，SDK 剥字段也不能丢失能力', async () => {
    const supported = setup({ capability: { _meta: { extension: true } } }, { onAuthStatus: () => {} })
    const session = await supported.connect()
    expect(session.info.initialize.agentCapabilities?.auth).not.toHaveProperty('status')
    expect(session.authStatus).toEqual({ supported: true, state: 'unknown' })

    const unsupported = setup({ wrongCapability: {} }, { onAuthStatus: () => {} })
    const second = await unsupported.connect()
    expect(second.authStatus).toEqual({ supported: false, state: 'unknown' })
    await expect(second.refreshAuthStatus()).rejects.toThrow()
    expect(unsupported.agent.messages.some(message => message.method === 'auth/status')).toBe(false)
  })

  it.each([
    ['布尔值', true],
    ['数组', []],
    ['空值', null],
    ['非法元数据', { _meta: SECRET }],
  ] as const)('严格拒绝%s的认证状态能力声明', async (_label, capability) => {
    const events: AuthStatus[] = []
    const driver = setup({ capability }, { onAuthStatus: (status) => { events.push(status) } })
    const session = await driver.connect()
    expect(session.authStatus).toEqual({ supported: false, state: 'unknown' })
    await expect(session.refreshAuthStatus()).rejects.toThrow()
    expect(driver.agent.messages.some(message => message.method === 'auth/status')).toBe(false)
    expect(statuses(events)).not.toContain(SECRET)
  })

  it.each(['authenticated', 'unauthenticated', 'not_required', 'unknown'] as const)('发布公开四态 %s', async (state) => {
    const events: AuthStatus[] = []
    const driver = setup({ capability: {} }, { onAuthStatus: (status) => { events.push(status) } })
    const session = await driver.connect()
    driver.agent.sendStatus({ state: 'authenticated' })
    await vi.waitFor(() => { expect(session.authStatus.state).toBe('authenticated') }, { timeout: 1000, interval: 1 })
    driver.agent.sendStatus({ state })
    await vi.waitFor(() => { expect(session.authStatus.state).toBe(state) }, { timeout: 1000, interval: 1 })
    expect(events.at(-1)).toEqual({ supported: true, state })
  })

  it('丢弃未知字段，账户结构合法时也只暴露四态', async () => {
    const events: AuthStatus[] = []
    const driver = setup({ capability: {} }, { onAuthStatus: (status) => { events.push(status) } })
    const session = await driver.connect()
    driver.agent.sendStatus({
      state: 'authenticated',
      accounts: [{ label: '公开账号', email: SECRET, _meta: { email: SECRET } }],
      _meta: { accounts: SECRET },
      unknownField: SECRET,
    })
    await vi.waitFor(() => { expect(session.authStatus.state).toBe('authenticated') }, { timeout: 1000, interval: 1 })
    expect(statuses(events)).not.toContain(SECRET)
    expect(statuses(events)).not.toContain('accounts')
    expect(statuses(events)).not.toContain('email')
    expect(statuses(events)).not.toContain('_meta')
    expect(session.authStatus).toEqual({ supported: true, state: 'authenticated' })
  })

  it.each([
    ['未来状态', { state: 'future_state', unknownField: SECRET }],
    ['布尔状态', { state: true }],
    ['数字状态', { state: 1 }],
    ['非法账号', { state: 'other', accounts: [{ label: 9, email: SECRET }] }],
    ['非数组账号', { state: 'authenticated', accounts: SECRET }],
    ['非法账号标签', { state: 'authenticated', accounts: [{ label: 9, email: SECRET }] }],
    ['非法元数据', { state: 'authenticated', _meta: SECRET }],
    ['空值', null],
    ['数组', []],
  ] as Array<[string, unknown]>)('%s安全投影 unknown，且不泄露输入', async (_label, value) => {
    const events: AuthStatus[] = []
    const driver = setup({ capability: {} }, { onAuthStatus: (status) => { events.push(status) } })
    const session = await driver.connect()
    driver.agent.sendStatus({ state: 'authenticated' })
    await vi.waitFor(() => { expect(session.authStatus.state).toBe('authenticated') }, { timeout: 1000, interval: 1 })
    driver.agent.sendStatus(value)
    await vi.waitFor(() => {
      expect(session.authStatus).toEqual({ supported: true, state: 'unknown' })
    }, { timeout: 1000, interval: 1 })
    expect(events.at(-1)).toEqual({ supported: true, state: 'unknown' })
    expect(statuses(events)).not.toContain(SECRET)
  })

  it.each(['before', 'after'] as const)('initialize %s 到达的状态只在能力确认后发布', async (position) => {
    const events: AuthStatus[] = []
    let publishedBeforeResponse = false
    const driver = setup(
      { capability: {}, early: position, earlyStatus: { state: 'authenticated', accounts: [{ label: '账号', email: SECRET }] } },
      { onAuthStatus: (status) => {
        if (!driver.agent.initializeResponseSent.value) publishedBeforeResponse = true
        events.push(status)
      } },
    )
    const session = await driver.connect()
    expect(publishedBeforeResponse).toBe(false)
    expect(session.authStatus).toEqual({ supported: true, state: 'authenticated' })
    expect(events.some(status => status.supported && status.state === 'authenticated')).toBe(true)
    expect(statuses(events)).not.toContain(SECRET)

    const unsupportedEvents: AuthStatus[] = []
    let unsupportedPublishedBeforeResponse = false
    const unsupported = setup(
      { wrongCapability: {}, early: position, earlyStatus: { state: 'authenticated', email: SECRET } },
      { onAuthStatus: (status) => {
        if (!unsupported.agent.initializeResponseSent.value) unsupportedPublishedBeforeResponse = true
        unsupportedEvents.push(status)
      } },
    )
    const unsupportedSession = await unsupported.connect()
    expect(unsupportedPublishedBeforeResponse).toBe(false)
    expect(unsupportedSession.authStatus).toEqual({ supported: false, state: 'unknown' })
    expect(unsupportedEvents.every(status => status.state === 'unknown')).toBe(true)
    expect(statuses(unsupportedEvents)).not.toContain(SECRET)
  })

  it('初始化结果尚未收到时暂存通知而不调用回调', async () => {
    const onAuthStatus = vi.fn()
    const driver = setup({ holdInitialize: true }, { onAuthStatus })
    const connecting = driver.connect()
    const request = await waitForMessage(driver.agent, message => message.method === 'initialize')
    driver.agent.sendStatus({ state: 'authenticated', unknownField: SECRET })
    await new Promise<void>((resolve) => { setImmediate(resolve) })
    expect(onAuthStatus).not.toHaveBeenCalled()
    driver.agent.respond(request.id, { protocolVersion: 1, agentCapabilities: { auth: { status: {} } } })
    const session = await connecting
    expect(session.authStatus).toEqual({ supported: true, state: 'authenticated' })
    expect(JSON.stringify(onAuthStatus.mock.calls)).not.toContain(SECRET)
  })

  it('通知先于查询响应时，旧响应不能覆盖新通知', async () => {
    const events: AuthStatus[] = []
    const driver = setup({ capability: {} }, { onAuthStatus: (status) => { events.push(status) } })
    const session = await driver.connect()
    const pending = session.refreshAuthStatus()
    const request = await waitForMessage(driver.agent, message => message.method === 'auth/status')
    driver.agent.sendStatus({ state: 'authenticated', accounts: [{ label: '账号', email: SECRET }] })
    driver.agent.respond(request.id, { state: 'unauthenticated', _meta: { email: SECRET } })
    await expect(pending).resolves.toEqual({ supported: true, state: 'authenticated' })
    expect(session.authStatus).toEqual({ supported: true, state: 'authenticated' })
    expect(statuses(events)).not.toContain(SECRET)
  })

  it.each([
    null,
    { state: true },
    { state: 'authenticated', accounts: Array.from({ length: 65 }, () => ({ label: '账号' })) },
  ])('查询响应结构无效时安全归为未知', async (result) => {
    const driver = setup({ capability: {} })
    const session = await driver.connect()
    const pending = session.refreshAuthStatus()
    const request = await waitForMessage(driver.agent, message => message.method === 'auth/status')
    driver.agent.respond(request.id, result)
    await expect(pending).resolves.toEqual({ supported: true, state: 'unknown' })
  })

  it('查询失败不会抹掉该查询期间较新的通知', async () => {
    const driver = setup({ capability: {} })
    const session = await driver.connect()
    const pending = session.refreshAuthStatus()
    const request = await waitForMessage(driver.agent, message => message.method === 'auth/status')
    driver.agent.sendStatus({ state: 'authenticated' })
    driver.agent.respondError(request.id, SECRET)
    await expect(pending).rejects.toThrow('查询失败')
    expect(session.authStatus).toEqual({ supported: true, state: 'authenticated' })
  })

  it('只允许一个在途查询，回执仍只返回公开快照', async () => {
    const driver = setup({ capability: {} })
    const session = await driver.connect()
    const first = session.refreshAuthStatus()
    const request = await waitForMessage(driver.agent, message => message.method === 'auth/status')
    await expect(session.refreshAuthStatus()).rejects.toThrow()
    expect(driver.agent.messages.filter(message => message.method === 'auth/status')).toHaveLength(1)
    driver.agent.respond(request.id, { state: 'authenticated', accounts: [{ label: '账号', email: SECRET }] })
    await expect(first).resolves.toEqual({ supported: true, state: 'authenticated' })
    expect(JSON.stringify(session.authStatus)).not.toContain(SECRET)
  })

  it('状态接收回调失败时关闭连接且不暴露原始异常', async () => {
    const driver = setup({ capability: {} }, { onAuthStatus: (status) => {
      if (status.state === 'authenticated') throw new Error(SECRET)
    } })
    const session = await driver.connect()
    const pending = session.refreshAuthStatus()
    const request = await waitForMessage(driver.agent, message => message.method === 'auth/status')
    driver.agent.respond(request.id, { state: 'authenticated' })
    const failure: unknown = await pending.catch((error: unknown) => error)
    expect(String(failure)).toContain('接收方失败')
    expect(String(failure)).not.toContain(SECRET)
    await session.closed
    expect(session.authStatus).toEqual({ supported: false, state: 'unknown' })
  })

  it('查询信号在发送前取消只拒绝，不发送请求也不关闭连接', async () => {
    const driver = setup({ capability: {} })
    const session = await driver.connect()
    const controller = new AbortController()
    controller.abort()
    await expect(session.refreshAuthStatus(controller.signal)).rejects.toThrow()
    expect(driver.agent.messages.some(message => message.method === 'auth/status')).toBe(false)
    expect(session.authStatus).toEqual({ supported: true, state: 'unknown' })
  })

  it('查询期间 close 会拒绝在途请求并重置 getter', async () => {
    const driver = setup({ capability: {} })
    const session = await driver.connect()
    const pending = session.refreshAuthStatus()
    await waitForMessage(driver.agent, message => message.method === 'auth/status')
    const closing = session.close()
    const failure: unknown = await pending.catch((error: unknown) => error)
    await closing
    expect(failure).toBeInstanceOf(Error)
    expect(String(failure)).not.toContain(SECRET)
    expect(session.authStatus).toEqual({ supported: false, state: 'unknown' })
  })

  it('查询期间 abort 会拒绝在途请求且不泄露异常数据', async () => {
    const driver = setup({ capability: {} })
    const session = await driver.connect()
    const controller = new AbortController()
    const pending = session.refreshAuthStatus(controller.signal)
    await waitForMessage(driver.agent, message => message.method === 'auth/status')
    controller.abort()
    const failure: unknown = await pending.catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(Error)
    expect(String(failure)).not.toContain(SECRET)
    await session.closed
    expect(session.authStatus).toEqual({ supported: false, state: 'unknown' })
  })

  it('查询取消时清理失败不暴露进程提供方的异常', async () => {
    const driver = setup({ capability: {} })
    const session = await driver.connect()
    vi.spyOn(driver.agent, 'waitForExit').mockRejectedValue(new Error(SECRET))
    const controller = new AbortController()
    const pending = session.refreshAuthStatus(controller.signal)
    await waitForMessage(driver.agent, message => message.method === 'auth/status')
    controller.abort()
    const failure: unknown = await pending.catch((error: unknown) => error)
    expect(String(failure)).toContain('清理失败')
    expect(String(failure)).not.toContain(SECRET)
    await expect(session.closed).rejects.toThrow()
  })

  it('远端错误只返回安全错误，不反射 accounts、邮箱或 _meta', async () => {
    const driver = setup({ capability: {} })
    const session = await driver.connect()
    const pending = session.refreshAuthStatus()
    const request = await waitForMessage(driver.agent, message => message.method === 'auth/status')
    driver.agent.respondError(request.id, `远端错误 ${SECRET}`)
    const failure: unknown = await pending.catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(Error)
    expect(String(failure)).not.toContain(SECRET)
    expect(String(failure)).not.toContain('accounts')
    expect(String(failure)).not.toContain('email')
    expect(String(failure)).not.toContain('_meta')
  })

  it('重连不会继承上一连接的状态或回调', async () => {
    const firstEvents: AuthStatus[] = []
    const firstDriver = setup({ capability: {} }, { onAuthStatus: (status) => { firstEvents.push(status) } })
    const first = await firstDriver.connect()
    firstDriver.agent.sendStatus({ state: 'authenticated' })
    await vi.waitFor(() => { expect(first.authStatus.state).toBe('authenticated') }, { timeout: 1000, interval: 1 })
    await first.close()

    const secondEvents: AuthStatus[] = []
    const secondDriver = setup({ capability: {} }, { onAuthStatus: (status) => { secondEvents.push(status) } })
    const second = await secondDriver.connect()
    expect(second.authStatus).toEqual({ supported: true, state: 'unknown' })
    const firstCount = firstEvents.length
    firstDriver.agent.sendStatus({ state: 'unauthenticated' })
    secondDriver.agent.sendStatus({ state: 'not_required' })
    await vi.waitFor(() => { expect(second.authStatus.state).toBe('not_required') }, { timeout: 1000, interval: 1 })
    expect(first.authStatus).toEqual({ supported: false, state: 'unknown' })
    expect(firstEvents).toHaveLength(firstCount)
    expect(secondEvents.at(-1)).toEqual({ supported: true, state: 'not_required' })
  })

  it('认证状态通知恰好 16 KiB 时接受，超限时关闭或投影 unknown', async () => {
    const exactDriver = setup({ capability: {} })
    const exact = await exactDriver.connect()
    const exactFrame = sizedFrame(AUTH_STATUS_BYTES, 'auth/status_update')
    expect(Buffer.byteLength(exactFrame)).toBe(AUTH_STATUS_BYTES)
    exactDriver.agent.sendStatusRaw(exactFrame)
    await vi.waitFor(() => { expect(exact.authStatus.state).toBe('authenticated') }, { timeout: 1000, interval: 1 })

    const largeEvents: AuthStatus[] = []
    const largeDriver = setup({ capability: {} }, { onAuthStatus: (status) => { largeEvents.push(status) } })
    const large = await largeDriver.connect()
    largeDriver.agent.sendStatus({ state: 'not_required' })
    await vi.waitFor(() => { expect(large.authStatus.state).toBe('not_required') }, { timeout: 1000, interval: 1 })
    const before = largeEvents.length
    const largeFrame = sizedFrame(AUTH_STATUS_BYTES + 1, 'auth/status_update')
    expect(Buffer.byteLength(largeFrame)).toBe(AUTH_STATUS_BYTES + 1)
    largeDriver.agent.sendStatusRaw(largeFrame)
    await vi.waitFor(() => {
      if (largeEvents.length > before || (large.authStatus.state === 'unknown' && !large.authStatus.supported)) return true
      throw new Error('超限认证状态未处理')
    }, { timeout: 1000, interval: 1 })
    expect(large.authStatus.state).toBe('unknown')
  })

  it('认证状态响应恰好 16 KiB 时接受，超限响应安全拒绝', async () => {
    const exactDriver = setup({ capability: {} })
    const exact = await exactDriver.connect()
    const exactQuery = exact.refreshAuthStatus()
    const exactRequest = await waitForMessage(exactDriver.agent, message => message.method === 'auth/status')
    const exactResponse = sizedFrame(AUTH_STATUS_BYTES, 'auth/status', 'result', Number(exactRequest.id))
    expect(Buffer.byteLength(exactResponse)).toBe(AUTH_STATUS_BYTES)
    expect(exactRequest.params).toEqual({})
    exactDriver.agent.sendRaw(exactResponse)
    await expect(exactQuery).resolves.toMatchObject({ supported: true, state: 'authenticated' })

    const largeDriver = setup({ capability: {} })
    const large = await largeDriver.connect()
    const largeQuery = large.refreshAuthStatus()
    const largeRequest = await waitForMessage(largeDriver.agent, message => message.method === 'auth/status')
    const largeResponse = sizedFrame(AUTH_STATUS_BYTES + 1, 'auth/status', 'result', Number(largeRequest.id))
    expect(Buffer.byteLength(largeResponse)).toBe(AUTH_STATUS_BYTES + 1)
    largeDriver.agent.sendRaw(largeResponse)
    const failure: unknown = await largeQuery.catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(Error)
    expect(String(failure)).not.toContain(SECRET)
    expect(large.authStatus).toEqual({ supported: true, state: 'unknown' })
  })
})
