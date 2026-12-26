/** 设置导航中的 MCP 连接分区。启用配置和当前工具目录分别取自设置与连接服务。 */
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { IconLinkOutline16, IconPlusOutline16 } from 'coding-client-ui-icons'
import { Button } from 'coding-client-ui-primitives'
import { McpConnectionRow } from './McpConnectionRow.tsx'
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
export function McpSettingsSection({
  t, useMcp, useMcpBusy, useMcpRuntime, save, remove, importJson, testConnection, refreshStatus,
}: McpSettingsSectionProps) {
  const titleId = useId()
  const { value, status, writable } = useMcp(snapshot => snapshot)
  const busy = useMcpBusy(snapshot => snapshot)
  const runtime = useMcpRuntime(snapshot => snapshot)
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
      {runtime.unavailable && <div className={css.notice} role="alert">
        {t('mcpStatusIssue')} <Button size="sm" variant="outline" onClick={refreshStatus}>{t('retry')}</Button>
      </div>}
      {error && <p className={css.error} role="alert">{t(error)}</p>}
      {status === 'ready' && (servers.length === 0 ? (
        <div className={css.empty} role="status">
          <span className={css.symbol}><IconLinkOutline16 /></span>
          <strong>{t('mcpEmpty')}</strong>
          {writable && <span>{t('mcpEmptyHint')}</span>}
        </div>
      ) : (
        <ul className={css.list}>
          {servers.map(server => (
            <McpConnectionRow key={server.name} t={t} server={server} open={open} blocked={blocked}
              runtime={runtime.servers.get(server.name)} unavailable={runtime.unavailable} test={runtime.tests.get(server.name)}
              onTest={() => { void testConnection(server.name) }}
              onEnable={(enabled) => {
                setError(undefined)
                void save({ ...server, enabled }).then(setError)
              }} />
          ))}
        </ul>
      ))}
      {dialog && <McpConnectionDialog dialog={dialog} t={t} servers={servers} busy={busy} blocked={blocked}
        save={save} remove={remove} importJson={importJson} onClose={() => { setDialog(undefined) }} />}
    </section>
  )
}
