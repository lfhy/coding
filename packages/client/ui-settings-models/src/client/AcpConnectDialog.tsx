/** ACP 程序检测与受管版本安装；连接可用性由 Host 的安全状态决定。 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { IconChevronDownOutline14 } from 'coding-client-ui-icons'
import { Button, Modal } from 'coding-client-ui-primitives'
import {
  parseAcpConnectResponse,
  parseAcpDisconnectResponse,
  parseAcpInstallResponse,
  parseAcpStatusResponse,
  parseAcpVersionsResponse,
} from './acp-protocol.ts'
import { AcpProfileFields, type AcpDirectories } from './AcpProfileFields.tsx'
import { AcpLoginSection } from './AcpLoginSection.tsx'
import type { AcpProfile, AcpProgram, AcpProgramStatus } from './acp-protocol.ts'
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
    case 'available': return t('acpAvailable')
    case 'connected': return t('acpConnected').replace('{version}', () => connection.version)
    case 'blocked': return connection.reason === 'codex-adapter-unverified' ? t('acpCodexBlocked') : t('acpCliUnavailable')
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

/** 本机检测和网络查询彼此独立，切换程序时丢弃过期回执。 */
function useOfficialVersions(program: AcpProgram, enabled: boolean, refresh: number) {
  const [last, setLast] = useState<{ program: AcpProgram; refresh: number; values: readonly string[] }>()
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    const url = '/api/acp/versions?program=' + program + (refresh === 0 ? '' : '&refresh=1')
    void (async () => {
      let values: readonly string[] = []
      try {
        const response = await fetch(url, { signal: controller.signal })
        if (response.ok) values = parseAcpVersionsResponse(await readJson(response), program) ?? []
      } catch { /* 网络不可用时保留本机操作。 */ }
      if (!controller.signal.aborted) setLast({ program, refresh, values })
    })()
    return () => { controller.abort() }
  }, [program, enabled, refresh])
  return last?.program === program && last.refresh === refresh ? last.values : undefined
}

/**
 * 读取 Host 的程序状态并提交受管安装；关闭后不推断后台操作已经取消。
 * @param props 本地化文案、进入管理页的程序和本地目录操作。
 * @returns ACP 选择、版本和操作视图。
 */
export function AcpConnectDialog({ t, initialProgram, directories, onClose }: {
  t: Translate
  initialProgram: AcpProgram
  directories: AcpDirectories | undefined
  onClose: () => void
}): ReactNode {
  const [program, setProgram] = useState<AcpProgram>(initialProgram)
  const [sources, setSources] = useState<Partial<Record<AcpProgram, AcpSource>>>({})
  const [profiles, setProfiles] = useState<Partial<Record<AcpProgram, AcpProfile>>>({})
  const [customVersions, setCustomVersions] = useState<Partial<Record<AcpProgram, string>>>({})
  const [programs, setPrograms] = useState<readonly AcpProgramStatus[] | undefined>()
  const [refreshes, setRefreshes] = useState<Partial<Record<AcpProgram, number>>>({})
  const [versions, setVersions] = useState<Partial<Record<AcpProgram, string>>>({})
  const [loading, setLoading] = useState(true)
  const [fresh, setFresh] = useState(false)
  const [busy, setBusy] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [editingProfile, setEditingProfile] = useState(false)
  const [loggingIn, setLoggingIn] = useState(false)
  const [preparedProfile, setPreparedProfile] = useState<string>()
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
      const response = await fetch('/api/acp/status?local=1', { signal: controller.signal })
      const value = response.ok ? parseAcpStatusResponse(await readJson(response)) : undefined
      if (!mounted.current || token !== statusSequence.current) return
      if (value === undefined) {
        setError(afterInstall ? 'acpRefreshAfterInstallFailed' : 'acpStatusFailed')
        return
      }
      setPrograms(value)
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
  const checkOnline = current !== undefined && current.availableVersions.length === 0
    && current.managed.state !== 'unsupported' && current.managed.state !== 'blocked'
  const latest = useOfficialVersions(program, checkOnline, refreshes[program] ?? 0)
  const availableVersions = checkOnline ? latest ?? [] : current?.availableVersions ?? []
  const checkingVersions = checkOnline && latest === undefined
  const connected = current?.connection.state === 'connected' ? current.connection : undefined
  const profile = profiles[program] ?? connected?.profile ?? { kind: 'default' as const }
  const savedVersion = versions[program]
  const exact = savedVersion === 'exact'
  const version = exact ? customVersions[program] ?? '' : availableVersions.includes(savedVersion ?? '')
    ? savedVersion ?? '' : availableVersions[0] ?? ''
  const alreadyInstalled = current?.managed.state === 'ready' && current.managed.version === version
  const installing = busy || current?.operation === 'installing'
  const systemAvailable = current?.system.state === 'installed'
  const managedSelectable = current?.managed.state !== 'unsupported' && current?.managed.state !== 'blocked'
  const selectedSource = sources[program] ?? connected?.source ?? (systemAvailable || !managedSelectable ? 'system' : 'managed')
  const selectedSourceReady = selectedSource === 'system' ? systemAvailable : current?.managed.state === 'ready'
  const validVersion = exact ? /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u.test(version) : version !== ''
  const selection = JSON.stringify({ program, source: selectedSource, profile })
  const profileKey = JSON.stringify({ program, profile })
  const profileValid = profile.kind !== 'directory' || profile.directory.startsWith('/')
  const changing = connecting || editingProfile || loggingIn
  const canLogin = fresh && !loading && !installing && !connecting && !editingProfile && selectedSourceReady && profileValid
  const canInstall = selectedSource === 'managed' && fresh && !loading && !installing && !changing && validVersion
    && !alreadyInstalled && current !== undefined && (current.canUpgrade || current.canInstall)
  const canConnect = fresh && !loading && !installing && !changing && selectedSourceReady
    && current?.connection.state !== 'blocked' && profileValid
  const changed = connected !== undefined && (connected.source !== selectedSource || connected.profile.kind !== profile.kind
    || (profile.kind === 'directory' && connected.profile.kind === 'directory' && profile.directory !== connected.profile.directory))
  const setSource = (source: AcpSource): void => {
    setSources(previous => ({ ...previous, [program]: source }))
    setError(undefined)
  }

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
          body: JSON.stringify({ program, source: sourceForConnect,
            ...profile.kind === 'default' ? {} : { profile } }), signal: controller.signal,
        })
        const result = response.ok ? parseAcpConnectResponse(await readJson(response)) : undefined
        if (!mounted.current || controller.signal.aborted) return
        if (result?.program !== program || result.source !== sourceForConnect) {
          setError('acpConnectFailed')
          return
        }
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
    if (changing || current?.connection.state !== 'connected') return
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
        if (!response.ok || !parseAcpDisconnectResponse(await readJson(response))) {
          setError('acpConnectFailed')
          return
        }
        setSources(previous => ({ ...previous, [program]: selectedSource }))
        setProfiles(previous => ({ ...previous, [program]: profile }))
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
          body: JSON.stringify({ program: selectedProgram, version: selectedVersion, ...exact ? { exact: true } : {} }),
          signal: controller.signal,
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

  const actions = <div className={styles.actions}>
    {loggingIn ? null : <Button variant="outline" disabled={loading || busy || changing}
      onClick={() => {
        setRefreshes(previous => ({ ...previous, [program]: (previous[program] ?? 0) + 1 }))
        void loadStatus()
      }}>{t('acpRefresh')}</Button>}
    <div className={styles.primaryActions}>
      {loggingIn || selectedSource === 'system' ? null : <Button variant="outline" disabled={!canInstall} onClick={install}>
        {installing ? installPhaseText(current?.progress ?? null, t)
          : alreadyInstalled ? t('acpCurrentVersion')
            : current?.managed.state === 'ready' ? t('acpSwitchVersion') : t('acpInstall')}
      </Button>}
      {connected && !loggingIn ? <Button variant="outline" disabled={changing || installing} onClick={disconnect}>
        {t('acpDisconnect')}
      </Button> : null}
      <Button variant="primary" disabled={!canConnect} onClick={connect}>
        {connecting ? t('acpConnecting') : t(connected ? changed ? 'acpApply' : 'acpReload' : 'acpConnect')}
      </Button>
    </div>
  </div>

  return <Modal open trapFocus onClose={onClose} title={t('acpConnect')} closeLabel={t('close')} description={loggingIn ? '' : t('acpDescription')}
    className={styles.dialog as string} contentClassName={styles.dialogContent as string} footer={actions}>
    <div className={styles.root}>
      <div className={styles.setup} hidden={loggingIn}>
        <fieldset className={styles.programs} disabled={busy || changing}>
          <legend className={styles.label}>{t('acpProgram')}</legend>
          <div className={styles.programGrid}>
            {PROGRAMS.map((item) => {
              const status = programs?.find(entry => entry.program === item)
              return <label key={item} className={styles.program} data-selected={program === item ? 'true' : undefined}>
                <input ref={item === initialProgram ? firstChoice : undefined} type="radio" name="acp-program" value={item}
                  checked={program === item} onChange={() => { setProgram(item); setError(undefined) }} />
                <span className={styles.programText}>
                  <span className={styles.programName}>{PROGRAM_LABELS[item]}</span>
                  {status === undefined ? null : <span className={styles.programStatus}>{status.connection.state === 'connected'
                    ? connectionText(status.connection, t) : status.managed.state === 'ready'
                      ? managedText(status.managed, t) : systemText(status.system, t)}</span>}
                </span>
              </label>
            })}
          </div>
        </fieldset>

        {loading ? <p className={styles.hint} role="status">{t('acpStatusLoading')}</p> : null}
        {error === undefined ? null : <p className={styles.error} role="alert">{t(error)}</p>}

        {current === undefined ? null : <>
          <fieldset className={styles.sourceField} disabled={installing || changing}>
            <legend className={styles.label}>{t('acpSource')}</legend>
            <div className={styles.sourceGrid}>
              <label className={styles.source} data-selected={selectedSource === 'system' ? 'true' : undefined}>
                <input type="radio" name="acp-source" value="system" checked={selectedSource === 'system'}
                  disabled={current.system.state !== 'installed'}
                  onChange={() => { setSource('system') }} />
                <span className={styles.sourceText}>
                  <span className={styles.sourceName}>{t('acpSystemSource')}</span>
                  <span className={styles.sourceStatus}>{systemText(current.system, t)}</span>
                </span>
              </label>
              <label className={styles.source} data-selected={selectedSource === 'managed' ? 'true' : undefined}>
                <input type="radio" name="acp-source" value="managed" checked={selectedSource === 'managed'}
                  disabled={current.managed.state === 'unsupported' || current.managed.state === 'blocked'}
                  onChange={() => { setSource('managed') }} />
                <span className={styles.sourceText}>
                  <span className={styles.sourceName}>{t('acpManagedSource')}</span>
                  <span className={styles.sourceStatus}>{managedText(current.managed, t)}</span>
                </span>
              </label>
            </div>
          </fieldset>
          {checkingVersions && !exact ? <p role="status" className={styles.hint}>{t('acpCheckingVersions')}</p> : null}
          {selectedSource === 'system' && availableVersions[0] ? <div className={styles.connection}>
            <p className={styles.label}>{t('acpLatest').replace('{version}', availableVersions[0])}</p>
            <p className={styles.hint}>{t('acpSystemHint')}</p>
          </div> : null}
          {checkOnline && !checkingVersions && !availableVersions.length
            ? <p className={styles.hint}>{t('acpNoVersions')}</p> : null}
          {selectedSource === 'managed' && managedSelectable && (!checkingVersions || exact) ? <div className={styles.versionField}>
            <label className={styles.versionField}>
              <span className={styles.label}>{t('acpVersion')}</span>
              <span className={styles.selectWrap}>
                <select className={styles.selectInput} value={exact ? 'exact' : version}
                  disabled={loading || installing || changing || !fresh}
                  onChange={(event) => {
                    const value = event.target.value
                    setVersions(previous => ({ ...previous, [program]: value }))
                    setError(undefined)
                  }}>
                  {availableVersions.length ? null : <option value="" disabled>{t('acpSourceUnavailable')}</option>}
                  {availableVersions.map((item, index) => <option key={item} value={item}>
                    {index === 0 ? t('acpLatest').replace('{version}', item) : item}
                  </option>)}
                  <option value="exact">{t('acpExact')}</option>
                </select>
                <IconChevronDownOutline14 size={14} className={styles.selectChevron} />
              </span>
            </label>
            {exact ? <>
              <input value={version} className={styles.textInput} aria-label={t('acpExactVersion')} autoComplete="off"
                disabled={installing || changing} maxLength={64} placeholder="1.2.3" onChange={(event) => {
                  const value = event.target.value.trim()
                  setCustomVersions(previous => ({ ...previous, [program]: value }))
                  setError(undefined)
                }} />
              <p className={styles.hint}>{t('acpExactHint')}</p>
            </> : null}
          </div> : null}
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
          <AcpProfileFields key={program} program={program} profile={profile} directories={directories}
            disabled={installing || connecting || loggingIn} onBusy={setEditingProfile} t={t}
            onPrepared={() => { setPreparedProfile(profileKey) }} onChange={(value) => {
              setProfiles(previous => ({ ...previous, [program]: value }))
              setPreparedProfile(undefined)
              setError(undefined)
            }} />
        </>}
      </div>

      {current === undefined ? null : <>
        {loggingIn ? <p className={styles.loginContext}>{PROGRAM_LABELS[program]} · {t(selectedSource === 'system' ? 'acpSystemSource' : 'acpManagedSource')} · {t(
          profile.kind === 'default' ? 'acpUserProfile' : profile.kind === 'directory' ? 'acpDirectoryProfile' : 'acpIsolatedProfile')}</p> : null}
        <AcpLoginSection key={selection} program={program} selection={selection} enabled={canLogin}
          prepared={profile.kind === 'default' || preparedProfile === profileKey || (connected !== undefined && !changed)}
          refresh={refreshes[program] ?? 0} onBusy={(active) => {
            if (active) {
              setSources(previous => ({ ...previous, [program]: selectedSource }))
              setProfiles(previous => ({ ...previous, [program]: profile }))
              setError(undefined)
            }
            setLoggingIn(active)
          }} t={t} />
        <div className={styles.connection} role="status">
          <span className={styles.label}>{t('acpConnection')}</span>
          <p className={styles.hint}>{loggingIn ? t('acpConnectAfterLogin') : connectionText(current.connection, t)}</p>
          {connected && !loggingIn ? <>
            <p className={styles.hint}>{t('acpModelCount').replace('{count}', String(connected.modelCount))}</p>
            <p className={styles.hint}>{t(changed ? 'acpChangeHint' : 'acpChannelHint')}</p>
          </> : null}
        </div>
      </>}

    </div>
  </Modal>
}
