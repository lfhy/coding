/**
 * 模型设置和首次引导共用渠道编辑器与设置快照；配置与凭据通过各自的 Host 接口保存。
 */
import type { ClientContext } from 'coding-client-runtime/client'
import type { ConnectionHandle } from 'coding-api-remotes/client'
// Type-only: pulls the shell's SlotMap merge (the 'settings.section' entry).
import type {} from 'coding-client-ui-settings/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from 'coding-client-locale/client'
// Type-only: pulls the ctx.remote merge and the forwarded-event key face
// (settings/credentials invalidations ride the allowlist) into this program.
import type {} from 'coding-api-remotes/client'
import { ModelsSection } from './ModelsSection.tsx'
import type { ModelsSectionInjected } from './ModelsSection.tsx'
import { VisionSection } from './VisionSection.tsx'
import { TitleRow } from './TitleRow.tsx'
import { ModelsOnboardingDialog } from './ModelsOnboardingDialog.tsx'
import type { ModelsOnboardingInjected } from './ModelsOnboardingDialog.tsx'
import { ModelsSettingsStore } from './store.ts'
import { createSettingsSchemaOperations } from './schema-operations.ts'
import { en, zh, type ModelsKey } from './locales.ts'

export type { ModelsSectionInjected, ModelsSectionProps } from './ModelsSection.tsx'
export type { ModelsKey } from './locales.ts'

declare module 'coding-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** The Models page + product-onboarding copy. */
    'settings.models': ModelsKey
  }
}

/** Dictionary namespace owned by this plugin. */
const NS = 'settings.models'
export type { ModelsSettingsState, ProviderRow } from './store.ts'

/**
 * Refetch the page snapshot only after its first load: an unopened Models
 * page must not fetch on background invalidations.
 * @param controller - the page store.
 */
export function refreshIfLoaded(controller: ModelsSettingsStore): void {
  if (controller.store.getSnapshot().status === 'idle') return
  void controller.load()
}

/** 注册时等待目标槽位，本机配置目录的选择和打开操作由工作区服务提供。 */
export const inject = ['slots', 'locale', 'connection', 'remote', 'settingsScope', 'settingsSchema', 'workspaces']

/**
 * 注册模型设置和引导界面，监听设置、凭据及渠道目录失效事件。
 * @param ctx 客户端根上下文。
 * @returns 由当前插件生命周期管理所有注册。
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-settings-models: copy dictionaries')

  const connection = ctx.get('connection') as ConnectionHandle
  const schema = createSettingsSchemaOperations(ctx.settingsSchema)
  const controller = new ModelsSettingsStore(connection.api, schema, ctx.settingsScope.describe())
  // 导航和注入的界面共用同一份翻译，语言切换时一起更新。
  const t = ctx.locale.bind(NS) as ModelsSectionInjected['t']
  const injected = (): ModelsSectionInjected => ({
    controller,
    hooks: { snapshot: controller.store },
    directories: {
      pickDirectory: () => ctx.workspaces.pickDirectory(),
      openPath: path => ctx.workspaces.openPath(path),
    },
    api: connection.api,
    schema,
    t,
  })
  const onboardingInjected = (): ModelsOnboardingInjected => ({
    controller,
    hooks: { models: controller.store },
    api: connection.api,
    schema,
    t,
  })
  // settingsScope 依赖 ui-settings 先激活；远端按注册顺序转发更新，
  // 因而镜像先刷新，再由此 store 读取合并结果，无需轮询。
  ctx.effect(() => {
    const refreshModels = (): void => { refreshIfLoaded(controller) }
    const disposers = [
      ctx.remote.$on('settings/document-updated', () => { refreshModels() }),
      ctx.remote.$on('credentials/updated', refreshModels),
      ctx.remote.$on('llm/adapters-updated', refreshModels),
      ctx.remote.$on('acp/channels-updated', refreshModels),
      ctx.on('connection/reset', refreshModels),
    ]
    return () => {
      for (const dispose of disposers) dispose()
    }
  }, 'ui-settings-models: pushed invalidations')

  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'models',
    order: 10,
    label: () => t('nav'),
    inject: injected,
  }, ModelsSection))
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'vision-understanding',
    order: 15,
    label: () => t('visionFallback'),
    inject: injected,
  }, VisionSection))
  // 会话标题是单条偏好，走通用设置行，不再独占一个分区。
  ctx.slots.inject('settings.general.item', () => ctx.slots.register({
    name: 'settings.general.item',
    id: 'session-title',
    order: 25,
    locale: NS,
    inject: injected,
  }, TitleRow))
  ctx.slots.inject('settings.onboarding', () => ctx.slots.register({
    name: 'settings.onboarding',
    id: 'models',
    order: 0,
    inject: onboardingInjected,
  }, ModelsOnboardingDialog))
}
