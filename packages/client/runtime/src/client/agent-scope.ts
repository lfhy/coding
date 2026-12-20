/** 客户端 Agent 作用域按会话 ID 路由事件，Host 对象释放后仍可用于历史查看。 */
import { Context as CordisContext } from '@deepseek-ai/cordis'
import type { Context, Fiber } from '@deepseek-ai/cordis'
import type { SessionId } from 'coding-api-remotes/client'
import type { AgentContext } from './contract/sessions.ts'

/** 作用域所有者标记，供弱依赖的消费者按上下文识别会话。 */
const kScope = Symbol('dsh.client.scope')

/** Agent 作用域及其注册项的释放边界。 */
export interface AgentScopeHandle {
  /** 同时用于作用域注册和事件分发，未标记的监听器仍能收到事件。 */
  ctx: AgentContext
  /** 释放时撤销此作用域的全部注册。 */
  fiber: Fiber
}

function agentScope(): void {}

/**
 * 用独立的 Cordis 插件实例承载会话标记和过滤器，只分发到同一会话或全局监听器。
 * @param ctx 挂载作用域的根上下文。
 * @param key 会话标识，同时用作 Agent 身份。
 * @returns 带有会话标记的上下文和对应的释放句柄。
 */
export function createScope(ctx: Context, key: SessionId): AgentScopeHandle {
  const fiber = ctx.plugin(agentScope)
  const scoped = fiber.ctx.extend({
    [kScope]: key,
    [CordisContext.filter](listenerCtx: Context): boolean {
      const tag = scopeOf(listenerCtx)
      return tag === undefined || tag === key
    },
  }) as AgentContext
  return {
    fiber,
    ctx: scoped,
  }
}

/**
 * 读取上下文继承的最近一层会话标记。
 * @param ctx 任意客户端上下文。
 * @returns 所属会话 ID，根上下文返回 undefined。
 */
export function scopeOf(ctx: Context): SessionId | undefined {
  return (ctx as Context & { [kScope]?: SessionId })[kScope]
}
