/**
 * 「登录渠道」向导：先填基础信息，再在内置浏览器里登录控制台，
 * 最后确认分组与模型并创建渠道。
 *
 * 向导不持有任何持久状态：登录态探测、key 创建与模型目录都在 Host 侧，
 * 渠道 profile、推理 key 与控制台会话只在用户确认创建时才落盘。
 */

import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { IApiClient, SettingsNamespaceView } from 'coding-api-remotes/client'
import { IconChevronDownOutline14 } from 'coding-client-ui-icons'
import { Menu } from 'coding-client-ui-primitives'
import { ChannelLoginBrowser } from './ChannelLoginBrowser.tsx'
import { generateChannelId } from './channel-id.ts'
import { EditorFooter } from './EditorFooter.tsx'
import { autoModelName } from './model-editor-helpers.ts'
import { deriveKeyRef, messageOf } from './store.ts'
import type { SettingsSchemaOperations } from './schema-operations.ts'
import type { en } from './locales.ts'
import styles from './ModelsSection.module.css'

/** 支持控制台登录的网关种类。 */
type GatewayKind = 'new-api' | 'sub2api'

/** 控制台会话凭据；按用户要求明文保存。 */
interface ConsoleSession {
  kind: GatewayKind
  baseUrl: string
  accessToken: string
  refreshToken: string
  /** v1 系分支的浏览器会话 cookie；有它时 Host 侧不再用 Bearer。 */
  sessionCookie?: string
  accessExpiresAt?: number
  userId?: number
  username?: string
}

/** key 可绑定的一个分组。 */
interface ConsoleGroup {
  id: string
  name: string
  description?: string
}

/** 一次控制台登录的结果。 */
interface LoginResult {
  session: ConsoleSession
  key: { id: string; secret: string; name: string; group?: string }
  groups: readonly ConsoleGroup[]
  models: readonly string[]
  group?: string
}

/** 两种网关在界面上的名称。 */
/**
 * 控制台类型选项：New API 的两代分支鉴权方式不同，直接让用户选版本，
 * 比选一个笼统的「New API」再自动猜要明确。
 */
type GatewayChoice = 'auto' | 'new-api-v1' | 'new-api-v2' | 'sub2api'

const GATEWAY_LABELS: Readonly<Record<GatewayChoice, string>> = {
  // 默认不挑网关也不挑版本：Host 依次试 New API V2、V1、Sub2API，第一个成功的就是它。
  auto: '自动检测',
  'new-api-v1': 'New API V1',
  'new-api-v2': 'New API V2',
  sub2api: 'Sub2API',
}

/** 选项对应的网关种类与分支版本；`auto` 交给 Host 逐个试。 */
function gatewayOf(choice: GatewayChoice): { kind: GatewayKind | 'auto'; apiVersion?: 'v1' | 'v2' } {
  if (choice === 'auto') return { kind: 'auto' }
  if (choice === 'sub2api') return { kind: 'sub2api' }
  return { kind: 'new-api', apiVersion: choice === 'new-api-v1' ? 'v1' : 'v2' }
}

/** 渠道 profile 写入的设置分节。 */
const NS = 'llm-pi-ai'

/** 探测登录态的轮询间隔（毫秒）；用户扫码与二次验证都要时间。 */
const PROBE_INTERVAL_MS = 1500

/** 一次读取失败后，隔多久才允许再读一次；失败多半是控制台暂时没准备好。 */
const PROVISION_RETRY_MS = 15_000

/** 渠道名称长度上限，与添加渠道表单一致。 */
const MAX_CHANNEL_NAME_LENGTH = 64

/** 登录向导的属性。 */
export interface ChannelLoginDialogProps {
  /** 全部已占用路由，用于生成不冲突的路由 ID。 */
  taken: readonly string[]
  /** 打开时的设置 revision；之后的并发改动必须拒绝创建。 */
  revision: number
  /** 设置与凭据写入接口。 */
  api: Pick<IApiClient, 'settings' | 'credentials'>
  /** 分区文案。 */
  t: (key: keyof typeof en) => string
  /** 设置只读时禁止写入。 */
  readOnly: boolean
  /** 读取设置镜像中精确路径的操作。 */
  schema?: SettingsSchemaOperations
  /** 关闭向导；渠道已创建时返回其路由 ID。 */
  onClose: (changed: boolean, provider?: string) => void | Promise<void>
  /** 渠道 profile 已提交时折入共享设置镜像。 */
  onSettingsCommitted?: (view: SettingsNamespaceView, provider: string) => void
  /** 提交开始和结束时同步上报；外层关闭路径据此拒绝中途卸载。 */
  onBusyChange?: (busy: boolean) => void
}

/** 读取 JSON 响应体；非 JSON 时按失败处理。 */
async function readJson(response: Response): Promise<unknown> {
  try { return await response.json() as unknown } catch { return undefined }
}

/** 取对象字段。 */
function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined
}

/** 调用一个登录端点；网络失败与业务失败都折成一句可展示的诊断。 */
async function call(path: string, body: unknown, failure: string): Promise<{ ok: true; value: unknown } | { ok: false; message: string }> {
  try {
    const response = await fetch(path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    const payload = recordOf(await readJson(response))
    if (payload === undefined) return { ok: false, message: failure }
    if (payload.ok !== true) return { ok: false, message: failure }
    return { ok: true, value: payload.value }
  } catch (error) {
    return { ok: false, message: messageOf(error) }
  }
}

/** 把 Host 返回的登录结果收敛成向导需要的形状；形状不对时返回 undefined。 */
function loginResultOf(value: unknown): LoginResult | undefined {
  const raw = recordOf(value)
  const session = recordOf(raw?.session)
  const key = recordOf(raw?.key)
  if (raw === undefined || session === undefined || key === undefined) return undefined
  if ((session.kind !== 'new-api' && session.kind !== 'sub2api')
    || typeof session.baseUrl !== 'string' || typeof session.accessToken !== 'string'
    || typeof session.refreshToken !== 'string'
    || typeof key.id !== 'string' || typeof key.secret !== 'string' || typeof key.name !== 'string') return undefined
  const groups = Array.isArray(raw.groups) ? raw.groups.flatMap((entry: unknown) => {
    const group = recordOf(entry)
    if (group === undefined || typeof group.id !== 'string' || typeof group.name !== 'string') return []
    const description = typeof group.description === 'string' ? group.description : undefined
    return [{ id: group.id, name: group.name, ...description === undefined ? {} : { description } }]
  }) : []
  const models = Array.isArray(raw.models) ? raw.models.filter((id: unknown): id is string => typeof id === 'string') : []
  return {
    session: {
      kind: session.kind,
      baseUrl: session.baseUrl,
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      ...typeof session.sessionCookie === 'string' && session.sessionCookie.length > 0
        ? { sessionCookie: session.sessionCookie } : {},
      ...typeof session.accessExpiresAt === 'number' ? { accessExpiresAt: session.accessExpiresAt } : {},
      ...typeof session.userId === 'number' ? { userId: session.userId } : {},
      ...typeof session.username === 'string' ? { username: session.username } : {},
    },
    key: {
      id: key.id, secret: key.secret, name: key.name,
      ...typeof key.group === 'string' ? { group: key.group } : {},
    },
    groups,
    models,
    ...typeof raw.group === 'string' ? { group: raw.group } : {},
  }
}

/**
 * 绘制登录渠道向导。
 * @param props - 已占用路由、写入接口与呈现配置。
 * @returns 三步向导：基础信息、内嵌登录、确认创建。
 */
export function ChannelLoginDialog(props: ChannelLoginDialogProps): ReactNode {
  const { api, t } = props
  const [openedAt] = useState(() => props.revision)
  const [route] = useState(() => generateChannelId(props.taken))
  const [step, setStep] = useState<'info' | 'login' | 'manual' | 'confirm'>('info')
  const [displayName, setDisplayName] = useState('')
  const [choice, setChoice] = useState<GatewayChoice>('auto')
  const { kind, apiVersion } = gatewayOf(choice)
  const [baseUrl, setBaseUrl] = useState('')
  const [gatewayOpen, setGatewayOpen] = useState(false)
  const [browserSessionId, setBrowserSessionId] = useState<string | null>(null)
  const [waiting, setWaiting] = useState(false)
  const [result, setResult] = useState<LoginResult | null>(null)
  const [group, setGroup] = useState<string | undefined>(undefined)
  const [groupOpen, setGroupOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | undefined>(undefined)
  const nameRef = useRef<HTMLInputElement>(null)
  const gatewayTrigger = useRef<HTMLButtonElement>(null)
  const groupTrigger = useRef<HTMLButtonElement>(null)
  const submitting = useRef(false)
  const profileCommitted = useRef(false)
  /** 上一次读取会话与建 key 的时刻；用来给出重试间隔，避免连续撞击控制台。 */
  const lastProvisionAt = useRef(0)
  /** 自动读取连续失败的次数；控制台一直不就绪时停止自动尝试，交给用户手动确认。 */
  const provisionFailures = useRef(0)

  useEffect(() => { nameRef.current?.focus() }, [])

  const nameValue = displayName.trim()
  const nameInvalid = nameValue.length === 0 || nameValue.length > MAX_CHANNEL_NAME_LENGTH
  const routeTaken = !profileCommitted.current && props.taken.includes(route)
  const [manualUserId, setManualUserId] = useState('')
  const [manualToken, setManualToken] = useState('')
  const [manualCookie, setManualCookie] = useState('')
  const manualUserIdValue = /^\d+$/u.test(manualUserId.trim()) ? Number(manualUserId.trim()) : undefined
  // 手动模式按选定的版本校验：V1 只认会话 cookie + 用户 id，V2 与 Sub2API 认访问令牌。
  const manualReady = choice === 'new-api-v1'
    ? manualCookie.trim().length > 0 && manualUserIdValue !== undefined
    // 自动检测与 V2 / Sub2API：访问令牌，或会话 cookie 加用户 id。
    : manualToken.trim().length > 0
      || (manualCookie.trim().length > 0 && manualUserIdValue !== undefined)
  const infoReady = !nameInvalid && baseUrl.trim().length > 0 && !routeTaken

  /**
   * 手动填认证：不打开浏览器，直接把这组信息交给 Host 验证并建 key。
   *
   * 验证通过后与浏览器登录走同一条路：进入分组与模型步骤。
   */
  const submitManual = async (): Promise<void> => {
    if (!infoReady || !manualReady || busy) return
    setBusy(true)
    setFailure(undefined)
    try {
      const credentials = {
        ...manualToken.trim().length === 0 ? {} : { accessToken: manualToken.trim() },
        ...manualCookie.trim().length === 0 ? {} : { sessionCookie: manualCookie.trim() },
        ...manualUserIdValue === undefined ? {} : { userId: manualUserIdValue },
      }
      const provisioned = await call('/api/channel-login/provision',
        { kind, baseUrl: baseUrl.trim(), credentials, ...apiVersion === undefined ? {} : { apiVersion } },
        t('loginManualFailed'))
      if (!provisioned.ok) { setFailure(provisioned.message); return }
      const parsed = loginResultOf(provisioned.value)
      if (parsed === undefined) { setFailure(t('loginManualFailed')); return }
      setResult(parsed)
      setGroup(parsed.group ?? parsed.groups[0]?.id)
      setStep('confirm')
    } finally { setBusy(false) }
  }

  /** 打开控制台登录页并进入第二步。 */
  const openConsole = async (): Promise<void> => {
    if (!infoReady || busy) return
    setBusy(true)
    setFailure(undefined)
    try {
      const opened = await call('/api/channel-login/open', { baseUrl: baseUrl.trim() }, t('loginOpenFailed'))
      if (!opened.ok) { setFailure(opened.message); return }
      const value = recordOf(opened.value)
      if (typeof value?.sessionId !== 'string') { setFailure(t('loginOpenFailed')); return }
      setBrowserSessionId(value.sessionId)
      setWaiting(true)
      setStep('login')
    } finally { setBusy(false) }
  }

  /**
   * 用户主动点「我已登录」时的一次读取。
   *
   * 自动判断读的是页面里现成的痕迹，而改造过的控制台可能不写那类标记（自定义构建、
   * 换了存储键、或者页面本来就停在登录页），所以这里给一条不依赖痕迹的路径：
   * 停止轮询，直接按当前登录态读一次会话。读不到就继续等，不把它当失败。
   */
  const confirmSignedIn = async (): Promise<void> => {
    if (busy || result !== null) return
    // 手动确认是用户的明确意图：重置自动重试的计数，让它重新有机会。
    provisionFailures.current = 0
    // 先停轮询：手动读取会交换一次凭证，同一份凭据不能同时被两处兑换。
    setWaiting(false)
    setBusy(true)
    setFailure(undefined)
    try {
      const provisioned = await call('/api/channel-login/provision',
        { kind, baseUrl: baseUrl.trim(), ...apiVersion === undefined ? {} : { apiVersion } },
        t('loginProvisionFailed'))
      if (provisioned.ok) {
        const parsed = loginResultOf(provisioned.value)
        if (parsed !== undefined) {
          setResult(parsed)
          setGroup(parsed.group ?? parsed.groups[0]?.id)
          setFailure(undefined)
          setStep('confirm')
          return
        }
        setFailure(t('loginProvisionFailed'))
        return
      }
      // 控制台那边还没认出来：提示一句并继续等，用户可以再点一次。
      setFailure(t('loginNotYet'))
      setWaiting(true)
    } finally { setBusy(false) }
  }

  // 登录页开着时轮询登录态：用户扫码、输密码或过二次验证都要时间。
  useEffect(() => {
    if (step !== 'login' || !waiting) return
    const lifecycle = { stopped: false }
    let timer: ReturnType<typeof setTimeout> | null = null
    // 读生命周期要走函数：跨 await 之后 TS 的控制流收窄会认为它仍停在旧值。
    const alive = (): boolean => !lifecycle.stopped
    const poll = async (): Promise<void> => {
      // 轮询只问「看起来登录了吗」，不交换任何凭证：两种网关都对续期接口限流，
      // 把凭证交换放进轮询会在半分钟内把刚完成的登录打成 429。
      const probed = await call('/api/channel-login/probe',
        { kind, baseUrl: baseUrl.trim(), ...apiVersion === undefined ? {} : { apiVersion } },
        t('loginProbeFailed'))
      if (!alive()) return
      const ready = probed.ok ? recordOf(probed.value)?.ready === true : false
      // 读取失败后等一会儿再试：控制台可能刚完成登录，接口还没准备好。连续失败
      // 几次就停下来——自动重试只是兜底，不该把控制台的限流额度耗光。
      if (ready && provisionFailures.current < 3
        && Date.now() - lastProvisionAt.current >= PROVISION_RETRY_MS) {
        lastProvisionAt.current = Date.now()
        // 确认之后再一次性读会话并建 key：这一步才消耗凭据，且只做一次。
        const provisioned = await call('/api/channel-login/provision',
          { kind, baseUrl: baseUrl.trim(), ...apiVersion === undefined ? {} : { apiVersion } },
          t('loginProvisionFailed'))
        if (!alive()) return
        if (provisioned.ok) {
          const parsed = loginResultOf(provisioned.value)
          if (parsed !== undefined) {
            setResult(parsed)
            setGroup(parsed.group ?? parsed.groups[0]?.id)
            // 之前手动确认留下的「还没识别到」在这时候已经过时了。
            setFailure(undefined)
            setWaiting(false)
            setStep('confirm')
            return
          }
          setFailure(t('loginProvisionFailed'))
          return
        }
        // 读取失败：提示一次并继续轮询，恢复后会自动进入下一步，不必让用户重进向导。
        provisionFailures.current += 1
        setFailure(provisioned.message)
      }
      if (alive()) timer = setTimeout(() => { void poll() }, PROBE_INTERVAL_MS)
    }
    void poll()
    return () => {
      lifecycle.stopped = true
      if (timer !== null) clearTimeout(timer)
    }
  }, [step, waiting, kind, apiVersion, baseUrl, t])

  /** 切换分组：改绑网关上的 key 并重拉该分组的模型目录。 */
  const rebind = async (next: string): Promise<void> => {
    setGroup(next)
    if (result === null || busy) return
    setBusy(true)
    setFailure(undefined)
    try {
      const rebound = await call('/api/channel-login/models', { session: result.session, key: result.key, group: next }, t('loginGroupFailed'))
      if (!rebound.ok) { setFailure(rebound.message); return }
      const value = recordOf(rebound.value)
      const key = recordOf(value?.key)
      const models = Array.isArray(value?.models) ? value.models.filter((id: unknown): id is string => typeof id === 'string') : []
      if (key === undefined || typeof key.id !== 'string' || typeof key.secret !== 'string') {
        setFailure(t('loginGroupFailed'))
        return
      }
      // 分组要一起更新到 key 上：创建记录时用的就是它。
      setResult({ ...result, key: { ...result.key, id: key.id, secret: key.secret, group: next }, models, group: next })
    } finally { setBusy(false) }
  }

  /** 写入渠道 profile、推理 key 与控制台会话。 */
  const create = async (): Promise<void> => {
    if (result === null || busy || submitting.current || props.readOnly) return
    submitting.current = true
    props.onBusyChange?.(true)
    setBusy(true)
    setFailure(undefined)
    const keyRef = deriveKeyRef(route)
    try {
      if (!profileCommitted.current) {
        const profile = {
          displayName: nameValue,
          apiKeyEnv: keyRef,
          baseURL: `${result.session.baseUrl}/v1`,
          // 一并写上可读的显示名称，渠道详情里的模型目录不再是空的一列。
          models: result.models.map(id => ({ id, name: autoModelName(id) })),
        }
        const response = await api.settings.mutate({
          ns: NS,
          ops: [{ op: 'set', path: ['providers', route], value: profile }],
          expectedRevision: openedAt,
        })
        if (!response.result.ok) { setFailure(response.result.error.message); return }
        profileCommitted.current = true
        props.onSettingsCommitted?.(response.result.value, route)
      }
      const stored = await api.credentials.set({ ref: keyRef, value: result.key.secret })
      if (!stored.result.ok) { setFailure(stored.result.error.message); return }
      // 渠道与凭据都落盘后才记控制台会话：后台续期与分组切换都靠这条记录。
      await call('/api/channel-login/remember', {
        route, session: result.session, key: result.key, credentialRef: keyRef,
      }, t('loginRememberFailed'))
      await props.onClose(true, route)
    } catch (error) {
      setFailure(messageOf(error))
    } finally {
      submitting.current = false
      props.onBusyChange?.(false)
      setBusy(false)
    }
  }

  const gatewayLabel = GATEWAY_LABELS[choice]
  const groupLabel = result?.groups.find(entry => entry.id === group)?.name ?? t('loginGroupNone')

  return (
    <div className={styles['customChannelForm']}>
      <div className={styles['customChannelTabs']} role="tablist" aria-label={t('loginSteps')}>
        {(['info', 'login', 'confirm'] as const).map((entry, index) => {
          const current = entry === step || (entry === 'login' && step === 'manual')
          // 手动填认证与浏览器登录是同一个步骤的两种做法，标签跟着当前做法走。
          const label = entry === 'info' ? 'loginStepInfo'
            : entry === 'login' ? (step === 'manual' ? 'loginStepManual' : 'loginStepLogin')
              : 'loginStepConfirm'
          return (
            <button key={entry} type="button" role="tab" aria-selected={current} tabIndex={current ? 0 : -1}
              className={styles['customChannelTab']} disabled>
              {t(label)}
              <span className={styles['loginStepIndex']}>{String(index + 1)}</span>
            </button>
          )
        })}
      </div>

      <div className={styles['customChannelPanel']} role="tabpanel">
        {step === 'info' ? <>
          <div className={styles['field']}>
            <label className={styles['fieldLabel']} htmlFor="channel-login-name">{t('channelName')}</label>
            <input ref={nameRef} id="channel-login-name" className={styles['input']} type="text"
              value={displayName} placeholder={t('channelName')} required
              aria-invalid={displayName.length > 0 && nameInvalid}
              disabled={props.readOnly || busy}
              onChange={(event) => { setDisplayName(event.target.value) }} />
            {displayName.length > 0 && nameInvalid
              ? <p className={styles['error']} role="alert">{t('channelNameInvalid')}</p> : null}
          </div>
          <div className={styles['field']}>
            <span className={styles['fieldLabel']}>{t('loginGateway')}</span>
            <span className={styles['protocolMenu']} onKeyDown={(event) => {
              if (event.key !== 'Escape' || !gatewayOpen) return
              event.preventDefault()
              event.stopPropagation()
              setGatewayOpen(false)
              gatewayTrigger.current?.focus({ preventScroll: true })
            }}>
              <Menu open={gatewayOpen && !busy} portal portalContainer={gatewayTrigger.current?.closest('[role="dialog"]') ?? null}
                compact matchAnchorWidth highlightSelected keyboardNavigation
                items={(['auto', 'new-api-v1', 'new-api-v2', 'sub2api'] as const)
                  .map(id => ({ id, label: GATEWAY_LABELS[id] }))}
                selectedId={choice}
                onSelect={(id) => {
                  setChoice(id as GatewayChoice)
                  setGatewayOpen(false)
                  gatewayTrigger.current?.focus({ preventScroll: true })
                }}
                onClose={() => { setGatewayOpen(false) }}
                anchor={<button ref={gatewayTrigger} type="button" className={`${styles['input']} ${styles['protocolTrigger']}`}
                  aria-label={t('loginGateway')} aria-haspopup="menu" aria-expanded={gatewayOpen && !busy}
                  disabled={props.readOnly || busy}
                  onClick={() => { setGatewayOpen(open => !open) }}
                  onKeyDown={(event) => {
                    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
                    event.preventDefault()
                    setGatewayOpen(true)
                  }}>
                  <span>{gatewayLabel}</span><IconChevronDownOutline14 size={14} />
                </button>} />
            </span>
          </div>
          <div className={styles['field']}>
            <label className={styles['fieldLabel']} htmlFor="channel-login-base-url">{t('loginConsoleUrl')}</label>
            <input id="channel-login-base-url" className={styles['input']} type="text" value={baseUrl}
              placeholder="https://gateway.example.com" required disabled={props.readOnly || busy}
              onChange={(event) => { setBaseUrl(event.target.value) }} />
            <p className={styles['advancedHint']}>{t('loginConsoleUrlHint')}</p>
          </div>

          {routeTaken ? <p className={styles['error']} role="alert">{t('customRouteTaken')}</p> : null}
        </> : null}

        {step === 'manual' ? <>
          <p className={styles['loginHint']}>{t('loginManualHint')}</p>
          <div className={styles['field']}>
            <label className={styles['fieldLabel']} htmlFor="channel-login-manual-token">{t('loginToken')}</label>
            <input id="channel-login-manual-token" className={styles['input']} type="password"
              value={manualToken} placeholder={t('loginToken')} disabled={props.readOnly || busy}
              onChange={(event) => { setManualToken(event.target.value) }} />
            <p className={styles['advancedHint']}>{t('loginTokenHint')}</p>
          </div>
          <div className={styles['field']}>
            <label className={styles['fieldLabel']} htmlFor="channel-login-manual-cookie">{t('loginCookie')}</label>
            <input id="channel-login-manual-cookie" className={styles['input']} type="password"
              value={manualCookie} placeholder={t('loginCookie')} disabled={props.readOnly || busy}
              onChange={(event) => { setManualCookie(event.target.value) }} />
            <p className={styles['advancedHint']}>{t('loginCookieHint')}</p>
          </div>
          <div className={styles['field']}>
            <label className={styles['fieldLabel']} htmlFor="channel-login-manual-user">{t('loginUserId')}</label>
            <input id="channel-login-manual-user" className={styles['input']} type="text" inputMode="numeric"
              value={manualUserId} placeholder="1" disabled={props.readOnly || busy}
              onChange={(event) => { setManualUserId(event.target.value) }} />
            <p className={styles['advancedHint']}>{t('loginUserIdHint')}</p>
          </div>
        </> : null}

        {step === 'login' && browserSessionId !== null ? <>
          <p className={styles['loginHint']}>{t('loginBrowserHint')}</p>
          <ChannelLoginBrowser sessionId={browserSessionId} baseUrl={baseUrl.trim()} t={t} />
        </> : null}

        {step === 'confirm' && result !== null ? <>
          <div className={styles['field']}>
            <span className={styles['fieldLabel']}>{t('loginGroup')}</span>
            <span className={styles['protocolMenu']} onKeyDown={(event) => {
              if (event.key !== 'Escape' || !groupOpen) return
              event.preventDefault()
              event.stopPropagation()
              setGroupOpen(false)
              groupTrigger.current?.focus({ preventScroll: true })
            }}>
              <Menu open={groupOpen && !busy} portal portalContainer={groupTrigger.current?.closest('[role="dialog"]') ?? null}
                compact matchAnchorWidth highlightSelected keyboardNavigation
                items={result.groups.map(entry => ({ id: entry.id, label: entry.name }))}
                selectedId={group ?? ''}
                onSelect={(id) => {
                  setGroupOpen(false)
                  groupTrigger.current?.focus({ preventScroll: true })
                  void rebind(id)
                }}
                onClose={() => { setGroupOpen(false) }}
                anchor={<button ref={groupTrigger} type="button" className={`${styles['input']} ${styles['protocolTrigger']}`}
                  aria-label={t('loginGroup')} aria-haspopup="menu" aria-expanded={groupOpen && !busy}
                  disabled={busy || result.groups.length === 0}
                  onClick={() => { setGroupOpen(open => !open) }}
                  onKeyDown={(event) => {
                    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
                    event.preventDefault()
                    setGroupOpen(true)
                  }}>
                  <span>{groupLabel}</span><IconChevronDownOutline14 size={14} />
                </button>} />
            </span>
          </div>
          <div className={styles['field']}>
            <span className={styles['fieldLabel']}>{t('loginModels')}</span>
            <ul className={styles['loginModelList']}>
              {result.models.map(id => <li key={id}>{id}</li>)}
            </ul>
          </div>
        </> : null}
      </div>

      {failure !== undefined ? <p className={styles['error']} role="alert">{failure}</p> : null}

      <div className={styles['customChannelActions']}>
        {step === 'login' || step === 'manual' ? <div className={styles['loginActionsLead']}>
          <button type="button" className={styles['secondaryButton']} disabled={busy}
            onClick={() => { setWaiting(false); setStep('info') }}>{t('customBack')}</button>
          {step === 'login' ? (
            // 自动判断靠页面里的痕迹，改造过的控制台可能没有；这条路径直接按当前登录态读一次。
            <button type="button" className={styles['secondaryButton']} disabled={busy}
              onClick={() => { void confirmSignedIn() }}>{t('loginConfirm')}</button>
          ) : null}
        </div> : null}
        {step === 'info' ? (
          // 第一步的两个出口：用浏览器登录，或直接填控制台的认证信息。
          <div className={styles['editorActions']}>
            <button type="button" className={styles['secondaryButton']} disabled={busy}
              onClick={() => { void props.onClose(profileCommitted.current, profileCommitted.current ? route : undefined) }}>
              {t('cancel')}
            </button>
            <button type="button" className={styles['secondaryButton']}
              disabled={props.readOnly || busy || !infoReady}
              onClick={() => { setFailure(undefined); setStep('manual') }}>
              {t('loginModeManual')}
            </button>
            <button type="button" className={styles['primaryButton']}
              disabled={props.readOnly || busy || !infoReady}
              onClick={() => { void openConsole() }}>
              {t('loginModeBrowser')}
            </button>
          </div>
        ) : (
          <EditorFooter t={t} busy={busy}
            submitDisabled={props.readOnly || busy
              || (step === 'manual' ? !manualReady : result === null)}
            submitLabel={step === 'manual' ? 'customNext' : 'create'}
            submitBusyLabel="creating"
            onCancel={() => { void props.onClose(profileCommitted.current, profileCommitted.current ? route : undefined) }}
            onSubmit={() => {
              if (step === 'manual') { void submitManual(); return }
              void create()
            }} />
        )}
      </div>
    </div>
  )
}
