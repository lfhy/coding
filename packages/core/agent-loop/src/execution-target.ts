/** 将会话执行目标增量投影到驱动器，避免每一步重复扫描完整日志。 */
import { foldAgentExecutionTarget } from 'coding-agent'
import type { AgentExecutionTarget } from 'coding-agent'
import type { Session } from 'coding-session'
import type { Context } from '@deepseek-ai/cordis'

export class ExecutionTargetProjection {
  private initialized = false
  private failure: Error | undefined
  private target: AgentExecutionTarget = { kind: 'native' }
  private externalHistory = false

  constructor(ctx: Context, private readonly session: Session) {
    ctx.on('session/event', (subject, event) => {
      if (!this.initialized || subject !== session) return
      if (event.type.startsWith('acp/')) this.externalHistory = true
      if (event.type !== 'agent/execution-target') return
      try {
        this.target = foldAgentExecutionTarget([event])
        if (this.target.kind === 'acp') this.externalHistory = true
      } catch (error) {
        // 不让后续有效记录掩盖已观测到的损坏。
        this.failure ??= error instanceof Error ? error : new Error('会话执行目标无效', { cause: error })
      }
    })
  }

  /** 恢复最新选择；损坏的持久事件会终止本次执行。 */
  current(): AgentExecutionTarget {
    if (!this.initialized) {
      const events = this.session.events
      this.target = foldAgentExecutionTarget(events)
      this.externalHistory = events.some(event => event.type.startsWith('acp/')
        || (event.type === 'agent/execution-target' && event.data.target.kind === 'acp'))
      this.initialized = true
    }
    if (this.failure !== undefined) throw this.failure
    return this.target
  }

  /** 调用 current 后判断是否需要检查外部历史，原生会话不反复扫描日志。 */
  hasExternalHistory(): boolean {
    return this.externalHistory
  }
}
