/**
 * 两种网关控制台的可控替身：按路由返回脚本化的 JSON，
 * 并记录每个请求的方法、路径、请求头与请求体，供断言鉴权形态与轮换行为。
 */

/** 一次被记录的请求。 */
export interface RecordedRequest {
  readonly method: string
  readonly path: string
  readonly headers: Record<string, string | string[] | undefined>
  readonly body: unknown
}

/** 一个网关控制台替身。 */
export interface ConsoleServer {
  readonly url: string
  readonly requests: RecordedRequest[]
  /** 取最近一次匹配的请求；没有时返回 undefined。 */
  last(method: string, path: string): RecordedRequest | undefined
  /** 关闭替身。 */
  close(): Promise<void>
}

/** 一条按 `METHOD 路径` 匹配的脚本化响应。 */
export interface ConsoleRoute {
  readonly method: string
  readonly path: string
  readonly status?: number
  readonly body?: unknown
  /** 额外响应头，例如 `set-cookie`。 */
  readonly headers?: Record<string, string | string[]>
  /** 同一条路由被重复调用时按顺序回放的响应体；用尽后停在最后一帧。 */
  readonly sequence?: readonly unknown[]
}

/** 按路由表启动一个网关控制台替身。 */
export async function consoleServer(routes: readonly ConsoleRoute[]): Promise<ConsoleServer> {
  const { createServer } = await import('node:http')
  const requests: RecordedRequest[] = []
  const calls = new Map<ConsoleRoute, number>()
  const server = createServer((request, response) => {
    let raw = ''
    request.on('data', (chunk: Buffer) => { raw += chunk.toString('utf8') })
    request.on('end', () => {
      const path = (request.url ?? '').split('?')[0] ?? ''
      let body: unknown
      try { body = raw.length === 0 ? undefined : JSON.parse(raw) } catch { body = raw }
      requests.push({ method: request.method ?? 'GET', path: request.url ?? '', headers: request.headers, body })
      const route = routes.find(entry => entry.method === request.method && entry.path === path)
      if (route !== undefined && route.sequence !== undefined) {
        const index = Math.min(route.sequence.length - 1, calls.get(route) ?? 0)
        calls.set(route, (calls.get(route) ?? 0) + 1)
        response.writeHead(route.status ?? 200, { 'content-type': 'application/json', ...route.headers })
        response.end(JSON.stringify(route.sequence[index]))
        return
      }
      if (route === undefined) {
        response.writeHead(404, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ success: false, code: 404, message: `no route for ${request.method ?? ''} ${path}` }))
        return
      }
      const status = route.status ?? 200
      response.writeHead(status, { 'content-type': 'application/json', ...route.headers })
      response.end(JSON.stringify(route.body ?? {}))
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = address !== null && typeof address === 'object' ? address.port : 0
  return {
    url: `http://127.0.0.1:${String(port)}`,
    requests,
    last(method, path) {
      return requests.findLast(entry => entry.method === method && entry.path.split('?')[0] === path)
    },
    close() { return new Promise<void>((resolve) => { server.close(() => { resolve() }) }) },
  }
}
