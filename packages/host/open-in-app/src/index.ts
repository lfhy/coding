/**
 * 工作区打开能力的 Host 半边：探测本机应用、提供应用图标与启动端点，并为
 * Remote-SSH 或无宿主桌面的工作区提供 Session 绑定的文件预览与用户终端。浏览器侧配套包是
 * `coding-client-ui-open-in-app`。
 *
 * 安全边界集中在本模块。每条路由都先调用 composition 的 connection
 * `requestRejection`，统一执行 Host/Origin 防护与浏览器认证。JSON POST
 * 校验媒体类型、64 KiB body 上限和封闭载荷；原始文件由独立有界暂存路由处理。
 * 文件预览根只读取 Session header，路径逐段匹配 provider 返回的子项，
 * 不把浏览器字符串拼成 provider target。终端 upgrade 使用同一信任检查，
 * 并在 Agent 的执行世界中启动用户 PTY。
 *
 * 应用目录在插件生命周期内惰性解析一次。点击只使用已验证启动器；若启动器
 * 以 ENOENT 消失，只刷新该条目一次。远端 marker、SSH 启动或 marker 损坏
 * 都不会落入本机应用启动路径，而是切到内置文件页或在文件页呈现读取失败。
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from 'coding-agent'
import type {} from 'coding-fs'
import type {} from 'coding-file-library'
import type {} from 'coding-host-webserver'
import type {} from 'coding-session'
import {
  remoteWorkspacePath,
} from 'coding-subprocess'
import type {} from 'coding-subprocess'
import { launchedThroughSsh, launchEnvironmentOf } from 'coding-launch-environment'
import { openNativePath, revealNativePath } from 'coding-native-command'
import z from '@deepseek-ai/schemastery'
import { OPEN_IN_APP_CATALOG, type OpenInAppApp } from './catalog.ts'
import {
  launchResolved,
  resolveLaunch,
  resolveOpenInAppApps,
  type OpenInAppInternals,
  type OpenInAppResolvedLaunch,
} from './resolver.ts'
import { attachWorkspaceFile } from './attach.ts'
import { extractAppIcon, type OpenInAppIcon } from './icons.ts'
import { internals } from './internals.ts'
import { OpenInAppTerminalGateway } from './terminal.ts'
import { TerminalPool } from './terminal-pool.ts'
import {
  OPEN_IN_APP_APPS_ROUTE,
  OPEN_IN_APP_ATTACH_ROUTE,
  OPEN_IN_APP_ENTRY_ACTION_ROUTE,
  OPEN_IN_APP_FILES_ROUTE,
  OPEN_IN_APP_SEARCH_ROUTE,
  OPEN_IN_APP_ICON_PREFIX,
  OPEN_IN_APP_LOCATE_ROUTE,
  OPEN_IN_APP_MEDIA_ROUTE,
  OPEN_IN_APP_OPEN_ROUTE,
  OPEN_IN_APP_DELETE_ROUTE,
  OPEN_IN_APP_MOVE_ROUTE,
  OPEN_IN_APP_READ_ROUTE,
  OPEN_IN_APP_RENAME_ROUTE,
  OPEN_IN_APP_SAVE_ROUTE,
  OPEN_IN_APP_TARGET_ROUTE,
  OPEN_IN_APP_TERMINAL_ROUTE,
  type OpenInAppEntryAction,
  type OpenInAppEntryActionPayload,
  type OpenInAppOpenPayload,
  type OpenInAppOpenResult,
  type OpenInAppTargetPayload,
  type OpenInAppTargetRequest,
} from './shared.ts'
import {
  deleteWorkspaceEntry,
  listWorkspaceFiles,
  locateWorkspaceFile,
  moveWorkspaceEntry,
  parseDeleteRequest,
  parseEntryActionRequest,
  parseFilesRequest,
  parseSearchRequest,
  parseLocateRequest,
  parseMoveRequest,
  parseReadRequest,
  parseRenameRequest,
  parseSaveRequest,
  readWorkspaceFile,
  readWorkspaceMedia,
  renameWorkspaceEntry,
  saveWorkspaceFile,
  searchWorkspaceFiles,
  workspaceEntryTarget,
  WorkspaceProtocolError,
} from './workspace.ts'

export type * from './shared.ts'

/** Cordis function-plugin 名称。 */
export const name = 'open-in-app'
/** 路由载体、认证栅栏、Session/Agent 身份、文件库与跨执行世界执行能力。 */
export const inject = ['webServer', 'connection', 'subprocess', 'fs', 'sessions', 'agents', 'fileLibrary']

/** open-in-app Host 配置。 */
export interface Config {
  /** catalog 探测命令（`xcode-select`、Windows 注册表）的单次期限。 */
  readonly probeTimeoutMs: number
  /** 图标提取命令（macOS `plutil`/`sips`、Windows PowerShell）的单次期限。 */
  readonly iconTimeoutMs: number
  /** 启动器仍存活即视为成功的早期失败观察窗口。 */
  readonly launchWatchMs: number
  /** 单个文件预览与编辑保存允许的完整字节数。 */
  readonly previewMaxBytes: number
  /** 单个视频文件允许读入浏览器播放的完整字节数。 */
  readonly mediaMaxBytes: number
  /** 文件名搜索最多检查的目录项数，超过时返回部分结果。 */
  readonly searchMaxEntries: number
  /** 单次文件名搜索最多返回的命中数。 */
  readonly searchMaxResults: number
  /** 单次文件名搜索的执行期限，单位为毫秒。 */
  readonly searchTimeoutMs: number
  /** 本地工作台断线后保留的毫秒数，零表示断线即结束。 */
  readonly terminalReconnectMs: number
  /** 整个 Host 可保留的已断线终端数，达到上限时先回收最早断开的终端。 */
  readonly terminalMaxDetached: number
  /** 终端重连可恢复的历史行数，不包含可见屏幕。 */
  readonly terminalScrollback: number
  /** 每条连接可排队的输出字节数，超限时关闭慢连接。 */
  readonly terminalBufferBytes: number
}

const boundedMs = (): z<number> => z.number().step(1).min(1).max(600_000).required()

export const Config: z<Config> = z.object({
  probeTimeoutMs: boundedMs(),
  iconTimeoutMs: boundedMs(),
  launchWatchMs: boundedMs(),
  terminalReconnectMs: z.number().step(1).min(0).max(300_000).default(60_000),
  terminalMaxDetached: z.number().step(1).min(1).max(64).default(12),
  terminalScrollback: z.number().step(1).min(0).max(5_000).default(1_000),
  terminalBufferBytes: z.number().step(1).min(65_536).max(8_388_608).default(2_097_152),
  previewMaxBytes: z.number().step(1).min(1).max(32 * 1024 * 1024).default(2 * 1024 * 1024),
  mediaMaxBytes: z.number().step(1).min(1).max(2048 * 1024 * 1024).default(512 * 1024 * 1024),
  searchMaxEntries: z.number().step(1).min(1).max(1_000_000).default(100_000),
  searchMaxResults: z.number().step(1).min(1).max(2_000).default(512),
  searchTimeoutMs: z.number().step(1).min(1).max(600_000).default(30_000),
})

/** 本模块消费的最小 connection 信任接口。 */
interface OpenInAppConnection {
  requestRejection(request: { readonly headers: IncomingMessage['headers'] }): 401 | 403 | undefined
}

/** 从 composition 取得浏览器侧 connection 服务的 Host 信任接口。 */
function connectionOf(ctx: Context): OpenInAppConnection {
  return Reflect.get(ctx, 'connection')
}

const MAX_BODY_BYTES = 64 * 1024

/** 发送不缓存的 JSON 响应。 */
function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(payload))
}

/** 发送带唯一允许方法的 405。 */
function sendMethodNotAllowed(res: ServerResponse, allow: 'GET' | 'POST'): void {
  res.statusCode = 405
  res.setHeader('allow', allow)
  res.end()
}

/** 收集有界 UTF-8 请求体；超过上限时排空剩余 stream 并返回 null。 */
async function readBoundedBody(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<string | null> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.byteLength
    if (size > maxBytes) {
      req.resume()
      return null
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size).toString('utf8')
}

type JsonBody =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly status: 400 | 413 | 415; readonly message: string }

/** 校验 JSON 媒体类型和 body 上限，并解析一个 wire 值。 */
async function readJsonBody(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<JsonBody> {
  const essence = String(req.headers['content-type']).split(';', 1)[0]?.trim().toLowerCase()
  if (essence !== 'application/json') {
    return { ok: false, status: 415, message: 'content-type must be application/json' }
  }
  let text: string | null
  try {
    text = await readBoundedBody(req, maxBytes)
  } catch {
    return { ok: false, status: 400, message: 'request body unreadable' }
  }
  if (text === null) return { ok: false, status: 413, message: 'request body is too large' }
  try {
    return { ok: true, value: JSON.parse(text) as unknown }
  } catch {
    return { ok: false, status: 400, message: 'request body must be valid JSON' }
  }
}

/** JSON object 判定，供封闭 wire parser 共用。 */
function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

/** 只接受 `{ path: string }`。 */
function parseTargetBody(value: unknown): OpenInAppTargetRequest | undefined {
  const body = recordOf(value)
  if (body === undefined || Object.keys(body).some(key => key !== 'path') || typeof body.path !== 'string') {
    return undefined
  }
  return { path: body.path }
}

/** 只接受 `{ app: string, path: string }`。 */
function parseOpenBody(value: unknown): OpenInAppOpenPayload | undefined {
  const body = recordOf(value)
  if (body === undefined || Object.keys(body).some(key => key !== 'app' && key !== 'path')
    || typeof body.app !== 'string' || typeof body.path !== 'string') return undefined
  return { app: body.app, path: body.path }
}

/** 本地目录是否存在；Remote-SSH marker 由 target 分类单独处理。 */
async function localDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

type WorkspaceTargetKind = 'local' | 'files' | 'missing'

/**
 * 执行一个工作区条目的系统动作：用默认应用打开，或在系统文件管理器中定位。
 * @param action - 要执行的动作。
 * @param path - 工作区条目的 Host 进程世界绝对路径。
 * @param internals - 平台与命令运行器；生产环境为真实值，测试可注入。
 * @returns IO 完成后结束；命令失败时抛出。
 */
async function runEntryAction(
  action: OpenInAppEntryAction,
  path: string,
  internals: OpenInAppInternals,
): Promise<void> {
  const signal = new AbortController().signal
  if (action === 'reveal') {
    await revealNativePath(path, signal, internals)
    return
  }
  await openNativePath(path, signal, internals)
}

/**
 * 对一次工作区打开进行 fail-closed 分类。Remote-SSH marker、损坏 marker 和
 * 经 SSH 启动的 Host 都不能进入本机应用分支；普通本地目录才返回 local。
 */
async function workspaceTargetKind(path: string, ssh: boolean): Promise<WorkspaceTargetKind> {
  try {
    if (await remoteWorkspacePath(path, path) !== undefined) return 'files'
  } catch {
    return 'files'
  }
  if (ssh) return 'files'
  return await localDirectory(path) ? 'local' : 'missing'
}

/** 读取 JSON body，失败时直接回答统一 wire 错误。 */
async function acceptedJson(req: IncomingMessage, res: ServerResponse, maxBytes = MAX_BODY_BYTES): Promise<unknown> {
  const body = await readJsonBody(req, maxBytes)
  if (body.ok) return body.value
  sendJson(res, body.status, { code: 'bad-request', message: body.message })
  return undefined
}

/** 将预期工作区拒绝映射为稳定响应，并隐藏 provider 失败细节。 */
function sendWorkspaceError(res: ServerResponse, error: unknown): void {
  if (error instanceof WorkspaceProtocolError) {
    sendJson(res, error.status, { code: error.code, message: error.message })
    return
  }
  sendJson(res, 502, { code: 'workspace-files-unavailable', message: 'workspace files are unavailable' })
}

/** 注册应用目录、启动、Session 文件协议和用户终端 upgrade。 */
export function apply(ctx: Context, config: Config): void {
  const ssh = launchedThroughSsh(launchEnvironmentOf(ctx))
  const catalogInternals = (): OpenInAppInternals => ({
    ssh,
    resolveExecutable: async (command) => {
      try {
        return await ctx.subprocess.resolveExecutable(command)
      } catch {
        return null
      }
    },
    ...internals.catalog,
  })

  let resolutions: Promise<Map<string, OpenInAppResolvedLaunch>> | undefined
  const availability = (): Promise<Map<string, OpenInAppResolvedLaunch>> =>
    resolutions ??= resolveOpenInAppApps(config.probeTimeoutMs, catalogInternals())
  const icons = new Map<string, Promise<OpenInAppIcon | null>>()
  const iconOf = (app: OpenInAppApp, resolved: OpenInAppResolvedLaunch): Promise<OpenInAppIcon | null> => {
    let cached = icons.get(app.id)
    if (cached === undefined) {
      cached = extractAppIcon(app, resolved, config.iconTimeoutMs, catalogInternals())
      icons.set(app.id, cached)
    }
    return cached
  }
  const refreshResolution = async (app: OpenInAppApp): Promise<OpenInAppResolvedLaunch | undefined> => {
    const map = await availability()
    const fresh = await resolveLaunch(app, config.probeTimeoutMs, catalogInternals())
    icons.delete(app.id)
    if (fresh === null) {
      map.delete(app.id)
      return undefined
    }
    map.set(app.id, fresh)
    return fresh
  }
  const rejected = (req: IncomingMessage, res: ServerResponse): boolean => {
    const rejection = connectionOf(ctx).requestRejection(req)
    if (rejection === undefined) return false
    res.statusCode = rejection
    res.end()
    return true
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: OPEN_IN_APP_APPS_ROUTE,
    handler: async (req, res) => {
      if (rejected(req, res)) return
      if (req.method !== 'GET') {
        sendMethodNotAllowed(res, 'GET')
        return
      }
      sendJson(res, 200, { apps: [...(await availability()).keys()] })
    },
  }), `open-in-app: GET ${OPEN_IN_APP_APPS_ROUTE}`)

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: OPEN_IN_APP_TARGET_ROUTE,
    handler: async (req, res) => {
      if (rejected(req, res)) return
      if (req.method !== 'POST') {
        sendMethodNotAllowed(res, 'POST')
        return
      }
      const raw = await acceptedJson(req, res)
      if (raw === undefined) return
      const body = parseTargetBody(raw)
      if (body === undefined) {
        sendJson(res, 400, { code: 'bad-request', message: 'request body must contain only string "path"' })
        return
      }
      if (body.path === '' || !isAbsolute(body.path) || body.path.includes('\0')) {
        sendJson(res, 400, { code: 'bad-request', message: 'path must be an absolute directory path' })
        return
      }
      const kind = await workspaceTargetKind(body.path, ssh)
      if (kind === 'missing') {
        sendJson(res, 404, { code: 'not-found', message: `workspace directory is unavailable: ${body.path}` })
        return
      }
      const payload: OpenInAppTargetPayload = kind === 'files'
        ? { kind: 'files', apps: [] }
        : { kind: 'local', apps: [...(await availability()).keys()] }
      sendJson(res, 200, payload)
    },
  }), `open-in-app: POST ${OPEN_IN_APP_TARGET_ROUTE}`)

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: OPEN_IN_APP_ICON_PREFIX,
    handler: async (req, res) => {
      if (rejected(req, res)) return
      if (req.method !== 'GET') {
        sendMethodNotAllowed(res, 'GET')
        return
      }
      const pathname = new URL(String(req.url), 'http://localhost').pathname
      const id = pathname.slice(OPEN_IN_APP_ICON_PREFIX.length).replace(/^\//, '')
      const noIcon = (): void => {
        sendJson(res, 404, { code: 'not-found', message: `no icon for ${id}` })
      }
      const app = OPEN_IN_APP_CATALOG.find(entry => entry.id === id)
      if (app === undefined) {
        noIcon()
        return
      }
      const resolved = (await availability()).get(app.id)
      if (resolved === undefined) {
        noIcon()
        return
      }
      const icon = await iconOf(app, resolved)
      if (icon === null) {
        noIcon()
        return
      }
      res.statusCode = 200
      res.setHeader('content-type', icon.contentType)
      res.setHeader('cache-control', 'public, max-age=3600')
      res.end(icon.bytes)
    },
  }), `open-in-app: GET ${OPEN_IN_APP_ICON_PREFIX}/<id>`)

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: OPEN_IN_APP_OPEN_ROUTE,
    handler: async (req, res) => {
      if (rejected(req, res)) return
      if (req.method !== 'POST') {
        sendMethodNotAllowed(res, 'POST')
        return
      }
      const raw = await acceptedJson(req, res)
      if (raw === undefined) return
      const body = parseOpenBody(raw)
      if (body === undefined) {
        sendJson(res, 400, { code: 'bad-request', message: 'request body must contain string "app" and "path"' })
        return
      }
      if (body.path === '' || !isAbsolute(body.path) || body.path.includes('\0')) {
        sendJson(res, 400, { code: 'bad-request', message: 'path must be an absolute directory path' })
        return
      }
      const targetKind = await workspaceTargetKind(body.path, ssh)
      if (targetKind === 'missing') {
        sendJson(res, 404, { code: 'not-found', message: `directory does not exist: ${body.path}` })
        return
      }
      if (targetKind === 'files') {
        const result: OpenInAppOpenResult = { ok: true, action: 'files' }
        sendJson(res, 200, result)
        return
      }
      const app = OPEN_IN_APP_CATALOG.find(entry => entry.id === body.app)
      const resolved = app === undefined ? undefined : (await availability()).get(app.id)
      if (app === undefined || resolved === undefined) {
        sendJson(res, 400, { code: 'bad-request', message: `unknown or unavailable app: ${body.app}` })
        return
      }
      let outcome = await launchResolved(resolved, body.path, config.launchWatchMs, catalogInternals())
      if (outcome === 'missing') {
        const fresh = await refreshResolution(app)
        outcome = fresh === undefined
          ? 'failed'
          : await launchResolved(fresh, body.path, config.launchWatchMs, catalogInternals())
      }
      if (outcome !== 'launched') {
        sendJson(res, 502, { code: 'launch-failed', message: `failed to launch ${app.id}` })
        return
      }
      const result: OpenInAppOpenResult = { ok: true, action: 'launched' }
      sendJson(res, 200, result)
    },
  }), `open-in-app: POST ${OPEN_IN_APP_OPEN_ROUTE}`)

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: OPEN_IN_APP_FILES_ROUTE,
    handler: async (req, res) => {
      if (rejected(req, res)) return
      if (req.method !== 'POST') {
        sendMethodNotAllowed(res, 'POST')
        return
      }
      const raw = await acceptedJson(req, res)
      if (raw === undefined) return
      const body = parseFilesRequest(raw)
      if (body === undefined) {
        sendJson(res, 400, { code: 'bad-request', message: 'invalid session workspace path' })
        return
      }
      try {
        sendJson(res, 200, await listWorkspaceFiles(ctx, body))
      } catch (error) {
        sendWorkspaceError(res, error)
      }
    },
  }), `open-in-app: POST ${OPEN_IN_APP_FILES_ROUTE}`)

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: OPEN_IN_APP_SEARCH_ROUTE,
    handler: async (req, res) => {
      if (rejected(req, res)) return
      if (req.method !== 'POST') {
        sendMethodNotAllowed(res, 'POST')
        return
      }
      const raw = await acceptedJson(req, res)
      if (raw === undefined) return
      const body = parseSearchRequest(raw)
      if (!body) {
        sendJson(res, 400, { code: 'bad-request', message: 'invalid session workspace file search' })
        return
      }
      const request = new AbortController()
      const cancel = () => { request.abort() }
      res.once('close', cancel)
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(config.searchTimeoutMs)])
      try {
        const result = await searchWorkspaceFiles(ctx, body, config, signal)
        if (!request.signal.aborted) sendJson(res, 200, result)
      } catch (error) {
        if (request.signal.aborted) return
        if (signal.aborted) sendJson(res, 504, { code: 'search-timeout', message: 'workspace file search timed out' })
        else sendWorkspaceError(res, error)
      } finally {
        res.removeListener('close', cancel)
      }
    },
  }), `open-in-app: POST ${OPEN_IN_APP_SEARCH_ROUTE}`)

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: OPEN_IN_APP_LOCATE_ROUTE,
    handler: async (req, res) => {
      if (rejected(req, res)) return
      if (req.method !== 'POST') {
        sendMethodNotAllowed(res, 'POST')
        return
      }
      const raw = await acceptedJson(req, res)
      if (raw === undefined) return
      const body = parseLocateRequest(raw)
      if (body === undefined) {
        sendJson(res, 400, { code: 'bad-request', message: 'invalid session workspace path request' })
        return
      }
      try {
        sendJson(res, 200, await locateWorkspaceFile(ctx, body))
      } catch (error) {
        sendWorkspaceError(res, error)
      }
    },
  }), `open-in-app: POST ${OPEN_IN_APP_LOCATE_ROUTE}`)

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: OPEN_IN_APP_READ_ROUTE,
    handler: async (req, res) => {
      if (rejected(req, res)) return
      if (req.method !== 'POST') {
        sendMethodNotAllowed(res, 'POST')
        return
      }
      const raw = await acceptedJson(req, res)
      if (raw === undefined) return
      const body = parseReadRequest(raw)
      if (body === undefined) {
        sendJson(res, 400, { code: 'bad-request', message: 'invalid session workspace file' })
        return
      }
      try {
        sendJson(res, 200, await readWorkspaceFile(ctx, body, config.previewMaxBytes))
      } catch (error) {
        sendWorkspaceError(res, error)
      }
    },
  }), `open-in-app: POST ${OPEN_IN_APP_READ_ROUTE}`)

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: OPEN_IN_APP_MEDIA_ROUTE,
    handler: async (req, res) => {
      if (rejected(req, res)) return
      if (req.method !== 'POST') {
        sendMethodNotAllowed(res, 'POST')
        return
      }
      const raw = await acceptedJson(req, res)
      if (raw === undefined) return
      const body = parseReadRequest(raw)
      if (body === undefined) {
        sendJson(res, 400, { code: 'bad-request', message: 'invalid session workspace media file' })
        return
      }
      try {
        const media = await readWorkspaceMedia(ctx, body, config.mediaMaxBytes)
        res.statusCode = 200
        res.setHeader('content-type', media.mime)
        res.setHeader('content-length', String(media.bytes.byteLength))
        res.setHeader('cache-control', 'no-store')
        res.setHeader('accept-ranges', 'none')
        res.end(media.bytes)
      } catch (error) {
        sendWorkspaceError(res, error)
      }
    },
  }), `open-in-app: POST ${OPEN_IN_APP_MEDIA_ROUTE}`)

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: OPEN_IN_APP_ENTRY_ACTION_ROUTE,
    handler: async (req, res) => {
      if (rejected(req, res)) return
      if (req.method !== 'POST') {
        sendMethodNotAllowed(res, 'POST')
        return
      }
      const raw = await acceptedJson(req, res)
      if (raw === undefined) return
      const body = parseEntryActionRequest(raw)
      if (body === undefined) {
        sendJson(res, 400, { code: 'bad-request', message: 'invalid session workspace entry action' })
        return
      }
      try {
        const entry = await workspaceEntryTarget(ctx, body)
        // 远端工作区的条目只存在于远端执行世界，本机打开器与文件管理器都触达不了。
        if (await remoteWorkspacePath(entry.path, entry.path) !== undefined || ssh) {
          sendJson(res, 409, { code: 'workspace-unavailable', message: 'workspace entry is not on this machine' })
          return
        }
        await runEntryAction(body.action, entry.path, internals.catalog)
        const payload: OpenInAppEntryActionPayload = { ok: true, action: 'launched' }
        sendJson(res, 200, payload)
      } catch (error) {
        sendWorkspaceError(res, error)
      }
    },
  }), `open-in-app: POST ${OPEN_IN_APP_ENTRY_ACTION_ROUTE}`)

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: OPEN_IN_APP_SAVE_ROUTE,
    handler: async (req, res) => {
      if (rejected(req, res)) return
      if (req.method !== 'POST') {
        sendMethodNotAllowed(res, 'POST')
        return
      }
      const bodyLimit = config.previewMaxBytes * 6 + MAX_BODY_BYTES
      const raw = await acceptedJson(req, res, bodyLimit)
      if (raw === undefined) return
      try {
        const body = parseSaveRequest(raw, config.previewMaxBytes)
        if (body === undefined) {
          sendJson(res, 400, { code: 'bad-request', message: 'invalid session workspace save request' })
          return
        }
        sendJson(res, 200, await saveWorkspaceFile(ctx, body))
      } catch (error) {
        sendWorkspaceError(res, error)
      }
    },
  }), `open-in-app: POST ${OPEN_IN_APP_SAVE_ROUTE}`)

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: OPEN_IN_APP_RENAME_ROUTE,
    handler: async (req, res) => {
      if (rejected(req, res)) return
      if (req.method !== 'POST') {
        sendMethodNotAllowed(res, 'POST')
        return
      }
      const raw = await acceptedJson(req, res)
      if (raw === undefined) return
      try {
        const body = parseRenameRequest(raw)
        if (body === undefined) {
          sendJson(res, 400, { code: 'bad-request', message: 'invalid session workspace rename request' })
          return
        }
        sendJson(res, 200, await renameWorkspaceEntry(ctx, body))
      } catch (error) {
        sendWorkspaceError(res, error)
      }
    },
  }), `open-in-app: POST ${OPEN_IN_APP_RENAME_ROUTE}`)

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: OPEN_IN_APP_MOVE_ROUTE,
    handler: async (req, res) => {
      if (rejected(req, res)) return
      if (req.method !== 'POST') {
        sendMethodNotAllowed(res, 'POST')
        return
      }
      const raw = await acceptedJson(req, res)
      if (raw === undefined) return
      try {
        const body = parseMoveRequest(raw)
        if (body === undefined) {
          sendJson(res, 400, { code: 'bad-request', message: 'invalid session workspace move request' })
          return
        }
        sendJson(res, 200, await moveWorkspaceEntry(ctx, body))
      } catch (error) {
        sendWorkspaceError(res, error)
      }
    },
  }), `open-in-app: POST ${OPEN_IN_APP_MOVE_ROUTE}`)

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: OPEN_IN_APP_DELETE_ROUTE,
    handler: async (req, res) => {
      if (rejected(req, res)) return
      if (req.method !== 'POST') {
        sendMethodNotAllowed(res, 'POST')
        return
      }
      const raw = await acceptedJson(req, res)
      if (raw === undefined) return
      try {
        const body = parseDeleteRequest(raw)
        if (body === undefined) {
          sendJson(res, 400, { code: 'bad-request', message: 'invalid session workspace delete request' })
          return
        }
        sendJson(res, 200, await deleteWorkspaceEntry(ctx, body))
      } catch (error) {
        sendWorkspaceError(res, error)
      }
    },
  }), `open-in-app: POST ${OPEN_IN_APP_DELETE_ROUTE}`)

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: OPEN_IN_APP_ATTACH_ROUTE,
    handler: async (req, res) => {
      if (rejected(req, res)) return
      if (req.method !== 'POST') {
        sendMethodNotAllowed(res, 'POST')
        return
      }
      const result = await attachWorkspaceFile(ctx, req, ssh)
      if (result.ok) sendJson(res, 200, result.payload)
      else sendJson(res, result.status, { code: 'upload-failed', message: result.message })
    },
  }), `open-in-app: POST ${OPEN_IN_APP_ATTACH_ROUTE}`)

  const report = (error: unknown): void => { ctx.logger.warn(error instanceof Error ? error : new Error(String(error))) }
  const pool = config.terminalReconnectMs === 0 || ssh ? undefined : new TerminalPool(config, report)
  if (pool) ctx.on('agent/disposed', ({ agent }) => { void pool.dispose(agent).catch(report) })
  const terminal = new OpenInAppTerminalGateway(ctx, pool)
  ctx.effect(() => {
    const unregister = ctx.webServer.registerUpgrade({
      path: OPEN_IN_APP_TERMINAL_ROUTE,
      handler: (req, socket, head) => { terminal.handle(req, socket, head) },
    })
    return async () => {
      unregister()
      await terminal.close()
    }
  }, `open-in-app: WS ${OPEN_IN_APP_TERMINAL_ROUTE}`)
}
