/** 浏览器侧的目标探测、本地应用启动与 provider-neutral 工作台请求。 */

import { createSnapshotStore, type SnapshotStore } from 'coding-client-runtime/client'
import type { SessionId } from 'coding-session/types'
import {
  OPEN_IN_APP_OPEN_ROUTE,
  OPEN_IN_APP_TARGET_ROUTE,
  type OpenInAppOpenPayload,
  type OpenInAppOpenResult,
  type OpenInAppTargetPayload,
  type OpenInAppTargetRequest,
  type WorkspaceSearchOptions,
  type WorkspaceSearchPayload,
} from 'coding-host-open-in-app/shared'
import {
  OPEN_IN_APP_ROUTES,
  type OpenInAppRoutes,
  type WorkspaceEntryAction,
  type WorkspaceEntryActionResult,
  type WorkspaceFileContent,
  type WorkspaceFileEntry,
  type WorkspaceFilePayload,
  type WorkspaceEntryMutationPayload,
  type WorkspaceEntryMutationResult,
  type WorkspaceEntryRemovalResult,
  type WorkspaceFileSavePayload,
  type WorkspaceFileSaveResult,
  type WorkspaceFilesPayload,
  type WorkspaceLocatedPath,
} from './wire.ts'

type Fetch = (input: string | URL, init?: RequestInit) => Promise<Response>

/** 内置文件工作台在打开方式选择中的 id；它不会作为应用 id 提交给 Host。 */
export const WORKBENCH_CHOICE_ID = 'workbench'

/**
 * 把已记忆的打开方式解析为当前可用条目。
 * @param choice - 持久化的应用 id；空字符串表示尚未选择。
 * @param apps - 当前 target 中词典认识的应用 id。
 * @returns 仍存在的应用 id；未选择或应用已消失时返回内置文件工作台 id。
 */
export function resolveOpenChoice(choice: string, apps: readonly string[]): string {
  return apps.includes(choice) ? choice : WORKBENCH_CHOICE_ID
}

/** 一个工作区在浏览器中的打开方式。 */
export type WorkspaceOpenTarget =
  | { readonly kind: 'loading' }
  | OpenInAppTargetPayload
  | { readonly kind: 'unavailable' }

/** 按 Host 路径缓存的目标探测结果。 */
export type WorkspaceOpenTargets = Readonly<Record<string, WorkspaceOpenTarget | undefined>>

/** 解析浏览器对应 Host 的 base，并兼容测试与 `file:` 的 null origin。 */
function hostBase(): string {
  const origin = (globalThis as { location?: { origin?: string } }).location?.origin
  return origin !== undefined && origin !== 'null' ? origin : 'http://dsh.internal'
}

/** 安全读取 JSON object；非 object 响应视为协议错误。 */
async function responseRecord(response: Response): Promise<Record<string, unknown>> {
  const value = await response.json() as unknown
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('open-in-app host returned an invalid response')
  }
  return value as Record<string, unknown>
}

function record(value: unknown, diagnostic: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(diagnostic)
  return value as Record<string, unknown>
}

/** 校验目标探测响应。 */
function targetPayload(value: Record<string, unknown>): OpenInAppTargetPayload {
  if (value.kind === 'files' && Array.isArray(value.apps) && value.apps.length === 0) {
    return { kind: 'files', apps: [] }
  }
  if (value.kind === 'local' && Array.isArray(value.apps)
    && value.apps.every(app => typeof app === 'string')) {
    return { kind: 'local', apps: value.apps }
  }
  throw new Error('open-in-app host returned an invalid target')
}

/** 校验应用启动响应。 */
function openResult(value: Record<string, unknown>): OpenInAppOpenResult {
  if (value.ok === true && (value.action === 'launched' || value.action === 'files')) {
    return { ok: true, action: value.action }
  }
  throw new Error('open-in-app host returned an invalid launch result')
}

function fileEntry(value: unknown, parentSegments: readonly string[]): WorkspaceFileEntry {
  const entry = record(value, 'open-in-app host returned an invalid directory entry')
  if (typeof entry.name !== 'string'
    || (entry.type !== 'file' && entry.type !== 'directory' && entry.type !== 'other')
    || (entry.size !== undefined
      && (typeof entry.size !== 'number' || !Number.isSafeInteger(entry.size) || entry.size < 0))) {
    throw new Error('open-in-app host returned an invalid directory entry')
  }
  return {
    name: entry.name,
    type: entry.type,
    segments: [...parentSegments, entry.name],
    ...entry.size === undefined ? {} : { size: entry.size },
  }
}

/** 校验文件树的一层目录响应。 */
function filesPayload(value: Record<string, unknown>, parentSegments: readonly string[]): WorkspaceFilesPayload {
  if (typeof value.displayPath !== 'string' || typeof value.truncated !== 'boolean' || !Array.isArray(value.entries)) {
    throw new Error('open-in-app host returned an invalid directory listing')
  }
  return {
    path: value.displayPath,
    entries: value.entries.map(entry => fileEntry(entry, parentSegments)),
    truncated: value.truncated,
  }
}

const PREVIEW_LANGUAGE_ALIASES = new Map([
  ['kt', 'kotlin'], ['kts', 'kotlin'], ['h', 'c'], ['hpp', 'cpp'], ['htm', 'html'], ['yml', 'yaml'],
])

/** 根据 Host 验证过的文件名生成语法提示；未知扩展名由高亮器回退为纯文本。 */
function previewLanguage(name: string): string | undefined {
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return undefined
  const extension = name.slice(dot + 1).toLowerCase()
  return PREVIEW_LANGUAGE_ALIASES.get(extension) ?? extension
}

/** 校验单文件读取响应。 */
function readPayload(value: Record<string, unknown>): WorkspaceFilePayload {
  if (typeof value.displayPath !== 'string' || typeof value.name !== 'string'
    || typeof value.truncated !== 'boolean' || typeof value.version !== 'string' || value.version === '') {
    throw new Error('open-in-app host returned an invalid file response')
  }
  let content: WorkspaceFileContent
  if (value.kind === 'text' && typeof value.text === 'string') {
    if (value.format === 'markdown') content = { kind: 'markdown', text: value.text }
    else if (value.format === 'code') {
      const language = previewLanguage(value.name)
      content = { kind: 'code', text: value.text, ...(language === undefined ? {} : { language }) }
    } else if (value.format === 'html') content = { kind: 'html', text: value.text }
    else if (value.format === 'svg') content = { kind: 'svg', text: value.text }
    else if (value.format === 'text') content = { kind: 'text', text: value.text }
    else throw new Error('open-in-app host returned invalid file content')
  } else if (value.kind === 'image' && typeof value.mime === 'string'
    && value.mime.startsWith('image/') && typeof value.dataBase64 === 'string') {
    content = { kind: 'image', mimeType: value.mime, data: value.dataBase64 }
  } else if (value.kind === 'video' && typeof value.mime === 'string'
    && value.mime.startsWith('video/')) {
    content = { kind: 'video', mimeType: value.mime }
  } else if (value.kind === 'unsupported'
    && (value.reason === 'binary' || value.reason === 'too-large')) {
    content = { kind: 'unsupported', reason: value.reason }
  } else {
    throw new Error('open-in-app host returned invalid file content')
  }
  return { path: value.displayPath, version: value.version, content }
}

/** 校验路径定位响应。 */
function locatePayload(value: Record<string, unknown>): WorkspaceLocatedPath {
  if (!Array.isArray(value.segments) || value.segments.length === 0
    || value.segments.some(segment => typeof segment !== 'string' || segment === '')) {
    throw new Error('open-in-app host returned an invalid workspace path')
  }
  return { segments: value.segments as string[] }
}

function requiredRoute(value: string, name: string): string {
  if (typeof value !== 'string' || value === '') throw new Error(`open-in-app host shared is missing ${name}`)
  return value
}

/**
 * 持有页面级目标缓存、持久化打开方式，以及 Host 请求载体。每个 cwd 只探测
 * 一次；组件只提交 Session id 与 Host 返回的 segments。
 */
export class OpenInAppController {
  /** cwd 到打开方式的映射；不存在表示尚未请求。 */
  readonly targets: SnapshotStore<WorkspaceOpenTargets> = createSnapshotStore<WorkspaceOpenTargets>({})
  /** 跨会话与浏览器重启保存的上次打开方式；应用 id 与工作台 id 共用该字段。 */
  readonly choice: SnapshotStore<string> = createSnapshotStore<string>('', {
    persist: { name: 'dsh.open-in-app.choice' },
  })

  private readonly loading = new Map<string, Promise<void>>()

  /**
   * @param fetcher - HTTP 请求载体。
   * @param routes - Host shared 路由；测试可注入同形表。
   */
  constructor(
    private readonly fetcher: Fetch = (input, init) => fetch(input, init),
    private readonly routes: OpenInAppRoutes = OPEN_IN_APP_ROUTES,
  ) {}

  /**
   * 探测一个 cwd 的打开方式；同一路径的并发调用共享请求。
   * @param path - Session summary 提供的 Host cwd。
   * @returns 状态发布完成后的 Promise。
   */
  load(path: string): Promise<void> {
    const settled = this.targets.getSnapshot()[path]
    if (settled !== undefined && settled.kind !== 'loading') return Promise.resolve()
    const current = this.loading.get(path)
    if (current !== undefined) return current
    this.publish(path, { kind: 'loading' })
    const pending = this.loadTarget(path).finally(() => { this.loading.delete(path) })
    this.loading.set(path, pending)
    return pending
  }

  /**
   * 记住用户选择的打开方式，供其它 Session 的分体按钮复用。
   * @param appId - catalog 应用 id，或内置文件工作台的 {@link WORKBENCH_CHOICE_ID}。
   */
  choose(appId: string): void {
    this.choice.set(appId)
  }

  /**
   * 在本地应用中打开目录；目标若变成远端，Host 返回 files。
   * @param appId - catalog 应用 id。
   * @param path - Session 的绝对工作区目录。
   * @returns Host 实际执行的动作。
   */
  async launch(appId: string, path: string): Promise<OpenInAppOpenResult['action']> {
    const body: OpenInAppOpenPayload = { app: appId, path }
    const response = await this.fetcher(new URL(OPEN_IN_APP_OPEN_ROUTE, hostBase()), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    if (!response.ok) throw new Error(`open failed: HTTP ${String(response.status)}`)
    return openResult(await responseRecord(response)).action
  }

  /**
   * 读取一层目录。
   * @param sessionId - 当前工作台 Session。
   * @param pathSegments - provider 返回的目录 segment 链。
   * @param signal - 取消当前读取。
   * @returns 当前层的展示路径和条目。
   */
  async listFiles(
    sessionId: SessionId,
    pathSegments: readonly string[],
    signal?: AbortSignal,
  ): Promise<WorkspaceFilesPayload> {
    const response = await this.fetcher(new URL(requiredRoute(this.routes.files, 'files route'), hostBase()), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId, segments: pathSegments }),
      ...signal === undefined ? {} : { signal },
    })
    if (!response.ok) throw new Error(`workspace files failed: HTTP ${String(response.status)}`)
    return filesPayload(await responseRecord(response), pathSegments)
  }

  /**
   * 搜索当前会话的整个工作区，命中项只能以 Host 提供的原始段链打开。
   * @param sessionId 工作区所属会话。
   * @param options 搜索文字、隐藏项及排除规则。
   * @param signal 查询被替换或文件页隐藏时取消。
   * @returns 经过校验的匹配条目与截断信息。
   */
  async searchFiles(sessionId: SessionId, options: WorkspaceSearchOptions, signal: AbortSignal): Promise<WorkspaceSearchPayload> {
    const response = await this.fetcher(new URL(requiredRoute(this.routes.search, 'search route'), hostBase()), {
      method: 'POST', signal, headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...options, sessionId }),
    })
    if (!response.ok) throw new Error(`workspace search failed: HTTP ${String(response.status)}`)
    const value = await responseRecord(response)
    if (!Array.isArray(value.matches) || typeof value.truncated !== 'boolean' || typeof value.incomplete !== 'boolean') {
      throw new Error('open-in-app host returned invalid search results')
    }
    const matches = value.matches.map((raw: unknown) => {
      const entry = record(raw, 'open-in-app host returned an invalid search match')
      const { segments } = entry
      if (!Array.isArray(segments) || !segments.length || segments.at(-1) !== entry.name
        || !segments.every((item): item is string => typeof item === 'string' && item !== '' && item !== '.' && item !== '..'
          && !item.includes('/') && !item.includes('\0'))) throw new Error('open-in-app host returned an invalid search path')
      return fileEntry(entry, segments.slice(0, -1))
    })
    return { matches, truncated: value.truncated, incomplete: value.incomplete }
  }

  /**
   * 让 Host 在 Session 自己的执行世界里把一条路径定位成 provider 段链。
   * @param sessionId - 当前 Session。
   * @param path - 模型或界面给出的原始路径，可跨执行世界。
   * @param signal - 取消当前请求。
   * @returns 从工作区根开始的段链；路径不在工作区或不可预览时拒绝。
   */
  async locateFile(
    sessionId: SessionId,
    path: string,
    signal?: AbortSignal,
  ): Promise<WorkspaceLocatedPath> {
    const response = await this.fetcher(new URL(requiredRoute(this.routes.locate, 'locate route'), hostBase()), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId, path }),
      ...signal === undefined ? {} : { signal },
    })
    if (!response.ok) throw new Error(`workspace locate failed: HTTP ${String(response.status)}`)
    return locatePayload(await responseRecord(response))
  }

  /**
   * 读取一个文件并由 Host 分类。
   * @param sessionId - 当前工作台 Session。
   * @param pathSegments - provider 返回的文件 segment 链。
   * @param signal - 取消当前读取。
   * @returns 文件展示路径与封闭内容类型。
   */
  async readFile(
    sessionId: SessionId,
    pathSegments: readonly string[],
    signal?: AbortSignal,
  ): Promise<WorkspaceFilePayload> {
    const response = await this.fetcher(new URL(requiredRoute(this.routes.readFile, 'file read route'), hostBase()), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId, segments: pathSegments }),
      ...signal === undefined ? {} : { signal },
    })
    if (!response.ok) throw new Error(`workspace file failed: HTTP ${String(response.status)}`)
    return readPayload(await responseRecord(response))
  }

  /**
   * 读取一个工作区视频文件的原始字节，供 `<video>` 播放。
   * @param sessionId - 当前工作台 Session。
   * @param pathSegments - provider 返回的文件 segment 链。
   * @param signal - 取消当前读取。
   * @returns 带类型信息的二进制媒体。
   */
  async readMedia(
    sessionId: SessionId,
    pathSegments: readonly string[],
    signal?: AbortSignal,
  ): Promise<Blob> {
    const response = await this.fetcher(new URL(requiredRoute(this.routes.media, 'media route'), hostBase()), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId, segments: pathSegments }),
      ...signal === undefined ? {} : { signal },
    })
    if (!response.ok) throw new Error(`workspace media failed: HTTP ${String(response.status)}`)
    return await response.blob()
  }

  /**
   * 让 Host 用系统默认应用打开一个工作区条目，或在系统文件管理器中定位它。
   * @param sessionId - 当前工作台 Session。
   * @param pathSegments - provider 返回的条目 segment 链。
   * @param action - `open` 或 `reveal`。
   * @param signal - 取消当前请求。
   * @returns 系统是否已接管，或可恢复的 Host 拒绝。
   */
  async entryAction(
    sessionId: SessionId,
    pathSegments: readonly string[],
    action: WorkspaceEntryAction,
    signal?: AbortSignal,
  ): Promise<WorkspaceEntryActionResult> {
    const response = await this.fetcher(new URL(requiredRoute(this.routes.entryAction, 'entry action route'), hostBase()), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId, segments: pathSegments, action }),
      ...signal === undefined ? {} : { signal },
    })
    if (!response.ok) {
      const rejected = await responseRecord(response).catch((): Record<string, unknown> => ({}))
      return {
        ok: false,
        error: {
          status: response.status,
          code: typeof rejected.code === 'string' ? rejected.code : 'workspace-entry-action-failed',
        },
      }
    }
    const value = await responseRecord(response)
    if (value.ok !== true || value.action !== 'launched') {
      throw new Error('open-in-app host returned an invalid entry action response')
    }
    return { ok: true }
  }

  /**
   * 按读取版本保存已有文本文件；HTTP 拒绝返回结构化结果，传输与协议错误仍抛出。
   * @param sessionId - 当前工作台 Session。
   * @param pathSegments - provider 返回的文件 segment 链。
   * @param baseVersion - 最近一次读取获得的不透明版本。
   * @param content - 完整新内容。
   * @param signal - 取消当前保存。
   * @returns 新版本或可恢复的 Host 拒绝。
   */
  async saveFile(
    sessionId: SessionId,
    pathSegments: readonly string[],
    baseVersion: string,
    content: string,
    signal?: AbortSignal,
  ): Promise<WorkspaceFileSaveResult> {
    const response = await this.fetcher(new URL(requiredRoute(this.routes.saveFile, 'file save route'), hostBase()), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId, segments: pathSegments, baseVersion, content }),
      ...signal === undefined ? {} : { signal },
    })
    if (!response.ok) {
      const body = await responseRecord(response).catch((): Record<string, unknown> => ({}))
      return {
        ok: false,
        error: { status: response.status, code: typeof body.code === 'string' ? body.code : 'workspace-save-failed' },
      }
    }
    const value = await responseRecord(response)
    if (typeof value.displayPath !== 'string' || typeof value.version !== 'string' || value.version === ''
      || (value.operation !== 'create' && value.operation !== 'update')) {
      throw new Error('open-in-app host returned an invalid save response')
    }
    const saved: WorkspaceFileSavePayload = {
      path: value.displayPath,
      version: value.version,
      operation: value.operation,
    }
    return { ok: true, value: saved }
  }

  /**
   * 在同一目录内给一个工作区条目改名。
   * @param sessionId - 当前工作台 Session。
   * @param pathSegments - provider 返回的条目 segment 链。
   * @param name - 新的条目名称，不含路径分隔符。
   * @param signal - 取消当前请求。
   * @returns 新段链与条目类型，或可恢复的 Host 拒绝。
   */
  async renameEntry(
    sessionId: SessionId,
    pathSegments: readonly string[],
    name: string,
    signal?: AbortSignal,
  ): Promise<WorkspaceEntryMutationResult> {
    return await this.mutate(this.routes.rename, 'entry rename route', { sessionId, segments: pathSegments, name }, signal)
  }

  /**
   * 把一个工作区条目移动到另一个目录；名称省略时保留原名。
   * @param sessionId - 当前工作台 Session。
   * @param pathSegments - provider 返回的源条目 segment 链。
   * @param directory - 目标目录的 segment 链，空数组表示工作区根。
   * @param signal - 取消当前请求。
   * @returns 新段链与条目类型，或可恢复的 Host 拒绝。
   */
  async moveEntry(
    sessionId: SessionId,
    pathSegments: readonly string[],
    directory: readonly string[],
    signal?: AbortSignal,
  ): Promise<WorkspaceEntryMutationResult> {
    return await this.mutate(this.routes.move, 'entry move route', { sessionId, segments: pathSegments, directory }, signal)
  }

  /**
   * 删除一个工作区条目；目录连同后代一起删除，界面须先向用户确认。
   * @param sessionId - 当前工作台 Session。
   * @param pathSegments - provider 返回的条目 segment 链。
   * @param recursive - 删除目录时必须为 true。
   * @param signal - 取消当前请求。
   * @returns 被删除条目的类型，或可恢复的 Host 拒绝。
   */
  async deleteEntry(
    sessionId: SessionId,
    pathSegments: readonly string[],
    recursive: boolean,
    signal?: AbortSignal,
  ): Promise<WorkspaceEntryRemovalResult> {
    const response = await this.fetcher(new URL(requiredRoute(this.routes.remove, 'entry delete route'), hostBase()), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId, segments: pathSegments, recursive }),
      ...signal === undefined ? {} : { signal },
    })
    if (!response.ok) {
      const body = await responseRecord(response).catch((): Record<string, unknown> => ({}))
      return {
        ok: false,
        error: { status: response.status, code: typeof body.code === 'string' ? body.code : 'workspace-delete-failed' },
      }
    }
    const value = await responseRecord(response)
    if (value.type !== 'file' && value.type !== 'directory' && value.type !== 'other') {
      throw new Error('open-in-app host returned an invalid delete response')
    }
    return { ok: true, value: { type: value.type } }
  }

  /** 改名／移动共用的请求与响应校验。 */
  private async mutate(
    route: string,
    label: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<WorkspaceEntryMutationResult> {
    const response = await this.fetcher(new URL(requiredRoute(route, label), hostBase()), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      ...signal === undefined ? {} : { signal },
    })
    if (!response.ok) {
      const rejected = await responseRecord(response).catch((): Record<string, unknown> => ({}))
      return {
        ok: false,
        error: { status: response.status, code: typeof rejected.code === 'string' ? rejected.code : 'workspace-move-failed' },
      }
    }
    const value = await responseRecord(response)
    if (!Array.isArray(value.segments) || value.segments.length === 0
      || value.segments.some(segment => typeof segment !== 'string' || segment === '')
      || typeof value.name !== 'string' || value.name === ''
      || (value.type !== 'file' && value.type !== 'directory' && value.type !== 'other')) {
      throw new Error('open-in-app host returned an invalid entry mutation response')
    }
    const payload: WorkspaceEntryMutationPayload = {
      segments: value.segments as string[],
      name: value.name,
      type: value.type,
    }
    return { ok: true, value: payload }
  }

  /**
   * 生成当前 Session 的 Host 终端 WebSocket URL。
   * @param sessionId - 当前工作台 Session。
   * @param cols - PTY 初始列数；可见终端由 xterm fit 提供实测值。
   * @param rows - PTY 初始行数；可见终端由 xterm fit 提供实测值。
   * @returns 同源 ws/wss URL；Host 决定本地、Windows 或 Remote-SSH 后端。
   */
  terminalUrl(sessionId: SessionId, cols = 80, rows = 24): string {
    const url = new URL(requiredRoute(this.routes.terminal, 'terminal route'), hostBase())
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    url.searchParams.set('sessionId', sessionId)
    url.searchParams.set('cols', String(cols))
    url.searchParams.set('rows', String(rows))
    return url.toString()
  }

  private publish(path: string, target: WorkspaceOpenTarget): void {
    this.targets.set({ ...this.targets.getSnapshot(), [path]: target })
  }

  private async loadTarget(path: string): Promise<void> {
    const body: OpenInAppTargetRequest = { path }
    try {
      const response = await this.fetcher(new URL(OPEN_IN_APP_TARGET_ROUTE, hostBase()), {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      })
      if (!response.ok) throw new Error(`target failed: HTTP ${String(response.status)}`)
      this.publish(path, targetPayload(await responseRecord(response)))
    } catch {
      this.publish(path, { kind: 'unavailable' })
    }
  }
}
