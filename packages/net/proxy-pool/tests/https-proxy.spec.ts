/** HTTPS 代理的证书校验、凭据保密和取消行为回归。 */
import { once } from 'node:events'
import { createServer as createHttpsServer } from 'node:https'
import { connect as tcpConnect, createServer as createTcpServer, type AddressInfo, type Socket } from 'node:net'
import { getCACertificates, setDefaultCACertificates, TLSSocket } from 'node:tls'
import { describe, expect, it, vi } from 'vitest'
import { dialThrough } from '../src/dialer.ts'
import { parseProxyLink } from '../src/links.ts'
import type { ProxyNode } from '../src/types.ts'
import { TLS_TEST_CERT, TLS_TEST_HOST, TLS_TEST_KEY } from './tls-fixture.ts'

/** 经原始 TCP 中继捕获线上字节，避免把 TLS 解密后的请求误当作明文。 */
async function tlsProxy(): Promise<{
  port: number
  wire: Buffer[]
  requests: { authority: string; authorization: string | undefined }[]
  close(): Promise<void>
}> {
  const wire: Buffer[] = []
  const requests: { authority: string; authorization: string | undefined }[] = []
  const sockets = new Set<Socket>()
  const track = (socket: Socket) => {
    sockets.add(socket)
    socket.once('close', () => { sockets.delete(socket) })
    socket.on('error', () => {})
  }
  const proxy = createHttpsServer({ key: TLS_TEST_KEY, cert: TLS_TEST_CERT })
  proxy.on('connection', track)
  proxy.on('connect', (req, socket) => {
    requests.push({ authority: req.url ?? '', authorization: req.headers['proxy-authorization'] })
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    socket.on('data', (chunk) => { socket.write(chunk) })
  })
  await new Promise<void>((resolve) => { proxy.listen(0, '127.0.0.1', resolve) })
  const proxyPort = (proxy.address() as AddressInfo).port
  const relay = createTcpServer((client) => {
    track(client)
    const upstream = tcpConnect(proxyPort, '127.0.0.1')
    track(upstream)
    client.on('data', (chunk) => { wire.push(Buffer.from(chunk)) })
    client.pipe(upstream).pipe(client)
  })
  await new Promise<void>((resolve) => { relay.listen(0, '127.0.0.1', resolve) })
  return {
    port: (relay.address() as AddressInfo).port,
    wire,
    requests,
    close: async () => {
      for (const socket of sockets) socket.destroy()
      await Promise.all([
        new Promise<void>((resolve) => { relay.close(() => { resolve() }) }),
        new Promise<void>((resolve) => { proxy.close(() => { resolve() }) }),
      ])
    },
  }
}

/** 只在当前测试线程信任本地证书，并在测试结束后恢复原有信任库。 */
async function withTestCa(run: () => Promise<void>): Promise<void> {
  const original = getCACertificates('default')
  setDefaultCACertificates([...original, TLS_TEST_CERT])
  try {
    await run()
  } finally {
    setDefaultCACertificates(original)
  }
}

const credentials = 'proxy-user:proxy-password'
const basic = Buffer.from(credentials).toString('base64')
const target = { host: 'example.org', port: 443 }

async function expectDialFailure(node: ProxyNode, message: RegExp): Promise<void> {
  const failure: unknown = await dialThrough(node, target).then(
    (stream) => { stream.destroy(); return undefined },
    (error: unknown) => error,
  )
  expect(failure).toBeInstanceOf(Error)
  expect(failure).toMatchObject({ code: 'PROXY_DIAL_FAILED' })
  expect((failure as Error).message).toMatch(message)
}

function httpsLink(port: number, query = `sni=${TLS_TEST_HOST}`): string {
  return `https://proxy-user:proxy-password@127.0.0.1:${port}?${query}#secure`
}

function expectNoPlaintext(wire: Buffer[]): void {
  const bytes = Buffer.concat(wire)
  expect(bytes.length).toBeGreaterThan(0)
  expect(bytes.includes(Buffer.from(credentials))).toBe(false)
  expect(bytes.includes(Buffer.from(basic))).toBe(false)
  expect(bytes.includes(Buffer.from('Proxy-Authorization'))).toBe(false)
  expect(bytes.includes(Buffer.from('CONNECT example.org:443'))).toBe(false)
}

describe('HTTPS forward proxy', () => {
  it('校验证书后通过 TLS 发送 CONNECT 和 Basic 凭据，并透传数据', async () => {
    const proxy = await tlsProxy()
    try {
      await withTestCa(async () => {
        const node = parseProxyLink(httpsLink(proxy.port))
        const stream = await dialThrough(node, target)
        try {
          expect(proxy.requests).toEqual([{ authority: 'example.org:443', authorization: `Basic ${basic}` }])
          const reply = once(stream, 'data')
          stream.write('tunnel-data')
          const [data] = await reply as [Buffer]
          expect(data.toString()).toBe('tunnel-data')
          expectNoPlaintext(proxy.wire)
        } finally {
          stream.destroy()
        }
      })
    } finally {
      await proxy.close()
    }
  })

  it('拒绝不受信任的证书，不发送 CONNECT 或凭据', async () => {
    const proxy = await tlsProxy()
    try {
      await expectDialFailure(parseProxyLink(httpsLink(proxy.port)), /certificate/i)
      expect(proxy.requests).toEqual([])
      expectNoPlaintext(proxy.wire)
    } finally {
      await proxy.close()
    }
  })

  it.each(['', 'sni=wrong.example'])('拒绝主机名不匹配的受信任证书（%s）', async (query) => {
    const proxy = await tlsProxy()
    try {
      await withTestCa(async () => {
        await expectDialFailure(parseProxyLink(httpsLink(proxy.port, query)), /altname|certificate/i)
        expect(proxy.requests).toEqual([])
        expectNoPlaintext(proxy.wire)
      })
    } finally {
      await proxy.close()
    }
  })

  it.each(['allowInsecure=1', 'insecure=1'])('不允许关闭 HTTPS 代理的证书校验（%s）', async (option) => {
    const node = parseProxyLink(httpsLink(1, `sni=${TLS_TEST_HOST}&${option}`))
    await expectDialFailure(node, /cannot disable TLS verification/)
  })

  it('TLS 握手期间中止时结束拨号并关闭连接', async () => {
    let peer: Socket | undefined
    const server = createTcpServer((socket) => { peer = socket; socket.resume() })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    const controller = new AbortController()
    const writes = vi.spyOn(TLSSocket.prototype, 'write')
    try {
      const connected = once(server, 'connection')
      const dialing = dialThrough(parseProxyLink(httpsLink((server.address() as AddressInfo).port)), {
        ...target, signal: controller.signal,
      })
      await connected
      await once(peer!, 'data')
      expect(writes.mock.calls.some(([data]) => String(data).startsWith('CONNECT '))).toBe(false)
      controller.abort()
      await expect(dialing).rejects.toMatchObject({ code: 'PROXY_DIAL_FAILED' })
      if (peer !== undefined && !peer.destroyed) await once(peer, 'close')
    } finally {
      controller.abort()
      writes.mockRestore()
      peer?.destroy()
      await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    }
  })
})
