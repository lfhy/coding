/** 模型设置使用的 ACP 状态与安装回执解析；不把未校验的 Host JSON 交给视图。 */

/** 支持受管 ACP 的程序。 */
export type AcpProgram = 'codex' | 'opencode'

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
    | { readonly state: 'available' | 'connected'; readonly source: 'system' | 'managed'; readonly version: string }
    | { readonly state: 'blocked'; readonly reason: 'codex-adapter-unverified' | 'opencode-runtime-unverified' }
}

/** ACP 握手返回的模型目录；只保留远端声明的公开字段。 */
export interface AcpConnectionInfo {
  readonly connectionId: string
  readonly program: 'codex'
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
const CONNECTION_REASONS = new Set(['codex-adapter-unverified', 'opencode-runtime-unverified'])
const CONNECTION_SOURCES = new Set(['system', 'managed'])
const MAX_VERSION_BYTES = 128
const MAX_VERSIONS = 64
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
    || typeof record.canInstall !== 'boolean' || typeof record.canUpgrade !== 'boolean' || !Array.isArray(record.availableVersions)
    || record.availableVersions.length > MAX_VERSIONS) return undefined
  const parsedConnection = parseConnection(connection, program)
  if (parsedConnection === undefined) return undefined
  const availableVersions: string[] = []
  for (const value of record.availableVersions) {
    const version = versionOf(value)
    if (version === undefined || availableVersions.includes(version)) return undefined
    availableVersions.push(version)
  }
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
    if (!exactKeys(value, ['state', 'reason']) || typeof value.reason !== 'string' || !CONNECTION_REASONS.has(value.reason)
      || (program === 'codex' && value.reason !== 'codex-adapter-unverified')
      || (program === 'opencode' && value.reason !== 'opencode-runtime-unverified')) return undefined
    return { state: 'blocked', reason: value.reason as 'codex-adapter-unverified' | 'opencode-runtime-unverified' }
  }
  if ((value.state !== 'available' && value.state !== 'connected')
    || program !== 'codex'
    || !exactKeys(value, ['state', 'source', 'version'])
    || typeof value.source !== 'string' || !CONNECTION_SOURCES.has(value.source)) return undefined
  const version = versionOf(value.version)
  return version === undefined
    ? undefined
    : { state: value.state, source: value.source as 'system' | 'managed', version }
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
    || payload.program !== program || parseManaged(payload.managed) === undefined) return undefined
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
    || payload.program !== 'codex' || typeof payload.connectionId !== 'string'
    || payload.connectionId.length === 0 || payload.connectionId.length > 128
    || typeof payload.source !== 'string' || !CONNECTION_SOURCES.has(payload.source)) return undefined
  const version = versionOf(payload.version)
  if (version === undefined || !Array.isArray(payload.models) || payload.models.length > MAX_VERSIONS) return undefined
  const models: AcpConnectionInfo['models'][number][] = []
  for (const item of payload.models) {
    const model = objectOf(item)
    if (model === undefined || !exactKeys(model, ['id', 'name'], ['description'])
      || typeof model.id !== 'string' || model.id.length === 0 || model.id.length > MAX_VERSION_BYTES
      || typeof model.name !== 'string' || model.name.length === 0 || model.name.length > MAX_VERSION_BYTES
      || (model.description !== undefined && (typeof model.description !== 'string' || model.description.length > MAX_VERSION_BYTES))) {
      return undefined
    }
    models.push({
      id: model.id,
      name: model.name,
      ...(model.description === undefined ? {} : { description: model.description }),
    })
  }
  if (payload.currentModel !== undefined && versionOf(payload.currentModel) === undefined) return undefined
  return {
    connectionId: payload.connectionId,
    program: 'codex',
    source: payload.source as 'system' | 'managed',
    version,
    models,
    ...(payload.currentModel === undefined ? {} : { currentModel: payload.currentModel as string }),
  }
}
