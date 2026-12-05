/**
 * 渠道控制台登录：让设置页用内置浏览器登录 New API / Sub2API 控制台，
 * 登录后创建推理 key、列出分组与模型目录，并按保存的续期凭据后台续期。
 *
 * 服务在 Host 侧只做浏览器探测与控制台调用；渠道 profile、推理 key 与控制台会话
 * 都由设置页按用户确认后的结果落盘。续期是唯一的后台动作：访问令牌短效，
 * 不续期则分组切换与重新拉取模型会在十几分钟后失效。续期失败只标记该渠道需要
 * 重新登录，不影响其余渠道，也不撤回已经能用的推理 key。
 * @module coding-channel-login
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { Context, Service } from '@deepseek-ai/cordis'
import type {} from 'coding-browser-ego-host'
import type {} from 'coding-client-connection'
import type {} from 'coding-host-webserver'
import type { SessionId } from 'coding-session/types'
import { SETTINGS_BROWSER_SESSION, trusted } from 'coding-browser-ego-host'
import { installSettingsSection } from 'coding-settings'
import {
  CHANNEL_LOGIN_SETTINGS_NAMESPACE, Config, type ChannelKeyRecord,
} from './config.ts'
import * as newApi from './console/new-api.ts'
import * as sub2api from './console/sub2api.ts'
import { normalizeConsoleUrl } from './console/transport.ts'
import { consoleSignedIn, readConsoleSession, type ConsoleProbeBrowser } from './session.ts'
import type {
  ChannelApiKey, ChannelConsoleSession, ChannelGatewayKind, ChannelGroup, ChannelLoginResult,
} from './types.ts'
import type { ConsoleResult } from './console/transport.ts'

export type {
  ChannelApiKey, ChannelConsoleSession, ChannelGatewayKind, ChannelGroup, ChannelLoginFailure,
  ChannelLoginResult,
} from './types.ts'
export {
  CHANNEL_LOGIN_SETTINGS_NAMESPACE, type ChannelKeyRecord, type Config,
} from './config.ts'

/** 浏览器能力的最小形状：页面求值、按地址读 cookie 与建页。 */
interface ConsoleBrowser {
  evaluateSessionPage(sessionId: SessionId, expression: string): Promise<unknown>
  readSessionCookies(
    sessionId: SessionId,
    urls: readonly string[],
  ): Promise<readonly { name: string; value: string }[] | undefined>
  createSessionPage(sessionId: SessionId, url: string, options?: { pagesGone?: boolean; reuse?: boolean }): Promise<boolean>
}

/** 单次 HTTP 请求体的字节上限；这些请求只带地址与凭据，不需要更大。 */
const MAX_BODY_BYTES = 65_536

/** 访问令牌在到期前多少毫秒就视为需要续期。 */
const REFRESH_MARGIN_MS = 60_000

/** 按网关种类选择控制台调用实现。 */
function consoleOf(kind: ChannelGatewayKind): typeof newApi | typeof sub2api {
  return kind === 'new-api' ? newApi : sub2api
}

/** 取对象字段；非对象时返回 undefined。 */
function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined
}

/** 用户在界面上选的控制台类型：具体的网关，或「自动检测」。 */
export type ConsoleChoice = ChannelGatewayKind | 'auto'

/** 校验控制台类型。 */
function consoleChoice(value: unknown): ConsoleChoice | undefined {
  return value === 'new-api' || value === 'sub2api' || value === 'auto' ? value : undefined
}

/** 校验网关种类。 */
function gatewayKind(value: unknown): ChannelGatewayKind | undefined {
  return value === 'new-api' || value === 'sub2api' ? value : undefined
}

/** 「自动检测」按什么顺序试：New API 家族在前，Sub2API 在后。 */
const AUTO_ORDER: readonly ChannelGatewayKind[] = ['new-api', 'sub2api']

/** `provision` 的入参：一次登录要建渠道所需的全部信息。 */
export interface ProvisionOptions {
  /** 控制台类型；`auto` 表示按 New API、Sub2API 的顺序逐个试。 */
  readonly kind: ConsoleChoice
  /** 控制台根地址。 */
  readonly baseUrl: string
  /** 要绑定的分组标识；省略则沿用 key 当前的分组。 */
  readonly group?: string
  /** 手动填写的认证信息；给了就不碰浏览器。 */
  readonly manual?: ManualCredentials
  /** New API 家族的分支版本；省略表示自动判断。 */
  readonly apiVersion?: 'v1' | 'v2'
  /** 取消信号。 */
  readonly signal?: AbortSignal
}

/** 手动填写的一组认证信息：用户跳过浏览器登录时直接提供。 */
export interface ManualCredentials {
  /** 访问令牌；New API v2 与 Sub2API 用它。 */
  readonly accessToken?: string
  /** 续期令牌；能填就填，后台续期才有东西可换。 */
  readonly refreshToken?: string
  /** v1 系分支的浏览器会话 cookie；与访问令牌二选一。 */
  readonly sessionCookie?: string
  /** v1 系分支要求 `New-Api-User` 与登录用户一致，这里由用户给出。 */
  readonly userId?: number
}

/**
 * 用用户手动填写的认证信息确认一次登录。
 *
 * 只发一次自我描述请求：能读到用户就说明这组信息可用，读不到就如实报「没被接受」，
 * 不猜是哪一段填错了。
 * @param kind - 网关种类。
 * @param baseUrl - 控制台根地址。
 * @param manual - 用户填写的认证信息。
 * @param signal - 取消信号。
 * @returns 可用的会话凭据。
 */
async function verifyManual(
  kind: ChannelGatewayKind,
  baseUrl: string,
  manual: ManualCredentials,
  apiVersion?: 'v1' | 'v2',
  signal?: AbortSignal,
): Promise<ConsoleResult<ChannelConsoleSession>> {
  const rejected = { ok: false as const, reason: 'not-logged-in' as const, message: 'the console did not accept these credentials' }
  if (kind === 'new-api') {
    // 选定 v2 只认访问令牌，选定 v1 只认会话 cookie；没选就按用户填了什么走。
    const useCookie = apiVersion === 'v1' || (apiVersion !== 'v2' && manual.sessionCookie !== undefined)
    if (useCookie && manual.sessionCookie !== undefined) {
      if (manual.userId === undefined) {
        return { ok: false, reason: 'not-logged-in', message: 'the console session cookie needs the user id next to it' }
      }
      const self = await newApi.readSelfWithCookie(baseUrl, manual.sessionCookie, manual.userId, signal)
      if (!self.ok) return rejected
      return { ok: true, value: {
        kind, baseUrl, apiVersion: 'v1',
        accessToken: manual.accessToken ?? '', refreshToken: manual.refreshToken ?? '',
        sessionCookie: manual.sessionCookie, userId: self.value.userId,
        ...self.value.username === undefined ? {} : { username: self.value.username },
      } }
    }
    if (manual.accessToken === undefined) return rejected
    const self = await newApi.readSelf(baseUrl, manual.accessToken, signal)
    if (!self.ok) return rejected
    return { ok: true, value: {
      kind, baseUrl, apiVersion: 'v2',
      accessToken: manual.accessToken, refreshToken: manual.refreshToken ?? '',
      userId: self.value.userId, ...self.value.username === undefined ? {} : { username: self.value.username },
    } }
  }
  if (manual.accessToken === undefined) return rejected
  const self = await sub2api.readSelf(baseUrl, manual.accessToken, signal)
  if (!self.ok) return rejected
  return { ok: true, value: {
    kind, baseUrl, accessToken: manual.accessToken, refreshToken: manual.refreshToken ?? '',
    ...self.value.userId === undefined ? {} : { userId: self.value.userId },
    ...self.value.username === undefined ? {} : { username: self.value.username },
  } }
}

/** New API 家族的分支版本；其它值一律忽略，按自动判断处理。 */
function parseApiVersion(value: unknown): 'v1' | 'v2' | undefined {
  return value === 'v1' || value === 'v2' ? value : undefined
}

/** 解析手动填写的认证信息；字段都有长度上限，缺省表示没填。 */
function parseManual(value: unknown): ManualCredentials | undefined {
  const raw = object(value)
  if (raw === undefined) return undefined
  const text = (key: string): string | undefined => {
    const field = raw[key]
    return typeof field === 'string' && field.length > 0 && field.length <= 8192 ? field.trim() : undefined
  }
  const accessToken = text('accessToken')
  const sessionCookie = text('sessionCookie')
  const refreshToken = text('refreshToken')
  const userId = typeof raw.userId === 'number' && Number.isSafeInteger(raw.userId) && raw.userId > 0 ? raw.userId : undefined
  if (accessToken === undefined && sessionCookie === undefined) return undefined
  return {
    ...accessToken === undefined ? {} : { accessToken },
    ...sessionCookie === undefined ? {} : { sessionCookie },
    ...refreshToken === undefined ? {} : { refreshToken },
    ...userId === undefined ? {} : { userId },
  }
}

/** 校验并归一化一份控制台会话；字段缺失或越界时返回 undefined。 */
function parseSession(value: unknown): ChannelConsoleSession | undefined {
  const raw = object(value)
  if (raw === undefined) return undefined
  const kind = gatewayKind(raw.kind)
  const baseUrl = typeof raw.baseUrl === 'string' ? normalizeConsoleUrl(raw.baseUrl) : undefined
  if (kind === undefined || baseUrl === undefined) return undefined
  if (typeof raw.accessToken !== 'string' || raw.accessToken.length > 8192) return undefined
  if (typeof raw.refreshToken !== 'string' || raw.refreshToken.length > 8192) return undefined
  const sessionCookie = typeof raw.sessionCookie === 'string' && raw.sessionCookie.length > 0 && raw.sessionCookie.length <= 8192
    ? raw.sessionCookie : undefined
  const apiVersion = parseApiVersion(raw.apiVersion)
  // 两条鉴权路径二选一：访问令牌，或 v1 系分支的浏览器会话 cookie。
  if (raw.accessToken.length === 0 && sessionCookie === undefined) return undefined
  const expiresAt = typeof raw.accessExpiresAt === 'number' && Number.isFinite(raw.accessExpiresAt) ? raw.accessExpiresAt : undefined
  const userId = typeof raw.userId === 'number' && Number.isSafeInteger(raw.userId) ? raw.userId : undefined
  const username = typeof raw.username === 'string' && raw.username.length <= 256 ? raw.username : undefined
  return {
    kind,
    baseUrl,
    accessToken: raw.accessToken,
    refreshToken: raw.refreshToken,
    ...sessionCookie === undefined ? {} : { sessionCookie },
    ...apiVersion === undefined ? {} : { apiVersion },
    ...expiresAt === undefined ? {} : { accessExpiresAt: expiresAt },
    ...userId === undefined ? {} : { userId },
    ...username === undefined ? {} : { username },
  }
}

/** 校验一份推理 key 记录；用于改绑分组与拉取模型。 */
function parseKey(value: unknown): ChannelApiKey | undefined {
  const raw = object(value)
  if (raw === undefined) return undefined
  if (typeof raw.id !== 'string' || raw.id.length === 0 || raw.id.length > 64) return undefined
  if (typeof raw.secret !== 'string' || raw.secret.length === 0 || raw.secret.length > 8192) return undefined
  const name = typeof raw.name === 'string' && raw.name.length <= 64 ? raw.name : 'coding'
  const group = typeof raw.group === 'string' && raw.group.length <= 128 ? raw.group : undefined
  return { id: raw.id, secret: raw.secret, name, ...group === undefined ? {} : { group } }
}

/** 校验凭据引用名：与凭据服务的引用名校验保持一致。 */
function credentialRefOf(value: string): string | undefined {
  return /^[A-Za-z_][A-Za-z0-9_]{0,127}$/u.test(value) ? value : undefined
}

/**
 * 由渠道路由推导推理 key 的凭据引用名。
 * @param route - 渠道路由；非标识符字符统一换成下划线。
 * @returns 可用的引用名；推导结果不合法时为 undefined。
 */
export function credentialRefName(route: string): string | undefined {
  const normalized = route.replace(/[^A-Za-z0-9_]/gu, '_').toUpperCase()
  if (normalized.length === 0 || normalized.length > 96) return undefined
  return credentialRefOf(`CODING_CHANNEL_${normalized}_KEY`)
}

/**
 * 渠道控制台登录服务：浏览器探测、控制台调用与后台续期。
 */
export default class ChannelLogin extends Service {
  static inject = ['webServer', 'connection']

  /** 后台续期定时器。 */
  private timer: ReturnType<typeof setInterval> | undefined
  /** 正在续期的渠道路由；同一路由不并发续期。 */
  private readonly refreshing = new Set<string>()
  /**
   * 当前配置来源：设置服务在位时读已解析分节，否则读组合配置。
   * 字段初始化器直接闭包构造参数，因此不需要可选。
   */
  private source: () => Config

  constructor(ctx: Context, config: Config) {
    super(ctx, 'channelLogin')
    // Config() 在运行时套用 schema 默认值：组合配置省略字段时，缺省值也必须生效。
    const entry = Config(config)
    this.source = () => entry
    ctx.inject(['webServer', 'connection'], (webCtx) => {
      const register = (path: string, handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>): void => {
        webCtx.effect(() => webCtx.webServer.register({ kind: 'exact', path,
          handler: (req, res) => { if (trusted(webCtx, req, res)) void handler(req, res) },
        }), `channel-login: ${path}`)
      }
      register('/api/channel-login/open', (req, res) => this.handleOpen(req, res))
      register('/api/channel-login/probe', (req, res) => this.handleProbe(req, res))
      register('/api/channel-login/provision', (req, res) => this.handleProvision(req, res))
      register('/api/channel-login/models', (req, res) => this.handleModels(req, res))
      register('/api/channel-login/refresh', (req, res) => this.handleRefresh(req, res))
      register('/api/channel-login/saved', (req, res) => this.handleSaved(req, res))
      register('/api/channel-login/relogin', (req, res) => this.handleRelogin(req, res))
      register('/api/channel-login/groups', (req, res) => this.handleGroups(req, res))
      register('/api/channel-login/remember', (req, res) => this.handleRemember(req, res))
    })
    installSettingsSection(ctx, CHANNEL_LOGIN_SETTINGS_NAMESPACE, Config, entry, {
      setSource: (source) => { this.source = source },
      onChange: () => { this.restartRefreshLoop() },
    })
    ctx.effect(() => () => { this.stopRefreshLoop() }, 'channel-login: refresh loop')
  }

  /** 当前生效的配置；设置服务未挂载时为组合配置。 */
  private config(): Config {
    return this.source()
  }

  /**
   * 把浏览器宿主收窄成渠道登录需要的那两个动作。
   * @param browser - 已在位的浏览器宿主能力。
   * @returns 供会话探测使用的浏览器门面。
   */
  private probeBrowser(browser: ConsoleBrowser): ConsoleProbeBrowser {
    return {
      evaluate: expression => browser.evaluateSessionPage(SETTINGS_BROWSER_SESSION, expression),
      cookies: async urls => browser.readSessionCookies(SETTINGS_BROWSER_SESSION, urls),
    }
  }

  /** 该身份的浏览器能力；浏览器宿主未挂载时为 undefined。 */
  private browser(): ConsoleBrowser | undefined {
    const host = this.ctx.get('egoBrowser') as ConsoleBrowser | undefined
    return typeof host?.evaluateSessionPage === 'function'
      && typeof host.readSessionCookies === 'function'
      && typeof host.createSessionPage === 'function' ? host : undefined
  }

  /** 启动或重启后台续期循环。 */
  private restartRefreshLoop(): void {
    this.stopRefreshLoop()
    this.timer = setInterval(() => { void this.refreshDue() }, this.config().refreshIntervalMs)
  }

  /** 停止后台续期循环。 */
  private stopRefreshLoop(): void {
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
  }

  /**
   * 给所有快到期的控制台会话续期；供后台循环与测试直接调用。
   *
   * 续期成功就把轮换后的新凭据落盘；续期凭据已失效时把会话记录清掉——推理 key 与
   * 渠道本身保持可用，用户可以继续对话，只是分组切换与重新拉取模型需要重新登录。
   * 清掉而不是留着，是因为两种网关都对续期接口限流，留着它会让每一轮都去撞同一个
   * 已失效的凭据，把用户的登录额度耗光。
   */
  async refreshDue(): Promise<void> {
    const settings = this.ctx.get('settings')
    if (settings === undefined) return
    const config = this.config()
    const now = Date.now()
    for (const [route, session] of Object.entries(config.sessions)) {
      if (this.refreshing.has(route)) continue
      if (session.accessExpiresAt !== undefined && session.accessExpiresAt - REFRESH_MARGIN_MS > now) continue
      // 没有续期凭据的会话无法续期：访问令牌过期后只能重新登录。
      if (session.refreshToken.length === 0) continue
      this.refreshing.add(route)
      try {
        const renewed = await this.refresh(session)
        if (renewed.ok) {
          const sessions = { ...this.config().sessions, [route]: renewed.value }
          await settings.update(CHANNEL_LOGIN_SETTINGS_NAMESPACE, { sessions })
          continue
        }
        // 续期凭据已失效：控制台会话作废，但推理 key 与渠道本身保持可用，
        // 用户可以继续对话，只是分组切换与重新拉取模型需要重新登录。
        // 这里必须把记录清掉，否则每一轮都会去撞同一个已失效的凭据，
        // 两种网关都对续期接口限流，反复重试只会把用户的登录额度耗光。
        const sessions = { ...this.config().sessions }
        Reflect.deleteProperty(sessions, route)
        await settings.update(CHANNEL_LOGIN_SETTINGS_NAMESPACE, { sessions })
        this.ctx.logger.info('channel-login: the console session for %s expired; sign in again to switch groups', route)
      } catch (error: unknown) {
        this.ctx.logger.warn('channel-login: could not store the renewed console session for %s', route)
        this.ctx.logger.warn(error)
      } finally {
        this.refreshing.delete(route)
      }
    }
  }

  /**
   * 在设置页专用身份里打开控制台登录页。
   *
   * 返回值带上该浏览器身份：设置页要用它订阅画面、转发输入，身份本身由 Host 持有，
   * 客户端不自己拼这个标识。
   * @param baseUrl - 控制台根地址。
   * @returns 该浏览器身份与是否已打开；浏览器不可用时失败。
   */
  async open(baseUrl: string): Promise<ConsoleResult<{ opened: boolean; sessionId: string }>> {
    const browser = this.browser()
    if (browser === undefined) {
      return { ok: false, reason: 'browser-unavailable', message: 'the built-in browser is not available' }
    }
    // 向导每次打开都复用这个身份已有的页面：否则第二次登录会面对两张同样的登录页。
    const opened = await browser.createSessionPage(SETTINGS_BROWSER_SESSION, baseUrl, { pagesGone: true, reuse: true })
    return opened
      ? { ok: true, value: { opened: true, sessionId: SETTINGS_BROWSER_SESSION } }
      : { ok: false, reason: 'browser-unavailable', message: 'the built-in browser could not open the console' }
  }

  /**
   * 探测控制台是否已登录；已登录时返回会话凭据。
   * @param kind - 网关种类。
   * @param baseUrl - 控制台根地址。
   * @param signal - 取消信号。
   * @returns 已登录的会话凭据，或尚未登录的判定。
   */
  async signedIn(
    choice: ConsoleChoice,
    baseUrl: string,
    apiVersion?: 'v1' | 'v2',
  ): Promise<ConsoleResult<{ ready: boolean }>> {
    const browser = this.browser()
    if (browser === undefined) {
      return { ok: false, reason: 'browser-unavailable', message: 'the built-in browser is not available' }
    }
    const probe = this.probeBrowser(browser)
    // 自动检测：任意一种网关认得出登录就算就绪，具体是哪一种留给建渠道那一步。
    const kinds = choice === 'auto' ? AUTO_ORDER : [choice]
    for (const kind of kinds) {
      const ready = await consoleSignedIn(probe, kind, baseUrl, kind === 'new-api' ? apiVersion : undefined)
      if (ready) return { ok: true, value: { ready: true } }
    }
    return { ok: true, value: { ready: false } }
  }

  /**
   * 用已登录的会话创建（或复用）名为 `coding` 的推理 key，并列出分组与模型。
   * @param session - 已登录的控制台会话。
   * @param group - 要绑定的分组标识；省略则沿用 key 当前的分组。
   * @param signal - 取消信号。
   * @returns 会话、key、分组与模型目录。
   */
  async provision(options: ProvisionOptions): Promise<ConsoleResult<ChannelLoginResult>> {
    const { baseUrl, group, manual, apiVersion, signal } = options
    // 自动检测：按顺序试每一种网关，第一个登录成功的就用来建渠道。
    const kinds = options.kind === 'auto' ? AUTO_ORDER : [options.kind]
    let last: ConsoleResult<ChannelLoginResult> = { ok: false, reason: 'not-logged-in', message: 'sign in to the console in the browser view first' }
    for (const kind of kinds) {
      const attempt = await this.provisionOne({
        kind,
        baseUrl,
        ...group === undefined ? {} : { group },
        ...manual === undefined ? {} : { manual },
        ...apiVersion === undefined ? {} : { apiVersion },
        ...signal === undefined ? {} : { signal },
      })
      if (attempt.ok) return attempt
      last = attempt
    }
    return last
  }

  /** 按单一网关建渠道；自动检测时被逐个调用。 */
  private async provisionOne(options: ProvisionOptions & { kind: ChannelGatewayKind }): Promise<ConsoleResult<ChannelLoginResult>> {
    const { kind, baseUrl, group, manual, apiVersion, signal } = options
    const session = manual === undefined
      // 浏览器登录：读一次会话凭据。New API 会在这里用页面的登录态换一次访问
      // 令牌，因此整个登录流程只走这一步，轮询用的 `signedIn` 不碰它。
      ? await this.fromBrowser(kind, baseUrl, apiVersion, signal)
      // 手动填写：不碰浏览器，直接拿用户给的认证信息问一次控制台。
      : await verifyManual(kind, baseUrl, manual, apiVersion, signal)
    if (!session.ok) return session
    return this.afterSession(session.value, group, signal)
  }

  /** 用浏览器里的登录态读一次会话；浏览器宿主缺失时如实报不可用。 */
  private async fromBrowser(
    kind: ChannelGatewayKind,
    baseUrl: string,
    apiVersion?: 'v1' | 'v2',
    signal?: AbortSignal,
  ): Promise<ConsoleResult<ChannelConsoleSession>> {
    const browser = this.browser()
    if (browser === undefined) {
      return { ok: false, reason: 'browser-unavailable', message: 'the built-in browser is not available' }
    }
    return readConsoleSession(this.probeBrowser(browser), kind, baseUrl, signal, apiVersion)
  }

  /** 会话到手之后统一做的事：建 key、列分组、拉模型目录。 */
  private async afterSession(
    session: ChannelConsoleSession,
    group?: string,
    signal?: AbortSignal,
  ): Promise<ConsoleResult<ChannelLoginResult>> {
    const api = consoleOf(session.kind)
    const key = await api.ensureKey(session, group, signal)
    if (!key.ok) return key
    const groups = await api.listGroups(session, signal)
    if (!groups.ok) return groups
    const models = await api.listModels(session.baseUrl, key.value.secret, signal)
    if (!models.ok) return models
    return {
      ok: true,
      value: {
        session,
        key: key.value,
        groups: groups.value,
        models: models.value,
        ...key.value.group === undefined ? {} : { group: key.value.group },
      },
    }
  }

  /**
   * 把 key 改绑到另一个分组，并拉取该分组下的模型目录。
   * @param session - 已登录的控制台会话。
   * @param key - 既有推理 key。
   * @param group - 目标分组标识。
   * @param signal - 取消信号。
   * @returns 改绑后的 key 与该分组的模型目录。
   */
  async rebindGroup(
    session: ChannelConsoleSession,
    key: ChannelApiKey,
    group: string,
    signal?: AbortSignal,
  ): Promise<ConsoleResult<{ key: ChannelApiKey; models: readonly string[] }>> {
    const api = consoleOf(session.kind)
    const rebound = await api.updateKeyGroup(session, key, group, signal)
    if (!rebound.ok) return rebound
    const models = await api.listModels(session.baseUrl, rebound.value.secret, signal)
    if (!models.ok) return models
    return { ok: true, value: { key: rebound.value, models: models.value } }
  }

  /**
   * 用保存的续期凭据换新的访问令牌；续期凭据失效时要求重新登录。
   * @param session - 已保存的控制台会话。
   * @param signal - 取消信号。
   * @returns 续期后的会话。
   */
  async refresh(
    session: ChannelConsoleSession,
    signal?: AbortSignal,
  ): Promise<ConsoleResult<ChannelConsoleSession>> {
    const renewed = await consoleOf(session.kind).refreshSession(session, signal)
    if (!renewed.ok) return renewed
    return {
      ok: true,
      value: {
        ...session,
        accessToken: renewed.value.accessToken,
        refreshToken: renewed.value.refreshToken,
        ...renewed.value.accessExpiresAt === undefined ? {} : { accessExpiresAt: renewed.value.accessExpiresAt },
      },
    }
  }

  /**
   * 读取某个渠道已保存的控制台会话。
   * @param route - 渠道路由。
   * @returns 会话；未保存时为 undefined。
   */
  session(route: string): ChannelConsoleSession | undefined {
    return this.config().sessions[route]
  }

  /**
   * 读取某个渠道已保存的 key 归属记录。
   * @param route - 渠道路由。
   * @returns 归属记录；未保存时为 undefined。
   */
  keyRecord(route: string): ChannelKeyRecord | undefined {
    return this.config().keys[route]
  }

  /**
   * 记下一个渠道的控制台会话与 key 归属，供后台续期与分组切换使用。
   * @param route - 渠道路由。
   * @param session - 控制台会话。
   * @param record - key 归属记录；省略则只更新会话。
   */
  async remember(
    route: string,
    session: ChannelConsoleSession,
    record?: ChannelKeyRecord,
  ): Promise<void> {
    const settings = this.ctx.get('settings')
    if (settings === undefined) return
    const current = this.config()
    await settings.update(CHANNEL_LOGIN_SETTINGS_NAMESPACE, {
      sessions: { ...current.sessions, [route]: session },
      ...record === undefined ? {} : { keys: { ...current.keys, [route]: record } },
    })
  }

  /** 打开控制台登录页。 */
  private async handleOpen(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readBody(req)
    const baseUrl = typeof body?.baseUrl === 'string' ? normalizeConsoleUrl(body.baseUrl) : undefined
    if (baseUrl === undefined) { send(res, 400, { ok: false, reason: 'invalid-request' }); return }
    send(res, 200, await this.open(baseUrl))
  }

  /** 探测登录态。 */
  private async handleProbe(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readBody(req)
    const kind = gatewayKind(body?.kind)
    const baseUrl = typeof body?.baseUrl === 'string' ? normalizeConsoleUrl(body.baseUrl) : undefined
    if (kind === undefined || baseUrl === undefined) { send(res, 400, { ok: false, reason: 'invalid-request' }); return }
    send(res, 200, await this.signedIn(kind, baseUrl, parseApiVersion(body?.apiVersion)))
  }

  /** 创建 key 并列出分组与模型。 */
  private async handleProvision(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readBody(req)
    const kind = consoleChoice(body?.kind)
    const baseUrl = typeof body?.baseUrl === 'string' ? normalizeConsoleUrl(body.baseUrl) : undefined
    if (kind === undefined || baseUrl === undefined) { send(res, 400, { ok: false, reason: 'invalid-request' }); return }
    const group = typeof body?.group === 'string' && body.group.length <= 128 ? body.group : undefined
    // 有 credentials 就是手动填认证：不碰浏览器，直接用这组信息问控制台。
    const manual = body?.credentials === undefined ? undefined : parseManual(body.credentials)
    const apiVersion = parseApiVersion(body?.apiVersion)
    if (body?.credentials !== undefined && manual === undefined) {
      send(res, 400, { ok: false, reason: 'invalid-request' }); return
    }
    send(res, 200, await this.provision({
      kind,
      baseUrl,
      ...group === undefined ? {} : { group },
      ...manual === undefined ? {} : { manual },
      ...apiVersion === undefined ? {} : { apiVersion },
    }))
  }

  /** 改绑分组并重拉模型。 */
  private async handleModels(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readBody(req)
    const route = typeof body?.route === 'string' && body.route.length > 0 && body.route.length <= 128 ? body.route : undefined
    const group = typeof body?.group === 'string' && body.group.length > 0 && body.group.length <= 128 ? body.group : undefined
    const record = route === undefined ? undefined : this.keyRecord(route)
    const session = route === undefined ? undefined : this.session(route)
    if (route === undefined || group === undefined || record === undefined || session === undefined) {
      send(res, 400, { ok: false, reason: 'invalid-request' }); return
    }
    // 会话与 key 记录都由 Host 自己按路由取：客户端不需要拿到密钥，也不会传错一条
    // 过期会话回来。
    const fresh = await this.freshSession(route, session)
    const key = await this.resolveKey(fresh, record)
    if (!key.ok) { send(res, 200, key); return }
    const rebound = await this.retryOnExpiry(route, fresh,
      candidate => this.rebindGroup(candidate, key.value, group))
    if (!rebound.ok) { send(res, 200, rebound); return }
    // 改绑成功后把新分组记进设置分节，界面刷新后看到的就是网关上的实际绑定。
    try {
      await this.remember(route, session, { ...record, group })
    } catch (error: unknown) {
      this.ctx.logger.warn('channel-login: could not record the new key group for %s', route)
      this.ctx.logger.warn(error)
    }
    send(res, 200, { ok: true, value: { ...rebound.value, group, groups: await this.groupsFor(route, fresh) } })
  }

  /**
   * 列出该渠道可绑定的分组，并把结果缓存进设置记录。
   *
   * 缓存是让选择器在控制台一时连不上时仍然可用的关键：读不到就沿用上一次的列表，
   * 用户点「刷新分组」再重拉一次，而不是面对一个被禁用的下拉框。
   * @param route - 渠道路由；有它才写得进缓存。
   * @param session - 该渠道的控制台会话。
   * @returns 最新列表，其次缓存；两者都没有时为空数组。
   */
  private async groupsFor(
    route: string,
    session: ChannelConsoleSession,
    known?: readonly ChannelGroup[],
  ): Promise<readonly ChannelGroup[]> {
    const fresh = await this.freshSession(route, session)
    const listed = known === undefined
      ? await this.retryOnExpiry(route, fresh, candidate => consoleOf(candidate.kind).listGroups(candidate))
      : { ok: true as const, value: known }
    if (listed.ok && listed.value.length > 0) {
      const record = this.keyRecord(route)
      if (record !== undefined) {
        try {
          await this.remember(route, this.session(route) ?? fresh, {
            ...record,
            groups: listed.value.map(group => ({ ...group })),
          })
        } catch (error: unknown) {
          this.ctx.logger.warn('channel-login: could not cache the groups for %s', route)
          this.ctx.logger.warn(error)
        }
      }
      return listed.value
    }
    return this.keyRecord(route)?.groups ?? []
  }

  /**
   * 访问令牌快到期就先换一张，避免详情一打开就撞 401。
   *
   * 会话里没有到期时间（v1 系分支的会话 cookie）时原样返回：那种会话不会过期，
   * 失效只能靠重新登录解决。
   * @param route - 渠道路由；换来的新凭据要写回它的设置记录。
   * @param session - 该渠道当前的会话。
   * @returns 仍在有效期内的会话，或刚换好的会话。
   */
  private async freshSession(route: string, session: ChannelConsoleSession): Promise<ChannelConsoleSession> {
    if (session.sessionCookie !== undefined) return session
    if (session.accessExpiresAt === undefined || session.accessExpiresAt - 60_000 > Date.now()) return session
    const renewed = await consoleOf(session.kind).refreshSession(session)
    if (!renewed.ok) return session
    const next = { ...session, ...renewed.value }
    await this.remember(route, next, this.keyRecord(route)).catch((error: unknown) => {
      this.ctx.logger.warn('channel-login: could not persist the refreshed session for %s', route)
      this.ctx.logger.warn(error)
    })
    return next
  }

  /**
   * 调用控制台时遇到「会话不再被接受」就换一次凭据再试一遍。
   *
   * 后台循环按到期时间续期，但它跑不到每一次调用；这里兜住那些已经失效的访问令牌，
   * 换成功后把新凭据写回设置，后续调用就不会再撞。
   * @param route - 渠道路由。
   * @param session - 该渠道当前的会话。
   * @param call - 用给定会话发起的一次控制台调用。
   * @returns 第二次尝试成功时返回它的结果，否则返回第一次的失败。
   */
  private async retryOnExpiry<T>(
    route: string,
    session: ChannelConsoleSession,
    call: (session: ChannelConsoleSession) => Promise<ConsoleResult<T>>,
  ): Promise<ConsoleResult<T>> {
    const first = await call(session)
    if (first.ok || session.sessionCookie !== undefined) return first
    const renewed = await consoleOf(session.kind).refreshSession(session)
    if (!renewed.ok) return first
    const next = { ...session, ...renewed.value }
    const retried = await call(next)
    if (!retried.ok) return first
    await this.remember(route, next, this.keyRecord(route)).catch((error: unknown) => {
      this.ctx.logger.warn('channel-login: could not persist the refreshed session for %s', route)
      this.ctx.logger.warn(error)
    })
    return retried
  }

  /** 缓存里的分组；没有记录时为空数组。 */
  private cachedGroups(route: string): readonly ChannelGroup[] {
    return this.keyRecord(route)?.groups ?? []
  }

  /**
   * 记下一个渠道的控制台会话与 key 归属，供后台续期与分组切换使用。
   *
   * 只在设置页写完渠道 profile 与凭据之后调用：渠道还没落盘时先记会话，后续续期会
   * 去找一个不存在的渠道。密钥本身不写进设置分节，这里只留记录 id 与凭据引用名。
   */
  private async handleRemember(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readBody(req)
    const route = typeof body?.route === 'string' && body.route.length > 0 && body.route.length <= 128 ? body.route : undefined
    const session = parseSession(body?.session)
    const key = parseKey(body?.key)
    const credentialRef = typeof body?.credentialRef === 'string' ? credentialRefOf(body.credentialRef) : undefined
    if (route === undefined || session === undefined || key === undefined || credentialRef === undefined) {
      send(res, 400, { ok: false, reason: 'invalid-request' }); return
    }
    try {
      await this.remember(route, session, {
        id: key.id, name: key.name, credentialRef,
        ...key.group === undefined ? {} : { group: key.group },
      })
      send(res, 200, { ok: true, value: { remembered: true } })
    } catch (error: unknown) {
      this.ctx.logger.warn('channel-login: could not record the console session for %s', route)
      this.ctx.logger.warn(error)
      send(res, 200, { ok: false, reason: 'invalid-request', message: 'the console session could not be saved' })
    }
  }

  /**
   * 重新读取一个渠道的控制台会话：控制台会话过期后，用户在那个站点的页面里重新
   * 登录一次，再调这里把新的凭据换进设置，不必重走整个「登录渠道」向导。
   * @param route - 渠道路由。
   * @param signal - 取消信号。
   * @returns 成功后该渠道已有的分组；控制台仍未登录时返回 `not-logged-in`。
   */
  async relogin(route: string, signal?: AbortSignal): Promise<ConsoleResult<{ groups: readonly ChannelGroup[] }>> {
    const record = this.keyRecord(route)
    const previous = this.session(route)
    if (record === undefined || previous === undefined) {
      return { ok: false, reason: 'login-required', message: 'this channel was not created by signing in' }
    }
    const browser = this.browser()
    if (browser === undefined) {
      return { ok: false, reason: 'browser-unavailable', message: 'the built-in browser is not available' }
    }
    const read = await readConsoleSession(
      this.probeBrowser(browser), previous.kind, previous.baseUrl, signal, previous.apiVersion)
    if (!read.ok) return read
    await this.remember(route, read.value, record)
    return { ok: true, value: { groups: await this.groupsFor(route, read.value) } }
  }

  /**
   * 重新列一次分组并刷新缓存；选择器旁边的「刷新分组」用它。
   *
   * 控制台读不到时仍回缓存，并带 `stale: true` 让界面提示，而不是把下拉框禁用掉。
   */
  private async handleGroups(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readBody(req)
    const route = typeof body?.route === 'string' && body.route.length > 0 && body.route.length <= 128 ? body.route : undefined
    const session = route === undefined ? undefined : this.session(route)
    if (route === undefined || session === undefined) {
      send(res, 400, { ok: false, reason: 'invalid-request' }); return
    }
    const fresh = await this.freshSession(route, session)
    const listed = await this.retryOnExpiry(route, fresh,
      candidate => consoleOf(candidate.kind).listGroups(candidate))
    if (!listed.ok) {
      // 把失败原因带回去：会话失效和连不上控制台是两件事，界面要给的提示也不同。
      send(res, 200, { ok: true, value: {
        groups: this.cachedGroups(route), stale: true, reason: listed.reason,
      } }); return
    }
    const groups = await this.groupsFor(route, fresh, listed.value)
    // 老记录可能没记下分组（早期版本建 key 时没绑）：顺手补上，界面与网关就一致了。
    if (this.keyRecord(route)?.group === undefined) {
      const settled = await consoleOf(fresh.kind).ensureKey(fresh)
      const record = this.keyRecord(route)
      if (settled.ok && settled.value.group !== undefined && record !== undefined) {
        await this.remember(route, fresh, { ...record, group: settled.value.group })
          .catch((error: unknown) => {
            this.ctx.logger.warn('channel-login: could not record the settled group for %s', route)
            this.ctx.logger.warn(error)
          })
      }
    }
    const group = this.keyRecord(route)?.group
    send(res, 200, { ok: true, value: { groups, ...group === undefined ? {} : { group } } })
  }

  /** 重新登录：把浏览器里当前的登录态换进这个渠道的设置。 */
  private async handleRelogin(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readBody(req)
    const route = typeof body?.route === 'string' && body.route.length > 0 && body.route.length <= 128 ? body.route : undefined
    if (route === undefined) { send(res, 400, { ok: false, reason: 'invalid-request' }); return }
    send(res, 200, await this.relogin(route))
  }

  /**
   * 读取某个渠道已保存的控制台会话与 key 归属记录。
   *
   * 渠道详情用它判断这条渠道是不是登录创建的、当前绑定哪个分组；分组切换需要
   * key 的记录 id 与完整密钥，因此这里连密钥一起返回——它与凭据服务里存的是同一份，
   * 界面拿到后只用于改绑分组，不写回任何地方。
   */
  private async handleSaved(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readBody(req)
    const route = typeof body?.route === 'string' && body.route.length > 0 && body.route.length <= 128 ? body.route : undefined
    if (route === undefined) { send(res, 400, { ok: false, reason: 'invalid-request' }); return }
    const record = this.keyRecord(route)
    const session = this.session(route)
    // 「这条渠道由登录创建」只依据设置里的记录判断，不去问网关：控制台一时连不上
    // 或会话过期都不该让分组行从详情里消失，那会让用户以为渠道不是登录创建的。
    if (record === undefined || session === undefined) {
      send(res, 200, { ok: true, value: { present: false } }); return
    }
    // 只回缓存，不打网络：切渠道时这一行必须立刻可用。
    send(res, 200, { ok: true, value: {
      present: true,
      // 控制台地址供详情在会话失效后重新打开它、重新登录。
      baseUrl: session.baseUrl,
      ...record.group === undefined ? {} : { group: record.group },
      groups: this.cachedGroups(route),
    } })
  }

  /**
   * 按归属记录重新取回这把 key 的完整密钥与当前分组。
   *
   * 归属记录只留 id 与引用名；分组切换要 PUT 网关上的 key 记录，因此这里按 id
   * 重新读一次，以网关的当前状态为准，而不是相信本地记录里的分组。
   * @param session - 该渠道已保存的控制台会话。
   * @param record - 该渠道已保存的 key 归属记录。
   * @returns 网关侧的 key 记录；会话失效或 key 已不在时失败。
   */
  private async resolveKey(
    session: ChannelConsoleSession,
    record: ChannelKeyRecord,
  ): Promise<ConsoleResult<ChannelApiKey>> {
    const api = consoleOf(session.kind)
    const key = await api.ensureKey(session, record.group)
    if (!key.ok) return key
    if (key.value.id !== record.id) {
      return { ok: false, reason: 'login-required', message: 'the coding key on the console no longer matches the saved record' }
    }
    return { ok: true, value: key.value }
  }

  /** 续期控制台会话。 */
  private async handleRefresh(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readBody(req)
    const session = parseSession(body?.session)
    if (session === undefined) { send(res, 400, { ok: false, reason: 'invalid-request' }); return }
    send(res, 200, await this.refresh(session))
  }
}

/** 统一 JSON 响应；业务失败也带 200，界面按 `ok` 分支。 */
function send(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(payload))
}

/** 读取并解析 JSON 请求体；超长或非 JSON 时返回 null。 */
async function readBody(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  if (req.method !== 'POST') return null
  if (String(req.headers['content-type']).split(';')[0]?.trim().toLowerCase() !== 'application/json') return null
  const chunks: Buffer[] = []
  let length = 0
  try {
    for await (const chunk of req) {
      length += (chunk as Buffer).byteLength
      if (length > MAX_BODY_BYTES) { req.resume(); return null }
      chunks.push(Buffer.from(chunk as Uint8Array))
    }
    return object(JSON.parse(Buffer.concat(chunks).toString('utf8'))) ?? null
  } catch { return null }
}
