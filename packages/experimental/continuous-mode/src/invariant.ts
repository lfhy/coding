/** 校验已恢复和实时追加的快速模式选择。 */
import type { Context } from '@deepseek-ai/cordis'
import type { InvariantFailure, InvariantInstaller } from 'coding-invariants'
import type { Session, SessionEvent } from 'coding-session'
import { readFastMode } from './fast-mode.ts'

const install: InvariantInstaller = Object.assign((ctx: Context, fail: InvariantFailure) => {
  const check = (event: SessionEvent): void => {
    if (event.type !== 'fast-mode/change') return
    try {
      readFastMode(event)
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error))
    }
  }
  const replay = (session: Session): void => { session.events.forEach(check) }
  for (const session of ctx.sessions.list()) replay(session)
  ctx.on('session/created', replay, { global: true })
  ctx.on('internal/dispatch', (_mode, name, args) => {
    if (name === 'session/event') check(args[1] as SessionEvent)
  }, { global: true })
}, { inject: ['sessions'] })

/** 持续模式不变量插件的注册名。 */
export const name = 'continuous-mode-invariant'
/** 安装校验所需的服务。 */
export const inject = ['invariants']
/**
 * 注册快速模式状态校验。
 * @param ctx 提供不变量注册表的上下文。
 * @returns 注册完成后的清理函数。
 */
export const apply = (ctx: Context): Promise<() => void> => Promise.resolve(ctx.invariants.register('coding-continuous-mode', install))
