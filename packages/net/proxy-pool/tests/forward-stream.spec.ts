/** 正向代理的 HTTP 分块、流式结束和取消回归；所有服务仅监听本机回环。 */
import { Context } from '@deepseek-ai/cordis'
import { createServer as createHttpServer, request as httpRequest } from 'node:http'
import type { ClientRequest, IncomingMessage } from 'node:http'
import { connect, createServer as createTcpServer, type AddressInfo, type Server, type Socket } from 'node:net'
import { describe, expect, it } from 'vitest'
import ProxyPoolService, { parseProxyLink } from '../src/index.ts'

const HOST = '127.0.0.1'
const FIRST = 'data: first\n\n'
const SECOND = 'data: second\n\n'
const WAIT_MS = 1_500

/** 超时不替代清理；所有连接仍由夹具的 finally 释放。 */
async function bounded<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => { timer = setTimeout(() => { reject(new Error(`${label} timed out`)) }, WAIT_MS) }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/** 一条真实 CONNECT 上游只转发到测试创建的回环目标。 */
async function fixture(target: Server): Promise<{
  poolPort: number
  targetPort: number
  trackRequest(request: ClientRequest): void
  close(): Promise<void>
}> {
  const ctx = new Context()
  const proxy = createHttpServer()
  const sockets = new Set<Socket>()
  const requests = new Set<ClientRequest>()
  const track = (socket: Socket): void => {
    sockets.add(socket)
    socket.once('close', () => { sockets.delete(socket) })
    socket.on('error', () => {})
  }
  target.on('connection', track)
  proxy.on('connection', track)
  const listen = (server: Server): Promise<void> => bounded(new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, HOST, () => { server.off('error', reject); resolve() })
  }), 'starting local server')
  const close = async (): Promise<void> => {
    for (const request of requests) request.destroy()
    for (const socket of sockets) socket.destroy()
    try { await bounded(ctx.fiber.dispose(), 'disposing pool') } finally {
      await Promise.all([target, proxy].map(server => server.listening
        ? bounded(new Promise<void>((resolve) => { server.close(() => { resolve() }) }), 'closing local server')
        : Promise.resolve()))
    }
  }
  try {
    await listen(target)
    const targetPort = (target.address() as AddressInfo).port
    proxy.on('connect', (_req, client, head) => {
      const upstream = connect(targetPort, HOST)
      track(upstream)
      upstream.once('connect', () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if (head.length > 0) upstream.write(head)
        client.pipe(upstream).pipe(client)
      })
      upstream.once('error', () => { client.destroy() })
      client.once('error', () => { upstream.destroy() })
    })
    await listen(proxy)
    const proxyPort = (proxy.address() as AddressInfo).port
    const pool = new ProxyPoolService(ctx, { refresh: { enabled: false } })
    await bounded(pool.ready(), 'starting pool')
    pool.registerNode(parseProxyLink(`http://${HOST}:${proxyPort}`))
    return {
      poolPort: pool.port,
      targetPort,
      trackRequest(request) {
        requests.add(request)
        request.once('socket', track)
        request.once('close', () => { requests.delete(request) })
      },
      close,
    }
  } catch (error) {
    await close()
    throw error
  }
}

/** 原始回环目标允许半关闭，且只在请求头收齐后暴露连接。 */
function streamTarget(): { server: Server; peer: Promise<Socket> } {
  const accepted = Promise.withResolvers<Socket>()
  const server = createTcpServer({ allowHalfOpen: true }, (socket) => {
    let input = ''
    socket.on('error', () => {})
    socket.on('data', (chunk: Buffer) => {
      input += chunk.toString('latin1')
      if (input.includes('\r\n\r\n')) accepted.resolve(socket)
    })
  })
  return { server, peer: accepted.promise }
}

/** 从本地代理发起普通 HTTP 正向请求。 */
function openRequest(f: { poolPort: number; targetPort: number; trackRequest(request: ClientRequest): void }, path: string, method = 'GET'): {
  request: ClientRequest
  response: Promise<IncomingMessage>
} {
  const response = Promise.withResolvers<IncomingMessage>()
  const request = httpRequest({
    host: HOST, port: f.poolPort, method, path: `http://${HOST}:${f.targetPort}${path}`,
    headers: { host: `${HOST}:${f.targetPort}` },
  })
  f.trackRequest(request)
  request.once('response', response.resolve)
  request.on('error', response.reject)
  return { request, response: response.promise }
}

/** 等待完整正文；提前断开必须明确失败，不能永远等待 end。 */
function collect(response: IncomingMessage, onData?: (body: string) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = ''
    response.on('data', (chunk: Buffer) => { body += chunk.toString('utf8'); onData?.(body) })
    response.once('end', () => { resolve(body) })
    response.once('error', reject)
    response.once('aborted', () => { reject(new Error('response aborted')) })
    response.once('close', () => { if (!response.complete) reject(new Error('response closed before completion')) })
  })
}

describe('正向代理分块与流式语义', () => {
  it('正确转发分块请求，目标获得完整解码正文', async () => {
    const targetResult = Promise.withResolvers<{ body?: string; method?: string; error?: string }>()
    const target = createHttpServer((req, res) => {
      let body = ''
      req.on('data', (chunk: Buffer) => { body += chunk.toString('utf8') })
      req.on('error', () => {})
      req.once('end', () => {
        targetResult.resolve({ body, ...(req.method === undefined ? {} : { method: req.method }) })
        res.writeHead(200, { 'content-length': '2' })
        res.end('ok')
      })
    })
    target.on('clientError', (error, socket) => {
      targetResult.resolve({ error: (error as NodeJS.ErrnoException).code ?? 'parse-error' })
      socket.end('HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
    })
    const f = await fixture(target)
    try {
      const { request, response } = openRequest(f, '/upload', 'POST')
      request.setHeader('transfer-encoding', 'chunked')
      const responseResult = response.then(async value => ({ status: value.statusCode, body: await collect(value) }))
      request.write('hello')
      request.end('world')
      const [observed, result] = await bounded(Promise.all([targetResult.promise, responseResult]), 'forwarding chunked upload')
      expect(observed).toEqual({ body: 'helloworld', method: 'POST' })
      expect(result).toEqual({ status: 200, body: 'ok' })
    } finally {
      await f.close()
    }
  })

  it('取消流式请求会收敛且不会永远等待目标 EOF', async () => {
    const target = streamTarget()
    const f = await fixture(target.server)
    try {
      const { request, response } = openRequest(f, '/stream')
      request.end()
      const peer = await bounded(target.peer, 'waiting for origin')
      peer.write(`HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n${Buffer.byteLength(FIRST).toString(16)}\r\n${FIRST}\r\n`)
      const incoming = await bounded(response, 'waiting for response')
      const closed = new Promise<void>((resolve) => { incoming.once('close', resolve) })
      request.destroy()
      await bounded(closed, 'closing cancelled response')
      expect(request.destroyed).toBe(true)
    } finally {
      await f.close()
    }
  })

  it('上游响应提前出错时客户端请求拒绝并收敛', async () => {
    const target = streamTarget()
    const f = await fixture(target.server)
    try {
      const { request, response } = openRequest(f, '/broken')
      request.end()
      const peer = await bounded(target.peer, 'waiting for origin')
      peer.write('HTTP/1.1 200 OK\r\nContent-Length: 20\r\n\r\nshort')
      peer.destroy()
      const incoming = await bounded(response, 'waiting for broken response')
      const broken = collect(incoming)
      await expect(bounded(broken, 'broken response')).rejects.toThrow(/closed|aborted|socket/i)
    } finally {
      await f.close()
    }
  })

  it('流式 SSE 的两帧只包含解码正文，且第一帧可在第二帧发送前到达', async () => {
    const target = streamTarget()
    const f = await fixture(target.server)
    try {
      const { request, response } = openRequest(f, '/stream')
      request.end()
      const peer = await bounded(target.peer, 'waiting for origin')
      peer.write(`HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n${Buffer.byteLength(FIRST).toString(16)}\r\n${FIRST}\r\n`)
      const incoming = await bounded(response, 'waiting for streaming response')
      const first = Promise.withResolvers<string>()
      const body = collect(incoming, (value) => { if (value.includes(FIRST)) first.resolve(value) })
      void body.catch(() => {})
      const beforeSecond = await bounded(first.promise, 'waiting for first SSE event')
      peer.end(`${Buffer.byteLength(SECOND).toString(16)}\r\n${SECOND}\r\n0\r\n\r\n`)
      const result = await bounded(body, 'completing streaming response')
      expect(beforeSecond).toBe(FIRST)
      expect(result).toBe(`${FIRST}${SECOND}`)
    } finally {
      await f.close()
    }
  })
})
