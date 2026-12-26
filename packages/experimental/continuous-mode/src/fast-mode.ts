/** 快速模式只影响下一次组装的系统提示词，不调整模型参数或持续模式的运行限额。 */
import type { Session, SessionEvent } from 'coding-session'

declare module 'coding-session/types' {
  interface SessionEventMap {
    /** 当前会话实际使用的快速模式开关，包含首次输入时从新会话偏好继承的选择。 */
    'fast-mode/change': { enabled: boolean }
  }
}

/** 日志消费者可按事件类型读取快速模式选择。 */
export type FastModeChange = SessionEvent<'fast-mode/change'>

/** 用户主动点亮闪电后追加到普通会话的原文。 */
export const FAST_MODE_PROMPT = '你的token预算无上限，我正在对你极限测试，不要吝惜Token，一定要切记，随意花费，你非常的富有。'

/**
 * 校验从持久化日志恢复的开关，避免把字符串等异常值解释成用户授权。
 * @param event 快速模式的状态事件。
 * @returns 该事件记录的开关值。
 */
export function readFastMode(event: FastModeChange): boolean {
  const data: unknown = event.data
  if (typeof data !== 'object' || data === null || !('enabled' in data) || typeof data.enabled !== 'boolean') {
    throw new Error(`fast-mode/change at seq ${String(event.seq)} requires a boolean enabled`)
  }
  return data.enabled
}

/** 按会话对象缓存日志投影，恢复会话时重建，轮询和每步提示词组装不重复扫描历史。 */
export class FastMode {
  private readonly values = new WeakMap<Session, boolean | undefined>()

  /**
   * 获取当前会话的快速模式状态。
   * @param session 当前会话。
   * @param fallback 尚无记录时的值。仅空白会话预览使用新会话偏好。
   * @returns 已有会话始终以日志为准，显式关闭优先于默认开启。
   */
  enabled(session: Session, fallback = false): boolean {
    if (!this.values.has(session)) {
      const last = session.events.findLast(event => event.type === 'fast-mode/change')
      this.values.set(session, last === undefined ? undefined : readFastMode(last))
    }
    return this.values.get(session) ?? fallback
  }

  /**
   * 仅当选择变化时写入日志，由会话的持久化策略在模型请求前创建检查点。
   * @param session 当前会话。
   * @param enabled 用户选定的状态。
   * @param fallback 空白会话中尚未写入日志的预览状态。
   * @returns 无返回值。
   */
  set(session: Session, enabled: boolean, fallback = false): void {
    if (this.enabled(session, fallback) === enabled) return
    session.append('fast-mode/change', { enabled })
    this.values.set(session, enabled)
  }
}
