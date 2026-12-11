/** 代理池在握手未完成时的套接字所有权回归；所有连接均限于本机回环。 */
import { Context } from '@deepseek-ai/cordis'
import { EventEmitter } from 'node:events'
import { createServer as createHttpServer } from 'node:http'
import { connect, createServer as createTcpServer, Server, Socket, type AddressInfo } from 'node:net'
import { inspect } from 'node:util'
import { describe, expect, it, vi } from 'vitest'
import ProxyPoolService from '../src/index.ts'
import { dialThrough } from '../src/dialer.ts'
import { parseProxyLink } from '../src/links.ts'

const HOST = '127.0.0.1'
const USERNAME = 'ownership-test-user'
const PASSWORD = 'ownership-test-password'
const TARGET = { host: HOST, port: 9 }
const WAIT_MS = 2_000

type Protocol = 'http' | 'socks5'
type Stage = 'greeting' | 'authentication' | 'connect'
type Behavior = 'continue' | 'hold' | 'end' | 'reset'
type Exchange = { stage: Stage; socket: Socket; auth?: string }

/** 超时只使当前断言失败；计时器无论成功还是失败都会清除。 */
async function bounded<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => { reject(new Error(`${label} timed out`)) }, WAIT_MS)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/** 真实 HTTP 或 SOCKS5 代理，只解析握手，不连接请求中的目标。 */
async function fakeProxy(protocol: Protocol, behavior: (stage: Stage) => Behavior) {
  const server: Server = protocol === 'http' ? createHttpServer() : createTcpServer()
  const events = new EventEmitter()
  const exchanges: Exchange[] = []
  const peers = new Map<Socket, Promise<void>>()
  let closing = false

  const record = (stage: Stage, socket: Socket, auth?: string): Behavior => {
    exchanges.push({ stage, socket, ...(auth === undefined ? {} : { auth }) })
    events.emit('exchange')
    return behavior(stage)
  }
  const respond = (socket: Socket, action: Behavior, partial: Buffer, success: Buffer): boolean => {
    if (action === 'continue') { socket.write(success); return true }
    if (action === 'end') socket.end(partial)
    if (action === 'reset') socket.resetAndDestroy()
    return false
  }

  server.on('connection', (socket) => {
    socket.on('error', () => {})
    socket.once('end', () => { socket.destroy() })
    peers.set(socket, new Promise<void>((resolve) => { socket.once('close', resolve) }))
    if (closing) { socket.destroy(); return }
    if (protocol !== 'socks5') return
    let stage: Stage = 'greeting'
    let buffered = Buffer.alloc(0)
    socket.on('data', (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk])
      while (true) {
        if (stage === 'greeting') {
          if (buffered.length < 2 || buffered.length < 2 + buffered[1]!) return
          const greeting = buffered.subarray(0, 2 + buffered[1]!)
          buffered = buffered.subarray(greeting.length)
          const action = record(stage, socket)
          if (!respond(socket, action, Buffer.from([0x05]), Buffer.from([0x05, 0x02]))) return
          stage = 'authentication'
        } else if (stage === 'authentication') {
          if (buffered.length < 2) return
          const userLength = buffered[1]!
          if (buffered.length < 3 + userLength) return
          const passLength = buffered[2 + userLength]!
          const length = 3 + userLength + passLength
          if (buffered.length < length) return
          const user = buffered.subarray(2, 2 + userLength).toString()
          const pass = buffered.subarray(3 + userLength, length).toString()
          buffered = buffered.subarray(length)
          const action = record(stage, socket, `${user}:${pass}`)
          if (!respond(socket, action, Buffer.from([0x01]), Buffer.from([0x01, 0x00]))) return
          stage = 'connect'
        } else {
          if (buffered.length < 5) return
          const addressLength = buffered[3] === 0x01 ? 4
            : buffered[3] === 0x04 ? 16
              : buffered[3] === 0x03 ? 1 + buffered[4]! : -1
          if (addressLength < 0 || buffered.length < 4 + addressLength + 2) return
          buffered = buffered.subarray(4 + addressLength + 2)
          const action = record(stage, socket)
          respond(socket, action, Buffer.from([0x05, 0x00]), Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 9]))
          return
        }
      }
    })
  })
  if (protocol === 'http') {
    const httpServer = server as ReturnType<typeof createHttpServer>
    httpServer.on('connect', (request, socket) => {
      const peer = socket as Socket
      peer.resume()
      const action = record('connect', peer, request.headers['proxy-authorization'])
      respond(peer, action, Buffer.from('HTTP/1.1 200 Connect'), Buffer.from('HTTP/1.1 200 Connection Established\r\n\r\n'))
    })
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, HOST, () => { server.off('error', reject); resolve() })
  })
  const port = (server.address() as AddressInfo).port

  return {
    port,
    exchanges,
    peers,
    node: () => parseProxyLink(`${protocol}://${USERNAME}:${PASSWORD}@${HOST}:${port}#ownership`),
    waitFor: async (stage: Stage, count = 1): Promise<Exchange[]> => {
      let listener: (() => void) | undefined
      try {
        return await bounded(new Promise<Exchange[]>((resolve) => {
          listener = () => {
            const matching = exchanges.filter(exchange => exchange.stage === stage)
            if (matching.length >= count) resolve(matching)
          }
          events.on('exchange', listener)
          listener()
        }), `waiting for ${protocol} ${stage}`)
      } finally {
        if (listener !== undefined) events.off('exchange', listener)
      }
    },
    close: async (): Promise<void> => {
      closing = true
      for (const socket of peers.keys()) socket.destroy()
      await bounded(new Promise<void>((resolve, reject) => {
        server.close((error) => { if (error) reject(error); else resolve() })
      }), 'closing fake proxy')
      await bounded(Promise.all([...peers.values()]).then(() => {}), 'closing fake proxy peers')
    },
  }
}

/** 拨号立即绑定拒绝处理，避免中途断言失败时产生未处理拒绝。 */
function captureFailure(promise: ReturnType<typeof dialThrough>): Promise<unknown> {
  return promise.then(
    (stream) => { stream.destroy(); return undefined },
    (error: unknown) => error,
  )
}

function expectSafeFailure(error: unknown): void {
  expect(error).toBeInstanceOf(Error)
  expect(error).toMatchObject({ code: 'PROXY_DIAL_FAILED' })
  const diagnostic = inspect(error, { depth: 6 })
  expect(diagnostic).not.toContain(USERNAME)
  expect(diagnostic).not.toContain(PASSWORD)
  expect(diagnostic).not.toContain(Buffer.from(`${USERNAME}:${PASSWORD}`).toString('base64'))
}

function requestClient(port: number, kind: 'connect' | 'forward'): Socket {
  const client = connect(port, HOST)
  client.on('error', () => {})
  client.once('connect', () => {
    client.write(kind === 'connect'
      ? `CONNECT ${HOST}:9 HTTP/1.1\r\nHost: ${HOST}:9\r\n\r\n`
      : `GET http://${HOST}:9/resource HTTP/1.1\r\nHost: ${HOST}:9\r\nConnection: close\r\n\r\n`)
  })
  return client
}

function closed(socket: Socket): Promise<void> {
  if (socket.closed) return Promise.resolve()
  return new Promise((resolve) => { socket.once('close', resolve) })
}

/** 观察池拥有的本端套接字，避免把远端收到关闭事件误当成释放完成的时序证据。 */
function observePoolSockets(inboundPort: number, proxyPort: number) {
  const sockets = new Set<Socket>()
  const serverEmit = Reflect.get(Server.prototype, 'emit')
  const socketEmit = Reflect.get(Socket.prototype, 'emit')
  const serverSpy = vi.spyOn(Server.prototype, 'emit').mockImplementation(function (this: Server, event: string | symbol, ...args: unknown[]) {
    const address = event === 'connection' ? this.address() : null
    if (address !== null && typeof address === 'object' && address.port === inboundPort && args[0] instanceof Socket) sockets.add(args[0])
    return Reflect.apply(serverEmit, this, [event, ...args]) as boolean
  })
  const socketSpy = vi.spyOn(Socket.prototype, 'emit').mockImplementation(function (this: Socket, event: string | symbol, ...args: unknown[]) {
    if (event === 'connect' && this.remotePort === proxyPort) sockets.add(this)
    return Reflect.apply(socketEmit, this, [event, ...args]) as boolean
  })
  return { sockets, restore: () => { serverSpy.mockRestore(); socketSpy.mockRestore() } }
}

function expectCredentialsReceived(protocol: Protocol, exchanges: Exchange[]): void {
  const auth = exchanges.find(exchange => exchange.auth !== undefined)?.auth
  expect(auth).toBe(protocol === 'http'
    ? `Basic ${Buffer.from(`${USERNAME}:${PASSWORD}`).toString('base64')}`
    : `${USERNAME}:${PASSWORD}`)
}

describe('代理池握手资源所有权', () => {
  it('正向请求隔离下游代理认证，保留目标认证与上游代理认证', async () => {
    const targetSeen = Promise.withResolvers<{ authorization: string | undefined; proxyAuthorization: string | undefined }>()
    const proxySeen = Promise.withResolvers<{ authority: string | undefined; authorization: string | undefined }>()
    const sockets = new Set<Socket>()
    const track = (socket: Socket): void => {
      sockets.add(socket)
      socket.once('close', () => { sockets.delete(socket) })
      socket.on('error', () => {})
    }
    const target = createHttpServer((req, res) => {
      targetSeen.resolve({ authorization: req.headers.authorization, proxyAuthorization: req.headers['proxy-authorization'] })
      res.writeHead(200, { 'content-length': '2', connection: 'close' })
      res.end('ok')
    })
    const proxy = createHttpServer()
    target.on('connection', track)
    proxy.on('connection', track)
    const ctx = new Context()
    let client: Socket | undefined
    const listen = (server: Server): Promise<void> => bounded(new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, HOST, () => { server.off('error', reject); resolve() })
    }), 'starting local server')
    try {
      await listen(target)
      const targetPort = (target.address() as AddressInfo).port
      proxy.on('connect', (req, socket, head) => {
        proxySeen.resolve({ authority: req.url, authorization: req.headers['proxy-authorization'] })
        const upstream = connect(targetPort, HOST)
        track(upstream)
        upstream.once('connect', () => {
          socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
          if (head.length > 0) upstream.write(head)
          socket.pipe(upstream).pipe(socket)
        })
        upstream.once('error', () => { socket.destroy() })
        socket.once('error', () => { upstream.destroy() })
      })
      await listen(proxy)
      const proxyPort = (proxy.address() as AddressInfo).port
      const pool = new ProxyPoolService(ctx, { refresh: { enabled: false } })
      await bounded(pool.ready(), 'starting pool')
      pool.registerNode(parseProxyLink(`http://${USERNAME}:${PASSWORD}@${HOST}:${proxyPort}`))
      const downstreamAuth = `Basic ${Buffer.from('downstream-user:downstream-password').toString('base64')}`
      const targetAuth = 'Bearer target-test-token'
      const received = Promise.withResolvers<string>()
      let response = ''
      const request = connect(pool.port, HOST)
      client = request
      request.once('error', received.reject)
      request.on('data', (chunk: Buffer) => {
        response += chunk.toString('latin1')
        if (response.includes('\r\n\r\nok')) received.resolve(response)
      })
      request.once('connect', () => {
        request.write([
          `GET http://${HOST}:${targetPort}/protected HTTP/1.1`,
          `Host: ${HOST}:${targetPort}`,
          `Proxy-Authorization: ${downstreamAuth}`,
          `Authorization: ${targetAuth}`,
          'Connection: close', '', '',
        ].join('\r\n'))
      })
      const [targetRequest, proxyRequest, result] = await bounded(
        Promise.all([targetSeen.promise, proxySeen.promise, received.promise]), 'forwarding authenticated request',
      )
      expect(result).toContain('HTTP/1.1 200')
      expect(targetRequest).toEqual({ authorization: targetAuth, proxyAuthorization: undefined })
      expect(proxyRequest).toEqual({
        authority: `${HOST}:${targetPort}`,
        authorization: `Basic ${Buffer.from(`${USERNAME}:${PASSWORD}`).toString('base64')}`,
      })
      expect(proxyRequest.authorization).not.toBe(downstreamAuth)
    } finally {
      client?.destroy()
      try { await bounded(ctx.fiber.dispose(), 'disposing pool') } finally {
        for (const socket of sockets) socket.destroy()
        await Promise.all([target, proxy].map(server => server.listening
          ? bounded(new Promise<void>((resolve) => { server.close(() => { resolve() }) }), 'closing local server')
          : Promise.resolve()))
      }
    }
  })

  it.each(['http', 'socks5'] as const)('%s 节点等待握手时，CONNECT 和普通 HTTP 客户端断开会取消对应拨号', async (protocol) => {
    const proxy = await fakeProxy(protocol, stage => stage === 'connect' ? 'hold' : 'continue')
    const ctx = new Context()
    const clients: Socket[] = []
    try {
      const pool = new ProxyPoolService(ctx)
      await bounded(pool.ready(), 'starting pool')
      pool.registerNode(proxy.node())
      for (const kind of ['connect', 'forward'] as const) {
        const client = requestClient(pool.port, kind)
        clients.push(client)
        const handshakes = await proxy.waitFor('connect', clients.length)
        const peer = handshakes[clients.length - 1]!.socket
        const peerClosed = proxy.peers.get(peer)!
        const clientClosed = closed(client)
        expectCredentialsReceived(protocol, proxy.exchanges)
        expect(peer.destroyed).toBe(false)
        client.destroy()
        await bounded(Promise.all([clientClosed, peerClosed]).then(() => {}), `closing ${kind} handshake`)
      }
    } finally {
      for (const client of clients) client.destroy()
      try { await proxy.close() } finally { await bounded(ctx.fiber.dispose(), 'disposing pool') }
    }
  })

  it('上游 CONNECT 不响应时按握手期限关闭客户端与上游', async () => {
    const proxy = await fakeProxy('http', () => 'hold')
    const ctx = new Context()
    let client: Socket | undefined
    try {
      const pool = new ProxyPoolService(ctx)
      await bounded(pool.ready(), 'starting pool')
      pool.registerNode(proxy.node())
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      client = requestClient(pool.port, 'connect')
      client.resume()
      const [exchange] = await proxy.waitFor('connect')
      const clientClosed = closed(client)
      const peerClosed = proxy.peers.get(exchange!.socket)!
      await vi.advanceTimersByTimeAsync(15_000)
      vi.useRealTimers()
      await bounded(Promise.all([clientClosed, peerClosed]).then(() => {}), 'closing timed-out handshake')
    } finally {
      vi.useRealTimers()
      client?.destroy()
      try { await proxy.close() } finally { await bounded(ctx.fiber.dispose(), 'disposing pool') }
    }
  })

  it.each(['http', 'socks5'] as const)('%s 节点握手中释放 fiber 会关闭入站和上游连接', async (protocol) => {
    const proxy = await fakeProxy(protocol, stage => stage === 'connect' ? 'hold' : 'continue')
    const ctx = new Context()
    const clients: Socket[] = []
    let disposing: Promise<void> | undefined
    let observation: ReturnType<typeof observePoolSockets> | undefined
    try {
      const pool = new ProxyPoolService(ctx)
      await bounded(pool.ready(), 'starting pool')
      pool.registerNode(proxy.node())
      observation = observePoolSockets(pool.port, proxy.port)
      clients.push(requestClient(pool.port, 'connect'), requestClient(pool.port, 'forward'))
      const handshakes = await proxy.waitFor('connect', 2)
      const peerCloses = handshakes.map(({ socket }) => proxy.peers.get(socket)!)
      const clientCloses = clients.map(closed)
      expect(handshakes.every(({ socket }) => !socket.destroyed)).toBe(true)
      expectCredentialsReceived(protocol, proxy.exchanges)
      expect(observation.sockets.size).toBe(4)

      disposing = ctx.fiber.dispose()
      await bounded(disposing, 'disposing pool during handshake')
      expect(pool.port).toBe(0)
      expect([...observation.sockets].every(socket => socket.closed)).toBe(true)
      await bounded(Promise.all([...clientCloses, ...peerCloses]).then(() => {}), 'waiting for all sockets to close')
      expect(clients.every(socket => socket.closed)).toBe(true)
      expect(handshakes.every(({ socket }) => socket.closed)).toBe(true)
    } finally {
      observation?.restore()
      for (const client of clients) client.destroy()
      try { await proxy.close() } finally { await bounded(disposing ?? ctx.fiber.dispose(), 'disposing pool') }
    }
  })
})

describe('独立拨号握手终止', () => {
  it.each([
    `trojan://${USERNAME}:${PASSWORD}@proxy.test:443`,
    `http://${USERNAME}:${PASSWORD}@bad host`,
    `vmess://${Buffer.from(`${USERNAME}:${PASSWORD}`).toString('base64')}`,
    `vmess://${Buffer.from(JSON.stringify({ add: 'proxy.test', id: USERNAME, port: PASSWORD })).toString('base64')}`,
  ])('非法代理链接错误不回显凭据', (link) => {
    let failure: unknown
    try { parseProxyLink(link) } catch (error) { failure = error }
    expect(failure).toMatchObject({ code: 'PROXY_LINK_INVALID' })
    const diagnostic = inspect(failure, { depth: 6 })
    expect(diagnostic).not.toContain(USERNAME)
    expect(diagnostic).not.toContain(PASSWORD)
    expect(diagnostic).not.toContain(Buffer.from(`${USERNAME}:${PASSWORD}`).toString('base64'))
  })

  it.each(['http', 'socks5'] as const)('%s 预取消不建立连接，错误不含凭据', async (protocol) => {
    const proxy = await fakeProxy(protocol, () => 'hold')
    const controller = new AbortController()
    const connectSpy = vi.spyOn(Socket.prototype, 'connect')
    controller.abort()
    try {
      const failure = await bounded(captureFailure(dialThrough(proxy.node(), { ...TARGET, signal: controller.signal })), 'pre-aborted dial')
      expectSafeFailure(failure)
      expect(connectSpy).not.toHaveBeenCalled()
      expect(proxy.peers.size).toBe(0)
    } finally {
      connectSpy.mockRestore()
      await proxy.close()
    }
  })

  it.each([
    { protocol: 'http', stage: 'connect' },
    { protocol: 'socks5', stage: 'greeting' },
    { protocol: 'socks5', stage: 'authentication' },
    { protocol: 'socks5', stage: 'connect' },
  ] as const)('$protocol 等待 $stage 时取消会关闭上游，错误不含凭据', async ({ protocol, stage }) => {
    const proxy = await fakeProxy(protocol, current => current === stage ? 'hold' : 'continue')
    const controller = new AbortController()
    try {
      const failure = captureFailure(dialThrough(proxy.node(), { ...TARGET, signal: controller.signal }))
      const [handshake] = await proxy.waitFor(stage)
      const peerClosed = proxy.peers.get(handshake!.socket)!
      if (stage !== 'greeting') expectCredentialsReceived(protocol, proxy.exchanges)
      controller.abort()
      expectSafeFailure(await bounded(failure, 'aborting pending dial'))
      await bounded(peerClosed, 'closing aborted proxy peer')
    } finally {
      controller.abort()
      await proxy.close()
    }
  })

  it('VLESS 等待握手应答时取消会关闭上游', async () => {
    const connected = Promise.withResolvers<Socket>()
    const server = createTcpServer((socket) => {
      socket.on('error', () => {})
      socket.on('end', () => { socket.destroy() })
      socket.once('data', () => { connected.resolve(socket) })
    })
    await new Promise<void>((resolve) => { server.listen(0, HOST, resolve) })
    const controller = new AbortController()
    let peer: Socket | undefined
    try {
      const port = (server.address() as AddressInfo).port
      const node = parseProxyLink(`vless://11111111-2222-3333-4444-555555555555@${HOST}:${port}`)
      const failure = captureFailure(dialThrough(node, { ...TARGET, signal: controller.signal }))
      peer = await bounded(connected.promise, 'waiting for VLESS handshake')
      const peerClosed = closed(peer)
      controller.abort()
      expectSafeFailure(await bounded(failure, 'aborting VLESS handshake'))
      await bounded(peerClosed, 'closing VLESS peer')
    } finally {
      controller.abort()
      peer?.destroy()
      await bounded(new Promise<void>((resolve) => { server.close(() => { resolve() }) }), 'closing VLESS proxy')
    }
  })

  it.each([
    { protocol: 'http', stage: 'connect', action: 'end' },
    { protocol: 'http', stage: 'connect', action: 'reset' },
    { protocol: 'socks5', stage: 'greeting', action: 'end' },
    { protocol: 'socks5', stage: 'greeting', action: 'reset' },
    { protocol: 'socks5', stage: 'authentication', action: 'end' },
    { protocol: 'socks5', stage: 'authentication', action: 'reset' },
    { protocol: 'socks5', stage: 'connect', action: 'end' },
    { protocol: 'socks5', stage: 'connect', action: 'reset' },
  ] as const)('$protocol 在 $stage 阶段 $action 时拒绝拨号且不泄露凭据', async ({ protocol, stage, action }) => {
    const proxy = await fakeProxy(protocol, current => current === stage ? action : 'continue')
    const controller = new AbortController()
    try {
      const failure = captureFailure(dialThrough(proxy.node(), { ...TARGET, signal: controller.signal }))
      const [exchange] = await proxy.waitFor(stage)
      if (stage !== 'greeting') expectCredentialsReceived(protocol, proxy.exchanges)
      expectSafeFailure(await bounded(failure, 'handling premature proxy close'))
      await bounded(proxy.peers.get(exchange!.socket)!, 'closing interrupted proxy peer')
    } finally {
      controller.abort()
      await proxy.close()
    }
  })
})
