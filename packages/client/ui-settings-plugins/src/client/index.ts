/** 插件与 MCP 连接各自注册设置分区，只有插件分区承载扩展标签页和配置卡片。 */

import type {} from 'coding-client-locale/client'
import type {} from 'coding-client-ui-settings/client'
import type { ClientContext } from 'coding-client-runtime/client'
import type { ConnectionHandle } from 'coding-api-remotes/client'
import type { McpSettings } from 'coding-mcp-config'
import { resolveSlotLabel } from 'coding-client-ui-slots'
import { AgentLoopCard } from './AgentLoopCard.tsx'
import { BashCard } from './BashCard.tsx'
import { ConfigurablePluginsTab } from './ConfigurablePluginsTab.tsx'
import { PluginsSettingsSection } from './PluginsSettingsSection.tsx'
import type { PluginsSettingsSectionInjected, PluginsSettingsTabEntry } from './PluginsSettingsSection.tsx'
import { AGENT_LOOP_NS, AgentLoopCardController } from './agent-loop-card-controller.ts'
import { SHELL_NS, BashCardController } from './bash-card-controller.ts'
import { ConfigurablePluginsTabController } from './tab-store.ts'
import { en, zh } from './locales.ts'
import { McpSettingsSection } from './McpSettingsSection.tsx'
import { McpSettingsController } from './mcp-controller.ts'

export type { PluginsSettingsSectionInjected, PluginsSettingsSectionProps } from './PluginsSettingsSection.tsx'
export type { ConfigurablePluginsTabProps } from './ConfigurablePluginsTab.tsx'
export type { ConfigurablePluginsTabFace, ConfigurablePluginsTabState } from './tab-store.ts'
export type { PluginCardProps } from './PluginCard.tsx'
export type { SettingsPluginItemOwnerProps } from './slot-contract.ts'
export type { FieldProps } from './fields.tsx'
export type {
  CardActions, CardFieldSpec, CardFieldState, CardSecretSpec, CardShell,
} from './card-form.ts'
export type { AgentLoopCardFace, AgentLoopCardState } from './agent-loop-card-controller.ts'
export type { BashCardFace, BashCardState } from './bash-card-controller.ts'

/** 两个分区共用的文案字典。 */
const NS = 'settings.plugins'

/** 注册分区、读取设置与管理连接凭据所需的服务。 */
export const inject = ['slots', 'locale', 'settingsScope', 'connection', 'remote']

/**
 * 注册插件与 MCP 连接的导航入口、插件标签页和配置卡片。
 * @param ctx - 浏览器插件上下文。
 * @returns 无返回值，注册项随插件卸载一并移除。
 */
export function apply(ctx: ClientContext): void {
  const t = ctx.locale.bind(NS)
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-settings-plugins: section dictionaries')

  const bash = new BashCardController(ctx.settingsScope.bind({ namespace: SHELL_NS }))
  const agentLoop = new AgentLoopCardController(ctx.settingsScope.bind({ namespace: AGENT_LOOP_NS }))
  const mcp = new McpSettingsController(
    ctx.settingsScope.bind<McpSettings>({ namespace: 'mcp' }),
    ctx.get('connection') as ConnectionHandle,
  )
  ctx.effect(() => {
    const off = ctx.remote.$on('mcp/connections-updated', () => { mcp.refreshStatus() })
    return () => {
      off()
      mcp.dispose()
    }
  }, 'ui-settings-plugins: MCP controller')

  // 卡片目录复用设置镜像，命名空间的读取与重连刷新由镜像负责。
  const configurable = new ConfigurablePluginsTabController(
    ctx.settingsScope.describe(), () => ctx.slots.entries('settings.plugin.item'))
  ctx.effect(() => () => { configurable.dispose() }, 'ui-settings-plugins: tab directory')
  // 晚注册的卡片只需更新目录。
  ctx.effect(
    () => ctx.slots.subscribe('settings.plugin.item', () => { configurable.refresh() }),
    'ui-settings-plugins: card ledger',
  )

  let tabsVersion = -1
  let tabsRevision = -1
  let tabs: readonly PluginsSettingsTabEntry[] = []
  const sectionInjected = (): PluginsSettingsSectionInjected => ({
    hooks: {
      tabs: {
        getSnapshot: () => {
          const version = ctx.slots.getVersion('settings.plugins.tab')
          const revision = ctx.locale.getSnapshot().revision
          if (version !== tabsVersion || revision !== tabsRevision) {
            tabsVersion = version
            tabsRevision = revision
            tabs = ctx.slots.entries('settings.plugins.tab')
              .map(entry => ({
                /* v8 ignore next -- 列表槽在注册时已要求提供 id */
                id: entry.options.id ?? '',
                order: entry.options.order ?? 0,
                label: resolveSlotLabel(entry.options.label) ?? '',
              }))
              .sort((a, b) => a.order - b.order)
          }
          return tabs
        },
        subscribe: (listener) => {
          const offLedger = ctx.slots.subscribe('settings.plugins.tab', listener)
          const offLocale = ctx.locale.subscribe(listener)
          return () => {
            offLedger()
            offLocale()
          }
        },
      },
    },
  })

  ctx.slots.inject('settings.section', function* () {
    yield ctx.slots.register({
      name: 'settings.section',
      id: 'plugins',
      order: 15,
      label: () => t('nav'),
      locale: NS,
      inject: sectionInjected,
      children: { 'settings.plugins.tab': { kind: 'list', scope: 'root' } },
    }, PluginsSettingsSection)
    yield ctx.slots.register({
      name: 'settings.section',
      id: 'mcp',
      order: 15,
      label: () => t('mcpTitle'),
      locale: NS,
      inject: () => mcp.inject(),
    }, McpSettingsSection)
  })

  ctx.slots.inject('settings.plugins.tab', () => ctx.slots.register({
    name: 'settings.plugins.tab',
    id: 'configurable',
    order: 0,
    label: () => t('configurableTab'),
    locale: NS,
    inject: () => configurable.inject(),
    children: { 'settings.plugin.item': { kind: 'keyed', scope: 'root' } },
  }, ConfigurablePluginsTab))

  ctx.slots.inject('settings.plugin.item', function* () {
    yield ctx.slots.register({
      name: 'settings.plugin.item',
      key: SHELL_NS,
      locale: NS,
      inject: () => bash.inject(),
    }, BashCard)
    yield ctx.slots.register({
      name: 'settings.plugin.item',
      key: AGENT_LOOP_NS,
      locale: NS,
      inject: () => agentLoop.inject(),
    }, AgentLoopCard)
  })
}
