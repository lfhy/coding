/**
 * 终端 WebSocket 两端帧的浏览器侧校验。
 *
 * Host 的 `OpenInAppTerminalServerFrame` 是协议所有者；这里只把外部数据收窄成该
 * 封闭联合，未知 discriminant 与多余字段都按协议错误拒绝，不进入 xterm。
 */
import type { OpenInAppTerminalServerFrame } from 'coding-host-open-in-app/shared'

/** 浏览器发往 Host 的终端帧；终端地址由 Host 路由拥有。 */
export type TerminalServerFrame = OpenInAppTerminalServerFrame

/** 帧本身不是 JSON 对象时抛出的稳定错误。 */
const INVALID = 'invalid terminal frame'

/** 断言值是非数组对象，便于按键读取字段。 */
function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(INVALID)
  return value as Record<string, unknown>
}

/** 只允许列出的键，防止 Host 新增字段被静默当成旧协议。 */
function onlyKeys(frame: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(frame).every(key => allowed.includes(key))
}

/**
 * 校验一条 Host 终端帧。
 * @param raw - WebSocket message 的文本数据。
 * @returns 已收窄的 Host→浏览器帧。
 * @throws 当数据不是本协议认识的帧时抛出；调用方显示协议错误状态。
 */
export function parseTerminalServerFrame(raw: unknown): TerminalServerFrame {
  if (typeof raw !== 'string') throw new Error(INVALID)
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    throw new Error(INVALID)
  }
  const frame = record(value)
  if (frame.type === 'ready') {
    const shell = record(frame.shell)
    if (!onlyKeys(frame, ['type', 'pid', 'shell', 'cwd', 'cols', 'rows'])
      || typeof frame.pid !== 'number' || !Number.isSafeInteger(frame.pid) || frame.pid <= 0
      || !onlyKeys(shell, ['name', 'path'])
      || typeof shell.name !== 'string' || typeof shell.path !== 'string'
      || typeof frame.cwd !== 'string'
      || typeof frame.cols !== 'number' || !Number.isSafeInteger(frame.cols)
      || typeof frame.rows !== 'number' || !Number.isSafeInteger(frame.rows)) throw new Error(INVALID)
    return {
      type: 'ready', pid: frame.pid, shell: { name: shell.name, path: shell.path }, cwd: frame.cwd,
      cols: frame.cols, rows: frame.rows,
    }
  }
  if (frame.type === 'output' && onlyKeys(frame, ['type', 'data']) && typeof frame.data === 'string') {
    return { type: 'output', data: frame.data }
  }
  if (frame.type === 'exit' && onlyKeys(frame, ['type', 'exitCode', 'signal'])
    && (frame.exitCode === null || (typeof frame.exitCode === 'number' && Number.isInteger(frame.exitCode)))
    && (frame.signal === null || typeof frame.signal === 'string')) {
    return { type: 'exit', exitCode: frame.exitCode, signal: frame.signal }
  }
  if (frame.type === 'error' && onlyKeys(frame, ['type', 'code', 'message'])
    && (frame.code === 'bad-frame' || frame.code === 'terminal-unavailable' || frame.code === 'terminal-failed')
    && typeof frame.message === 'string') {
    return { type: 'error', code: frame.code, message: frame.message }
  }
  throw new Error(INVALID)
}
