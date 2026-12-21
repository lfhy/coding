/** 一个程序的配置草稿。只有显式准备或连接才会在 Host 上创建目录。 */
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { IWorkspaces } from 'coding-client-runtime/client'
import { IconChevronDownOutline14 } from 'coding-client-ui-icons'
import { Button } from 'coding-client-ui-primitives'
import { parseAcpProfileResponse, type AcpProfile, type AcpProfilePaths, type AcpProgram } from './acp-protocol.ts'
import type { en } from './locales.ts'
import styles from './AcpConnectDialog.module.css'

/** 复用客户端已有的本机目录操作，Web 无原生选择器时仍支持输入路径。 */
export type AcpDirectories = Pick<IWorkspaces, 'pickDirectory' | 'openPath'>

interface Props {
  program: AcpProgram
  profile: AcpProfile
  onChange: (value: AcpProfile) => void
  onBusy: (active: boolean) => void
  onPrepared: () => void
  directories: AcpDirectories | undefined
  disabled: boolean
  t: (key: keyof typeof en) => string
}

/**
 * 切换配置来源、选择本机目录或准备独立的配置文件。
 * @param props 当前程序独有的草稿和本机目录能力。
 * @returns 配置来源及其相关操作。
 */
export function AcpProfileFields({ program, profile, onChange, onBusy, onPrepared, directories, disabled, t }: Props): ReactNode {
  const [paths, setPaths] = useState<AcpProfilePaths>()
  const [error, setError] = useState<'acpProfileFailed' | 'acpPickFailed' | 'acpOpenFailed'>()
  const [busy, setBusy] = useState(false)
  const request = useRef<AbortController | undefined>()
  useEffect(() => () => { request.current?.abort() }, [])

  const change = (value: AcpProfile): void => {
    setPaths(undefined)
    setError(undefined)
    onChange(value)
  }

  const run = async (action: 'prepare' | 'pick' | 'open'): Promise<void> => {
    if (request.current || disabled) return
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    onBusy(true)
    setError(undefined)
    try {
      if (action === 'pick') {
        const directory = await directories?.pickDirectory()
        if (!controller.signal.aborted && directory) change({ kind: 'directory', directory })
      } else if (action === 'open') {
        if (paths) await directories?.openPath(paths.directory)
      } else {
        const response = await fetch('/api/acp/profile', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ program, profile }), signal: controller.signal,
        })
        const value = response.ok ? parseAcpProfileResponse(await response.json(), program) : undefined
        if (!value || (profile.kind === 'directory' && value.directory !== profile.directory)) {
          throw new Error('ACP 配置准备失败')
        }
        if (!controller.signal.aborted) { setPaths(value); onPrepared() }
      }
    } catch {
      if (!controller.signal.aborted) {
        setError(action === 'pick' ? 'acpPickFailed' : action === 'open' ? 'acpOpenFailed' : 'acpProfileFailed')
      }
    } finally {
      request.current = undefined
      if (!controller.signal.aborted) {
        setBusy(false)
        onBusy(false)
      }
    }
  }

  const custom = profile.kind === 'directory'
  return <fieldset className={styles.sourceField} disabled={disabled || busy}>
    <div className={styles.versionField}>
      <label className={styles.versionField}>
        <span className={styles.label}>{t('acpProfile')}</span>
        <span className={styles.selectWrap}>
          <select className={styles.selectInput} value={profile.kind} onChange={(event) => {
            const kind = event.target.value
            if (kind === 'directory') change({ kind, directory: '' })
            else if (kind === 'isolated' || kind === 'default') change({ kind })
          }}>
            <option value="default">{t('acpUserProfile')}</option>
            <option value="directory">{t('acpDirectoryProfile')}</option>
            <option value="isolated">{t('acpIsolatedProfile')}</option>
          </select>
          <IconChevronDownOutline14 size={14} className={styles.selectChevron} />
        </span>
      </label>
      {profile.kind === 'default' ? <p className={styles.hint}>
        {t(program === 'opencode' ? 'acpOpenCodeDefaults' : 'acpCodexDefaults')}
      </p> : <>
        {custom ? <div className={styles.fieldRow}>
          <input className={styles.textInput} aria-label={t('acpDirectory')} placeholder={t('acpDirectory')}
            value={profile.directory} spellCheck={false} autoComplete="off"
            onChange={(event) => { change({ kind: 'directory', directory: event.target.value }) }} />
          {directories ? <Button variant="outline" onClick={() => { void run('pick') }}>{t('acpBrowse')}</Button> : null}
        </div> : null}
        <p className={styles.hint}>{t(custom
          ? program === 'codex' ? 'acpCodexDirectoryHint' : 'acpOpenCodeDirectoryHint'
          : 'acpIsolatedHint')}</p>
        {paths ? <>
          <p className={styles.hint}>{t('acpDirectory')}</p>
          <div className={styles.fieldRow}>
            <input className={styles.textInput} aria-label={t('acpPrepared')} readOnly value={paths.directory}
              onFocus={(event) => { event.target.select() }} />
            {directories ? <Button variant="outline" onClick={() => { void run('open') }}>{t('acpOpen')}</Button> : null}
          </div>
          {paths.dataHome ? <label className={styles.versionField}>
            <span className={styles.hint}>{t('acpLoginDirectory')}</span>
            <input className={styles.textInput} value={paths.dataHome} readOnly onFocus={(event) => { event.target.select() }} />
          </label> : null}
        </> : <div className={styles.fieldRow}>
          <Button variant="outline" disabled={custom && !profile.directory.startsWith('/')}
            onClick={() => { void run('prepare') }}>{t(custom ? 'acpCheckDirectory' : 'acpPrepare')}</Button>
        </div>}
      </>}
      {error ? <p className={styles.error} role="alert">{t(error)}</p> : null}
    </div>
  </fieldset>
}
