/** 输入框模型入口：从会话目录选择渠道、模型及已公布的推理等级。 */
import {
  useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type CSSProperties, type KeyboardEvent,
} from 'react'
import clsx from 'clsx'
import type { ModelSelection } from 'coding-api-remotes/client'
import {
  Icon, IconCheckOutline16, IconChevronDownOutline14, IconChevronLeftOutline14,
  IconChevronRightOutline14, IconSearchOutline16, IconSettingsOutline16,
  IconWarningOutline16,
} from 'coding-client-ui-icons'
import { PopupFade, Toast, Tooltip } from 'coding-client-ui-primitives'
import type { OwnerOf, PropsLocale, PropsRenderSlots } from 'coding-client-ui-slots'
import type { ModelSelectInjected } from './slots.ts'
import type { ModeTimerProps } from './PersistentTimer.tsx'
import css from './ModelSelect.module.css'

type Pane = 'effort' | 'models'
type ModelChildSlots = Pick<PropsRenderSlots<'conversation.input.model.options' | 'conversation.input.model.label'>, 'renderSlot'>

interface MenuPlacement {
  right: number
  width: number
}

function clipsHorizontally(element: HTMLElement): boolean {
  const style = getComputedStyle(element)
  const clipped = /^(auto|clip|hidden|scroll)$/
  return clipped.test(style.overflowX) || clipped.test(style.overflow)
}

/** 在所有横向裁切祖先与视口的交集内对齐触发器，保留菜单边缘的安全间距。 */
function measureMenuPlacement(root: HTMLElement, wide: boolean): MenuPlacement {
  const margin = 12
  let visibleLeft = margin
  let visibleRight = window.innerWidth - margin
  for (let ancestor = root.parentElement; ancestor !== null; ancestor = ancestor.parentElement) {
    if (!clipsHorizontally(ancestor)) continue
    const rect = ancestor.getBoundingClientRect()
    visibleLeft = Math.max(visibleLeft, rect.left + margin)
    visibleRight = Math.min(visibleRight, rect.right - margin)
  }
  const anchor = root.getBoundingClientRect()
  const width = Math.max(0, Math.min(wide ? 600 : 260, visibleRight - visibleLeft))
  const left = Math.max(visibleLeft, Math.min(anchor.right - width, visibleRight - width))
  // 收起时触发器从固定宽度恢复为模型名宽度，右边缘仍与发送按钮相邻。
  return { right: anchor.right - (left + width), width }
}

/**
 * 渲染输入框的模型入口。
 * @param props - 锁定状态、会话目录操作和当前语言的翻译函数。
 * @returns 触发器及打开时的推理强度或模型选择面板。
 */
export function ModelSelect(
  { locked, available, directory, load, reconnect, select, openModelSettings, t, renderSlot, actions }:
  ModelSelectInjected & { locked: boolean } & PropsLocale<'model'> & Partial<ModelChildSlots & Pick<ModeTimerProps, 'actions'>>,
) {
  const renderChildren = renderSlot ?? (() => null)
  const state = useSyncExternalStore(
    fn => directory.subscribe(fn),
    () => directory.getSnapshot(),
  )
  const [open, setOpen] = useState(false)
  const [pane, setPane] = useState<Pane>('effort')
  const [providerId, setProviderId] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [draftIndex, setDraftIndex] = useState<number | null>(null)
  const [mode, setMode] = useState<OwnerOf<'conversation.input.model.options'>['mode']>(null)
  const onModeChange = useCallback((next: typeof mode) => {
    setMode(next)
    actions?.setTimer(next?.timer ?? null)
  }, [actions])
  const modeActive = mode?.enabled === true
  // 选择失败通过 Toast 提示，目录加载失败才在菜单内保留重试入口。
  const lastActionRef = useRef<'load' | 'select'>('load')
  const [toast, setToast] = useState<{ seq: number; text: string } | null>(null)
  const toastSeq = useRef(0)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const [menuPlacement, setMenuPlacement] = useState<MenuPlacement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)
  const effortControlRef = useRef<HTMLInputElement | HTMLButtonElement | null>(null)
  const restoreEffortFocusRef = useRef(false)
  const id = useId()

  const choices = useMemo(() => state.groups.flatMap(group =>
    group.models.map(model => ({
      group,
      model,
      selection: {
        provider: group.id,
        model: model.id,
        ...model.reasoning?.defaultEffort === undefined
          ? {}
          : { reasoningEffort: model.reasoning.defaultEffort },
      } satisfies ModelSelection,
    }))), [state.groups])
  const selectedIndex = state.current === null
    ? -1
    : choices.findIndex(c => c.selection.provider === state.current?.provider && c.selection.model === state.current.model)
  const currentChoice = choices[selectedIndex]
  const provider = state.groups.find(group => group.id === providerId)
  const reasoning = currentChoice?.model.reasoning
  const effectiveEffort = state.current?.reasoningEffort ?? reasoning?.defaultEffort
  const effortLabel = reasoning === undefined
    ? undefined
    : effectiveEffort === undefined
      ? t('effort.providerDefault')
      : effectiveEffort === 'off'
        ? t('effort.none')
        : reasoning.efforts.find(level => level.id === effectiveEffort)?.name ?? effectiveEffort
  const effortStops = useMemo(() => reasoning === undefined
    ? []
    : [
      ...reasoning.defaultEffort === undefined
        ? [{ effort: undefined, label: t('effort.providerDefault'), description: undefined }]
        : [],
      ...reasoning.efforts.map(level => ({
        effort: level.id,
        label: level.id === 'off' ? t('effort.none') : level.name,
        description: level.description,
      })),
    ], [reasoning, t])
  const effortIndex = effortStops.findIndex(level => level.effort === effectiveEffort)
  const showSlider = effortStops.length > 1
  // 持续模式占用最后一个滑轨位置，不向模型目录添加虚构的推理等级。
  const modeIndex = showSlider && mode ? effortStops.length : undefined
  const sliderMax = modeIndex ?? effortStops.length - 1
  const currentIndex = modeActive && modeIndex !== undefined ? modeIndex : effortIndex
  const previewIndex = draftIndex ?? currentIndex
  const previewMode = mode && (modeIndex === undefined ? modeActive : previewIndex === modeIndex)
  const activeEffort = effortStops[previewIndex]
  const previewLabel = previewMode ? mode.label : activeEffort?.label ?? effortLabel
  const activeEffortId = activeEffort?.effort?.toLowerCase()
  const activeEffortName = activeEffort?.label.toLowerCase()
  const isHighestEffort = effortStops.length > 1 && previewIndex === effortStops.length - 1
  const ultra = isHighestEffort
    || activeEffortName === 'ultra' || activeEffortId === 'ultra' || activeEffortId === 'xhigh'
  const isMax = activeEffortId === 'max' || activeEffortName === 'max'
  const effortTone = previewMode ? css.tonePersistent
    : isMax && mode?.fastMode ? css.toneFastMax
      : ultra ? css.toneUltra
        : isMax ? css.toneMax
          : activeEffortId === 'high' || activeEffortId === 'medium' ? css.toneHigh
            : activeEffortId === 'low' || activeEffortId === 'minimal' ? css.toneLow
              : css.toneNeutral
  const showStars = previewMode || ultra || isMax
  const sliderStyle = { '--reasoning-position': showSlider ? Math.max(0, previewIndex) / sliderMax : 1 } as CSSProperties
  // Auto 等没有推理档位的原生模型也能沿用闪电。保留入口直到用户成功关闭它。
  const fastOnly = !modeActive && reasoning === undefined && currentChoice !== undefined
    && currentChoice.group.kind !== 'acp' && (mode?.fastMode === true || mode?.pending === true)
  const hasEffortPanel = modeActive || fastOnly || new Set(effortStops.map(level => level.effort)).size > 1
    || (effortStops.length > 0 && effortIndex < 0)
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const filteredModels = provider?.models.filter(model =>
    model.name.toLocaleLowerCase().includes(normalizedQuery)
    || model.id.toLocaleLowerCase().includes(normalizedQuery),
  ) ?? []
  const busy = state.status === 'selecting'
  const modeLocked = busy || locked || mode?.pending === true

  const reload = (forceReconnect = true): void => {
    lastActionRef.current = 'load'
    if (forceReconnect) reconnect?.()
    load()
  }

  // 初次加载用于触发器回显；每次展开都会刷新目录。
  useEffect(() => {
    if (available) {
      lastActionRef.current = 'load'
      load()
    }
  }, [available, load])

  useEffect(() => {
    const root = rootRef.current
    if (!open || !root) return
    // 跨越面板边界拖动时，click 可能落在共同祖先上。按下、松开都在外面才算外部点击。
    let touchedInside = false
    const trackPointer = (event: PointerEvent): void => {
      if (event.type === 'pointerdown') touchedInside = false
      touchedInside ||= event.composedPath().includes(root)
    }
    const closeOutside = (event: MouseEvent): void => {
      const inside = touchedInside || event.composedPath().includes(root)
      touchedInside = false
      if (!inside) setOpen(false)
    }
    document.addEventListener('pointerdown', trackPointer, true)
    document.addEventListener('pointerup', trackPointer, true)
    document.addEventListener('click', closeOutside, true)
    return () => {
      document.removeEventListener('pointerdown', trackPointer, true)
      document.removeEventListener('pointerup', trackPointer, true)
      document.removeEventListener('click', closeOutside, true)
    }
  }, [open])

  useLayoutEffect(() => {
    if (!open || rootRef.current === null) return
    const root = rootRef.current
    const place = (): void => {
      const next = measureMenuPlacement(root, pane === 'models')
      setMenuPlacement(previous => previous?.right === next.right && previous.width === next.width ? previous : next)
    }
    place()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
    observer?.observe(root)
    for (let ancestor = root.parentElement; ancestor !== null; ancestor = ancestor.parentElement) {
      if (clipsHorizontally(ancestor)) observer?.observe(ancestor)
    }
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open, pane, modeActive])

  useEffect(() => {
    if (!open || pane !== 'models' || provider !== undefined || state.groups.length === 0) return
    setProviderId(currentChoice?.group.id ?? state.groups[0]?.id ?? null)
  }, [open, pane, provider, currentChoice, state.groups])

  useEffect(() => {
    if (open && pane === 'effort' && !hasEffortPanel) setPane('models')
  }, [open, pane, hasEffortPanel])

  useEffect(() => {
    if (!open) return
    if (pane === 'models') {
      searchRef.current?.focus()
    } else if (!modeLocked && restoreEffortFocusRef.current) {
      restoreEffortFocusRef.current = false
      const control = effortControlRef.current ?? triggerRef.current
      control?.focus({ preventScroll: true })
    }
  }, [open, pane, modeLocked, draftIndex])

  if (!available) return null

  const show = (): void => {
    setPane(hasEffortPanel ? 'effort' : 'models')
    setProviderId(currentChoice?.group.id ?? state.groups[0]?.id ?? null)
    setQuery('')
    setDraftIndex(null)
    restoreEffortFocusRef.current = false
    setOpen(true)
    reload(false)
  }

  const close = (restoreFocus = false): void => {
    setOpen(false)
    setPane('effort')
    setProviderId(null)
    restoreEffortFocusRef.current = false
    if (restoreFocus) queueMicrotask(() => { triggerRef.current?.focus() })
  }

  const onRootKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape' && open) {
      event.preventDefault()
      if (pane === 'models' && hasEffortPanel) {
        restoreEffortFocusRef.current = true
        setPane('effort')
      }
      else close(true)
      return
    }
    if (!open || pane !== 'models' || event.target instanceof HTMLInputElement) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const items = Array.from(rootRef.current?.querySelectorAll<HTMLButtonElement>('[data-model-option]') ?? [])
      if (items.length === 0 || !items.includes(document.activeElement as HTMLButtonElement)) return
      event.preventDefault()
      const active = items.indexOf(document.activeElement as HTMLButtonElement)
      items[(active + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
    }
  }

  const settleSelection = (accepted: boolean, keepOpen = false): void => {
    if (accepted) {
      if (!keepOpen && rootRef.current !== null) close(true)
      return
    }
    const message = directory.getSnapshot().error
    if (message !== null) {
      toastSeq.current += 1
      setToast({ seq: toastSeq.current, text: t('error.action', { message }) })
    }
  }

  const choose = (selection: ModelSelection): void => {
    if (state.current?.provider === selection.provider && state.current.model === selection.model) {
      close(true)
      return
    }
    lastActionRef.current = 'select'
    void select(selection).then((accepted) => { settleSelection(accepted) })
  }

  const chooseEffort = async (effort: string | undefined): Promise<void> => {
    if (modeLocked || state.current === null) return
    if (modeActive) {
      // 关闭 ∞ 会还原进入前的档位。即使选择的是临时提升后的同一档，也要显式提交。
      if (!await mode.toggle(false)) return
      const current = directory.getSnapshot().current
      if (current?.provider !== state.current.provider || current.model !== state.current.model) return
    } else if (state.current.reasoningEffort === effort) {
      return
    }
    const selection: ModelSelection = {
      provider: state.current.provider,
      model: state.current.model,
      ...effort === undefined ? {} : { reasoningEffort: effort },
    }
    lastActionRef.current = 'select'
    const accepted = await select(selection)
    settleSelection(accepted, true)
    if (!accepted && modeActive) reload(false)
  }

  const commitEffort = async (index: number): Promise<void> => {
    if (modeLocked) return
    if (index === currentIndex) {
      setDraftIndex(null)
      return
    }
    restoreEffortFocusRef.current = true
    try {
      if (mode && index === modeIndex) {
        await mode.toggle(true)
      } else {
        const level = effortStops[index]
        if (level) await chooseEffort(level.effort)
      }
    } finally {
      setDraftIndex(null)
    }
  }

  const modelLabel = currentChoice?.group.kind === 'acp' ? `${currentChoice.model.name} · ${currentChoice.group.name}`
    : currentChoice?.model.name ?? t('trigger.fallback')
  const triggerEffort = modeActive ? mode.label : effortLabel
  const triggerLabel = triggerEffort === undefined ? modelLabel : `${modelLabel} · ${triggerEffort}`
  const visibleTriggerLabel = open ? t('trigger.strength') : modelLabel
  // 冷恢复时 session.models 会先挂载会话 Agent，完成后模式扩展才能读到它的真实开关。
  const triggerLabelExtension = state.current === null ? null : renderChildren('conversation.input.model.label', {
    model: { name: modelLabel }, placement: 'trigger', onModeChange, refreshModel: load,
  })
  const triggerAria = currentChoice === undefined
    ? t('trigger.selectAria')
    : triggerEffort === undefined
      ? t('trigger.aria', { model: modelLabel })
      : t('trigger.ariaEffort', { model: modelLabel, effort: triggerEffort })
  const canReset = !modeLocked && (modeActive || effectiveEffort !== reasoning?.defaultEffort)
  const panelProps = {
    id: `${id}-menu`,
    style: menuPlacement ?? undefined,
    role: 'dialog',
    tabIndex: -1,
    'aria-modal': false,
    'aria-busy': state.status === 'loading' || busy || mode?.pending === true,
  }
  return (
    <div ref={rootRef} className={css.root} onKeyDown={onRootKeyDown}>
      <button
        ref={triggerRef}
        type="button"
        className={clsx(css.trigger, open && css.triggerOpen, modeActive && css.triggerPersistent)}
        aria-label={triggerAria}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? `${id}-menu` : undefined}
        title={triggerLabel}
        disabled={locked}
        onClick={() => {
          if (open) {
            close()
          } else {
            show()
          }
        }}
      >
        <span className={css.triggerLabel}>{triggerLabelExtension ?? visibleTriggerLabel}</span>
        {(!open || modeActive) && triggerEffort !== undefined && <span className={css.triggerEffort}>{triggerEffort}</span>}
        {!modeActive && <IconChevronDownOutline14 className={clsx(css.chevron, open && css.chevronOpen)} />}
      </button>

      <PopupFade>
        {open && pane === 'effort' && (
          <div {...panelProps} className={clsx(css.menu, css.effortMenu, effortTone)} aria-label={t('effort.aria')}>
            <div className={css.effortHeader}>
              {mode && (
                <Tooltip label={mode.issue ? mode.title : t('effort.fastTip')} side="top" delayMs={400}>
                  <button
                    type="button"
                    className={css.fastMode}
                    aria-label={t('effort.fast')}
                    aria-pressed={mode.fastMode}
                    aria-disabled={modeLocked}
                    onClick={() => { if (!modeLocked) void mode.setFastMode(!mode.fastMode) }}
                  ><Icon name={mode.fastMode ? 'model-fast-active' : 'model-fast'} size={16} /></button>
                </Tooltip>
              )}
              <strong className={css.currentEffort}>{fastOnly ? t('effort.fast') : previewLabel ?? t('empty.efforts')}</strong>
              {(modeActive || reasoning !== undefined) && (
                <Tooltip label={t('effort.reset')} side="top" delayMs={400}>
                  <button
                    type="button"
                    className={css.reset}
                    aria-label={t('effort.reset')}
                    aria-disabled={!canReset}
                    onClick={() => { if (canReset) void chooseEffort(undefined) }}
                  ><Icon name="model-reset" size={14} /></button>
                </Tooltip>
              )}
              <button
                type="button"
                className={css.modelLink}
                aria-label={t('models.currentAria', { model: modelLabel })}
                onClick={() => { setPane('models') }}
              >
                <span className={css.modelName}>{modelLabel}</span>
                <IconChevronRightOutline14 className={css.cellChevron} />
              </button>
            </div>
            <div className={css.compactMessages}>
              {state.status === 'loading' && state.groups.length === 0
                && <div role="status" className={css.status}>{t('status.loading')}</div>}
              {state.error !== null && lastActionRef.current === 'load' && (
                <div role="alert" className={css.error}>
                  <span>{t('error.action', { message: state.error })}</span>
                  <button type="button" className={css.retry} onClick={() => { reload() }}>{t('action.reload')}</button>
                </div>
              )}
              {state.failures.map(failure => (
                <div className={css.warning} key={failure.id}>
                  <span>{t('warning.groupLoad', { name: failure.name, message: failure.message })}</span>
                  <button type="button" className={css.retry} onClick={() => { reload() }}>{t('action.reload')}</button>
                </div>
              ))}
            </div>
            {!fastOnly && <div className={css.sliderGroup}>
              {showSlider && (
                <label htmlFor={`${id}-effort`} className={css.visuallyHidden}>{t('effort.adjust')}</label>
              )}
              <div className={css.sliderRow}>
                {(showSlider || modeActive) && (
                  <div
                    className={clsx(css.sliderRail, showStars && css.starRail, previewIndex < 0 && css.sliderUnspecified)}
                    style={sliderStyle}
                  >
                    <span className={css.sliderFill} aria-hidden="true" />
                    {showSlider && (
                      <>
                        <span className={css.railDots} aria-hidden="true">
                          {effortStops.map(level => <span key={level.effort ?? 'default'} />)}
                          {mode && <span />}
                        </span>
                        <span className={clsx(css.railDots, css.railDotsActive)} aria-hidden="true">
                          {effortStops.map(level => <span key={level.effort ?? 'default'} />)}
                          {mode && <span />}
                        </span>
                        <input
                          ref={(node) => { effortControlRef.current = node }}
                          id={`${id}-effort`}
                          className={css.slider}
                          type="range"
                          min={0}
                          max={sliderMax}
                          step={1}
                          value={Math.max(0, previewIndex)}
                          aria-valuetext={previewLabel}
                          aria-description={mode?.title}
                          aria-describedby={activeEffort?.description === undefined ? undefined : `${id}-effort-description`}
                          title={modeActive || mode?.issue ? mode.title : undefined}
                          disabled={modeLocked}
                          onChange={(event) => { setDraftIndex(event.currentTarget.valueAsNumber) }}
                          onPointerUp={(event) => { void commitEffort(event.currentTarget.valueAsNumber) }}
                          onPointerCancel={() => { setDraftIndex(null) }}
                          onKeyUp={(event) => {
                            if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) {
                              void commitEffort(event.currentTarget.valueAsNumber)
                            }
                          }}
                        />
                      </>
                    )}
                  </div>
                )}
                {renderChildren('conversation.input.model.options', { mode, locked: locked || busy, asStop: showSlider })}
              </div>
              {showSlider && activeEffort?.description !== undefined && (
                <div id={`${id}-effort-description`} className={css.visuallyHidden}>{activeEffort.description}</div>
              )}
            </div>}
            {!modeActive && effortStops.length === 1 && effortStops[0] !== undefined && (
              <button
                ref={(node) => { effortControlRef.current = node }}
                type="button"
                className={css.singleEffort}
                aria-describedby={effortStops[0].description === undefined ? undefined : `${id}-effort-description`}
                disabled={busy || effectiveEffort === effortStops[0].effort}
                onClick={() => { void chooseEffort(effortStops[0]?.effort) }}
              >{effortStops[0].label}</button>
            )}
            {!modeActive && effortStops.length === 1 && effortStops[0]?.description !== undefined && (
              <div id={`${id}-effort-description`} className={css.visuallyHidden}>{effortStops[0].description}</div>
            )}
          </div>
        )}
      </PopupFade>
      <PopupFade>
        {open && pane === 'models' && (
          <div {...panelProps} className={clsx(css.menu, css.wideMenu)} aria-label={t('models.aria')}>
            <div className={css.browser}>
              <div className={css.providers}>
                <div className={clsx(css.providerList, 'scrollable')} role="group" aria-label={t('providers.aria')}>
                  <div className={css.eyebrow}>{t('providers.title')}</div>
                  {state.groups.map((group) => {
                    const active = providerId === group.id
                    return (
                      <button
                        key={group.id}
                        type="button"
                        className={clsx(css.provider, active && css.providerSelected)}
                        aria-pressed={active}
                        title={group.name}
                        onClick={() => { setProviderId(group.id); setQuery('') }}
                      >
                        <span className={css.providerCheck}>{state.current?.provider === group.id && <IconCheckOutline16 />}</span>
                        <span className={css.providerName}>{group.name}</span>
                      </button>
                    )
                  })}
                </div>
                {openModelSettings !== undefined && (
                  <button
                    type="button"
                    className={css.settingsEntry}
                    onClick={() => {
                      close()
                      openModelSettings()
                    }}
                  >
                    <IconSettingsOutline16 className={css.settingsEntryIcon} />
                    <span className={css.settingsEntryLabel}>{t('providers.settings')}</span>
                  </button>
                )}
              </div>
              <div className={css.modelsPane}>
                <div className={css.modelsHeader}>
                  <span className={css.providerName}>{provider?.name ?? t('models.title')}</span>
                  {hasEffortPanel && (
                    <button type="button" className={css.back} onClick={() => {
                      restoreEffortFocusRef.current = true
                      setPane('effort')
                    }}>
                      <IconChevronLeftOutline14 />{t('models.back')}
                    </button>
                  )}
                </div>
                <label className={css.searchBox}>
                  <IconSearchOutline16 />
                  <span className={css.visuallyHidden}>{t('models.search')}</span>
                  <input
                    ref={searchRef}
                    type="search"
                    value={query}
                    placeholder={t('models.search')}
                    onChange={(event) => { setQuery(event.currentTarget.value) }}
                  />
                </label>
                {/* 只有还没有目录可显示时才报“正在刷新”：每次展开都会刷新一次，
                    在已加载的列表上方再压一行状态只会读成卡住。 */}
                {state.status === 'loading' && state.groups.length === 0
                  && <div role="status" className={css.status}>{t('status.loading')}</div>}
                {state.error !== null && lastActionRef.current === 'load' && (
                  <div role="alert" className={css.error}>
                    <span>{t('error.action', { message: state.error })}</span>
                    <button type="button" className={css.retry} onClick={() => { reload() }}>{t('action.reload')}</button>
                  </div>
                )}
                {state.failures.map(failure => (
                  <div className={css.warning} key={failure.id}>
                    <span>{t('warning.groupLoad', { name: failure.name, message: failure.message })}</span>
                    <button type="button" className={css.retry} onClick={() => { reload() }}>{t('action.reload')}</button>
                  </div>
                ))}
                <div className={clsx(css.groups, 'scrollable')}>
                  {filteredModels.map((model) => {
                    if (provider === undefined) return null
                    const selected = state.current?.provider === provider.id && state.current.model === model.id
                    return (
                      <button
                        data-model-option
                        type="button"
                        aria-current={selected ? 'true' : undefined}
                        className={clsx(css.option, selected && css.selected)}
                        key={model.id}
                        title={model.name}
                        disabled={busy}
                        onClick={() => { choose({
                          provider: provider.id,
                          model: model.id,
                          ...model.reasoning?.defaultEffort === undefined ? {} : { reasoningEffort: model.reasoning.defaultEffort },
                        }) }}
                      >
                        <span className={css.optionCopy}>
                          <span className={css.modelName}>{model.name}</span>
                          {model.description !== undefined && (
                            <span className={css.description}>{model.description}</span>
                          )}
                        </span>
                        <span className={css.check}>
                          {selected ? <IconCheckOutline16 /> : null}
                        </span>
                      </button>
                    )
                  })}
                </div>
                {filteredModels.length === 0 && <div className={css.empty}>{query ? t('empty.search') : t('empty.models')}</div>}
              </div>
            </div>
          </div>
        )}
      </PopupFade>
      {toast !== null && (
        <Toast
          key={toast.seq}
          text={toast.text}
          icon={<IconWarningOutline16 />}
          anchor={rootRef.current?.closest<HTMLElement>('[data-composer-card]') ?? null}
          onDone={() => { setToast(null) }}
        />
      )}
    </div>
  )
}
