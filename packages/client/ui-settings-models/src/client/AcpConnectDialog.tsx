/** ACP 程序检测与受管版本安装；连接可用性由 Host 的安全状态决定。 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { IconChevronDownOutline14 } from 'coding-client-ui-icons'
import { Button } from 'coding-client-ui-primitives'
import {
  parseAcpConnectResponse,
  parseAcpInstallResponse,
  parseAcpStatusResponse,
} from './acp-protocol.ts'
import type { AcpConnectionInfo, AcpProgram, AcpProgramStatus } from './acp-protocol.ts'
import type { en } from './locales.ts'
import styles from './AcpConnectDialog.module.css'

type Translate = (key: keyof typeof en) => string
type AcpSource = 'system' | 'managed'
type ErrorKey = 'acpStatusFailed' | 'acpInstallFailed' | 'acpInstallBusy' | 'acpInstallUnavailable'
  | 'acpInvalidRequest' | 'acpInstallCancelled' | 'acpRefreshAfterInstallFailed' | 'acpConnectFailed'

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
  switch (connection.state) {
    case 'available': return t('acpCodexAvailable')
    case 'connected': return t('acpConnected').replace('{version}', () => connection.version)
    case 'blocked': return connection.reason === 'codex-adapter-unverified' ? t('acpCodexBlocked') : t('acpOpencodeBlocked')
    default: return assertNever(connection)
  }
}

function installPhaseText(
  progress: NonNullable<AcpProgramStatus['progress']> | null,
  t: Translate,
): string {
  if (progress === null) return t('acpInstalling')
  switch (progress.phase) {
    case 'preparing': return t('acpInstallPhasePreparing')
    case 'downloading': return t('acpInstallPhaseDownloading')
    case 'extracting': return t('acpInstallPhaseExtracting')
    case 'checking': return t('acpInstallPhaseChecking')
    case 'finalizing': return t('acpInstallPhaseFinalizing')
    default: return assertNever(progress.phase)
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
  const [source, setSource] = useState<AcpSource>('system')
  const [programs, setPrograms] = useState<readonly AcpProgramStatus[] | undefined>()
  const [versions, setVersions] = useState<Partial<Record<AcpProgram, string>>>({})
  const [loading, setLoading] = useState(true)
  const [fresh, setFresh] = useState(false)
  const [busy, setBusy] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [connectionInfo, setConnectionInfo] = useState<AcpConnectionInfo | undefined>()
  const [error, setError] = useState<ErrorKey | undefined>()
  const firstChoice = useRef<HTMLInputElement>(null)
  const mounted = useRef(false)
  const busyRef = useRef(false)
  const statusSequence = useRef(0)
  const installSequence = useRef(0)
  const statusLoaded = useRef(false)
  const statusRequest = useRef<AbortController | undefined>()
  const installRequest = useRef<AbortController | undefined>()
  const connectRequest = useRef<AbortController | undefined>()

  const loadStatus = useCallback(async (afterInstall = false): Promise<void> => {
    const token = ++statusSequence.current
    statusRequest.current?.abort()
    const controller = new AbortController()
    statusRequest.current = controller
    const initialLoad = !statusLoaded.current
    if (initialLoad) {
      setLoading(true)
      setFresh(false)
    }
    setError(undefined)
    try {
      const response = await fetch('/api/acp/status', { signal: controller.signal })
      const value = response.ok ? parseAcpStatusResponse(await readJson(response)) : undefined
      if (!mounted.current || token !== statusSequence.current) return
      if (value === undefined) {
        setError(afterInstall ? 'acpRefreshAfterInstallFailed' : 'acpStatusFailed')
        return
      }
      setPrograms(value)
      const connected = value.find(item => item.program === 'codex')?.connection
      if (connected?.state === 'connected') setSource(connected.source)
      setFresh(true)
      statusLoaded.current = true
    } catch {
      if (mounted.current && token === statusSequence.current && !controller.signal.aborted) {
        setError(afterInstall ? 'acpRefreshAfterInstallFailed' : 'acpStatusFailed')
      }
    } finally {
      if (mounted.current && token === statusSequence.current) setLoading(false)
      if (statusRequest.current === controller) statusRequest.current = undefined
    }
  }, [])

  useEffect(() => {
    mounted.current = true
    firstChoice.current?.focus()
    void loadStatus()
    return () => {
      mounted.current = false
      statusSequence.current += 1
      installSequence.current += 1
      statusRequest.current?.abort()
      installRequest.current?.abort()
      connectRequest.current?.abort()
      statusRequest.current = undefined
      installRequest.current = undefined
      connectRequest.current = undefined
    }
  }, [loadStatus])

  useEffect(() => {
    if (!fresh || loading || (!busy && programs?.some(item => item.operation === 'installing') !== true)) return
    const timer = setTimeout(() => { void loadStatus() }, REFRESH_INSTALLING_MS)
    return () => { clearTimeout(timer) }
  }, [busy, fresh, loadStatus, loading, programs])

  const current = programs?.find(item => item.program === program)
  const connectedVersion = current?.connection.state === 'connected' ? current.connection.version : undefined
  const savedVersion = versions[program]
  const version = current?.availableVersions.includes(savedVersion ?? '') === true
    ? savedVersion ?? '' : current?.availableVersions[0] ?? ''
  const alreadyInstalled = current?.managed.state === 'ready' && current.managed.version === version
  const installing = busy || current?.operation === 'installing'
  const systemAvailable = current?.system.state === 'installed'
  const managedSelectable = current?.managed.state !== 'unsupported' && current?.managed.state !== 'blocked'
  const selectedSource: AcpSource = source === 'system'
    ? systemAvailable ? 'system' : managedSelectable ? 'managed' : 'system'
    : managedSelectable ? 'managed' : systemAvailable ? 'system' : 'managed'
  // Host 状态在系统 CLI 存在时优先报告 system；用户选 managed 时仍需按所选来源判断按钮可用性。
  const selectedSourceReady = selectedSource === 'system'
    ? systemAvailable
    : current?.managed.state === 'ready'
  const canInstall = selectedSource === 'managed' && fresh && !loading && !installing && version !== '' && !alreadyInstalled
    && current !== undefined && (current.managed.state === 'ready' ? current.canUpgrade : current.canInstall)

  const canConnect = program === 'codex' && fresh && !loading && !installing && !connecting && selectedSourceReady
    && current?.connection.state === 'available'

  const connect = (): void => {
    if (!canConnect) return
    setConnecting(true)
    setError(undefined)
    const controller = new AbortController()
    connectRequest.current?.abort()
    connectRequest.current = controller
    const sourceForConnect = selectedSource
    void (async () => {
      try {
        const response = await fetch('/api/acp/connect', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ program: 'codex', source: sourceForConnect }), signal: controller.signal,
        })
        const result = response.ok ? parseAcpConnectResponse(await readJson(response)) : undefined
        if (!mounted.current || controller.signal.aborted) return
        if (result === undefined) {
          setError('acpConnectFailed')
          return
        }
        setConnectionInfo(result)
        await loadStatus()
      } catch {
        if (mounted.current && !controller.signal.aborted) setError('acpConnectFailed')
      } finally {
        if (connectRequest.current === controller) connectRequest.current = undefined
        if (mounted.current) setConnecting(false)
      }
    })()
  }

  const disconnect = (): void => {
    if (connecting || current?.connection.state !== 'connected') return
    setConnecting(true)
    setError(undefined)
    const controller = new AbortController()
    connectRequest.current?.abort()
    connectRequest.current = controller
    const target = program
    void (async () => {
      try {
        const response = await fetch('/api/acp/disconnect', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ program: target }), signal: controller.signal,
        })
        if (!mounted.current || controller.signal.aborted) return
        if (!response.ok) {
          setError('acpConnectFailed')
          return
        }
        setConnectionInfo(undefined)
        await loadStatus()
      } catch {
        if (mounted.current && !controller.signal.aborted) setError('acpConnectFailed')
      } finally {
        if (connectRequest.current === controller) connectRequest.current = undefined
        if (mounted.current) setConnecting(false)
      }
    })()
  }

  const install = (): void => {
    if (!canInstall || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError(undefined)
    const selectedProgram = program
    const selectedVersion = version
    const token = ++installSequence.current
    installRequest.current?.abort()
    const controller = new AbortController()
    installRequest.current = controller
    void (async () => {
      try {
        const response = await fetch('/api/acp/install', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ program: selectedProgram, version: selectedVersion }), signal: controller.signal,
        })
        const result = parseAcpInstallResponse(await readJson(response), selectedProgram)
        if (!mounted.current || token !== installSequence.current) return
        if (result !== 'ok' || !response.ok) {
          setError(result === undefined || result === 'ok' ? 'acpInstallFailed' : installError(result))
          return
        }
        await loadStatus(true)
      } catch {
        if (mounted.current && token === installSequence.current && !controller.signal.aborted) setError('acpInstallFailed')
      } finally {
        if (installRequest.current === controller) installRequest.current = undefined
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
                checked={program === item} onChange={() => { setProgram(item); setConnectionInfo(undefined); setError(undefined) }} />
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
        <fieldset className={styles.sourceField} disabled={busy}>
          <legend className={styles.label}>{t('acpSource')}</legend>
          <div className={styles.sourceGrid}>
            <label className={styles.source} data-selected={selectedSource === 'system' ? 'true' : undefined}>
              <input type="radio" name="acp-source" value="system" checked={selectedSource === 'system'}
                disabled={current.system.state !== 'installed'}
                onChange={() => { setSource('system'); setConnectionInfo(undefined); setError(undefined) }} />
              <span className={styles.sourceText}>
                <span className={styles.sourceName}>{t('acpSystemSource')}</span>
                <span className={styles.sourceStatus}>{systemText(current.system, t)}</span>
              </span>
            </label>
            <label className={styles.source} data-selected={selectedSource === 'managed' ? 'true' : undefined}>
              <input type="radio" name="acp-source" value="managed" checked={selectedSource === 'managed'}
                disabled={current.managed.state === 'unsupported' || current.managed.state === 'blocked'}
                onChange={() => { setSource('managed'); setConnectionInfo(undefined); setError(undefined) }} />
              <span className={styles.sourceText}>
                <span className={styles.sourceName}>{t('acpManagedSource')}</span>
                <span className={styles.sourceStatus}>{managedText(current.managed, t)}</span>
              </span>
            </label>
          </div>
        </fieldset>
        <dl className={styles.facts}>
          <div><dt>{t('acpSystemCli')}</dt><dd>{systemText(current.system, t)}</dd></div>
          <div><dt>{t('acpManagedCli')}</dt><dd>{managedText(current.managed, t)}</dd></div>
        </dl>
        {selectedSource === 'system' ? null : current.availableVersions.length > 0 ? <label className={styles.versionField}>
          <span className={styles.label}>{t('acpVersion')}</span>
          <span className={styles.selectWrap}>
            <select className={styles.selectInput} value={version} disabled={loading || installing || !fresh}
              onChange={(event) => { setVersions(previous => ({ ...previous, [program]: event.target.value })); setError(undefined) }}>
              {current.availableVersions.map(item => <option key={item} value={item}>{item}</option>)}
            </select>
            <IconChevronDownOutline14 size={14} className={styles.selectChevron} />
          </span>
        </label> : <p className={styles.hint}>{t('acpNoVersions')}</p>}
        {installing ? <div className={styles.installProgress} role="status">
          <div className={styles.installProgressMeta}>
            <span>{installPhaseText(current.progress, t)}</span>
            <span>{current.progress === null ? '' : `${String(current.progress.percent)}%`}</span>
          </div>
          <div className={styles.installProgressTrack} role="progressbar"
            aria-valuemin={0} aria-valuemax={100}
            {...current.progress === null ? {} : { 'aria-valuenow': current.progress.percent }}>
            <span className={styles.installProgressValue}
              style={{ width: `${String(current.progress?.percent ?? 12)}%` }} />
          </div>
        </div> : null}
        <div className={styles.connection}>
          <span className={styles.label}>{t('acpConnection')}</span>
          <p className={styles.hint}>{connectionText(current.connection, t)}</p>
          {connectedVersion === undefined ? null : <p className={styles.hint}>{t('acpChannelHint')}</p>}
          {connectionInfo?.program !== program || connectedVersion === undefined ? null : <p className={styles.hint}>
            {t('acpModelCount').replace('{count}', () => String(connectionInfo.models.length))}
          </p>}
        </div>
      </>}

      <div className={styles.actions}>
        <Button variant="outline" disabled={loading || busy} onClick={() => { void loadStatus() }}>{t('acpRefresh')}</Button>
        <div className={styles.primaryActions}>
          {/* 选择系统 CLI 时没有可执行动作：安装按钮只在应用托管版本来源出现。 */}
          {selectedSource === 'system' ? null : <Button variant="outline" disabled={!canInstall} onClick={install}>
            {installing ? installPhaseText(current?.progress ?? null, t)
              : alreadyInstalled ? t('acpCurrentVersion')
                : current?.managed.state === 'ready' ? t('acpSwitchVersion') : t('acpInstall')}
          </Button>}
          {connectedVersion === undefined ? null : <Button variant="outline" disabled={connecting} onClick={disconnect}>
            {t('acpDisconnect')}
          </Button>}
          <Button variant="primary" disabled={!canConnect} onClick={connect}>
            {connecting ? t('acpStatusLoading') : connectedVersion === undefined
              ? t('acpConnect') : t('acpConnected').replace('{version}', () => connectedVersion)}
          </Button>
        </div>
      </div>
    </div>
  )
}
