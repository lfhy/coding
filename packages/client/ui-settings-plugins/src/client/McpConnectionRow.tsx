/** 连接行将常驻连接状态与一次性测试回执分开。停用的服务只展示本次检测得到的工具。 */
import { useId, useState } from 'react'
import {
  IconChevronDownOutline14, IconChevronRightOutline14, IconEditOutline16, IconGlobeOutline14,
  IconTerminalOutline16, IconTrashOutline16,
} from 'coding-client-ui-icons'
import { Button, StateDot, Tooltip } from 'coding-client-ui-primitives'
import type { PropsLocale } from 'coding-client-ui-slots'
import type { McpConnectionIssue, McpServerConfig, McpServerStatus, McpTestResult } from 'coding-mcp-config'
import type { McpDialog } from './McpConnectionDialog.tsx'
import type { PluginsSettingsLocaleKey } from './locales.ts'
import css from './McpSettingsSection.module.css'

const issues = {
  connect: 'mcpConnectIssue', closed: 'mcpClosedIssue', tools: 'mcpToolsIssue', conflict: 'mcpConflictIssue',
  timeout: 'mcpTimeoutIssue', credentials: 'mcpCredentialsIssue', unavailable: 'mcpStatusIssue',
} satisfies Record<McpConnectionIssue, PluginsSettingsLocaleKey>

const states = {
  connected: 'mcpConnected', connecting: 'mcpConnecting', reconnecting: 'mcpReconnecting',
  failed: 'mcpFailed', disabled: 'mcpDisabled', unknown: 'mcpUnknown', loading: 'loading',
} as const

type RowProps = PropsLocale<'settings.plugins'> & {
  server: McpServerConfig
  runtime: McpServerStatus | undefined
  unavailable: boolean
  test: McpTestResult | 'testing' | undefined
  onTest: () => void
  onEnable: (enabled: boolean) => void
  blocked: boolean
  open: (next: McpDialog, trigger: HTMLButtonElement) => void
}

/**
 * 点击连接名称、地址或工具数量展开列表。测试只使用已保存的配置。
 * @param props - 设置值、实时快照、测试结果和行操作。
 * @returns 连接行与可展开的工具清单。
 */
export function McpConnectionRow({ t, server, runtime, unavailable, test, onTest, onEnable, blocked, open }: RowProps) {
  const panelId = useId()
  const [expanded, setExpanded] = useState(false)
  const { name, enabled } = server
  const stdio = server.transport === 'stdio'
  const target = stdio ? server.command : server.url
  const testing = test === 'testing'
  const phase = !enabled ? 'disabled' : unavailable ? 'unknown'
    : !runtime || runtime.state === 'disabled' ? 'loading' : runtime.state
  const failure = runtime && 'issue' in runtime ? t(issues[runtime.issue]) : undefined
  const receipt = test && !testing ? test : undefined
  const tools = enabled
    ? runtime?.state === 'connected' ? runtime.tools : undefined
    : receipt?.ok ? receipt.tools : undefined
  const hint = !enabled ? t('mcpDisabledHint') : failure ?? t(unavailable ? 'mcpStatusIssue' : 'mcpWaiting')
  const dot = phase === 'connected' ? 'done' : phase === 'failed' ? 'error'
    : phase === 'unknown' || phase === 'reconnecting' ? 'warning' : 'ongoing'
  const testLabel = t(testing ? 'mcpCancelTest' : 'mcpTest')

  return (
    <li className={css.item}>
      <div className={css.row}>
        <button type="button" className={css.summary} aria-label={t('mcpShowTools', { name })}
          aria-expanded={expanded} aria-controls={panelId} onClick={() => { setExpanded(!expanded) }}>
          <span className={css.chevron}>{expanded ? <IconChevronDownOutline14 /> : <IconChevronRightOutline14 />}</span>
          <span className={css.symbol}>{stdio ? <IconTerminalOutline16 /> : <IconGlobeOutline14 />}</span>
          <span className={css.detail}>
            <span className={css.identity}>
              <strong title={name}>{name}</strong>
              <span>{stdio ? 'STDIO' : 'Streamable HTTP'}</span>
            </span>
            <span className={css.target} title={target}>{target}</span>
          </span>
          {tools && <span className={css.count}>{t(tools.length === 1 ? 'mcpOneTool' : 'mcpToolsCount', { count: tools.length })}</span>}
        </button>
        <div className={css.controls}>
          <span className={css.status} aria-live="polite" title={failure}>
            {phase === 'disabled' ? <span className={css.inactive} /> : <StateDot state={dot} />}
            {t(states[phase])}
          </span>
          <Button variant="outline" size="sm" aria-label={`${testLabel} ${name}`} onClick={() => {
            if (!testing) setExpanded(true)
            onTest()
          }}>{testLabel}</Button>
          <label className={css.enabled}>
            <input type="checkbox" role="switch" aria-label={t('mcpEnable', { name })} checked={enabled}
              disabled={blocked || testing} onChange={(event) => { onEnable(event.currentTarget.checked) }} />
          </label>
          <Tooltip label={t('edit')} side="top" disabled={blocked || testing}>
            <Button className={css.iconButton} aria-label={`${t('edit')} ${name}`} disabled={blocked || testing}
              onClick={(event) => { open({ kind: 'edit', server }, event.currentTarget) }}>
              <IconEditOutline16 />
            </Button>
          </Tooltip>
          <Tooltip label={t('delete')} side="top" disabled={blocked || testing}>
            <Button className={css.iconButton} aria-label={`${t('delete')} ${name}`} disabled={blocked || testing}
              onClick={(event) => { open({ kind: 'remove', server }, event.currentTarget) }}>
              <IconTrashOutline16 />
            </Button>
          </Tooltip>
        </div>
      </div>
      {testing && <p role="status" className={css.feedback}>{t('mcpTesting')}</p>}
      {receipt && !receipt.ok && <p className={css.problem} role="alert">{t('mcpTestFailed')} · {t(issues[receipt.issue])}</p>}
      {receipt?.ok && <p className={css.feedback} role="status">{t('mcpTestOk')}</p>}
      <div id={panelId} hidden={!expanded}>
        {expanded && (tools && tools.length > 0 ? (
          <ul className={css.tools} aria-label={t('mcpTools', { name })}>
            {tools.map(tool => (
              <li key={tool.name}>
                <code>{tool.name}</code>
                {tool.description && <p>{tool.description}</p>}
              </li>
            ))}
          </ul>
        ) : tools ? <p className={css.hint}>{t('mcpNoTools')}</p>
          : !testing && !receipt && <p className={css.hint}>{hint}</p>)}
      </div>
    </li>
  )
}
