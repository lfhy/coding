import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { RpcTransport } from '../src/transport.ts'

describe('ACP 消息字节边界', () => {
  it('分片 UTF-8 在恰好上限时被完整解析', async () => {
    const input = new PassThrough()
    const output = new PassThrough()
    const received: Record<string, unknown>[] = []
    const closed = Promise.withResolvers<Error>()
    const message = { jsonrpc: '2.0', method: 'session/update', params: { text: '中文' } }
    const encoded = Buffer.from(JSON.stringify(message))
    new RpcTransport(input, output, encoded.length, (value) => { received.push(value) }, (error) => { closed.resolve(error) })
    for (const byte of encoded) input.write(Buffer.from([byte]))
    input.end('\n')
    await closed.promise
    expect(received).toEqual([message])
  })

  it('按字节而非字符数拒绝超出上限的单帧', async () => {
    const input = new PassThrough()
    const output = new PassThrough()
    const closed = Promise.withResolvers<Error>()
    const encoded = Buffer.from(JSON.stringify({ jsonrpc: '2.0', method: '通知', params: { text: '中文' } }))
    new RpcTransport(input, output, encoded.length - 1, () => {}, (error) => { closed.resolve(error) })
    input.end(Buffer.concat([encoded, Buffer.from('\n')]))
    expect((await closed.promise).message).toContain('超过字节上限')
  })

  it('发送消息也按完整 JSON 字节数限制', () => {
    const message = { jsonrpc: '2.0', method: '通知', params: { text: '中文' } }
    const size = Buffer.byteLength(JSON.stringify(message))
    const accepted = new RpcTransport(new PassThrough(), new PassThrough(), size, () => {}, () => {})
    expect(() => { accepted.notify(message.method, message.params) }).not.toThrow()
    const rejected = new RpcTransport(new PassThrough(), new PassThrough(), size - 1, () => {}, () => {})
    expect(() => { rejected.notify(message.method, message.params) }).toThrow('超过字节上限')
  })
})
