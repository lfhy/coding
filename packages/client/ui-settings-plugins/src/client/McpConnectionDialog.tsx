/** MCP 弹窗的草稿只在本次打开期间有效，取消或切换页面即清除输入的凭据。 */
import { useId, useState } from 'react'
import { IconCloseOutline16, IconPlusOutline16 } from 'coding-client-ui-icons'
import { Button, Input, Modal, Tooltip } from 'coding-client-ui-primitives'
import type { PropsLocale } from 'coding-client-ui-slots'
import { MCP_SERVER_NAME_PATTERN, validateMcpServer, type McpServerConfig, type McpTransport } from 'coding-mcp-config'
import type { McpCredentialField, McpSettingsFace } from './mcp-controller.ts'
import type { PluginsSettingsLocaleKey } from './locales.ts'
import css from './McpSettingsSection.module.css'

/** 新建与编辑使用相同的表单，已有连接的名称不可修改。 */
export type McpDialog =
  | { kind: 'edit'; server?: McpServerConfig }
  | { kind: 'import' }
  | { kind: 'remove'; server: McpServerConfig }

type DialogProps = PropsLocale<'settings.plugins'> & Pick<McpSettingsFace, 'save' | 'remove' | 'importJson'> & {
  dialog: McpDialog
  servers: readonly McpServerConfig[]
  busy: boolean
  blocked: boolean
  onClose: () => void
}

function credentialFields(refs?: Record<string, string>): McpCredentialField[] {
  return Object.entries(refs ?? {}).map(([key, ref]) => ({ key, ref, value: '' }))
}

/**
 * 使用共享弹窗提交一次 MCP 操作，校验或写入失败时保留草稿。
 * @param props - 弹窗类型、现有连接、操作及关闭回调。
 * @returns 包含对应表单或删除提示的弹窗。
 */
export function McpConnectionDialog({ dialog, servers, t, busy, blocked, onClose, save, importJson, remove }: DialogProps) {
  const formId = useId()
  const server = dialog.kind === 'edit' ? dialog.server : undefined
  const [draft, setDraft] = useState<McpServerConfig>(server ?? { name: '', enabled: true, transport: 'streamable-http' })
  const { transport } = draft
  const [headers, setHeaders] = useState(() => credentialFields(server?.headers))
  const [env, setEnv] = useState(() => credentialFields(server?.env))
  const [json, setJson] = useState('')
  const [error, setError] = useState<PluginsSettingsLocaleKey>()
  const stdio = transport === 'stdio'
  const fields = stdio ? env : headers
  const setFields = stdio ? setEnv : setHeaders
  const title = dialog.kind === 'import' ? t('mcpImport') : dialog.kind === 'remove' ? t('mcpRemove')
    : t(server ? 'mcpEdit' : 'mcpAdd')
  const submitLabel = dialog.kind === 'import' ? t('mcpImportSubmit') : dialog.kind === 'remove' ? t('delete') : t('save')
  const close = (): void => { if (!busy) onClose() }

  const submit = async (): Promise<PluginsSettingsLocaleKey | undefined> => {
    if (dialog.kind === 'import') return importJson(json)
    if (dialog.kind === 'remove') return remove(dialog.server.name)

    const name = draft.name.trim()
    if (!MCP_SERVER_NAME_PATTERN.test(name)) return 'mcpInvalidName'
    if (!server && servers.some(row => row.name === name)) return 'mcpDuplicateName'
    const cwd = draft.cwd?.trim()
    const next: McpServerConfig = {
      name, transport, enabled: draft.enabled,
      ...(server?.toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs: server.toolCallTimeoutMs }),
      ...(server?.failOnStartupError === undefined ? {} : { failOnStartupError: server.failOnStartupError }),
      ...stdio ? {
        command: draft.command?.trim() ?? '',
        args: draft.args ?? [],
        ...cwd ? { cwd } : {},
      } : { url: draft.url?.trim() ?? '' },
    }
    try {
      validateMcpServer(next)
    } catch {
      return stdio ? 'mcpCommandRequired' : 'mcpInvalidUrl'
    }
    const entries = fields.map(field => ({ ...field, key: field.key.trim() }))
    if (entries.some(field => !field.key || (!field.ref && !field.value.trim()))
      || new Set(entries.map(field => stdio ? field.key : field.key.toLowerCase())).size !== entries.length) {
      return 'mcpInvalidField'
    }
    return save(next, entries)
  }

  return (
    <Modal open trapFocus title={title} closeLabel={t('close')} onClose={close}
      className={css.dialog as string} contentClassName={css.dialogContent as string}
      footer={<div className={css.footer}>
        {error && <p className={css.error} role="alert">{t(error)}</p>}
        <div className={css.actions}>
          <Button variant="outline" disabled={busy} autoFocus={dialog.kind === 'remove'} onClick={close}>{t('cancel')}</Button>
          <Button variant="primary" form={formId} type="submit"
            disabled={blocked || (dialog.kind === 'import' && json.trim() === '')}>
            {busy ? t('submitting') : submitLabel}
          </Button>
        </div>
      </div>}>
      <form className={css.form} id={formId} aria-busy={busy} onChange={() => { setError(undefined) }} onSubmit={(event) => {
        event.preventDefault()
        if (blocked) return
        setError(undefined)
        void submit().then((result) => {
          if (result === undefined) onClose()
          else setError(result)
        })
      }}>
        {dialog.kind === 'remove' && <p>{t('mcpRemoveHint', { name: dialog.server.name })}</p>}
        {dialog.kind === 'import' && <>
          <p>{t('mcpImportHint')}</p>
          <textarea autoFocus aria-label="mcpServers JSON" spellCheck={false} className={css.json} disabled={busy}
            value={json} onChange={(event) => { setJson(event.currentTarget.value) }}
            placeholder={'{\n  "mcpServers": {\n    "docs": { "url": "https://example.com/mcp" }\n  }\n}'} />
        </>}
        {dialog.kind === 'edit' && <>
          <div className={css.pair}>
            <label>{t('mcpName')}
              <Input value={draft.name} onChange={(event) => { setDraft({ ...draft, name: event.currentTarget.value }) }}
                placeholder="docs" autoComplete="off"
                disabled={!!server || busy} autoFocus={!server} />
            </label>
            <label>{t('mcpTransport')}
              <select value={transport} disabled={busy}
                onChange={(event) => { setDraft({ ...draft, transport: event.currentTarget.value as McpTransport }) }}>
                <option value="streamable-http">Streamable HTTP</option>
                <option value="stdio">STDIO</option>
              </select>
            </label>
          </div>
          {stdio ? <>
            <label>{t('mcpCommand')}
              <Input value={draft.command ?? ''} disabled={busy} autoFocus={!!server} placeholder="npx"
                onChange={(event) => { setDraft({ ...draft, command: event.currentTarget.value }) }} />
            </label>
            <label>{t('mcpArgs')}
              <textarea aria-label={t('mcpArgs')} aria-describedby={`${formId}-args`} value={draft.args?.join('\n') ?? ''}
                disabled={busy} spellCheck={false} rows={3}
                onChange={(event) => {
                  const text = event.currentTarget.value
                  setDraft({ ...draft, args: text === '' ? [] : text.split('\n') })
                }} />
              <small id={`${formId}-args`}>{t('mcpArgsHint')}</small>
            </label>
            <label>{t('mcpCwd')}
              <Input value={draft.cwd ?? ''} disabled={busy}
                onChange={(event) => { setDraft({ ...draft, cwd: event.currentTarget.value }) }} />
            </label>
          </> : (
            <label>{t('mcpUrl')}
              <Input value={draft.url ?? ''} disabled={busy} autoFocus={!!server}
                onChange={(event) => { setDraft({ ...draft, url: event.currentTarget.value }) }}
                spellCheck={false} placeholder="https://example.com/mcp" />
            </label>
          )}
          <div className={css.credentials} role="group" aria-label={t(stdio ? 'mcpEnv' : 'mcpHeaders')}>
            <div className={css.credentialHeading}>
              <span>{t(stdio ? 'mcpEnv' : 'mcpHeaders')}</span>
              <Button size="sm" icon={<IconPlusOutline16 />} disabled={busy}
                onClick={() => { setFields([...fields, { key: '', value: '' }]) }}>{t('mcpAddField')}</Button>
            </div>
            {fields.map((field, index) => {
              const change = (patch: Partial<McpCredentialField>): void => {
                setFields(fields.map((row, position) => index === position ? { ...row, ...patch } : row))
              }
              const keyLabel = t(stdio ? 'mcpEnvName' : 'mcpHeaderName')
              const valueLabel = t(stdio ? 'mcpEnvValue' : 'mcpHeaderValue')
              return (
                <div className={css.credentialRow} key={index}>
                  <Input aria-label={keyLabel} value={field.key} placeholder={keyLabel} disabled={busy}
                    readOnly={field.ref !== undefined} autoFocus={field.ref === undefined} autoComplete="off"
                    onChange={(event) => { change({ key: event.currentTarget.value }) }} />
                  <Input type="password" aria-label={valueLabel} value={field.value} autoComplete="new-password" disabled={busy}
                    placeholder={field.ref ? t('mcpKeepValue') : valueLabel}
                    onChange={(event) => { change({ value: event.currentTarget.value }) }} />
                  <Tooltip label={t('mcpRemoveField')} side="top" delayMs={400} disabled={busy}>
                    <Button size="sm" aria-label={t('mcpRemoveField')} disabled={busy} className={css.iconButton}
                      onClick={() => {
                        setFields(fields.filter(row => row !== field))
                        setError(undefined)
                      }}><IconCloseOutline16 /></Button>
                  </Tooltip>
                </div>
              )
            })}
            {fields.length > 0 && <small>{t('mcpSecretHint')}</small>}
          </div>
          <label className={css.enableOnSave}>
            <input type="checkbox" checked={draft.enabled} disabled={busy}
              onChange={(event) => { setDraft({ ...draft, enabled: event.currentTarget.checked }) }} />
            {t('mcpEnableOnSave')}
          </label>
        </>}
      </form>
    </Modal>
  )
}
