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
  const [expired, setExpired] = useState(false)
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

  if (!managed) return null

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
        setFailure(t('loginGroupFailed'))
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

  const label = groups.find(entry => entry.id === current)?.name ?? current ?? t('loginGroupNone')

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
          selectedId={current ?? ''}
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
      {expired && failure === undefined
        ? <p className={styles['error']}>{t('loginGroupExpired')}</p> : null}
      {failure === undefined ? null : <p className={styles['error']} role="alert">{failure}</p>}
    </div>
  )
}
