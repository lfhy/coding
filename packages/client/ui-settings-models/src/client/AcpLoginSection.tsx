/** 当前 ACP 配置的登录操作和本机登录状态。 */
import { useEffect, useRef, useState } from 'react'
import { Button } from 'coding-client-ui-primitives'
import { AcpLoginTerminal } from './AcpLoginTerminal.tsx'
import { parseAcpLoginState, type AcpLoginResult, type AcpLoginState, type AcpProgram } from './acp-protocol.ts'
import type { en } from './locales.ts'
import styles from './AcpConnectDialog.module.css'

type Translate = (key: keyof typeof en) => string
const resultKeys: Record<AcpLoginResult, keyof typeof en> = { completed: 'acpLoginCompleted', cancelled: 'acpLoginCancelled',
  timeout: 'acpLoginTimeout', failed: 'acpLoginFailed', busy: 'acpLoginBusy' }

interface Props {
  program: AcpProgram
  selection: string
  enabled: boolean
  prepared: boolean
  refresh: number
  onBusy: (active: boolean) => void
  t: Translate
}

function statusText(program: AcpProgram, state: AcpLoginState, t: Translate): string {
  if (state === 'unknown') return t(program === 'codex' ? 'acpCodexLoginUnknown' : 'acpOpenCodeLoginUnknown')
  if (program === 'codex') return t(state === 'configured' ? 'acpCodexLoggedIn' : 'acpCodexNotLoggedIn')
  return t(state === 'configured' ? 'acpOpenCodeLoggedIn' : 'acpOpenCodeNotLoggedIn')
}

/**
 * 管理所选配置的登录状态及终端，连接仍由外层弹窗提交。
 * @param props 程序选择、配置准备状态及忙碌回调。
 * @returns 当前登录状态、登录按钮与交互区域。
 */
export function AcpLoginSection({ program, selection, enabled, prepared, refresh, onBusy, t }: Props) {
  const [state, setState] = useState<AcpLoginState>('unknown')
  const [checking, setChecking] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [phase, setPhase] = useState<'idle' | 'starting' | 'running' | 'cancelling'>('idle')
  const [result, setResult] = useState<AcpLoginResult>()
  const signInButton = useRef<HTMLButtonElement>(null)
  const active = phase !== 'idle'

  useEffect(() => {
    if (!enabled || active || (!prepared && attempt === 0)) return
    const controller = new AbortController()
    setChecking(true)
    void (async () => {
      let value: AcpLoginState = 'unknown'
      try {
        const response = await fetch('/api/acp/login-status', { method: 'POST', headers: { 'content-type': 'application/json' },
          body: selection, signal: controller.signal })
        if (response.ok) value = parseAcpLoginState(await response.json(), program) ?? 'unknown'
      } catch { /* 登录检测失败不阻断用户已有的配置和连接。 */ }
      if (!controller.signal.aborted) { setState(value); setChecking(false) }
    })()
    return () => { controller.abort() }
  }, [program, selection, enabled, active, prepared, refresh, attempt])

  useEffect(() => { if (result && !active) signInButton.current?.focus() }, [result, active])

  const finish = (value: AcpLoginResult): void => {
    setPhase('idle')
    setResult(value)
    setAttempt(previous => previous + 1)
    onBusy(false)
  }
  const checkingNow = checking && enabled && !active
  const text = active ? t(phase === 'starting' ? 'acpLoginStarting' : phase === 'cancelling' ? 'acpLoginCancelling' : 'acpLoginRunning')
    : checkingNow ? t('acpLoginChecking') : statusText(program, state, t)
  const failure = result === 'failed' || result === 'timeout' || result === 'busy'

  return <section className={styles.loginSection} aria-label={t('acpLoginStatus')}>
    <div className={styles.loginRow}>
      <div className={styles.connection}>
        <span className={styles.label}>{t('acpLoginStatus')}</span>
        <p className={styles.hint} role="status">{text}</p>
      </div>
      <div className={styles.primaryActions}>
        {active ? <Button variant="outline" disabled={phase === 'cancelling'} onClick={() => { setPhase('cancelling') }}>
          {t('acpLoginCancel')}
        </Button> : <>
          <Button variant="outline" disabled={!enabled || checkingNow} onClick={() => { setAttempt(value => value + 1) }}>
            {t('acpCheckLogin')}
          </Button>
          <Button ref={signInButton} variant="outline" disabled={!enabled} onClick={() => {
            setPhase('starting'); setResult(undefined); onBusy(true)
          }}>{t(program === 'opencode' ? 'acpOpenCodeSignIn' : state === 'configured' ? 'acpSignInAgain' : 'acpCodexSignIn')}</Button>
        </>}
      </div>
    </div>
    {active ? <>
      <p className={styles.hint}>{t(program === 'codex' ? 'acpCodexLoginHint' : 'acpOpenCodeLoginHint')}</p>
      <AcpLoginTerminal selection={selection} label={t('acpLoginTerminal')} cancelling={phase === 'cancelling'}
        onReady={() => { setPhase(previous => previous === 'cancelling' ? previous : 'running') }} onFinish={finish} />
    </> : result ? <p className={failure ? styles.error : styles.hint}
      role={failure ? 'alert' : 'status'}>{t(resultKeys[result])}</p> : null}
  </section>
}
