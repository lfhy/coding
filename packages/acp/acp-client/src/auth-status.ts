/** 连接级 ACP 认证状态的能力校验与安全投影。 @module coding-acp-client/auth-status */
import type { AcpAuthState, AcpAuthStatus } from './types.ts'

/** 认证状态完整 JSON-RPC 帧的字节上限，不含结尾换行。 */
export const MAX_AUTH_STATUS_BYTES = 16 * 1024
const MAX_ACCOUNTS = 64
const STATES = new Set<AcpAuthState>(['authenticated', 'unauthenticated', 'not_required', 'unknown'])

/** 来自 JSON 的普通对象；数组和 null 不能代表协议对象。 */
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
}

/** 元数据只检查协议形状，绝不复制或解释其内容。 */
function validMeta(value: Record<string, unknown>): boolean {
  return !Object.hasOwn(value, '_meta') || value._meta === null || record(value._meta)
}

/** 从未经旧版 SDK 裁剪的握手响应判断是否声明了状态能力。 */
export function supportsAuthStatus(value: unknown): boolean {
  if (!record(value) || !Object.hasOwn(value, 'agentCapabilities') || !record(value.agentCapabilities)) return false
  const auth = value.agentCapabilities.auth
  if (!Object.hasOwn(value.agentCapabilities, 'auth') || !record(auth)
    || !Object.hasOwn(auth, 'status') || !record(auth.status)) return false
  return Object.keys(auth.status).every(key => key === '_meta') && validMeta(auth.status)
}

/** 只检查展示字段的类型和数量；所有字段随后丢弃，不进入公开快照。 */
function validAccount(value: unknown): boolean {
  if (!record(value) || typeof value.label !== 'string' || !validMeta(value)) return false
  for (const key of ['description', 'name', 'email', 'organization']) {
    if (Object.hasOwn(value, key) && value[key] !== null && typeof value[key] !== 'string') return false
  }
  return !Object.hasOwn(value, 'active') || value.active === null || typeof value.active === 'boolean'
}

/** 将不可信状态载荷收敛为四态；不回显账户或扩展字段。 */
export function parseAuthState(value: unknown): AcpAuthState {
  if (!record(value) || typeof value.state !== 'string' || !validMeta(value)) return 'unknown'
  if (Object.hasOwn(value, 'accounts')
    && (!Array.isArray(value.accounts) || value.accounts.length > MAX_ACCOUNTS || !value.accounts.every(validAccount))) {
    return 'unknown'
  }
  return STATES.has(value.state as AcpAuthState) ? value.state as AcpAuthState : 'unknown'
}

/** 一个连接拥有一份状态；初始化前只保留最后一条已脱敏通知。 */
export class AuthStatusTracker {
  private supported: boolean | undefined
  private state: AcpAuthState = 'unknown'
  private early: AcpAuthState | undefined
  private version = 0
  private closed = false

  constructor(private readonly notify?: (status: AcpAuthStatus) => void) {}

  /** 返回新对象，调用者不得影响内部状态。 */
  snapshot(): AcpAuthStatus {
    return { supported: this.supported === true && !this.closed, state: this.closed ? 'unknown' : this.state }
  }

  /** 在初始化通过校验后发布能力和可能先到的安全状态。 */
  initialize(raw: unknown): void {
    if (this.closed) return
    this.supported = supportsAuthStatus(raw)
    this.state = this.supported ? this.early ?? 'unknown' : 'unknown'
    this.early = undefined
    this.publish()
  }

  /** 收到完整状态通知时递增版本，阻止在途的旧查询覆盖它。 */
  update(value: unknown, bytes: number): void {
    if (this.closed || this.supported === false) return
    this.version++
    const state = bytes > MAX_AUTH_STATUS_BYTES ? 'unknown' : parseAuthState(value)
    if (this.supported === undefined) {
      this.early = state
      return
    }
    this.state = state
    this.publish()
  }

  /** 查询发出时捕获的通知版本。 */
  revision(): number { return this.version }

  /** 只有查询发出后没有新通知，响应才有权替换当前状态。 */
  response(value: unknown, revision: number): void {
    if (this.closed || this.supported !== true || this.version !== revision) return
    this.state = parseAuthState(value)
    this.publish()
  }

  /** 关闭后清除状态；外部回调失败不能阻止进程清理。 */
  reset(): void {
    if (this.closed) return
    this.closed = true
    this.early = undefined
    this.state = 'unknown'
    try { this.publish() } catch { /* 连接已关闭，回调不能阻止清理。 */ }
  }

  /** 保证调用方不能持有内部状态，也不能把异常内容写入错误。 */
  private publish(): void {
    try {
      const result: unknown = this.notify?.(this.snapshot())
      if (result && typeof result === 'object' && 'then' in result) {
        void Promise.resolve(result).catch(() => {})
        throw new Error('认证状态回调必须同步')
      }
    } catch {
      throw new Error('ACP 认证状态接收方失败')
    }
  }
}
