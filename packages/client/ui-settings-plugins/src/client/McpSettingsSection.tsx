/** 设置导航中的 MCP 连接分区。列表展示配置的启用状态，实际连通性由 Host 管理。 */
import { useId, useLayoutEffect, useRef, useState } from 'react'
import {
  IconEditOutline16, IconGlobeOutline14, IconLinkOutline16, IconPlusOutline16, IconTerminalOutline16, IconTrashOutline16,
} from 'coding-client-ui-icons'
import { Button, Tooltip } from 'coding-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from 'coding-client-ui-slots'
import type { McpSettingsFace, McpWriteError } from './mcp-controller.ts'
import { McpConnectionDialog, type McpDialog } from './McpConnectionDialog.tsx'
import css from './McpSettingsSection.module.css'

/** 设置外壳、文案与 MCP 控制器提供的分区属性。 */
export type McpSettingsSectionProps = PropsRuntime<'settings.section'>
  & PropsLocale<'settings.plugins'> & InjectFace<McpSettingsFace>

/**
 * 展示连接列表，添加、编辑、导入和删除确认各自使用一次性弹窗。
 * @param props - 设置分节、写入状态与连接操作。
 * @returns 独立的 MCP 连接设置分区。
 */
export function McpSettingsSection({ t, useMcp, useMcpBusy, save, remove, importJson }: McpSettingsSectionProps) {
  const titleId = useId()
  const { value, status, writable } = useMcp(snapshot => snapshot)
  const busy = useMcpBusy(snapshot => snapshot)
  const servers = value?.servers ?? []
  const blocked = status !== 'ready' || !writable || busy
  const [dialog, setDialog] = useState<McpDialog>()
  const [error, setError] = useState<McpWriteError>()
  const opener = useRef<HTMLButtonElement | null>(null)
  const add = useRef<HTMLButtonElement>(null)

  const open = (next: McpDialog, trigger: HTMLButtonElement): void => {
    opener.current = trigger
    setError(undefined)
    setDialog(next)
  }
  useLayoutEffect(() => {
    if (dialog !== undefined || opener.current === null) return
    // 删除后原按钮已不在列表中，焦点回到添加入口。
    const target = opener.current.isConnected ? opener.current : add.current
    target?.focus({ preventScroll: true })
    opener.current = null
  }, [dialog])

  return (
    <section className={css.section} aria-labelledby={titleId} aria-busy={busy}>
      <header className={css.header}>
        <div className={css.heading}>
          <h2 id={titleId}>{t('mcpTitle')}</h2>
          <p>{t('mcpDescription')}</p>
        </div>
        <div className={css.actions}>
          <Button variant="outline" disabled={blocked} onClick={(event) => { open({ kind: 'import' }, event.currentTarget) }}>
            {t('mcpImport')}
          </Button>
          <Button ref={add} variant="primary" icon={<IconPlusOutline16 />} disabled={blocked}
            onClick={(event) => { open({ kind: 'edit' }, event.currentTarget) }}>
            {t('mcpAdd')}
          </Button>
        </div>
      </header>
      {status === 'loading' && <p className={css.notice} role="status">{t('loading')}</p>}
      {status === 'unavailable' && <p className={css.notice} role="status">{t('mcpUnavailable')}</p>}
      {status === 'ready' && !writable && <p className={css.notice} role="status">{t('readOnly')}</p>}
      {error && <p className={css.error} role="alert">{t(error)}</p>}
      {status === 'ready' && (servers.length === 0 ? (
        <div className={css.empty} role="status">
          <span className={css.symbol}><IconLinkOutline16 /></span>
          <strong>{t('mcpEmpty')}</strong>
          {writable && <span>{t('mcpEmptyHint')}</span>}
        </div>
      ) : (
        <ul className={css.list}>
          {servers.map((server) => {
            const isStdio = server.transport === 'stdio'
            const target = isStdio ? server.command : server.url
            return (
              <li className={css.row} key={server.name}>
                <span className={css.symbol}>{isStdio ? <IconTerminalOutline16 /> : <IconGlobeOutline14 />}</span>
                <div className={css.detail}>
                  <div className={css.identity}>
                    <strong title={server.name}>{server.name}</strong>
                    <span>{isStdio ? 'STDIO' : 'Streamable HTTP'}</span>
                  </div>
                  <span className={css.target} title={target}>{target}</span>
                </div>
                <div className={css.controls}>
                  <label className={css.enabled}>
                    {t(server.enabled ? 'mcpEnabled' : 'mcpDisabled')}
                    <input type="checkbox" role="switch" aria-label={t('mcpEnable', { name: server.name })}
                      checked={server.enabled} disabled={blocked}
                      onChange={(event) => {
                        setError(undefined)
                        void save({ ...server, enabled: event.currentTarget.checked }).then(setError)
                      }} />
                  </label>
                  <Tooltip label={t('edit')} side="top" disabled={blocked}>
                    <Button className={css.iconButton} aria-label={`${t('edit')} ${server.name}`} disabled={blocked}
                      onClick={(event) => { open({ kind: 'edit', server }, event.currentTarget) }}>
                      <IconEditOutline16 />
                    </Button>
                  </Tooltip>
                  <Tooltip label={t('delete')} side="top" disabled={blocked}>
                    <Button className={css.iconButton} aria-label={`${t('delete')} ${server.name}`} disabled={blocked}
                      onClick={(event) => { open({ kind: 'remove', server }, event.currentTarget) }}>
                      <IconTrashOutline16 />
                    </Button>
                  </Tooltip>
                </div>
              </li>
            )
          })}
        </ul>
      ))}
      {dialog && <McpConnectionDialog dialog={dialog} t={t} servers={servers} busy={busy} blocked={blocked}
        save={save} remove={remove} importJson={importJson} onClose={() => { setDialog(undefined) }} />}
    </section>
  )
}
