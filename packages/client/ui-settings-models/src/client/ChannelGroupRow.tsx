/**
 * 渠道详情里的密钥分组行：只对「登录渠道」创建的渠道出现。
 *
 * 「是不是登录创建的」由调用方从设置里的 `channel-login` 记录直接判定并传进来，
 * 组件本身不再为这个问题去问 Host——切渠道时既不会闪一下，也不会因为控制台一时
 * 连不上而整行消失。这里只用网络去列可切换的分组。
 *
 * 切换分组要做两件事：把网关上的 key 改绑到新分组并重拉该分组的模型目录，
 * 再把新目录写回这条渠道的 profile。两者必须一次完成——只改绑不写回，渠道仍按
 * 旧目录发请求，用户会以为切换没生效。
 */

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { IconChevronDownOutline14, IconRefreshOutline16 } from 'coding-client-ui-icons'
import { Menu } from 'coding-client-ui-primitives'
import type { en } from './locales.ts'
import styles from './ModelsSection.module.css'

/** 一个可选分组。 */
interface ConsoleGroup {
  id: string
  name: string
  description?: string
}

/** 渠道详情里分组行的属性。 */
export interface ChannelGroupRowProps {
  /** 渠道路由；Host 用它找已保存的控制台会话与 key 记录。 */
  route: string
  /** 这条渠道是否由登录创建；false 时不渲染这一行。 */
  managed: boolean
  /** key 当前绑定的分组标识，来自设置里的登录记录。 */
  group?: string
  /** 分组切换成功后回报新的标识，让调用方同步设置镜像。 */
  onGroup?: (group: string) => void
  /** 分区文案。 */
  t: (key: keyof typeof en) => string
  /** 设置只读或正在写入时禁止切换。 */
  disabled: boolean
  /** 新目录写回渠道 profile 的回调；失败时返回诊断。 */
  onModels: (models: readonly string[]) => Promise<string | undefined>
}

/**
 * 调用一个登录相关端点。
 * @param path - 端点路径。
 * @param body - 请求体。
 * @returns 成功时的 `value`，失败时给 `{ failure }`，其中带上控制台自己的说明。
 */
async function callLogin(
  path: string,
  body: unknown,
): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false; failure?: string }> {
  try {
    const response = await fetch(path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    const payload = recordOf(await readJson(response))
    if (payload?.ok !== true) {
      // Host 的说明里通常带着控制台的原话（权限不足、分组不存在等），比一句
      // 「控制台拒绝了」有用得多。
      return { ok: false, ...typeof payload?.message === 'string' ? { failure: payload.message } : {} }
    }
    const value = recordOf(payload.value)
    return value === undefined ? { ok: false } : { ok: true, value }
  } catch { return { ok: false } }
}

/** 读取 JSON 响应体。 */
async function readJson(response: Response): Promise<unknown> {
  try { return await response.json() as unknown } catch { return undefined }
}

/** 取对象字段。 */
function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined
}

/**
 * 绘制密钥分组行。
 * @param props - 渠道路由、当前分组、文案与写回目录的回调。
 * @returns 分组选择行；这条渠道不是登录创建的时不渲染。
 */
export function ChannelGroupRow({ route, managed, group, onGroup, t, disabled, onModels }: ChannelGroupRowProps): ReactNode {
  const [groups, setGroups] = useState<readonly ConsoleGroup[]>([])
  /** 正在向控制台取分组；缓存为空时这是进入详情后的默认状态。 */
  const [loading, setLoading] = useState(false)
  const [expired, setExpired] = useState(false)
  /** 该渠道的控制台地址，Host 在读取登录记录时一并给出。 */
  const [consoleUrl, setConsoleUrl] = useState('')
  const [current, setCurrent] = useState<string | undefined>(group)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | undefined>(undefined)
  const trigger = useRef<HTMLButtonElement>(null)

  useEffect(() => { setCurrent(group) }, [group])

  // 只列可切换的分组；「是否登录创建的」不靠这次请求。
  useEffect(() => {
    if (!managed) return
    const lifecycle = { stale: false }
    setFailure(undefined)
    void (async () => {
      try {
        const response = await fetch('/api/channel-login/saved', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ route }),
        })
        const payload = recordOf(await readJson(response))
        // 读生命周期要走函数：跨 await 之后 TS 的控制流收窄会认为它仍停在旧值。
        if (lifecycle.stale || payload === undefined || payload.ok !== true) return
        const value = recordOf(payload.value)
        setExpired(value?.sessionExpired === true)
        if (typeof value?.baseUrl === 'string') setConsoleUrl(value.baseUrl)
        setGroups(Array.isArray(value?.groups) ? value.groups.flatMap((entry: unknown) => {
          const item = recordOf(entry)
          if (item === undefined || typeof item.id !== 'string' || typeof item.name !== 'string') return []
          const description = typeof item.description === 'string' ? item.description : undefined
          return [{ id: item.id, name: item.name, ...description === undefined ? {} : { description } }]
        }) : [])
      } catch { /* 列不出来时保留当前分组、选择器置灰；这一行仍然在。 */ }
    })()
    return () => { lifecycle.stale = true }
  }, [route, managed])

  const switchGroup = async (next: string): Promise<void> => {
    const previous = current
    setCurrent(next)
    if (busy || disabled || next === previous) return
    setBusy(true)
    setFailure(undefined)
    try {
      const response = await fetch('/api/channel-login/models', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ route, group: next }),
      })
      const payload = recordOf(await readJson(response))
      const value = recordOf(payload?.value)
      if (payload?.ok !== true || value === undefined || !Array.isArray(value.models)) {
        // 优先显示控制台的原话：它才说得清是权限、分组不存在还是名称太长。
        setFailure(typeof payload?.message === 'string' ? payload.message : t('loginGroupFailed'))
        setCurrent(previous)
        return
      }
      const models = value.models.filter((id: unknown): id is string => typeof id === 'string')
      if (models.length === 0) {
        // 这个分组没有可用模型：把网关上的 key 切回原分组，否则渠道会拿着空目录发请求。
        if (previous !== undefined && previous !== next) {
          await fetch('/api/channel-login/models', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ route, group: previous }),
          }).catch(() => undefined)
        }
        setCurrent(previous)
        setFailure(t('loginGroupEmpty'))
        return
      }
      setExpired(false)
      // 新目录必须写回渠道 profile，否则渠道仍按旧目录发请求。
      const written = await onModels(models)
      if (written !== undefined) { setFailure(written); return }
      onGroup?.(next)
    } catch {
      setFailure(t('loginGroupFailed'))
      setCurrent(previous)
    } finally {
      setBusy(false)
    }
  }

  /** 重新列一次分组并刷新缓存；控制台读不到时保留缓存列表并提示。 */
  const refreshGroups = async (): Promise<void> => {
    if (busy || disabled) return
    setBusy(true)
    setLoading(true)
    setFailure(undefined)
    try {
      const refreshed = await callLogin('/api/channel-login/groups', { route })
      if (!refreshed.ok) { setFailure(refreshed.failure ?? t('loginGroupRefreshFailed')); return }
      const value = refreshed.value
      const listed = Array.isArray(value.groups) ? value.groups.flatMap((entry: unknown) => {
        const item = recordOf(entry)
        if (item === undefined || typeof item.id !== 'string' || typeof item.name !== 'string') return []
        return [{ id: item.id, name: item.name }]
      }) : []
      if (listed.length > 0) setGroups(listed)
      // Host 可能顺手把「没绑分组」的老记录补成了实际分组，标签跟着更新。
      if (typeof value.group === 'string' && value.group.length > 0) setCurrent(value.group)
      // 会话失效才提示重新登录；只是连不上控制台则提示再刷新一次。
      setExpired(value.stale === true && value.reason === 'not-logged-in')
      if (value.stale === true && value.reason !== 'not-logged-in') setFailure(t('loginGroupRefreshFailed'))
    } finally {
      setBusy(false)
      setLoading(false)
    }
  }

  /** 控制台会话失效后重新登录：先在那个站点登录，再把新的登录态换进来。 */
  const relogin = async (): Promise<void> => {
    if (busy || disabled) return
    setBusy(true)
    setFailure(undefined)
    try {
      // 先确保用户手边就有那个控制台页面，再读它当前的登录态。
      await callLogin('/api/channel-login/open', { baseUrl: consoleUrl })
      const relogged = await callLogin('/api/channel-login/relogin', { route })
      if (!relogged.ok) { setFailure(relogged.failure ?? t('loginGroupReloginFailed')); return }
      const value = relogged.value
      setExpired(false)
      const listed = Array.isArray(value.groups) ? value.groups.flatMap((entry: unknown) => {
        const item = recordOf(entry)
        if (item === undefined || typeof item.id !== 'string' || typeof item.name !== 'string') return []
        return [{ id: item.id, name: item.name }]
      }) : []
      setGroups(listed)
      if (listed.length === 0) setFailure(t('loginGroupReloginFailed'))
    } finally { setBusy(false) }
  }

  /** 在浏览器里打开这个渠道的控制台；用户在那里完成登录。 */
  const openConsole = async (): Promise<void> => {
    if (busy || disabled) return
    setBusy(true)
    try { await callLogin('/api/channel-login/open', { baseUrl: consoleUrl }) } finally { setBusy(false) }
  }

  const label = groups.find(entry => entry.id === current)?.name ?? current ?? t('loginGroupNone')

  // 只要这一行还不能用（没有分组、会话失效，或刚刚出错），就把两条恢复动作摆出来：
  // 报错时把它们藏起来，用户就没有下一步可点了。
  // 还没有缓存的分组时自己去取一次：用户打开详情就该看到分组，不必先点刷新。
  // 每条路由只自动试一次，失败后由用户点刷新或重新登录决定下一步。
  const autoFetched = useRef<string | undefined>(undefined)
  const refreshRef = useRef(refreshGroups)
  refreshRef.current = refreshGroups
  useEffect(() => {
    if (!managed || groups.length > 0 || autoFetched.current === route) return
    autoFetched.current = route
    void refreshRef.current()
  }, [managed, route, groups.length])

  // 这条渠道不是登录创建的：不渲染这一行，密钥仍由用户自己填。
  if (!managed) return null

  const needsRecovery = expired || groups.length === 0 || failure !== undefined
  const message = failure
    ?? (expired ? t('loginGroupExpired')
      : groups.length > 0 ? undefined
        : loading ? t('loginGroupLoading') : t('loginGroupRefreshHint'))

  return (
    <div className={styles['field']}>
      <span className={styles['fieldLabel']}>{t('loginGroup')}</span>
      {/* 选择器、刷新与恢复动作排在同一行：详情右侧本来就空着，把它们挤到下方只是浪费。 */}
      <div className={styles['loginGroupRow']} onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
        trigger.current?.focus({ preventScroll: true })
      }}>
        <Menu open={open && !busy} portal portalContainer={trigger.current?.closest('[role="dialog"]') ?? null}
          compact matchAnchorWidth highlightSelected keyboardNavigation
          items={groups.map(entry => ({ id: entry.id, label: entry.name }))}
          selectedId={current ?? ''}
          onSelect={(id) => {
            setOpen(false)
            trigger.current?.focus({ preventScroll: true })
            void switchGroup(id)
          }}
          onClose={() => { setOpen(false) }}
          anchor={<button ref={trigger} type="button" className={`${styles['input']} ${styles['protocolTrigger']}`}
            aria-label={t('loginGroup')} aria-haspopup="menu" aria-expanded={open && !busy}
            disabled={disabled || busy}
            onClick={() => { setOpen(open => !open) }}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
              event.preventDefault()
              setOpen(true)
            }}>
            <span>{label}</span><IconChevronDownOutline14 size={14} />
          </button>} />
        <button type="button" className={styles['loginGroupRefresh']} aria-label={t('loginGroupRefresh')}
          title={t('loginGroupRefresh')} disabled={disabled || busy}
          onClick={() => { void refreshGroups() }}>
          <IconRefreshOutline16 size={14} />
        </button>
        {needsRecovery ? <span className={styles['loginGroupActions']}>
          <button type="button" className={styles['secondaryButton']} disabled={busy}
            onClick={() => { void openConsole() }}>{t('loginGroupOpenConsole')}</button>
          <button type="button" className={styles['secondaryButton']} disabled={busy}
            onClick={() => { void relogin() }}>{t('loginGroupRelogin')}</button>
        </span> : null}
      </div>
      {/* 说明原因：还没取到过、会话失效，或者干脆失败了。 */}
      {message === undefined ? null : <p className={styles['error']} role="alert">{message}</p>}
    </div>
  )
}
