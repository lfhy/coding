/** 会话命令选项面板在输入栏上方展开，搜索框持有焦点。关闭后由触发方式决定是否归还焦点。 */
import { useEffect, useRef } from 'react'
import { useSyncExternalStore } from 'react'
import clsx from 'clsx'
import { IconCheckOutline16, PopupFade, RiskConfirmation, useAnchoredMaxHeight } from 'coding-client-ui-primitives'
import type { PropsLocale } from 'coding-client-ui-slots'
import { filterOptions } from './popup.ts'
import type { PopupSelectController } from './popup.ts'
import css from './PopupSelectView.module.css'

/** Design cap on the card height (same MenuDropdown family as the slash menu). */
const MAX_HEIGHT = 320

/** Injected business face of the popupSelect overlay entry. */
export interface PopupSelectInjected {
  /** The session's shell controller (state store + verbs; the view never touches the open-context type). */
  popup: PopupSelectController
}

/** Full shell props: injected face + the locale seat. */
export type PopupSelectViewProps = PopupSelectInjected & PropsLocale<'command'>

/**
 * 菜单选取后淡入选项面板，直接回车执行命令时即时显示。
 * @param props - 会话的命令面板控制器与翻译函数。
 * @returns 可筛选的选项面板或风险确认框。
 */
export function PopupSelectView({ popup, t }: PopupSelectViewProps) {
  const state = useSyncExternalStore(
    fn => popup.state.subscribe(fn),
    () => popup.state.getSnapshot(),
  )
  const cardRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  // The card is bottom-anchored above the composer; clamp the design cap to
  // the space above it, re-measured on every store update.
  const maxHeight = useAnchoredMaxHeight(cardRef, MAX_HEIGHT, state)
  const active = state.open ? state.active : null

  // The search input keeps focus while arrows move a virtual highlight, so
  // the browser never scrolls the active row into view — do it here.
  useEffect(() => {
    if (active === null) return
    cardRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [active])

  // Focus ownership: the search input grabs on open, and ANY outside
  // pointer interaction dismisses —
  // capture phase so a click landing anywhere else (textarea included)
  // closes the shell before its own handlers run; that click's target then
  // takes focus naturally, so no focusComposer here.
  useEffect(() => {
    if (!state.open || state.confirming !== null) return
    const onPointerDown = (ev: PointerEvent): void => {
      if (cardRef.current !== null && ev.target instanceof Node && cardRef.current.contains(ev.target)) return
      popup.dismiss()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => { document.removeEventListener('pointerdown', onPointerDown, true) }
  }, [state.open, state.confirming, popup])

  // Focus the search input after it mounts (separate effect so the ref is populated).
  useEffect(() => {
    if (state.open && state.confirming === null) searchRef.current?.focus()
  }, [state.open, state.confirming])

  const rows = filterOptions(state.options, state.search)
  const confirmation = state.confirming?.confirmation

  const onKeyDown = (ev: React.KeyboardEvent<HTMLDivElement>): void => {
    // 左右方向键交给搜索框移动光标。
    switch (ev.key) {
      case 'ArrowDown':
        ev.preventDefault()
        popup.move(1)
        return
      case 'ArrowUp':
        ev.preventDefault()
        popup.move(-1)
        return
      case 'Enter':
        ev.preventDefault()
        void popup.select(state.active)
        return
      case 'Escape':
        ev.preventDefault()
        popup.dismiss({ focusComposer: true })
        return
      default:
    }
  }

  const card = state.open && state.confirming === null && (
    <div
      ref={state.via === 'enter' ? cardRef : undefined}
      className={css.card}
      style={{ maxHeight }}
      aria-label={t('overlay.aria', { command: String(state.command) })}
      onKeyDown={onKeyDown}
    >
      <input
        ref={searchRef}
        className={css.search}
        type="text"
        placeholder={t('search.placeholder')}
        aria-label={t('search.aria')}
        value={state.search}
        readOnly={state.submitting}
        onChange={(ev) => { popup.setSearch(ev.currentTarget.value) }}
      />
      {state.error !== null && (
        <div className={css.error} role="alert">
          <span className={css.errorText}>{state.error}</span>
          {state.status === 'failed' && (
            <button type="button" className={css.retry} onClick={() => { popup.retry() }}>{t('retry')}</button>
          )}
        </div>
      )}
      {state.status === 'pending' && <div className={css.status}>{t('status.loading')}</div>}
      {state.submitting && <div className={css.status}>{t('status.applying')}</div>}
      {state.status === 'ready' && rows.length === 0 && <div className={css.status}>{t('status.empty')}</div>}
      {state.status === 'ready' && (
        <div role="listbox" aria-label={t('listbox.aria', { command: String(state.command) })} className={css.viewport}>
          {rows.map((option, index) => (
            <div
              key={option.id}
              role="option"
              aria-selected={index === state.active}
              className={clsx(css.row, index === state.active && css.rowActive)}
              // 外部按下监听器已排除卡片内的操作，选择在完整点击后执行。
              onClick={() => { void popup.select(index) }}
              onMouseEnter={() => { popup.highlight(index) }}
            >
              <span className={css.label}>{option.label}</span>
              {option.detail !== undefined && <span className={css.detail}>{option.detail}</span>}
              {option.active === true && <span className={css.check}><IconCheckOutline16 /></span>}
            </div>
          ))}
        </div>
      )}
    </div>
  )
  return (
    <>
      {state.via === 'enter' ? card : <PopupFade panelRef={cardRef}>{card}</PopupFade>}
      {confirmation !== undefined && (
        <RiskConfirmation
          open
          title={confirmation.title}
          description={confirmation.description}
          acknowledgeLabel={confirmation.acknowledgeLabel}
          closeLabel={confirmation.closeLabel ?? 'Close'}
          cancelLabel={confirmation.cancelLabel}
          confirmLabel={confirmation.confirmLabel}
          acknowledged={state.acknowledged}
          onAcknowledgedChange={(value) => { popup.acknowledge(value) }}
          onCancel={() => { popup.cancelConfirmation() }}
          onConfirm={() => { void popup.confirm() }}
        />
      )}
    </>
  )
}
