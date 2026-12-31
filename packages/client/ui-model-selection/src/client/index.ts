/**
 * 输入栏和 /model 共用会话的模型目录与选择结果。已寻址子会话不提供这两个入口，
 * 以免在父会话的续行路径之外激活历史。持续模式的计时胶囊随会话独立挂载。
 */
import type { ConnectionHandle, ModelSelection, SessionModels } from 'coding-api-remotes/client'
import type { ClientContext } from 'coding-client-runtime/client'
import type { CommandUiContract, SelectOption } from 'coding-client-ui-commands/client'
// 引入模型入口和输入框上方扩展位的类型声明。
import type {} from 'coding-client-ui-conversation/client'
// Type-only: pulls the settings base plugin's `ctx.settingsPanel` declaration
// so the menu can open the models section of the settings panel.
import type {} from 'coding-client-ui-settings/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from 'coding-client-locale/client'
import type { TranslateNS } from 'coding-client-ui-slots'
import type { ModelDirectoryState } from './directory.ts'
import { ModelDirectoryResolver } from './service.ts'
import type { ModelSelectInjected } from './slots.ts'
import { ModelSelect } from './ModelSelect.tsx'
import { createModeTimerStore, PersistentTimerDock } from './PersistentTimer.tsx'
import { en, zh, type ModelKey } from './locales.ts'

export { ModelDirectory } from './directory.ts'
export type { ModelDirectoryState } from './directory.ts'
export { ModelDirectoryResolver } from './service.ts'
export type { ModelSelectInjected } from './slots.ts'
export type { ModelKey } from './locales.ts'

declare module 'coding-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** The model selection surfaces' copy (/model popup + composer seat). */
    model: ModelKey
  }
}

/** One selectable row's id: an opaque row key (resolved by lookup, never parsed). */
function rowId(providerId: string, modelId: string): string {
  return `${providerId}/${modelId}`
}

/** Flatten the directory into popup rows; failure rows are listed for visibility but never selectable. */
function optionsOf(directory: SessionModels, t: TranslateNS<'model'>): SelectOption[] {
  const rows: SelectOption[] = []
  for (const group of directory.groups) {
    for (const model of group.models) {
      rows.push({
        id: rowId(group.id, model.id),
        label: model.name,
        detail: model.description !== undefined ? `${group.name} · ${model.description}` : group.name,
        ...(directory.current.provider === group.id && directory.current.model === model.id
          ? { active: true } : {}),
      })
    }
  }
  for (const failure of directory.failures) {
    rows.push({
      id: `failure/${failure.id}`,
      label: failure.name,
      detail: t('option.loadError', { message: failure.message }),
    })
  }
  return rows
}

/**
 * Resolve a picked row back to its model selection by matching against the loaded
 * groups (the same data the rows were built from — ids stay opaque).
 * @param state - the session's directory snapshot.
 * @param id - the picked row id.
 * @returns the row's model selection, or undefined for failure rows / stale ids.
 */
function selectionOf(state: ModelDirectoryState, id: string): ModelSelection | undefined {
  for (const group of state.groups) {
    for (const model of group.models) {
      if (rowId(group.id, model.id) !== id) continue
      const sameRoute = state.current?.provider === group.id && state.current.model === model.id
      const reasoningEffort = sameRoute
        ? state.current?.reasoningEffort ?? model.reasoning?.defaultEffort
        : model.reasoning?.defaultEffort
      return {
        provider: group.id,
        model: model.id,
        ...reasoningEffort === undefined ? {} : { reasoningEffort },
      }
    }
  }
  return undefined
}

/** Dictionary namespace owned by this plugin. */
const NS = 'model'

/** Required services: the contribution registry, the seat's slot registry, locale, and the service's own faces. */
export const inject = ['commandUi', 'connection', 'locale', 'sessions', 'slots', 'remote']

/**
 * 注册模型目录、词典、模型命令、输入栏入口和持续任务计时。
 * @param ctx 客户端根上下文。
 * @returns 无返回值，注册项随插件卸载。
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-model-selection: dictionaries')
  const connection = ctx.get('connection') as ConnectionHandle

  // Non-slot faces (the command description, the popup option builder) read
  // through the bound translate; the seat component reads the standard seat.
  const t = ctx.locale.bind(NS)

  // The composer-block reason is this plugin's own copy, read at raise time so
  // a locale change reaches the next publish.
  ctx.plugin(ModelDirectoryResolver, { blockReason: external => t(external ? 'blocked.acp' : 'blocked.composer') })

  // Entry 1: the /model popupSelect over the shared directory. The command
  // description is registry-held text read through t() at registration, so the
  // contribution re-registers on a locale switch; otherwise a client that
  // resolved its language after this plugin mounted keeps the boot language in
  // the menu row.
  ctx.inject(['commandUi', 'modelDirectories'], (scope: ClientContext) => {
    const command = scope.get('commandUi') as CommandUiContract
    const models = scope.modelDirectories
    const sessions = scope.sessions
    let unregister: (() => void) | undefined
    const register = (): void => {
      // 先撤销上一份登记：同一命令名重复登记会直接报错。
      unregister?.()
      unregister = command.register({
        name: 'model',
        description: t('command.description'),
        available: session => sessions.subagentAddress(session.sessionId) === undefined,
        ui: {
          kind: 'popupSelect',
          options: async (session) => {
            if (sessions.subagentAddress(session.sessionId) !== undefined) {
              throw new Error('model selection is unavailable for addressed subagent sessions')
            }
            return optionsOf(await models.directoryFor(session.sessionId).load(), t)
          },
          onSelect: async (option, session) => {
            if (sessions.subagentAddress(session.sessionId) !== undefined) {
              throw new Error('model selection is unavailable for addressed subagent sessions')
            }
            const directory = models.directoryFor(session.sessionId)
            const selection = selectionOf(directory.store.getSnapshot(), option.id)
            if (selection === undefined) {
              throw new Error('this provider\'s catalog failed to load — pick a model from a loaded group')
            }
            await directory.select(selection)
          },
        },
      })
    }
    register()
    scope.on('locale/change', register)
    scope.effect(() => () => {
      unregister?.()
      unregister = undefined
    }, 'ui-model-selection: /model contribution')
  })

  // 模型入口和输入框上方的计时共用会话级显示状态，只有模式扩展请求后端状态。
  ctx.inject(['slots', 'modelDirectories'], (scope: ClientContext) => {
    const models = scope.modelDirectories
    const sessions = scope.sessions
    const timer = createModeTimerStore()
    scope.slots.inject('conversation.input.dock', () => scope.slots.register({
      name: 'conversation.input.dock',
      id: 'persistent-timer',
      // 计时放在待办和目标上方，让排队消息的下沿始终紧贴输入卡片。
      order: -10,
      store: timer,
      locale: NS,
    }, PersistentTimerDock))
    // 设置面板由设置底座的状态源提供；缺省时菜单不显示模型设置入口，
    // 而不是渲染一个点了没有反应的按钮。
    const settingsPanel = scope.get('settingsPanel')
    scope.slots.inject('conversation.input.model', () => scope.slots.register({
      name: 'conversation.input.model',
      store: timer,
      locale: NS,
      children: {
        'conversation.input.model.options': { kind: 'list', scope: 'session' },
        'conversation.input.model.label': { kind: 'list', scope: 'session' },
      },
      inject: (sessionId): ModelSelectInjected => {
        const directory = models.directoryFor(sessionId)
        const available = sessions.subagentAddress(sessionId) === undefined
        return {
          available,
          directory: directory.store,
          load: () => {
            if (available) directory.load().catch(() => { /* surfaced on the store */ })
          },
          ...(available ? { reconnect: () => { connection.reconnect() } } : {}),
          select: (selection: ModelSelection) => available
            ? directory.select(selection).then(() => true, () => false)
            : Promise.resolve(false),
          ...(available && settingsPanel !== undefined
            ? { openModelSettings: () => { settingsPanel.open('models') } }
            : {}),
        }
      },
    }, ModelSelect))
  })
}
