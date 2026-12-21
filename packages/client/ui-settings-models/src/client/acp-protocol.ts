/** 模型设置使用的 ACP 状态与安装回执解析；不把未校验的 Host JSON 交给视图。 */

/** 支持受管 ACP 的程序。 */
export type AcpProgram = 'codex' | 'opencode'

/** CLI 报告的本机登录状态。 */
export type AcpLoginState = 'configured' | 'missing' | 'unknown'

/** 登录终端最终回执，completed 仅表示 CLI 正常结束。 */
export type AcpLoginResult = 'completed' | 'cancelled' | 'timeout' | 'failed' | 'busy'

/** 登录连接仅接收终端输出和固定状态。 */
export type AcpLoginFrame = { type: 'ready' } | { type: 'output'; data: string } | { type: 'result'; state: AcpLoginResult }

/** 每个 ACP 程序独立持有的配置来源。 */
export type AcpProfile =
  | { readonly kind: 'default' }
  | { readonly kind: 'isolated' }
  | { readonly kind: 'directory'; readonly directory: string }

/** 仅向本机用户展示的配置文件夹及登录目录。 */
export interface AcpProfilePaths {
  readonly directory: string
  readonly dataHome?: string
}

/** 系统 PATH 上的程序状态。 */
export type AcpSystemStatus =
  | { readonly state: 'installed'; readonly version: string }
  | { readonly state: 'not-found' | 'unsupported' | 'probe-failed' }

/** 应用管理的 ACP 适配器状态。 */
export type AcpManagedStatus =
  | { readonly state: 'ready'; readonly version: string }
  | { readonly state: 'not-installed' | 'invalid' | 'unsupported' }
  | { readonly state: 'blocked'; readonly reason: 'unverified-runtime-closure' }

/** 受管安装的阶段进度。 */
export interface AcpInstallProgress {
  readonly phase: 'preparing' | 'downloading' | 'extracting' | 'checking' | 'finalizing'
  readonly percent: number
  readonly downloadedBytes?: number
  readonly totalBytes?: number
}

/** 一个程序在系统、受管安装和连接能力上的脱敏快照。 */
export interface AcpProgramStatus {
  readonly program: AcpProgram
  readonly system: AcpSystemStatus
  readonly managed: AcpManagedStatus
  readonly availableVersions: readonly string[]
  readonly canInstall: boolean
  readonly canUpgrade: boolean
  readonly operation: 'idle' | 'installing'
  readonly progress: AcpInstallProgress | null
  readonly connection:
    | { readonly state: 'available'; readonly source: 'system' | 'managed'; readonly version: string }
    | {
      readonly state: 'connected'
      readonly source: 'system' | 'managed'
      readonly version: string
      readonly profile: AcpProfile
      readonly modelCount: number
    }
    | { readonly state: 'blocked'; readonly reason: 'codex-adapter-unverified' | 'cli-unavailable' }
}

/** ACP 握手返回的模型目录；只保留远端声明的公开字段。 */
export interface AcpConnectionInfo {
  readonly connectionId: string
  readonly program: AcpProgram
  readonly source: 'system' | 'managed'
  readonly version: string
  readonly models: readonly { readonly id: string; readonly name: string; readonly description?: string }[]
  readonly currentModel?: string
}

type RecordValue = Record<string, unknown>

const PROGRAMS: readonly AcpProgram[] = ['codex', 'opencode']
/** Host 安装端点只返回这些固定错误码；底层异常不会透传到页面。 */
const INSTALL_ERRORS = new Set([
  'invalid-request',
  'method-not-allowed',
  'unavailable',
  'unsupported',
  'blocked',
  'busy',
  'cancelled',
  'failed',
])
const SYSTEM_STATES = new Set(['not-found', 'unsupported', 'probe-failed'])
const MANAGED_STATES = new Set(['not-installed', 'invalid', 'unsupported'])
const PROGRESS_PHASES = new Set(['preparing', 'downloading', 'extracting', 'checking', 'finalizing'])
const CONNECTION_SOURCES = new Set(['system', 'managed'])
const MAX_VERSION_BYTES = 128
const MAX_VERSIONS = 64
const MAX_MODELS = 4096
const UTF8 = new TextEncoder()

function objectOf(value: unknown): RecordValue | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : undefined
}

function exactKeys(value: RecordValue, required: readonly string[], optional: readonly string[] = []): boolean {
  const allowed = new Set([...required, ...optional])
  return required.every(key => Object.hasOwn(value, key))
    && Object.keys(value).every(key => allowed.has(key))
}

function versionOf(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > MAX_VERSION_BYTES || !value.isWellFormed()
    || /[\u0000-\u001f\u007f]/u.test(value) || UTF8.encode(value).byteLength > MAX_VERSION_BYTES) return undefined
  return value
}

function programOf(value: unknown): AcpProgram | undefined {
  return value === 'codex' || value === 'opencode' ? value : undefined
}

/**
 * 校验本机 CLI 登录状态回执。未知状态不会作为已登录处理。
 * @param value Host 返回的未知 JSON。
 * @param program 发起查询的程序。
 * @returns 合法的状态，无效回执时为空。
 */
export function parseAcpLoginState(value: unknown, program: AcpProgram): AcpLoginState | undefined {
  const envelope = objectOf(value)
  const payload = objectOf(envelope?.ok === true ? envelope.value : undefined)
  if (!envelope || !exactKeys(envelope, ['ok', 'value']) || !payload || !exactKeys(payload, ['program', 'state'])
    || payload.program !== program) return undefined
  return payload.state === 'configured' || payload.state === 'missing' || payload.state === 'unknown' ? payload.state : undefined
}

/**
 * 解码专用登录终端的 WebSocket 帧，不接受任意命令或底层错误对象。
 * @param raw WebSocket 文本消息。
 * @returns 校验后的消息，无效数据时为空。
 */
export function parseAcpLoginFrame(raw: unknown): AcpLoginFrame | undefined {
  if (typeof raw !== 'string' || raw.length > 4 * 1024 * 1024) return undefined
  try {
    const frame = objectOf(JSON.parse(raw) as unknown)
    if (!frame) return undefined
    if (frame.type === 'ready' && exactKeys(frame, ['type'])) return { type: 'ready' }
    if (frame.type === 'output' && exactKeys(frame, ['type', 'data']) && typeof frame.data === 'string') {
      return { type: 'output', data: frame.data }
    }
    if (frame.type === 'result' && exactKeys(frame, ['type', 'state']) && (frame.state === 'completed' || frame.state === 'cancelled'
      || frame.state === 'timeout' || frame.state === 'failed' || frame.state === 'busy')) return { type: 'result', state: frame.state }
  } catch { /* 不显示协议原文。 */ }
  return undefined
}

function parseSystem(value: unknown): AcpSystemStatus | undefined {
  const record = objectOf(value)
  if (record === undefined || typeof record.state !== 'string') return undefined
  if (record.state === 'installed') {
    if (!exactKeys(record, ['state', 'version'])) return undefined
    const version = versionOf(record.version)
    return version === undefined ? undefined : { state: 'installed', version }
  }
  if (!SYSTEM_STATES.has(record.state) || !exactKeys(record, ['state'])) return undefined
  return { state: record.state as 'not-found' | 'unsupported' | 'probe-failed' }
}

function parseManaged(value: unknown): AcpManagedStatus | undefined {
  const record = objectOf(value)
  if (record === undefined || typeof record.state !== 'string') return undefined
  if (record.state === 'ready') {
    if (!exactKeys(record, ['state', 'version'])) return undefined
    const version = versionOf(record.version)
    return version === undefined ? undefined : { state: 'ready', version }
  }
  if (record.state === 'blocked') {
    if (!exactKeys(record, ['state', 'reason']) || record.reason !== 'unverified-runtime-closure') return undefined
    return { state: 'blocked', reason: 'unverified-runtime-closure' }
  }
  if (!MANAGED_STATES.has(record.state) || !exactKeys(record, ['state'])) return undefined
  return { state: record.state as 'not-installed' | 'invalid' | 'unsupported' }
}

function parseProgress(value: unknown): AcpInstallProgress | null | undefined {
  if (value === null) return null
  const record = objectOf(value)
  if (record === undefined || !exactKeys(record, ['phase', 'percent'], ['downloadedBytes', 'totalBytes'])
    || typeof record.phase !== 'string' || !PROGRESS_PHASES.has(record.phase)
    || typeof record.percent !== 'number' || !Number.isSafeInteger(record.percent)
    || record.percent < 0 || record.percent > 100) return undefined
  const downloadedBytes = record.downloadedBytes
  const totalBytes = record.totalBytes
  if (downloadedBytes !== undefined && (typeof downloadedBytes !== 'number'
    || !Number.isSafeInteger(downloadedBytes) || downloadedBytes < 0)) return undefined
  if (totalBytes !== undefined && (typeof totalBytes !== 'number'
    || !Number.isSafeInteger(totalBytes) || totalBytes <= 0)) return undefined
  if (downloadedBytes !== undefined && totalBytes !== undefined && downloadedBytes > totalBytes) return undefined
  return {
    phase: record.phase as AcpInstallProgress['phase'],
    percent: record.percent,
    ...(downloadedBytes === undefined ? {} : { downloadedBytes }),
    ...(totalBytes === undefined ? {} : { totalBytes }),
  }
}

function versionsOf(values: unknown): string[] | undefined {
  if (!Array.isArray(values) || values.length > MAX_VERSIONS) return undefined
  const versions: string[] = []
  for (const value of values) {
    const version = versionOf(value)
    if (!version || versions.includes(version)) return undefined
    versions.push(version)
  }
  return versions
}

/**
 * 校验单个程序的官方版本响应，查询错误不影响已有的本机渠道。
 * @param value Host 返回的未知 JSON。
 * @param program 目标程序。
 * @returns 限长去重的版本列表，无效时为空。
 */
export function parseAcpVersionsResponse(value: unknown, program: AcpProgram): readonly string[] | undefined {
  const envelope = objectOf(value)
  const payload = objectOf(envelope?.ok === true ? envelope.value : undefined)
  if (!envelope || !exactKeys(envelope, ['ok', 'value']) || !payload || payload.program !== program
    || !exactKeys(payload, ['program', 'availableVersions'])) return undefined
  return versionsOf(payload.availableVersions)
}

function parseProgramStatus(value: unknown): AcpProgramStatus | undefined {
  const record = objectOf(value)
  if (record === undefined || !exactKeys(record, ['program', 'system', 'managed', 'availableVersions', 'canInstall', 'canUpgrade', 'operation', 'progress', 'connection'])) return undefined
  const program = programOf(record.program)
  const system = parseSystem(record.system)
  const managed = parseManaged(record.managed)
  const progress = parseProgress(record.progress)
  const connection = objectOf(record.connection)
  if (program === undefined || system === undefined || managed === undefined || progress === undefined
    || (record.operation !== 'idle' && record.operation !== 'installing')
    || typeof record.canInstall !== 'boolean' || typeof record.canUpgrade !== 'boolean') return undefined
  const parsedConnection = parseConnection(connection, program)
  const availableVersions = versionsOf(record.availableVersions)
  if (parsedConnection === undefined || !availableVersions) return undefined
  return {
    program,
    system,
    managed,
    availableVersions,
    canInstall: record.canInstall,
    canUpgrade: record.canUpgrade,
    operation: record.operation,
    progress,
    connection: parsedConnection,
  }
}

function parseConnection(
  value: RecordValue | undefined,
  program: AcpProgram,
): AcpProgramStatus['connection'] | undefined {
  if (value === undefined || typeof value.state !== 'string') return undefined
  if (value.state === 'blocked') {
    if (!exactKeys(value, ['state', 'reason']) || !(value.reason === 'cli-unavailable'
      || (program === 'codex' && value.reason === 'codex-adapter-unverified'))) return undefined
    return { state: 'blocked', reason: value.reason }
  }
  if (typeof value.source !== 'string' || !CONNECTION_SOURCES.has(value.source)) return undefined
  const source = value.source as 'system' | 'managed'
  const version = versionOf(value.version)
  if (version === undefined) return undefined
  if (value.state === 'available' && exactKeys(value, ['state', 'source', 'version'])) {
    return { state: 'available', source, version }
  }
  if (value.state !== 'connected' || !exactKeys(value, ['state', 'source', 'version', 'profile', 'modelCount'])
    || typeof value.modelCount !== 'number' || !Number.isSafeInteger(value.modelCount)
    || value.modelCount <= 0 || value.modelCount > MAX_MODELS) return undefined
  const profile = parseProfile(value.profile)
  return profile && { state: 'connected', source, version, profile, modelCount: value.modelCount }
}

function textValue(value: unknown, max = 1024): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value && value.isWellFormed()
    && !/[\u0000-\u001f\u007f]/u.test(value) && UTF8.encode(value).byteLength <= max
}

function directoryOf(value: unknown): value is string {
  return textValue(value, 4096) && value.startsWith('/') && value !== '/' && !value.split('/').includes('..')
}

function parseProfile(value: unknown): AcpProfile | undefined {
  const profile = objectOf(value)
  if (!profile) return undefined
  if ((profile.kind === 'default' || profile.kind === 'isolated') && exactKeys(profile, ['kind'])) {
    return { kind: profile.kind }
  }
  if (profile.kind === 'directory' && exactKeys(profile, ['kind', 'directory']) && directoryOf(profile.directory)) {
    return { kind: 'directory', directory: profile.directory }
  }
  return undefined
}

/**
 * 验证配置准备回执，只允许当前程序的本机目录。
 * @param value 来自 Host 的 JSON。
 * @param program 发起请求时的程序。
 * @returns 用户可查看的配置目录和可选登录数据路径。
 */
export function parseAcpProfileResponse(value: unknown, program: AcpProgram): AcpProfilePaths | undefined {
  const envelope = objectOf(value)
  const payload = objectOf(envelope?.ok === true ? envelope.value : undefined)
  if (!envelope || !exactKeys(envelope, ['ok', 'value']) || !payload || payload.program !== program
    || !directoryOf(payload.directory) || !exactKeys(payload, ['program', 'directory'], program === 'opencode' ? ['dataHome'] : [])) {
    return undefined
  }
  if (program === 'codex') return { directory: payload.directory }
  return directoryOf(payload.dataHome) ? { directory: payload.directory, dataHome: payload.dataHome } : undefined
}

/**
 * 断开回执只有一种合法成功值。
 * @param value 来自 Host 的 JSON。
 * @returns Host 是否已确认断开。
 */
export function parseAcpDisconnectResponse(value: unknown): boolean {
  const envelope = objectOf(value)
  const payload = objectOf(envelope?.ok === true ? envelope.value : undefined)
  return !!envelope && exactKeys(envelope, ['ok', 'value']) && !!payload && exactKeys(payload, ['disconnected'])
    && payload.disconnected === true
}

/**
 * 解析 `/api/acp/status` 的成功回执。
 * @param value - Host 返回的未知 JSON。
 * @returns 按 Codex、OpenCode 排列的状态，格式不合法时为 undefined。
 */
export function parseAcpStatusResponse(value: unknown): readonly AcpProgramStatus[] | undefined {
  const envelope = objectOf(value)
  const payload = objectOf(envelope?.ok === true ? envelope.value : undefined)
  if (envelope === undefined || payload === undefined || !exactKeys(envelope, ['ok', 'value'])
    || !exactKeys(payload, ['programs']) || !Array.isArray(payload.programs) || payload.programs.length !== PROGRAMS.length) return undefined
  let codex: AcpProgramStatus | undefined
  let opencode: AcpProgramStatus | undefined
  for (const item of payload.programs) {
    const parsed = parseProgramStatus(item)
    if (parsed === undefined) return undefined
    if (parsed.program === 'codex') {
      if (codex !== undefined) return undefined
      codex = parsed
    } else {
      if (opencode !== undefined) return undefined
      opencode = parsed
    }
  }
  return codex === undefined || opencode === undefined ? undefined : [codex, opencode]
}

/**
 * 解析 `/api/acp/install` 的回执，只接受与请求程序一致的成功值。
 * @param value - Host 返回的未知 JSON。
 * @param program - 发起请求时选择的程序。
 * @returns 稳定错误码或成功标记；格式不合法时为 undefined。
 */
export function parseAcpInstallResponse(
  value: unknown,
  program: AcpProgram,
): 'ok' | 'invalid-request' | 'method-not-allowed' | 'unavailable' | 'unsupported' | 'blocked' | 'busy' | 'cancelled' | 'failed' | undefined {
  const envelope = objectOf(value)
  if (envelope === undefined) return undefined
  if (envelope.ok === false) {
    if (!exactKeys(envelope, ['ok', 'error']) || typeof envelope.error !== 'string' || !INSTALL_ERRORS.has(envelope.error)) return undefined
    return envelope.error as 'invalid-request' | 'method-not-allowed' | 'unavailable' | 'unsupported' | 'blocked' | 'busy' | 'cancelled' | 'failed'
  }
  const payload = objectOf(envelope.ok === true ? envelope.value : undefined)
  if (!exactKeys(envelope, ['ok', 'value']) || payload === undefined || !exactKeys(payload, ['program', 'managed'])
    || payload.program !== program || parseManaged(payload.managed)?.state !== 'ready') return undefined
  return 'ok'
}

/**
 * 解析 `/api/acp/connect` 的握手回执。
 * @param value - Host 返回的未知 JSON。
 * @returns 脱敏的连接与模型目录；格式不合法时为 undefined。
 */
export function parseAcpConnectResponse(value: unknown): AcpConnectionInfo | undefined {
  const envelope = objectOf(value)
  const payload = objectOf(envelope?.ok === true ? envelope.value : undefined)
  if (envelope === undefined || payload === undefined || !exactKeys(envelope, ['ok', 'value'])
    || !exactKeys(payload, ['connectionId', 'program', 'source', 'version', 'models'], ['currentModel'])
    || (payload.program !== 'codex' && payload.program !== 'opencode') || typeof payload.connectionId !== 'string'
    || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(payload.connectionId)
    || typeof payload.source !== 'string' || !CONNECTION_SOURCES.has(payload.source)) return undefined
  const version = versionOf(payload.version)
  if (version === undefined || !Array.isArray(payload.models)
    || payload.models.length === 0 || payload.models.length > MAX_MODELS) return undefined
  const models: AcpConnectionInfo['models'][number][] = []
  const ids = new Set<string>()
  for (const item of payload.models) {
    const model = objectOf(item)
    if (model === undefined || !exactKeys(model, ['id', 'name'], ['description'])
      || !textValue(model.id) || ids.has(model.id) || !textValue(model.name)
      || (model.description !== undefined && !textValue(model.description))) return undefined
    ids.add(model.id)
    models.push({
      id: model.id,
      name: model.name,
      ...(model.description === undefined ? {} : { description: model.description }),
    })
  }
  if (payload.currentModel !== undefined && (!textValue(payload.currentModel) || !ids.has(payload.currentModel))) return undefined
  return {
    connectionId: payload.connectionId,
    program: payload.program,
    source: payload.source as 'system' | 'managed',
    version,
    models,
    ...(payload.currentModel === undefined ? {} : { currentModel: payload.currentModel }),
  }
}
