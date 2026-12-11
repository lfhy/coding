/**
 * 带逐条字节上限的 ACP JSON-RPC 传输，不记录外部消息内容。
 * @module coding-acp-client/transport
 */

import type { Readable, Writable } from 'node:stream'

type RpcId = string | number | null
type RpcMessage = Record<string, unknown>
type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; maxResponseBytes?: number }

/** 单个进程的 JSON-RPC 请求、响应和关闭状态。 */
export class RpcTransport {
  private readonly pending = new Map<number, Pending>()
  private nextId = 0
  private error: Error | undefined

  constructor(
    private readonly input: Readable,
    private readonly output: Writable,
    private readonly maxBytes: number,
    private readonly onMessage: (message: RpcMessage, bytes: number) => void,
    private readonly onClose: (error: Error) => void,
  ) {
    output.on('error', this.handleOutputError)
    output.once('close', this.handleOutputClose)
    void this.read()
  }

  private readonly handleOutputError = (): void => { this.fail(new Error('ACP 标准输入不可用')) }
  private readonly handleOutputClose = (): void => { this.output.off('error', this.handleOutputError) }

  private async read(): Promise<void> {
    let buffer = Buffer.allocUnsafe(Math.min(this.maxBytes, 8192))
    let size = 0
    const decoder = new TextDecoder('utf-8', { fatal: true })
    try {
      for await (const chunk of this.input) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        let offset = 0
        while (offset < bytes.length) {
          const newline = bytes.indexOf(10, offset)
          const end = newline === -1 ? bytes.length : newline
          const part = bytes.subarray(offset, end)
          const required = size + part.length
          if (required > this.maxBytes) throw new Error('ACP 消息超过字节上限')
          if (required > buffer.length) {
            const next = Buffer.allocUnsafe(Math.min(this.maxBytes, Math.max(required, buffer.length * 2)))
            buffer.copy(next, 0, 0, size)
            buffer = next
          }
          part.copy(buffer, size)
          size = required
          if (newline === -1) break
          if (size) {
            let parsed: unknown
            try {
              parsed = JSON.parse(decoder.decode(buffer.subarray(0, size)))
            } catch {
              throw new Error('ACP 消息不是有效的 UTF-8 JSON')
            }
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('ACP 消息格式无效')
            this.receive(parsed as RpcMessage, size)
            // 让响应的等待者先提交轮次状态，再处理同一数据块中的后续请求。
            await Promise.resolve()
            if (this.error) return
          }
          size = 0
          offset = newline + 1
        }
      }
      if (size) throw new Error('ACP 消息未以换行结束')
      throw new Error('ACP 标准输出已关闭')
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error('ACP 传输失败'))
    }
  }

  private receive(message: RpcMessage, bytes: number): void {
    if (message.jsonrpc !== '2.0') throw new Error('ACP JSON-RPC 版本无效')
    if (typeof message.method === 'string') {
      if ('id' in message && !isId(message.id)) throw new Error('ACP 请求标识无效')
      this.onMessage(message, bytes)
      return
    }
    if (typeof message.id !== 'number' || !Number.isSafeInteger(message.id)) throw new Error('ACP 响应标识无效')
    const pending = this.pending.get(message.id)
    if (!pending) return
    this.pending.delete(message.id)
    if (pending.maxResponseBytes !== undefined && bytes > pending.maxResponseBytes) {
      pending.reject(new Error('ACP 响应超过字节上限'))
      return
    }
    if ('result' in message && !('error' in message)) pending.resolve(message.result)
    else if ('error' in message && !('result' in message)) pending.reject(new Error('ACP 请求被远端拒绝'))
    else pending.reject(new Error('ACP 响应格式无效'))
  }

  private send(message: RpcMessage): void {
    if (this.error) throw this.error
    const bytes = encodeMessage(message, this.maxBytes)
    if (this.output.writableLength + bytes.length > this.maxBytes * 2) throw new Error('ACP 输出缓冲区已满')
    this.output.write(bytes, (error) => { if (error) this.fail(new Error('ACP 标准输入不可用')) })
  }

  /**
   * 发送请求并等待相同标识的响应；连接关闭时拒绝。
   * @param method - ACP 方法名。
   * @param params - 请求参数。
   * @param maxResponseBytes - 可选的完整响应帧字节上限。
   * @returns 未经方法专属校验的响应。
   */
  request(method: string, params: unknown, maxResponseBytes?: number): Promise<unknown> {
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, ...(maxResponseBytes === undefined ? {} : { maxResponseBytes }) })
      try { this.send({ jsonrpc: '2.0', id, method, params }) } catch (error) {
        this.pending.delete(id)
        reject(error instanceof Error ? error : new Error('ACP 消息发送失败'))
      }
    })
  }

  /** 发送不需要响应的通知。 */
  notify(method: string, params: unknown): void {
    this.send({ jsonrpc: '2.0', method, params })
  }

  /** 返回远端请求结果；调用方负责拒绝不支持的方法。 */
  respond(id: RpcId, result: unknown): void {
    this.send({ jsonrpc: '2.0', id, result })
  }

  /** 返回不支持的方法，不反射远端输入。 */
  rejectMethod(id: RpcId): void {
    this.send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } })
  }

  /** 关闭所有待处理请求，且只通知所有者一次。 */
  fail(error: Error): void {
    if (this.error) return
    this.error = error
    // 放弃本端的读取所有权，脱组后代继续持有 stdout 也不能让读取任务常驻。
    this.input.destroy()
    for (const pending of this.pending.values()) pending.reject(error)
    this.pending.clear()
    this.onClose(error)
  }
}

/** 先累计序列化字节下界，避免为超大字符串分配完整的 JSON 副本。 */
function encodeMessage(message: RpcMessage, maxBytes: number): Buffer {
  let minimum = 0
  const json = JSON.stringify(message, function (this: unknown, key: string, value: unknown) {
    const omitted = value === undefined || typeof value === 'function' || typeof value === 'symbol'
    if (omitted && !Array.isArray(this)) return value
    if (key && !Array.isArray(this)) minimum += Buffer.byteLength(key) + 3
    if (omitted || value === null) minimum += 4
    else if (typeof value === 'string') minimum += Buffer.byteLength(value) + 2
    else if (typeof value === 'number') minimum += Number.isFinite(value) ? String(value).length : 4
    else if (typeof value === 'boolean') minimum += value ? 4 : 5
    else if (typeof value === 'object') minimum += 2
    if (minimum > maxBytes) throw new Error('ACP 消息超过字节上限')
    return value
  })
  if (Buffer.byteLength(json) > maxBytes) throw new Error('ACP 消息超过字节上限')
  return Buffer.from(`${json}\n`, 'utf8')
}

/** 判断传入的 JSON-RPC 请求标识。 */
export function isId(value: unknown): value is RpcId {
  return value === null || (typeof value === 'string' && Buffer.byteLength(value, 'utf8') <= 256)
    || (typeof value === 'number' && Number.isSafeInteger(value))
}
