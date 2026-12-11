/** 代理池前向入站：持有监听、在途拨号与转发流的生命周期。 */
import { createServer, request, type IncomingMessage, type OutgoingHttpHeaders, type Server, type ServerResponse } from 'node:http'
import type { Socket } from 'node:net'
import type { Duplex, Writable } from 'node:stream'
import { dialThrough } from './dialer.ts'
import type { DialTarget } from './dialer.ts'
import type { ProxyNode } from './types.ts'

/** 节点连接和响应头都不得无限等待；这不是健康检查周期。 */
const HANDSHAKE_TIMEOUT_MS = 15_000
const MAX_RESPONSE_HEADER_BYTES = 16_384
const MAX_PENDING_CONNECT_BYTES = 65_536

/** 本地入站独占其全部活动连接；关闭会等待拨号和套接字结束。 */
export class ProxyFrontend {
  private readonly server: Server
  private readonly sockets = new Set<Duplex>()
  private readonly controllers = new Set<AbortController>()
  private readonly pending = new Set<Promise<void>>()
  private closing = false
  private closePromise: Promise<void> | undefined
  readonly ready: Promise<void>

  constructor(config: { listenPort?: number; loopbackOnly?: boolean }, private readonly selectNode: () => ProxyNode | undefined) {
    this.server = createServer()
    this.server.on('connection', (socket) => { this.track(socket) })
    this.server.on('connect', (req, socket, head) => { this.handleConnect(req, socket as Socket, head) })
    this.server.on('request', (req, res) => { this.handleForward(req, res) })
    this.ready = new Promise<void>((resolve, reject) => {
      this.server.once('listening', resolve)
      this.server.once('error', reject)
    })
    void this.ready.catch(() => {})
    this.server.listen(config.listenPort ?? 0, config.loopbackOnly !== false ? '127.0.0.1' : undefined)
  }

  /** 实际监听端口；尚未监听或已经关闭时为 0。 */
  get port(): number {
    const address = this.server.address()
    return address !== null && typeof address === 'object' ? address.port : 0
  }

  /** 关闭监听并等待握手和所有已交付的流停止。 */
  close(): Promise<void> {
    if (this.closePromise !== undefined) return this.closePromise
    this.closing = true
    for (const controller of this.controllers) controller.abort()
    const closed = [...this.sockets].map(socket => destroyAndWait(socket))
    this.closePromise = (async () => {
      await this.ready.catch(() => {})
      await Promise.all([
        new Promise<void>((resolve, reject) => {
          this.server.close((error) => {
            if (error && (error as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING') reject(error)
            else resolve()
          })
        }),
        ...closed,
        ...this.pending,
      ])
    })()
    return this.closePromise
  }

  private track(socket: Duplex): void {
    if (this.closing) { socket.destroy(); return }
    this.sockets.add(socket)
    socket.once('close', () => { this.sockets.delete(socket) })
    socket.on('error', () => { socket.destroy() })
  }

  private dial(client: Writable, node: ProxyNode, target: Omit<DialTarget, 'signal'>, ready: (upstream: Duplex) => void, failed: () => void): void {
    if (this.closing || client.destroyed) return
    const controller = new AbortController()
    const onClose = () => { controller.abort() }
    this.controllers.add(controller)
    client.once('close', onClose)
    client.once('end', onClose)
    const timer = setTimeout(() => { controller.abort() }, HANDSHAKE_TIMEOUT_MS)
    const task = (async () => {
      let upstream: Duplex | undefined
      try {
        upstream = await dialThrough(node, { ...target, signal: controller.signal })
        if (controller.signal.aborted || this.closing || client.destroyed) {
          await destroyAndWait(upstream)
          return
        }
        this.track(upstream)
        ready(upstream)
      } catch {
        if (upstream !== undefined) await destroyAndWait(upstream)
        if (!this.closing && !client.destroyed) {
          try { failed() } catch { client.destroy() }
        }
      } finally {
        clearTimeout(timer)
        client.off('close', onClose)
        client.off('end', onClose)
        this.controllers.delete(controller)
      }
    })()
    this.pending.add(task)
    void task.finally(() => { this.pending.delete(task) })
  }

  private handleConnect(req: IncomingMessage, client: Socket, head: Buffer): void {
    const target = parseAuthority(req.url ?? '')
    const node = this.selectNode()
    if (target === undefined) { client.destroy(); return }
    if (node === undefined) { client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); return }
    const queued: Buffer[] = [head]
    let queuedBytes = head.length
    if (queuedBytes > MAX_PENDING_CONNECT_BYTES) { client.destroy(); return }
    const collect = (chunk: Buffer) => {
      queuedBytes += chunk.length
      if (queuedBytes > MAX_PENDING_CONNECT_BYTES) { client.destroy(); return }
      queued.push(chunk)
    }
    client.on('data', collect)
    client.once('close', () => { client.off('data', collect) })
    this.dial(client, node, target, (upstream) => {
      client.pause()
      client.off('data', collect)
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      for (const chunk of queued) if (chunk.length > 0) upstream.write(chunk)
      upstream.pipe(client)
      client.pipe(upstream)
      client.once('close', () => { upstream.destroy() })
      upstream.once('close', () => { client.destroy() })
    }, () => { client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n') })
  }

  private handleForward(req: IncomingMessage, res: ServerResponse): void {
    const rawUrl = req.url ?? ''
    if (!/^http:\/\//.test(rawUrl)) { res.writeHead(400); res.end(); return }
    const node = this.selectNode()
    if (node === undefined) { res.writeHead(502); res.end(); return }
    let target: URL
    try { target = new URL(rawUrl) } catch { res.writeHead(400); res.end(); return }
    if (target.protocol !== 'http:' || target.username || target.password) { res.writeHead(400); res.end(); return }
    this.dial(res, node, { host: target.hostname, port: target.port === '' ? 80 : Number(target.port) }, (upstream) => {
      this.forwardRequest(req, res, upstream, target)
    }, () => { res.writeHead(502); res.end() })
  }

  /** 使用 Node HTTP 解析器处理分块和响应结束，不能把隧道半关闭当作消息结束。 */
  private forwardRequest(req: IncomingMessage, res: ServerResponse, upstream: Duplex, target: URL): void {
    const headers: OutgoingHttpHeaders = { ...req.headers, host: target.host }
    delete headers.connection
    delete headers['proxy-connection']
    // 下游入站认证只用于代理，不得转发给目标站点。
    delete headers['proxy-authorization']
    const outgoing = request({
      hostname: target.hostname,
      port: target.port === '' ? 80 : Number(target.port),
      method: req.method,
      path: `${target.pathname}${target.search}`,
      headers,
      maxHeaderSize: MAX_RESPONSE_HEADER_BYTES,
      createConnection: () => upstream,
    })
    const timeout = setTimeout(() => { outgoing.destroy(); res.destroy() }, HANDSHAKE_TIMEOUT_MS)
    outgoing.once('response', (response) => {
      clearTimeout(timeout)
      try {
        const responseHeaders = { ...response.headers }
        delete responseHeaders.connection
        delete responseHeaders['proxy-connection']
        res.writeHead(response.statusCode ?? 502, responseHeaders)
        response.once('error', () => { res.destroy() })
        response.pipe(res)
      } catch {
        outgoing.destroy()
        res.destroy()
      }
    })
    outgoing.once('error', () => {
      clearTimeout(timeout)
      if (res.destroyed) return
      if (res.headersSent) res.destroy()
      else { res.writeHead(502); res.end() }
    })
    res.once('close', () => { clearTimeout(timeout); outgoing.destroy(); upstream.destroy() })
    req.once('error', () => { outgoing.destroy() })
    req.pipe(outgoing)
  }
}

/** 销毁流并等待关闭；重复调用可共享底层 close 事件。 */
function destroyAndWait(socket: Duplex): Promise<void> {
  if (socket.closed) return Promise.resolve()
  return new Promise((resolve) => {
    socket.once('close', resolve)
    socket.destroy()
  })
}

function parseAuthority(authority: string): { host: string; port: number } | undefined {
  const match = authority.match(/^(.+):(\d+)$/)
  if (match === null) return undefined
  const port = Number(match[2])
  const host = match[1]
  if (host === undefined || !Number.isInteger(port) || port < 1 || port > 65_535) return undefined
  return { host, port }
}
