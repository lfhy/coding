/** 模式扩展提供累计计时起点，输入框上方的胶囊独立刷新秒数。 */
import { useLayoutEffect, useState } from 'react'
import { defineStore, type EngineStoreHandle } from 'coding-client-runtime/client'
import { Icon } from 'coding-client-ui-icons'
import type { OwnerOf, PropsLocale, PropsStore } from 'coding-client-ui-slots'
import css from './PersistentTimer.module.css'

type Mode = NonNullable<OwnerOf<'conversation.input.model.options'>['mode']>
type TimerState = { timer: NonNullable<Mode['timer']> | null }
type TimerActions = { setTimer: (draft: TimerState, timer: TimerState['timer']) => void }
type TimerStore = EngineStoreHandle<TimerState, TimerActions>
export type ModeTimerProps = PropsStore<TimerStore>

/**
 * 在同一会话的模型入口和输入区之间共享显示状态。重新打开会话时从服务端恢复。
 * @returns 不落盘的会话级计时状态。
 */
export function createModeTimerStore(): TimerStore {
  return defineStore({
    init: (): TimerState => ({ timer: null }),
    actions: { setTimer: (draft, timer) => { draft.timer = timer } },
  })
}

type Copy = PropsLocale<'model'>

function duration(total: number, t: Copy['t']): string {
  const seconds = total % 60
  if (total < 60) return t('timer.seconds', { seconds })
  const minutes = Math.floor(total / 60) % 60
  if (total < 3600) return t('timer.minutes', { minutes, seconds })
  return t('timer.hours', { hours: Math.floor(total / 3600), minutes, seconds })
}

function PersistentTimer({ startedAt, t }: { startedAt: number | null } & Copy) {
  // 空白会话的首轮已经开始、服务端起点尚未返回时，先从当前时刻显示。
  const [mountedAt] = useState(Date.now)
  const anchor = startedAt ?? mountedAt
  const [seconds, setSeconds] = useState(0)
  useLayoutEffect(() => {
    let timer: number
    function tick() {
      const elapsed = Math.max(0, Date.now() - anchor)
      setSeconds(Math.floor(elapsed / 1000))
      timer = window.setTimeout(tick, 1000 - elapsed % 1000)
    }
    tick()
    return () => { window.clearTimeout(timer) }
  }, [anchor])

  return (
    <div className={css.pill} role="timer" aria-label={t('timer.name')} data-persistent-timer="">
      <span className={css.symbol} aria-hidden>
        <Icon name="model-infinity" size={18} />
        <Icon name="model-infinity" size={18} className={css.highlight} />
      </span>
      <span>{t('timer.working')}</span>
      <span className={css.duration}>{duration(seconds, t)}</span>
    </div>
  )
}

type DockProps = Pick<OwnerOf<'conversation.input.status'>, 'session'> & Pick<ModeTimerProps, 'useStore'> & Copy

/**
 * 主会话等待复核或下一轮时仍展示任务用时。只开启偏好、等待用户输入时不占位置。
 * @param props 当前会话、模式状态和文案。
 * @returns 进行中的计时胶囊，或空节点。
 */
export function PersistentTimerDock({ session, useStore, t }: DockProps) {
  const timer = useStore(state => state.timer)
  if (!timer || session.removed || (!session.running && !timer.background)) return null
  return <PersistentTimer startedAt={timer.startedAt} t={t} />
}
