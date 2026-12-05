/**
 * 渠道详情里的密钥分组行：只对「登录渠道」创建的渠道出现。
 *
 * 切换分组要做两件事：把网关上的 key 改绑到新分组并重拉该分组的模型目录，
 * 再把新目录写回这条渠道的 profile。两者必须一次完成——只改绑不写回，渠道仍按
 * 旧目录发请求，用户会以为切换没生效。
 */

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { IconChevronDownOutline14 } from 'coding-client-ui-icons'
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
  /** 分区文案。 */
  t: (key: keyof typeof en) => string
  /** 设置只读或正在写入时禁止切换。 */
  disabled: boolean
  /** 新目录写回渠道 profile 的回调；失败时返回诊断。 */
  onModels: (models: readonly string[]) => Promise<string | undefined>
  /**
   * 这条渠道是否由登录创建；详情据此收起手动填密钥的字段——密钥由登录流程管理，
   * 用户手改只会让渠道与网关上的 key 不一致。
   */
  onManaged?: (managed: boolean) => void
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
 * @param props - 渠道路由、文案与写回目录的回调。
 * @returns 分组选择行；这条渠道不是登录创建的，或控制台会话已失效时不渲染。
 */
export function ChannelGroupRow({ route, t, disabled, onModels, onManaged }: ChannelGroupRowProps): ReactNode {
  const [session, setSession] = useState<Record<string, unknown> | null>(null)
  const [key, setKey] = useState<Record<string, unknown> | null>(null)
  const [groups, setGroups] = useState<readonly ConsoleGroup[]>([])
  const [group, setGroup] = useState<string | undefined>(undefined)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | undefined>(undefined)
  const trigger = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const lifecycle = { stale: false }
    setSession(null)
    setKey(null)
    setGroups([])
    setGroup(undefined)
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
        // 这条渠道不是登录创建的：详情里不出现这一行，密钥仍由用户自己填。
        if (value?.present !== true) { onManaged?.(false); return }
        const savedKey = recordOf(value.key)
        const savedSession = recordOf(value.session)
        // 缺会话或 key 记录时按「不是登录创建的渠道」处理，详情里不出现这一行。
        if (savedKey === undefined || savedSession === undefined) return
        setSession(savedSession)
        setKey(savedKey)
        onManaged?.(true)
        setGroups(Array.isArray(value.groups) ? value.groups.flatMap((entry: unknown) => {
          const item = recordOf(entry)
          if (item === undefined || typeof item.id !== 'string' || typeof item.name !== 'string') return []
          const description = typeof item.description === 'string' ? item.description : undefined
          return [{ id: item.id, name: item.name, ...description === undefined ? {} : { description } }]
        }) : [])
        setGroup(typeof savedKey.group === 'string' ? savedKey.group : undefined)
      } catch { /* 读不到就当作不是登录创建的渠道，不打扰详情。 */ }
    })()
    return () => { lifecycle.stale = true }
  }, [route])

  if (session === null || key === null) return null

  const switchGroup = async (next: string): Promise<void> => {
    const previous = group
    setGroup(next)
    if (busy || disabled || next === previous) return
    setBusy(true)
    setFailure(undefined)
    try {
      const response = await fetch('/api/channel-login/models', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ route, session, key, group: next }),
      })
      const payload = recordOf(await readJson(response))
      const value = recordOf(payload?.value)
      const rebound = recordOf(value?.key)
      if (payload?.ok !== true || rebound === undefined || !Array.isArray(value?.models)) {
        setFailure(t('loginGroupFailed'))
        return
      }
      const models = value.models.filter((id: unknown): id is string => typeof id === 'string')
      if (models.length === 0) {
        // 这个分组没有可用模型：把网关上的 key 切回原分组，否则渠道会拿着空目录发请求。
        if (previous !== undefined && previous !== next) {
          await fetch('/api/channel-login/models', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ route, session, key: rebound, group: previous }),
          }).catch(() => undefined)
        }
        setGroup(previous)
        setFailure(t('loginGroupEmpty'))
        return
      }
      setKey(rebound)
      // 新目录必须写回渠道 profile，否则渠道仍按旧目录发请求。
      const written = await onModels(models)
      if (written !== undefined) setFailure(written)
    } catch {
      setFailure(t('loginGroupFailed'))
    } finally {
      setBusy(false)
    }
  }

  const label = groups.find(entry => entry.id === group)?.name ?? t('loginGroupNone')

  return (
    <div className={styles['field']}>
      <span className={styles['fieldLabel']}>{t('loginGroup')}</span>
      <span className={styles['protocolMenu']} onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
        trigger.current?.focus({ preventScroll: true })
      }}>
        <Menu open={open && !busy} portal portalContainer={trigger.current?.closest('[role="dialog"]') ?? null}
          compact matchAnchorWidth highlightSelected keyboardNavigation
          items={groups.map(entry => ({ id: entry.id, label: entry.name }))}
          selectedId={group ?? ''}
          onSelect={(id) => {
            setOpen(false)
            trigger.current?.focus({ preventScroll: true })
            void switchGroup(id)
          }}
          onClose={() => { setOpen(false) }}
          anchor={<button ref={trigger} type="button" className={`${styles['input']} ${styles['protocolTrigger']}`}
            aria-label={t('loginGroup')} aria-haspopup="menu" aria-expanded={open && !busy}
            disabled={disabled || busy || groups.length === 0}
            onClick={() => { setOpen(open => !open) }}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
              event.preventDefault()
              setOpen(true)
            }}>
            <span>{label}</span><IconChevronDownOutline14 size={14} />
          </button>} />
      </span>
      {failure === undefined ? null : <p className={styles['error']} role="alert">{failure}</p>}
    </div>
  )
}
