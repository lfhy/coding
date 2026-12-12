/** ACP 程序检测与受管版本安装；连接可用性由 Host 的安全状态决定。 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { IconChevronDownOutline14 } from 'coding-client-ui-icons'
import { Button } from 'coding-client-ui-primitives'
import {
  parseAcpInstallResponse,
  parseAcpStatusResponse,
} from './acp-protocol.ts'
import type { AcpProgram, AcpProgramStatus } from './acp-protocol.ts'
import type { en } from './locales.ts'
import styles from './AcpConnectDialog.module.css'

type Translate = (key: keyof typeof en) => string
type ErrorKey = 'acpStatusFailed' | 'acpInstallFailed' | 'acpInstallBusy' | 'acpInstallUnavailable'
  | 'acpInvalidRequest' | 'acpInstallCancelled' | 'acpRefreshAfterInstallFailed'

const PROGRAMS: readonly AcpProgram[] = ['codex', 'opencode']
const PROGRAM_LABELS: Readonly<Record<AcpProgram, string>> = { codex: 'Codex', opencode: 'OpenCode' }
const REFRESH_INSTALLING_MS = 3_000

function assertNever(value: never): never {
  throw new Error(`未知 ACP 状态：${String(value)}`)
}

function installed(version: string, t: Translate): string {
  return t('acpInstalled').replace('{version}', () => version)
}

function systemText(system: AcpProgramStatus['system'], t: Translate): string {
  switch (system.state) {
    case 'installed': return installed(system.version, t)
    case 'not-found': return t('acpNotFound')
    case 'unsupported': return t('acpUnsupported')
    case 'probe-failed': return t('acpProbeFailed')
    default: return assertNever(system)
  }
}

function managedText(managed: AcpProgramStatus['managed'], t: Translate): string {
  switch (managed.state) {
    case 'ready': return installed(managed.version, t)
    case 'not-installed': return t('acpNotInstalled')
    case 'invalid': return t('acpManagedInvalid')
    case 'unsupported': return t('acpUnsupported')
    case 'blocked': return t('acpManagedBlocked')
    default: return assertNever(managed)
  }
}

function connectionText(connection: AcpProgramStatus['connection'], t: Translate): string {
  switch (connection.reason) {
    case 'codex-adapter-unverified': return t('acpCodexBlocked')
    case 'opencode-runtime-unverified': return t('acpOpencodeBlocked')
    default: return assertNever(connection.reason)
  }
}

function installError(result: Exclude<ReturnType<typeof parseAcpInstallResponse>, 'ok' | undefined>): ErrorKey {
  switch (result) {
    case 'invalid-request': return 'acpInvalidRequest'
    case 'method-not-allowed': return 'acpInstallUnavailable'
    case 'unavailable': return 'acpInstallUnavailable'
    case 'unsupported': return 'acpInstallUnavailable'
    case 'blocked': return 'acpInstallUnavailable'
    case 'busy': return 'acpInstallBusy'
    case 'cancelled': return 'acpInstallCancelled'
    case 'failed': return 'acpInstallFailed'
    default: return assertNever(result)
  }
}

async function readJson(response: Response): Promise<unknown> {
  try { return await response.json() as unknown } catch { return undefined }
}

/**
 * 读取 Host 的程序状态并提交受管安装；关闭后不推断后台操作已经取消。
 * @param props.t - 模型设置分区的本地化文案。
 * @returns ACP 选择、版本和操作视图。
 */
export function AcpConnectDialog({ t }: { t: Translate }): ReactNode {
  const [program, setProgram] = useState<AcpProgram>('codex')
  const [programs, setPrograms] = useState<readonly AcpProgramStatus[] | undefined>()
  const [versions, setVersions] = useState<Partial<Record<AcpProgram, string>>>({})
  const [loading, setLoading] = useState(true)
  const [fresh, setFresh] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ErrorKey | undefined>()
  const firstChoice = useRef<HTMLInputElement>(null)
  const mounted = useRef(false)
  const busyRef = useRef(false)
  const sequence = useRef(0)
  const request = useRef<AbortController | undefined>()

  const loadStatus = useCallback(async (afterInstall = false): Promise<void> => {
    const token = ++sequence.current
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setLoading(true)
    setFresh(false)
    setError(undefined)
    try {
      const response = await fetch('/api/acp/status', { signal: controller.signal })
      const value = response.ok ? parseAcpStatusResponse(await readJson(response)) : undefined
      if (!mounted.current || token !== sequence.current) return
      if (value === undefined) {
        setError(afterInstall ? 'acpRefreshAfterInstallFailed' : 'acpStatusFailed')
        return
      }
      setPrograms(value)
      setFresh(true)
    } catch {
      if (mounted.current && token === sequence.current && !controller.signal.aborted) {
        setError(afterInstall ? 'acpRefreshAfterInstallFailed' : 'acpStatusFailed')
      }
    } finally {
      if (mounted.current && token === sequence.current) setLoading(false)
      if (request.current === controller) request.current = undefined
    }
  }, [])

  useEffect(() => {
    mounted.current = true
    firstChoice.current?.focus()
    void loadStatus()
    return () => {
      mounted.current = false
      sequence.current += 1
      request.current?.abort()
      request.current = undefined
    }
  }, [loadStatus])

  useEffect(() => {
    if (!fresh || loading || busy || programs?.every(item => item.operation !== 'installing') !== false) return
    const timer = setTimeout(() => { void loadStatus() }, REFRESH_INSTALLING_MS)
    return () => { clearTimeout(timer) }
  }, [busy, fresh, loadStatus, loading, programs])

  const current = programs?.find(item => item.program === program)
  const savedVersion = versions[program]
  const version = current?.availableVersions.includes(savedVersion ?? '') === true
    ? savedVersion ?? '' : current?.availableVersions[0] ?? ''
  const alreadyInstalled = current?.managed.state === 'ready' && current.managed.version === version
  const installing = busy || current?.operation === 'installing'
  const canInstall = fresh && !loading && !installing && version !== '' && !alreadyInstalled
    && current !== undefined && (current.managed.state === 'ready' ? current.canUpgrade : current.canInstall)

  const install = (): void => {
    if (!canInstall || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError(undefined)
    const selectedProgram = program
    const selectedVersion = version
    const token = ++sequence.current
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    void (async () => {
      try {
        const response = await fetch('/api/acp/install', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ program: selectedProgram, version: selectedVersion }), signal: controller.signal,
        })
        const result = parseAcpInstallResponse(await readJson(response), selectedProgram)
        if (!mounted.current || token !== sequence.current) return
        if (result !== 'ok' || !response.ok) {
          setError(result === undefined || result === 'ok' ? 'acpInstallFailed' : installError(result))
          return
        }
        await loadStatus(true)
      } catch {
        if (mounted.current && token === sequence.current && !controller.signal.aborted) setError('acpInstallFailed')
      } finally {
        if (request.current === controller) request.current = undefined
        busyRef.current = false
        if (mounted.current) setBusy(false)
      }
    })()
  }

  return (
    <div className={styles.root}>
      <fieldset className={styles.programs} disabled={busy}>
        <legend className={styles.label}>{t('acpProgram')}</legend>
        <div className={styles.programGrid}>
          {PROGRAMS.map((item, index) => {
            const status = programs?.find(entry => entry.program === item)
            return <label key={item} className={styles.program} data-selected={program === item ? 'true' : undefined}>
              <input ref={index === 0 ? firstChoice : undefined} type="radio" name="acp-program" value={item}
                checked={program === item} onChange={() => { setProgram(item); setError(undefined) }} />
              <span className={styles.programText}>
                <span className={styles.programName}>{PROGRAM_LABELS[item]}</span>
                {status === undefined ? null : <span className={styles.programStatus}>{systemText(status.system, t)}</span>}
              </span>
            </label>
          })}
        </div>
      </fieldset>

      {loading ? <p className={styles.hint} role="status">{t('acpStatusLoading')}</p> : null}
      {error === undefined ? null : <p className={styles.error} role="alert">{t(error)}</p>}

      {current === undefined ? null : <>
        <dl className={styles.facts}>
          <div><dt>{t('acpSystemCli')}</dt><dd>{systemText(current.system, t)}</dd></div>
          <div><dt>{t('acpManagedCli')}</dt><dd>{managedText(current.managed, t)}</dd></div>
        </dl>
        {current.availableVersions.length > 0 ? <label className={styles.versionField}>
          <span className={styles.label}>{t('acpVersion')}</span>
          <span className={styles.selectWrap}>
            <select className={styles.selectInput} value={version} disabled={loading || installing || !fresh}
              onChange={(event) => { setVersions(previous => ({ ...previous, [program]: event.target.value })); setError(undefined) }}>
              {current.availableVersions.map(item => <option key={item} value={item}>{item}</option>)}
            </select>
            <IconChevronDownOutline14 size={14} className={styles.selectChevron} />
          </span>
        </label> : <p className={styles.hint}>{t('acpNoVersions')}</p>}
        {current.operation === 'installing' && !busy ? <p className={styles.hint} role="status">{t('acpInstalling')}</p> : null}
        <div className={styles.connection}>
          <span className={styles.label}>{t('acpConnection')}</span>
          <p className={styles.hint}>{connectionText(current.connection, t)}</p>
        </div>
      </>}

      <div className={styles.actions}>
        <Button variant="outline" disabled={loading || busy} onClick={() => { void loadStatus() }}>{t('acpRefresh')}</Button>
        <div className={styles.primaryActions}>
          <Button variant="outline" disabled={!canInstall} onClick={install}>
            {installing ? t('acpInstalling') : alreadyInstalled ? t('acpCurrentVersion')
              : current?.managed.state === 'ready' ? t('acpSwitchVersion') : t('acpInstall')}
          </Button>
          <Button variant="primary" disabled>{t('acpConnect')}</Button>
        </div>
      </div>
    </div>
  )
}
