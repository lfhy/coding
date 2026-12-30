/** 页面尺寸预览：预设与自定义尺寸共用顶栏，退出交还所属面板恢复原尺寸。 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { Icon, type IconName } from 'coding-client-ui-icons'
import {
  Button, Input, Menu, Modal, Tooltip, type DesktopOverlayBridge, type DesktopOverlayEvent,
} from 'coding-client-ui-primitives'
import type { InjectFace, PropsLocale } from 'coding-client-ui-slots'
import { NS, type BrowserEgoKey } from './locales.ts'
import {
  VIEWPORT_MENU_CARD, VIEWPORT_OVERLAY_ID, viewportMenuContent, viewportMenuHeight, type BrowserMenuAction, type ViewportMenuItem,
} from './viewport-menu.ts'
import panelCss from './AgentBrowserPanel.module.css'
import css from './BrowserViewportControls.module.css'
import { VIEWPORT_PRESETS, viewportDimension, type BrowserViewportChoice } from './viewport-layout.ts'

/** 用同一组回调在宽栏直接执行操作，或由窄栏菜单转交。 */
export interface BrowserToolbarAction extends BrowserMenuAction {
  readonly icon: IconName
  readonly run: () => void
}

interface Props extends InjectFace<{
  onPreview: (choice: BrowserViewportChoice) => Promise<void>
  onExit: () => Promise<void>
}>, PropsLocale<typeof NS> {
  sessionId: string
  targetId: string | null
  previewing: boolean
  currentWidth: number | null
  currentHeight: number | null
  /** 桌面原生浮层入口；存在时菜单渲染在网页视图之上的透明层里。 */
  overlay: DesktopOverlayBridge | null
  visible: boolean
  tools: readonly BrowserToolbarAction[]
  activeDownloads: number
  disabled: boolean
}

/** 页面尺寸与窄栏操作共用右对齐菜单，桌面端由透明原生浮层承载。 */
export function BrowserViewportControls({
  sessionId, targetId, previewing, currentWidth, currentHeight, overlay, visible, disabled, tools, activeDownloads, onPreview, onExit, t,
}: Props) {
  const compact = tools.length > 0
  const menuDisabled = disabled && !compact
  const [open, setOpen] = useState(false)
  const [custom, setCustom] = useState(false)
  const [width, setWidth] = useState(String(VIEWPORT_PRESETS.responsive.width))
  const [height, setHeight] = useState(String(VIEWPORT_PRESETS.responsive.height))
  const [invalid, setInvalid] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const restoreTarget = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (previewing || !visible) {
      restoreTarget.current = visible ? targetId : null
    } else if (restoreTarget.current !== null && !disabled) {
      if (restoreTarget.current === targetId && document.activeElement === document.body) {
        trigger.current?.focus({ preventScroll: true })
      }
      restoreTarget.current = null
    }
  }, [disabled, previewing, targetId, visible])
  // 每个保活标签独占菜单和表单 id，后台标签的清理不能撤下另一栏的菜单。
  const instanceId = useId().replace(/[^a-zA-Z0-9_-]/gu, '')
  const overlayId = `${VIEWPORT_OVERLAY_ID}-${instanceId}`
  const serial = useRef(0)
  const owner = useRef(0)
  const releaseMenu = () => {
    if (owner.current !== 0) {
      owner.current = 0
      if (overlay !== null) void overlay.hide(overlayId)
    }
    setOpen(false)
  }
  useEffect(() => {
    setOpen(false)
    setCustom(false)
    setInvalid(false)
    return () => {
      if (owner.current === 0) return
      owner.current = 0
      if (overlay !== null) void overlay.hide(overlayId)
    }
  }, [targetId, compact, overlay, overlayId, visible, menuDisabled])
  const text = (key: BrowserEgoKey, params?: Record<string, unknown>): string => t(key, params)
  const triggerLabel = compact ? text('browserMore') : text('viewport')
  const description = previewing && currentWidth !== null && currentHeight !== null
    ? text('viewportPreview', { width: currentWidth, height: currentHeight }) : text('viewportFit')
  const matches = (choice: BrowserViewportChoice) =>
    currentWidth === choice.width && currentHeight === choice.height
  const phone = matches(VIEWPORT_PRESETS.mobile)
  const tablet = matches(VIEWPORT_PRESETS.tablet)
  const items: readonly ViewportMenuItem[] = [
    { command: 'original', label: text('viewportOriginal'), disabled: disabled || !previewing, selected: !previewing },
    { command: 'responsive', label: text('viewportResponsive'), disabled, selected: previewing && !phone && !tablet },
    { command: 'mobile', label: text('viewportMobile'), disabled, selected: previewing && phone },
    { command: 'tablet', label: text('viewportTablet'), disabled, selected: previewing && tablet },
    { command: 'custom', label: text('viewportCustom'), disabled, selected: false },
  ]
  const selected = items.find(item => item.selected)?.command ?? 'original'
  /**
   * 执行菜单项；本地菜单与桌面原生浮层共用同一组动作。
   * @param command - 菜单项的稳定标识。
   */
  function choose(command: string): void {
    const action = tools.find(tool => tool.command === command)
    if (action) { action.run(); return }
    if (disabled) return
    if (command === 'custom') {
      if (previewing && currentWidth !== null && currentHeight !== null) {
        setWidth(String(currentWidth))
        setHeight(String(currentHeight))
      }
      setInvalid(false)
      setCustom(true)
      return
    }
    if (command === 'original') { void onExit(); return }
    if (command === 'responsive' || command === 'mobile' || command === 'tablet') {
      void onPreview(VIEWPORT_PRESETS[command])
    }
  }
  /** 打开桌面浮层并按按钮位置把菜单放进窗口；放不下时改到按钮上方。 */
  async function openDesktopMenu(): Promise<void> {
    const button = trigger.current
    if (overlay === null || button === null) return
    const rect = button.getBoundingClientRect()
    const padding = VIEWPORT_MENU_CARD.padding
    const viewWidth = VIEWPORT_MENU_CARD.width + padding * 2
    const cardHeight = viewportMenuHeight(tools.length)
    const viewHeight = cardHeight + padding * 2
    const maxX = Math.max(0, window.innerWidth - viewWidth)
    const maxY = Math.max(0, window.innerHeight - viewHeight)
    const cardX = Math.min(Math.max(0, rect.right - VIEWPORT_MENU_CARD.width), Math.max(0, window.innerWidth - VIEWPORT_MENU_CARD.width))
    const below = rect.bottom + 4
    const above = rect.top - 4 - cardHeight
    const cardY = below + cardHeight + padding <= window.innerHeight ? below
      : Math.max(0, above)
    // 半像素分隔线会让按钮边界带小数，桌面桥只接受整数 CSS 坐标。
    const request = ++serial.current
    owner.current = request
    const shown = await overlay.show({
      id: overlayId,
      bounds: {
        x: Math.round(Math.min(Math.max(0, cardX - padding), maxX)),
        y: Math.round(Math.min(Math.max(0, cardY - padding), maxY)),
        width: viewWidth,
        height: viewHeight,
      },
      content: viewportMenuContent(items, tools, text('viewport')),
    }).catch(() => false)
    if (owner.current !== request) return
    if (!shown) { releaseMenu(); return }
    setOpen(true)
  }
  async function toggleMenu(): Promise<void> {
    if (menuDisabled) return
    if (overlay === null) { setOpen(current => !current); return }
    if (owner.current !== 0) { releaseMenu(); return }
    await openDesktopMenu()
  }
  const latestEvent = useRef<(event: DesktopOverlayEvent) => void>(() => {})
  latestEvent.current = (event) => {
    if (!visible || owner.current === 0 || event.id !== overlayId) return
    releaseMenu()
    if (event.type === 'command') choose(event.command)
  }
  useEffect(() => {
    if (overlay === null) return
    return overlay.subscribe((event) => { latestEvent.current(event) })
  }, [overlay])
  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    const nextWidth = viewportDimension(width, 'width')
    const nextHeight = viewportDimension(height, 'height')
    if (nextWidth === null || nextHeight === null) { setInvalid(true); return }
    setInvalid(false)
    setCustom(false)
    void onPreview({ width: nextWidth, height: nextHeight })
  }
  return <div className={css.root}>
    <Menu open={overlay === null && open} onClose={() => { setOpen(false) }} align="end" portal compact keyboardNavigation
      anchor={<Tooltip label={previewing ? description : triggerLabel} disabled={open} side="top">
        <button ref={trigger} type="button" className={css.trigger} aria-label={triggerLabel}
          aria-description={description} aria-expanded={open} aria-haspopup="menu" disabled={menuDisabled}
          onClick={() => { void toggleMenu() }}>
          {compact ? <Icon name="browser-more" /> : <>
            <Icon name="browser-viewport" />
            <Icon name="workbench-chevron" size={11} />
          </>}
          {compact && activeDownloads > 0 && <span className={panelCss.downloadBadge}>{activeDownloads}</span>}
        </button>
      </Tooltip>}
      selectedId={selected}
      items={[
        ...tools.map(tool => ({ id: tool.command, label: tool.label, icon: <Icon name={tool.icon} size={15} /> })),
        ...compact ? [
          { id: 'divider', type: 'separator' as const },
          { id: 'size', type: 'label' as const, text: text('viewport') },
        ] : [],
        ...items.map(item => ({ id: item.command, label: item.label, disabled: item.disabled })),
      ]}
      onSelect={(id) => {
        setOpen(false)
        choose(id)
      }} />
    <Modal open={custom} onClose={() => { setCustom(false) }} title={text('viewportCustom')}
      closeLabel={text('closeCustomViewport')} trapFocus className={css.dialog ?? ''}
      footer={<div className={css.actions}>
        <Button size="sm" variant="outline" onClick={() => { setCustom(false) }}>{text('viewportCancel')}</Button>
        <Button size="sm" variant="primary" form={`viewport-custom-${sessionId}-${instanceId}`} type="submit">{text('viewportApply')}</Button>
      </div>}>
      <form id={`viewport-custom-${sessionId}-${instanceId}`} className={css.custom} onSubmit={submit}>
        <label htmlFor={`viewport-width-${sessionId}-${instanceId}`}>{text('viewportCustomWidth')}</label>
        <Input id={`viewport-width-${sessionId}-${instanceId}`} value={width} inputMode="numeric" autoFocus
          onChange={(event) => { setWidth(event.target.value); setInvalid(false) }} />
        <label htmlFor={`viewport-height-${sessionId}-${instanceId}`}>{text('viewportCustomHeight')}</label>
        <Input id={`viewport-height-${sessionId}-${instanceId}`} value={height} inputMode="numeric"
          onChange={(event) => { setHeight(event.target.value); setInvalid(false) }} />
        {invalid && <p role="alert" className={css.invalid}>{text('viewportInvalid')}</p>}
      </form>
    </Modal>
  </div>
}
