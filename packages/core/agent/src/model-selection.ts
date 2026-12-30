/**
 * 各运行入口共用的 Agent 级模型选择。
 * @module coding-agent/model-selection
 */

import type { Context } from '@deepseek-ai/cordis'
import type { LlmCallConfig, ReasoningEffortId } from 'coding-llm'

/** 活跃 Agent 的模型路由与可选推理档位。 */
export interface ModelSelection {
  /** 已注册的提供方路由。 */
  provider: string
  /** 提供方识别的模型标识。 */
  model: string
  /** 省略时沿用适配器或提供方的默认值。 */
  reasoningEffort?: ReasoningEffortId
}

/** 入口持有的选择，以及进入当前步骤时固定的快照。 */
export interface ModelSelectionRef {
  /** 下一次提示词组装时使用的选择。 */
  current: ModelSelection | undefined
  /** 本次组装已经固定的选择。 */
  assembled: ModelSelection | undefined
}

const selections = new WeakMap<Context, ModelSelectionRef>()

/**
 * 获取入口为该 Agent 安装的会话内选择。写入只影响下一次组装，不写入全局偏好。
 * @param agentCtx 目标 Agent 自身的上下文。
 * @returns 可替换的当前选择，未安装或已释放时返回 undefined。
 */
export function modelSelectionFor(agentCtx: Context): Pick<ModelSelectionRef, 'current'> | undefined {
  return selections.get(agentCtx)
}

/**
 * 将入口持有的选择同时接入提示词和请求。组装前固定选择，避免中途切换令两者不一致。
 * 选择中没有推理档位时清除继承值，交还适配器默认行为。
 * @param agentCtx 目标 Agent 自身的上下文。
 * @param selection 由入口持有并更新的模型选择。
 * @returns 释放会话内选择及两条监听器。
 */
export function installModelSelection(agentCtx: Context, selection: ModelSelectionRef): () => void {
  const release = agentCtx.effect(() => {
    selections.set(agentCtx, selection)
    return () => {
      if (selections.get(agentCtx) === selection) selections.delete(agentCtx)
    }
  }, 'agent: model selection')
  const disposeAssembly = agentCtx.on('system-prompt/assemble', async (_assembly, _context, next) => {
    const selected = selection.current
    const assembled = await next()
    selection.assembled = selected
    if (selected === undefined) return assembled
    return {
      ...assembled,
      variables: {
        ...assembled.variables,
        provider: selected.provider,
        model: selected.model,
      },
    }
  })
  const disposeRequest = agentCtx.on(
    'agent/request',
    async (_payload, next): Promise<LlmCallConfig> => {
      const resolved = await next()
      const selected = selection.assembled
      if (selected === undefined) return resolved
      const { reasoningEffort: _inheritedEffort, ...withoutInheritedEffort } = resolved
      return {
        ...withoutInheritedEffort,
        provider: selected.provider,
        model: selected.model,
        ...selected.reasoningEffort === undefined
          ? {}
          : { reasoningEffort: selected.reasoningEffort },
      }
    },
  )
  return () => {
    void release()
    disposeAssembly()
    disposeRequest()
  }
}
