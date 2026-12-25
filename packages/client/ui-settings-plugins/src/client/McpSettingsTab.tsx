/** MCP 连接设置页：添加、编辑、删除连接，并导入标准 mcpServers JSON。 */

import { useState } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from 'coding-client-ui-slots'
import type { McpSettingsFace, McpServerConfig } from './mcp-controller.ts'
import css from './McpSettingsTab.module.css'

export type McpSettingsTabProps = PropsRuntime<'settings.plugins.tab'> & PropsLocale<'settings.plugins'> & InjectFace<McpSettingsFace>

function emptyServer(): McpServerConfig {
  return { name: '', enabled: true, transport: 'streamable-http', url: '' }
}

/** 渲染 MCP 设置标签页。 */
export function McpSettingsTab({ t, useMcp, save, remove, importJson }: McpSettingsTabProps) {
  const state = useMcp(snapshot => snapshot)
  const [draft, setDraft] = useState<McpServerConfig>(() => emptyServer())
  const [headerName, setHeaderName] = useState('')
  const [headerValue, setHeaderValue] = useState('')
  const [envName, setEnvName] = useState('')
  const [envValue, setEnvValue] = useState('')
  const [importText, setImportText] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [localError, setLocalError] = useState<string | null>(null)

  const beginEdit = (server: McpServerConfig): void => {
    setDraft({ ...server, args: [...(server.args ?? [])] })
    setHeaderName('')
    setHeaderValue('')
    setEnvName('')
    setEnvValue('')
    setEditing(server.name)
    setOpen(true)
  }

  const beginCreate = (): void => {
    setDraft(emptyServer())
    setHeaderName('')
    setHeaderValue('')
    setEnvName('')
    setEnvValue('')
    setEditing(null)
    setOpen(true)
  }

  const submit = async (): Promise<void> => {
    setLocalError(null)
    try {
      const name = draft.name.trim()
      if (!/^[A-Za-z0-9_-]{1,32}$/.test(name)) throw new Error(t('mcpInvalidName'))
      if (draft.transport === 'stdio' && !draft.command?.trim()) throw new Error(t('mcpCommandRequired'))
      if (draft.transport === 'streamable-http' && !draft.url?.trim()) throw new Error(t('mcpUrlRequired'))
      const headers = headerName.trim() === '' ? {} : { [headerName.trim()]: headerValue }
      const env = envName.trim() === '' ? {} : { [envName.trim()]: envValue }
      await save({ ...draft, name }, headers, env)
      setOpen(false)
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <div className={css.page} aria-busy={state.busy}>
      <header className={css.header}>
        <h2 className={css.heading}>{t('mcpTitle')}</h2>
        <p className={css.intro}>{t('mcpDescription')}</p>
        <div className={css.actions}>
          <button type="button" className={css.primary} disabled={!state.writable || state.busy} onClick={beginCreate}>{t('mcpAdd')}</button>
        </div>
      </header>
      {state.error ? <p className={css.error} role="alert">{state.error}</p> : null}
      {state.servers.length === 0 ? <p className={css.empty}>{t('mcpEmpty')}</p> : (
        <ul className={css.list}>
          {state.servers.map(server => (
            <li className={css.row} key={server.name}>
              <div className={css.rowText}>
                <strong>{server.name}</strong>
                <span>{server.transport === 'stdio' ? server.command : server.url}</span>
                <small>{server.enabled ? t('mcpEnabled') : t('mcpDisabled')}</small>
              </div>
              <div className={css.rowActions}>
                <button type="button" disabled={!state.writable || state.busy} onClick={() => { beginEdit(server) }}>{t('mcpEdit')}</button>
                <button type="button" disabled={!state.writable || state.busy} onClick={() => { void remove(server.name) }}>{t('mcpRemove')}</button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <section className={css.importBox}>
        <h3>{t('mcpImportTitle')}</h3>
        <p>{t('mcpImportHint')}</p>
        <textarea value={importText} onChange={(event) => { setImportText(event.currentTarget.value) }} placeholder={t('mcpImportPlaceholder')} />
        <button type="button" disabled={!state.writable || state.busy || importText.trim() === ''} onClick={() => {
          setLocalError(null)
          void (async () => {
            try {
              await importJson(importText)
              setImportText('')
            } catch (error) {
              setLocalError(error instanceof Error ? error.message : String(error))
            }
          })()
        }}>{t('mcpImport')}</button>
        {localError ? <p className={css.error} role="alert">{localError}</p> : null}
      </section>
      {open ? (
        <div className={css.dialogBackdrop} role="presentation">
          <div className={css.dialog} role="dialog" aria-modal="true" aria-labelledby="mcp-dialog-title">
            <h3 id="mcp-dialog-title">{editing === null ? t('mcpAdd') : t('mcpEdit')}</h3>
            <label>{t('mcpName')}<input value={draft.name} disabled={editing !== null} onChange={(event) => { setDraft({ ...draft, name: event.currentTarget.value }) }} /></label>
            <label>{t('mcpTransport')}<select value={draft.transport} onChange={(event) => { setDraft({ ...draft, transport: event.currentTarget.value as McpServerConfig['transport'] }) }}><option value="streamable-http">Streamable HTTP</option><option value="stdio">STDIO</option></select></label>
            {draft.transport === 'stdio' ? <>
              <label>{t('mcpCommand')}<input value={draft.command ?? ''} onChange={(event) => { setDraft({ ...draft, command: event.currentTarget.value }) }} /></label>
              <label>{t('mcpArgs')}<input value={(draft.args ?? []).join(' ')} onChange={(event) => { setDraft({ ...draft, args: event.currentTarget.value.trim() === '' ? [] : event.currentTarget.value.trim().split(/\s+/) }) }} /></label>
              <label>{t('mcpCwd')}<input value={draft.cwd ?? ''} onChange={(event) => { setDraft({ ...draft, cwd: event.currentTarget.value }) }} /></label>
              <label>{t('mcpEnvName')}<input value={envName} onChange={(event) => { setEnvName(event.currentTarget.value) }} /></label>
              <label>{t('mcpEnvValue')}<input type="password" value={envValue} onChange={(event) => { setEnvValue(event.currentTarget.value) }} /></label>
            </> : <label>{t('mcpUrl')}<input value={draft.url ?? ''} onChange={(event) => { setDraft({ ...draft, url: event.currentTarget.value }) }} /></label>}
            <label>{t('mcpHeaderName')}<input value={headerName} onChange={(event) => { setHeaderName(event.currentTarget.value) }} /></label>
            <label>{t('mcpHeaderValue')}<input type="password" value={headerValue} onChange={(event) => { setHeaderValue(event.currentTarget.value) }} /></label>
            {localError ? <p className={css.error} role="alert">{localError}</p> : null}
            <div className={css.dialogActions}><button type="button" onClick={() => { setOpen(false) }}>{t('discard')}</button><button type="button" className={css.primary} disabled={state.busy} onClick={() => { void submit() }}>{t('save')}</button></div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
