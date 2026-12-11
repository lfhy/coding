/** 使用内存流验证不可信 ACP 进程的安全与生命周期边界。 */
import { PassThrough, Writable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SubprocessHandle, SubprocessOutcome, SubprocessSpawnSpec } from 'coding-subprocess'
import { connectAcpSession, type AcpConnectOptions, type AcpSession } from '../src/index.ts'

type WireMessage = Record<string, unknown>

const modelOptions = (currentValue = 'small') => [{
  id: 'engine', name: '模型', category: 'model', type: 'select', currentValue,
  options: [{ name: '小', value: 'small' }, { name: '大', value: 'large' }],
}]

/** 内存代理只处理握手与模型回执，其余消息由各测试主动驱动。 */
class MemoryAgent {
  readonly stdout = new PassThrough()
  readonly messages: WireMessage[] = []
  readonly completion = Promise.withResolvers<SubprocessOutcome>()
  readonly terminate = vi.fn()
  readonly exit = Promise.withResolvers<boolean>()
  readonly stdin: Writable
  readonly handle: SubprocessHandle
  pid = 123
  autoHandshake = true
  holdPermissionWrite = false
  releasePermissionWrite: (() => void) | undefined
  waitForExit: SubprocessHandle['waitForExit'] = vi.fn(async () => true)
  private buffer = ''

  constructor() {
    this.stdin = new Writable({
      write: (chunk: Buffer, _encoding, done) => {
        this.buffer += chunk.toString('utf8')
        while (this.buffer.includes('\n')) {
          const end = this.buffer.indexOf('\n')
          const message = JSON.parse(this.buffer.slice(0, end)) as WireMessage
          this.buffer = this.buffer.slice(end + 1)
          this.messages.push(message)
          this.respondAutomatically(message)
          if (this.holdPermissionWrite && typeof message.id === 'string' && 'result' in message) {
            this.releasePermissionWrite = () => { done() }
            return
          }
        }
        done()
      },
    })
    const getPid = (): number => this.pid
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

  private respondAutomatically(message: WireMessage): void {
    if (!this.autoHandshake) return
    if (message.method === 'initialize') queueMicrotask(() => { this.send({ id: message.id, result: {
      protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: false } },
    } }) })
    if (message.method === 'session/new') queueMicrotask(() => { this.send({ id: message.id, result: {
      sessionId: 'security-session', configOptions: modelOptions(),
    } }) })
    if (message.method === 'session/set_config_option') {
      const params = message.params as { value: string }
      queueMicrotask(() => { this.send({ id: message.id, result: { configOptions: modelOptions(params.value) } }) })
    }
  }

  send(message: WireMessage): void {
    this.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
  }

  request(id: string | number, params: unknown): void {
    this.send({ id, method: 'session/request_permission', params })
  }

  async message(predicate: (message: WireMessage) => boolean): Promise<WireMessage> {
    return vi.waitFor(() => {
      const found = this.messages.find(predicate)
      if (found === undefined) throw new Error('等待 ACP 消息')
      return found
    }, { interval: 5, timeout: 1000 })
  }

  async finishPrompt(): Promise<void> {
    const prompt = await this.message(message => message.method === 'session/prompt')
    this.send({ id: prompt.id, result: { stopReason: 'end_turn' } })
  }

  async connect(extra: Partial<AcpConnectOptions> = {}): Promise<AcpSession> {
    const spawnSpec: SubprocessSpawnSpec = {
      argv: ['memory-agent'], cwd: process.cwd(),
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' }, graceMs: 10,
    }
    const session = await connectAcpSession({ spawn: () => this.handle, spawnSpec, eofGraceMs: 10, ...extra })
    sessions.add(session)
    return session
  }

  dispose(): void {
    this.holdPermissionWrite = false
    this.releasePermissionWrite?.()
    this.exit.resolve(true)
    this.completion.resolve({ exitCode: 0, signal: null })
    this.stdin.destroy()
    this.stdout.destroy()
  }
}

const agents = new Set<MemoryAgent>()
const sessions = new Set<AcpSession>()

afterEach(async () => {
  for (const agent of agents) agent.dispose()
  await Promise.all([...sessions].map(session => session.close().catch(() => {})))
  agents.clear()
  sessions.clear()
  vi.restoreAllMocks()
})

const permission = (options: unknown = [{ optionId: 'once', kind: 'allow_once', name: '允许一次' }], toolCall: unknown = { toolCallId: 'tool-1' }) => ({
  sessionId: 'security-session', toolCall, options,
})

describe('ACP 安全回归', () => {
  it('启动期间 pid 暂为 -1 时取消也终止并等待远端树退出', async () => {
    const agent = new MemoryAgent()
    agent.pid = -1
    agent.autoHandshake = false
    agent.waitForExit = vi.fn((signal?: AbortSignal) => {
      if (signal === undefined) return agent.exit.promise
      return new Promise<boolean>((resolve) => {
        if (signal.aborted) { resolve(false); return }
        signal.addEventListener('abort', () => { resolve(false) }, { once: true })
        void agent.exit.promise.then(resolve)
      })
    })
    const controller = new AbortController()
    const spawnSpec: SubprocessSpawnSpec = {
      argv: ['memory-agent'], cwd: process.cwd(), stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' },
      graceMs: 10, signal: controller.signal,
    }
    const connecting = connectAcpSession({ spawn: () => agent.handle, spawnSpec, eofGraceMs: 10 })
    void connecting.catch(() => {})
    controller.abort()
    agent.pid = 123
    await vi.waitFor(() => { expect(agent.terminate).toHaveBeenCalledOnce() }, { timeout: 1000, interval: 5 })
    expect(agent.stdin.writableEnded).toBe(true)
    expect(agent.waitForExit).toHaveBeenCalledTimes(2)
    let settled = false
    void connecting.finally(() => { settled = true }).catch(() => {})
    await Promise.resolve()
    expect(settled).toBe(false)
    agent.exit.resolve(true)
    await expect(connecting).rejects.toThrow()
  })

  it('启动期间无法证明退出时不得把清理报告为成功', async () => {
    const agent = new MemoryAgent()
    agent.pid = -1
    agent.autoHandshake = false
    agent.waitForExit = vi.fn(async () => { throw new Error('无法确认远端退出') })
    const controller = new AbortController()
    const spawnSpec: SubprocessSpawnSpec = {
      argv: ['memory-agent'], cwd: process.cwd(), stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' },
      graceMs: 10, signal: controller.signal,
    }
    const connecting = connectAcpSession({ spawn: () => agent.handle, spawnSpec, eofGraceMs: 10 })
    controller.abort()
    agent.completion.reject(new Error('远端启动结果未知'))
    await expect(connecting).rejects.toThrow('无法确认远端退出')
    expect(agent.terminate).toHaveBeenCalledOnce()
  })

  it.each([
    ['合法重复', permission()],
    ['畸形参数重复', null],
  ])('同轮收到%s时撤销原审批，不能先取消再授权', async (_label, duplicate) => {
    const agent = new MemoryAgent()
    const seen = Promise.withResolvers<AbortSignal>()
    const decision = Promise.withResolvers<string>()
    const handler = vi.fn((_request: unknown, signal: AbortSignal) => {
      seen.resolve(signal)
      return decision.promise
    })
    const session = await agent.connect({ requestPermission: handler })
    const result = session.prompt([{ type: 'text', text: '测试' }])
    void result.catch(() => {})
    await agent.message(message => message.method === 'session/prompt')
    agent.request(900, permission())
    const approvalSignal = await seen.promise
    agent.request(900, duplicate)
    await expect(result).rejects.toThrow()
    await session.closed
    expect(approvalSignal.aborted).toBe(true)
    decision.resolve('once')
    await Promise.resolve()
    const replies = agent.messages.filter(message => message.id === 900 && 'result' in message)
    expect(replies).toEqual([{ jsonrpc: '2.0', id: 900, result: { outcome: { outcome: 'cancelled' } } }])
    expect(handler).toHaveBeenCalledOnce()
  })

  it('同轮已答复的权限 ID 再次出现时不能再次授权', async () => {
    const agent = new MemoryAgent()
    const handler = vi.fn(async () => 'once')
    const session = await agent.connect({ requestPermission: handler })
    const result = session.prompt([{ type: 'text', text: '测试' }])
    void result.catch(() => {})
    await agent.message(message => message.method === 'session/prompt')
    agent.request(900, permission())
    const first = await agent.message(message => message.id === 900 && 'result' in message)
    expect(first.result).toEqual({ outcome: { outcome: 'selected', optionId: 'once' } })
    agent.request(900, permission())
    await expect(result).rejects.toThrow()
    await session.closed
    expect(handler).toHaveBeenCalledOnce()
    expect(agent.messages.filter(message => message.id === 900 && 'result' in message)).toHaveLength(1)
  })

  it('不同轮次可以重新使用已经结束的权限 ID', async () => {
    const agent = new MemoryAgent()
    const handler = vi.fn(async () => 'once')
    const session = await agent.connect({ requestPermission: handler })
    for (let round = 0; round < 2; round++) {
      const result = session.prompt([{ type: 'text', text: '测试' }])
      await vi.waitFor(() => {
        expect(agent.messages.filter(message => message.method === 'session/prompt')).toHaveLength(round + 1)
      }, { timeout: 1000, interval: 5 })
      agent.request(900, permission())
      await vi.waitFor(() => {
        expect(agent.messages.filter(message => message.id === 900 && 'result' in message)).toHaveLength(round + 1)
      }, { timeout: 1000, interval: 5 })
      const prompt = agent.messages.filter(message => message.method === 'session/prompt').at(-1)
      if (!prompt) throw new Error('测试轮次请求不存在')
      agent.send({ id: prompt.id, result: { stopReason: 'end_turn' } })
      await expect(result).resolves.toMatchObject({ stopReason: 'end_turn' })
    }
    expect(handler).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['无选项', []],
    ['只有常驻选项', [{ optionId: 'always', kind: 'allow_always', name: '总是允许' }]],
  ])('%s时立即取消且不调用审批器', async (_label, options) => {
    const agent = new MemoryAgent()
    const handler = vi.fn(async () => 'always')
    const session = await agent.connect({ requestPermission: handler })
    const result = session.prompt([{ type: 'text', text: '测试' }])
    await agent.message(message => message.method === 'session/prompt')
    agent.request(901, permission(options))
    const reply = await agent.message(message => message.id === 901 && 'result' in message)
    expect(reply.result).toEqual({ outcome: { outcome: 'cancelled' } })
    expect(handler).not.toHaveBeenCalled()
    await agent.finishPrompt()
    await expect(result).resolves.toMatchObject({ stopReason: 'end_turn' })
  })

  it('按 UTF-8 字节拒绝超长请求 ID，并允许恰好上限的 ID', async () => {
    const agent = new MemoryAgent()
    const handler = vi.fn(async () => 'once')
    const session = await agent.connect({ requestPermission: handler })
    const result = session.prompt([{ type: 'text', text: '测试' }])
    void result.catch(() => {})
    await agent.message(message => message.method === 'session/prompt')
    const boundary = `${'中'.repeat(85)}a`
    expect(Buffer.byteLength(boundary)).toBe(256)
    agent.request(boundary, permission())
    const accepted = await agent.message(message => message.id === boundary && 'result' in message)
    expect(accepted.result).toEqual({ outcome: { outcome: 'selected', optionId: 'once' } })
    agent.request('中'.repeat(86), permission())
    await expect(result).rejects.toThrow()
    await session.closed
    expect(handler).toHaveBeenCalledOnce()
  })

  it.each([
    ['部分非法位置', { toolCallId: 'tool-1', locations: [{ path: '/visible' }, { path: '/omitted', line: 'invalid' }] }],
    ['非法工具类别', { toolCallId: 'tool-1', kind: 'invalid-kind' }],
    ['部分非法内容', { toolCallId: 'tool-1', content: [
      { type: 'content', content: { type: 'text', text: '可显示' } },
      { type: 'content', content: { type: 'text', text: 42 } },
    ] }],
  ])('SDK 会丢弃的%s不能交给审批器', async (_label, toolCall) => {
    const agent = new MemoryAgent()
    const handler = vi.fn(async () => 'once')
    const session = await agent.connect({ requestPermission: handler })
    const result = session.prompt([{ type: 'text', text: '测试' }])
    await agent.message(message => message.method === 'session/prompt')
    agent.request(902, permission(undefined, toolCall))
    const reply = await agent.message(message => message.id === 902 && 'result' in message)
    expect(reply.result).toEqual({ outcome: { outcome: 'cancelled' } })
    expect(handler).not.toHaveBeenCalled()
    await agent.finishPrompt()
    await expect(result).resolves.toMatchObject({ stopReason: 'end_turn' })
  })

  it('完整权限信息仍可交由用户批准一次', async () => {
    const agent = new MemoryAgent()
    const handler = vi.fn(async () => 'once')
    const session = await agent.connect({ requestPermission: handler })
    const result = session.prompt([{ type: 'text', text: '测试' }])
    await agent.message(message => message.method === 'session/prompt')
    agent.request(903, permission(undefined, { toolCallId: 'tool-1', kind: 'edit', locations: [{ path: '/visible', line: 1 }] }))
    const reply = await agent.message(message => message.id === 903 && 'result' in message)
    expect(reply.result).toEqual({ outcome: { outcome: 'selected', optionId: 'once' } })
    expect(handler).toHaveBeenCalledOnce()
    await agent.finishPrompt()
    await expect(result).resolves.toMatchObject({ stopReason: 'end_turn' })
  })

  it('不能把其他类别的配置作为模型切换', async () => {
    const agent = new MemoryAgent()
    const observed = vi.fn()
    const session = await agent.connect({ onUpdate: observed })
    const option = { ...modelOptions()[0], id: 'model', category: 'mode' }
    agent.send({ method: 'session/update', params: {
      sessionId: 'security-session', update: { sessionUpdate: 'config_option_update', configOptions: [option] },
    } })
    await vi.waitFor(() => { expect(observed).toHaveBeenCalledOnce() }, { timeout: 1000, interval: 5 })
    await expect(session.setModel('model', 'small')).rejects.toThrow('模型配置不存在')
    expect(agent.messages.some(message => message.method === 'session/set_config_option')).toBe(false)
  })

  it('修改模型和图片能力快照不能改变内部校验依据', async () => {
    const agent = new MemoryAgent()
    const session = await agent.connect()
    const snapshot = session.info
    const option = snapshot.configOptions.find(item => item.id === 'engine')
    if (!option || option.type !== 'select') throw new Error('测试模型配置不存在')
    const first = option.options[0]
    if (!first || !('value' in first)) throw new Error('测试模型选项不存在')
    first.value = 'forged'
    const capabilities = snapshot.initialize.agentCapabilities?.promptCapabilities
    if (!capabilities) throw new Error('测试图片能力不存在')
    capabilities.image = true
    await expect(session.setModel('engine', 'forged')).rejects.toThrow('模型选项不存在')
    await expect(session.prompt([{ type: 'image', mimeType: 'image/png', data: 'AQID' }])).rejects.toThrow('不支持图片')
    expect(agent.messages.some(message => message.method === 'session/set_config_option')).toBe(false)
    expect(agent.messages.some(message => message.method === 'session/prompt')).toBe(false)
  })

  it('修改模型切换回执和配置通知不能污染后续校验', async () => {
    const agent = new MemoryAgent()
    const observed = vi.fn((notification: Parameters<NonNullable<AcpConnectOptions['onUpdate']>>[0]) => {
      const update = notification.update
      if (update.sessionUpdate !== 'config_option_update') return
      const option = update.configOptions[0]
      if (!option || option.type !== 'select') throw new Error('测试通知配置不存在')
      const first = option.options[0]
      if (!first || !('value' in first)) throw new Error('测试通知选项不存在')
      first.value = 'forged-update'
    })
    const session = await agent.connect({ onUpdate: observed })
    const confirmed = await session.setModel('engine', 'large')
    const option = confirmed[0]
    if (!option || option.type !== 'select') throw new Error('测试回执配置不存在')
    const first = option.options[0]
    if (!first || !('value' in first)) throw new Error('测试回执选项不存在')
    first.value = 'forged-receipt'
    await expect(session.setModel('engine', 'forged-receipt')).rejects.toThrow('模型选项不存在')
    agent.send({ method: 'session/update', params: {
      sessionId: 'security-session', update: { sessionUpdate: 'config_option_update', configOptions: modelOptions() },
    } })
    await vi.waitFor(() => { expect(observed).toHaveBeenCalledOnce() }, { timeout: 1000, interval: 5 })
    await expect(session.setModel('engine', 'forged-update')).rejects.toThrow('模型选项不存在')
    await expect(session.setModel('engine', 'forged-receipt')).rejects.toThrow('模型选项不存在')
    expect(agent.messages.filter(message => message.method === 'session/set_config_option')).toHaveLength(1)
  })

  it('审批回执遭遇输出背压时关闭连接而非静默丢失', async () => {
    const agent = new MemoryAgent()
    const handler = vi.fn(async () => 'once')
    const session = await agent.connect({ requestPermission: handler, maxMessageBytes: 500 })
    const result = session.prompt([{ type: 'text', text: '测试' }])
    void result.catch(() => {})
    await agent.message(message => message.method === 'session/prompt')
    agent.holdPermissionWrite = true
    for (let index = 0; index < 4; index++) agent.request(`${'x'.repeat(200)}${index}`, permission())
    await vi.waitFor(() => { expect(handler).toHaveBeenCalledTimes(4) }, { timeout: 1000, interval: 5 })
    await expect(result).rejects.toThrow('权限回应发送失败')
    await session.closed
  })

  it('关闭后销毁 stdout 并移除 stdin 的错误监听，不投递迟到更新', async () => {
    const agent = new MemoryAgent()
    const onUpdate = vi.fn()
    const session = await agent.connect({ onUpdate })
    expect(agent.stdin.listenerCount('error')).toBeGreaterThan(0)
    await session.close()
    expect(agent.stdout.destroyed).toBe(true)
    await vi.waitFor(() => { expect(agent.stdin.listenerCount('error')).toBe(0) }, { timeout: 1000, interval: 5 })
    agent.send({ method: 'session/update', params: {
      sessionId: 'security-session', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '迟到' } },
    } })
    await new Promise<void>((resolve) => { setImmediate(resolve) })
    expect(onUpdate).not.toHaveBeenCalled()
  })
})
