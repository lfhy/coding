/** 本地工作台的终端由原 Agent 持有，网络连接只持有独立的输入和输出流。 */
import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { BrowserTerminal } from '@deepseek-ai/dsh-api-terminal-controller/terminal'
import type { TerminalInput, WebTerminalId } from '@deepseek-ai/dsh-api-terminal-controller/types'
import type { Agent } from 'coding-agent'
import type { SubprocessTerminalHandle } from 'coding-subprocess'
import type { Config } from './index.ts'
import type { ResolvedTerminalShell, TerminalUpgradeRequest } from './terminal.ts'

type Policy = Pick<Config, 'terminalReconnectMs' | 'terminalMaxDetached' | 'terminalScrollback' | 'terminalBufferBytes'>
type Launch = { readonly shell: ResolvedTerminalShell; readonly handle: SubprocessTerminalHandle }
type Limits = { readonly maxInputBytes: number; readonly maxCols: number; readonly maxRows: number }
interface AttachOptions {
  readonly agent: Agent
  readonly cwd: string
  readonly request: TerminalUpgradeRequest
  readonly signal: AbortSignal
  readonly limits: Limits
  readonly launch: (signal: AbortSignal) => Promise<Launch>
}

interface Process {
  readonly terminal: BrowserTerminal
  readonly shell: ResolvedTerminalShell
  readonly handle: SubprocessTerminalHandle
}

interface Entry {
  readonly agent: Agent
  readonly cwd: string
  readonly id: WebTerminalId
  readonly lifetime: AbortController
  readonly ready: Promise<Process>
  connection: AbortSignal | undefined
  timer?: NodeJS.Timeout
  closing?: Promise<void>
}

/** WebSocket 已串行处理控制帧。任一时刻最多有一个等待命令和一个等待确认的写入。 */
class Uplink implements AsyncIterableIterator<TerminalInput> {
  private sequence = 0
  private stopped = false
  private frame: TerminalInput | undefined
  private reader: PromiseWithResolvers<IteratorResult<TerminalInput>> | undefined
  private pending: PromiseWithResolvers<void> | undefined

  [Symbol.asyncIterator](): AsyncIterableIterator<TerminalInput> { return this }

  next(): Promise<IteratorResult<TerminalInput>> {
    if (this.stopped) return Promise.resolve({ done: true, value: undefined })
    if (this.frame) {
      const value = this.frame
      this.frame = undefined
      return Promise.resolve({ done: false, value })
    }
    this.reader = Promise.withResolvers()
    return this.reader.promise
  }

  return(): Promise<IteratorResult<TerminalInput>> {
    this.stopped = true
    this.reader?.resolve({ done: true, value: undefined })
    this.pending?.reject(new Error('终端连接已结束'))
    this.pending = undefined
    this.reader = undefined
    this.frame = undefined
    return Promise.resolve({ done: true, value: undefined })
  }

  send(command: { type: 'write'; data: string; typed: true } | { type: 'resize'; cols: number; rows: number }): Promise<void> {
    if (this.stopped || this.pending) throw new Error('终端暂不接受输入')
    const input = { ...command, sequence: ++this.sequence }
    this.pending = Promise.withResolvers()
    if (this.reader) {
      this.reader.resolve({ done: false, value: input })
      this.reader = undefined
    } else this.frame = input
    return this.pending.promise
  }

  acknowledge(sequence: number, refusal: string | undefined): void {
    if (this.stopped) return
    if (this.sequence !== sequence || !this.pending) throw new Error('终端应答顺序无效')
    if (refusal) this.pending.reject(new Error(refusal))
    else this.pending.resolve()
    this.pending = undefined
  }
}

/** 传输层退出后由连接所有者决定分离或回收。 */
export interface TerminalAttachment extends Pick<SubprocessTerminalHandle, 'pid' | 'output' | 'done' | 'write' | 'resize' | 'terminate'> {
  readonly resumeId: string
  detach(): Promise<void>
}

async function* output(
  terminal: BrowserTerminal, uplink: Uplink, limits: Limits, signal: AbortSignal, resumed: boolean,
): AsyncGenerator<Buffer> {
  try {
    for await (const frame of terminal.attach(uplink, limits, signal)) {
      switch (frame.type) {
        case 'output':
          yield Buffer.from(frame.data)
          break
        case 'ack':
          uplink.acknowledge(frame.sequence, frame.refusal)
          break
        case 'snapshot':
        case 'state':
          if (frame.type === 'snapshot') {
            // 重连替换旧 xterm 画面，不能把快照追加到断线前相同的历史后面。
            if (resumed) yield Buffer.from('\x1bc')
            if (frame.screen) yield Buffer.from(frame.screen)
          }
          if (frame.info.state === 'failed') throw new Error(frame.info.error ?? '终端进程异常退出')
          if (frame.info.state === 'exited') return
          break
      }
    }
  } finally {
    await uplink.return()
  }
}

/** 只缓存暂时断线的本地用户终端，主动关闭、Agent 销毁与 Host 退出立即终止进程。 */
export class TerminalPool {
  private readonly entries = new Map<string, Entry>()
  private readonly detached = new Set<Entry>()
  private stopped = false

  constructor(private readonly policy: Policy, private readonly report: (error: unknown) => void) {}

  private async start(id: WebTerminalId, options: AttachOptions, lifetime: AbortController): Promise<Process> {
    const { signal, request, cwd } = options
    const cancel = () => { lifetime.abort(signal.reason) }
    signal.addEventListener('abort', cancel, { once: true })
    let launch: Launch | undefined
    try {
      launch = await options.launch(lifetime.signal)
      lifetime.signal.throwIfAborted()
      const { shell, handle } = launch
      const terminal = new BrowserTerminal({
        pid: handle.pid, output: handle.output, done: handle.done,
        write: data => handle.write(data),
        resize: (cols, rows) => handle.resize(cols, rows),
        terminate: () => handle.terminate(),
        inspectForeground: () => handle.inspectForeground(),
        signalForeground: command => handle.signalForeground(command),
        // 旧 PTY 没有可靠的空闲证据，不启用官方活动监控，由断线期限负责回收。
        inspectActivity: () => Promise.resolve({ state: 'unknown', revision: 0 }),
      }, {
        id, title: shell.name, shell, cwd, cols: request.cols, rows: request.rows,
        origin: 'user', control: 'user', state: 'running', exitCode: null,
      }, this.policy.terminalScrollback, this.policy.terminalBufferBytes)
      return { terminal, shell, handle }
    } catch (error) {
      await launch?.handle.terminate()
      throw error
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }

  async attach(options: AttachOptions): Promise<{ shell: ResolvedTerminalShell; handle: TerminalAttachment }> {
    const { agent, request, signal, cwd, limits } = options
    signal.throwIfAborted()
    if (this.stopped) throw new Error('终端服务正在退出')
    const existing = request.resumeId === undefined ? undefined : this.entries.get(request.resumeId)
    let entry: Entry
    if (existing !== undefined) {
      if (existing.agent !== agent || existing.cwd !== cwd || existing.closing || existing.connection) {
        throw new Error('不能恢复这个终端')
      }
      entry = existing
      clearTimeout(entry.timer)
      this.detached.delete(entry)
      entry.connection = signal
    } else {
      const id = randomUUID() as WebTerminalId
      const lifetime = new AbortController()
      const ready = this.start(id, options, lifetime)
      entry = { id, agent, cwd, lifetime, ready, connection: signal }
      this.entries.set(id, entry)
    }
    try {
      const { terminal, shell, handle } = await entry.ready
      signal.throwIfAborted()
      entry.lifetime.signal.throwIfAborted()
      const uplink = new Uplink()
      const release = async (detach: boolean): Promise<void> => {
        await uplink.return()
        if (entry.connection !== signal) return
        entry.connection = undefined
        if (!detach || entry.closing || terminal.info.state !== 'running' || this.stopped) return this.close(entry)
        this.detached.add(entry)
        entry.timer = setTimeout(() => { void this.close(entry).catch(this.report) }, this.policy.terminalReconnectMs)
        entry.timer.unref()
        if (this.detached.size > this.policy.terminalMaxDetached) {
          const oldest = this.detached.values().next().value
          if (oldest !== undefined) await this.close(oldest)
        }
      }
      return {
        shell, handle: {
          pid: terminal.pid, resumeId: entry.id, done: handle.done,
          output: Readable.from(output(terminal, uplink, limits, signal, existing !== undefined)),
          write: data => uplink.send({ type: 'write', data, typed: true }),
          resize: (cols, rows) => uplink.send({ type: 'resize', cols, rows }),
          detach: () => release(true),
          terminate: () => release(false),
        },
      }
    } catch (error) {
      await this.close(entry)
      throw error
    }
  }

  private close(entry: Entry): Promise<void> {
    entry.closing ??= (async () => {
      clearTimeout(entry.timer)
      this.detached.delete(entry)
      entry.lifetime.abort()
      const result = await entry.ready.catch(() => undefined)
      await result?.terminal.dispose()
      this.entries.delete(entry.id)
    })().catch((error: unknown) => {
      delete entry.closing
      throw error
    })
    return entry.closing
  }

  async dispose(agent?: Agent): Promise<void> {
    if (agent === undefined) this.stopped = true
    const entries = [...this.entries.values()].filter(entry => agent === undefined || entry.agent === agent)
    const settled = await Promise.allSettled(entries.map(entry => this.close(entry)))
    const failures = settled.flatMap<unknown>(outcome => outcome.status === 'rejected' ? [outcome.reason as unknown] : [])
    if (failures.length > 0) throw new AggregateError(failures, '工作台终端退出失败')
  }
}
