/** 页面尺寸预览：预设与自定义尺寸共用顶栏，退出交还所属面板恢复原尺寸。 */
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { IconChevronDownOutline14, IconCloseOutline16 } from 'coding-client-ui-icons'
import {
  Button, Input, Menu, Modal, Tooltip, type DesktopOverlayBridge, type DesktopOverlayEvent,
} from 'coding-client-ui-primitives'
import type { InjectFace, PropsLocale } from 'coding-client-ui-slots'
import { NS, type BrowserEgoKey } from './locales.ts'
import {
  VIEWPORT_MENU_CARD, VIEWPORT_OVERLAY_ID, viewportMenuContent, type ViewportMenuItem,
} from './viewport-menu.ts'
import css from './BrowserViewportControls.module.css'

export interface BrowserViewportChoice {
  readonly width: number
  readonly height: number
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
  disabled: boolean
}

function integer(value: string, min: number, max: number): number | null {
  if (!/^\d+$/u.test(value)) return null
  const result = Number(value)
  return Number.isSafeInteger(result) && result >= min && result <= max ? result : null
}

/** 工具栏只显示状态与操作；自定义尺寸在模态框里编辑，不常驻占用画面。 */
export function BrowserViewportControls({
  sessionId, targetId, previewing, currentWidth, currentHeight, overlay, visible, disabled, onPreview, onExit, t,
}: Props) {
  const [open, setOpen] = useState(false)
  const [custom, setCustom] = useState(false)
  const [width, setWidth] = useState('1280')
  const [height, setHeight] = useState('800')
  const [invalid, setInvalid] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    setOpen(false)
    setCustom(false)
    setInvalid(false)
    if (overlay !== null) void overlay.hide(VIEWPORT_OVERLAY_ID)
  }, [targetId, overlay])
  useEffect(() => {
    if (visible && !disabled) return
    setOpen(false)
    if (overlay !== null) void overlay.hide(VIEWPORT_OVERLAY_ID)
  }, [visible, disabled, overlay])
  const text = (key: BrowserEgoKey, params?: Record<string, unknown>): string => t(key, params)
  const items: readonly ViewportMenuItem[] = [
    { command: 'original', label: text('viewportOriginal'), disabled: !previewing, selected: !previewing },
    { command: 'mobile', label: text('viewportMobile'), disabled: false,
      selected: previewing && currentWidth === 390 && currentHeight === 844 },
    { command: 'tablet', label: text('viewportTablet'), disabled: false,
      selected: previewing && currentWidth === 768 && currentHeight === 1024 },
    { command: 'custom', label: text('viewportCustom'), disabled: false, selected: false },
  ]
  const selected = items.find(item => item.selected)?.command ?? 'original'
  /**
   * 执行菜单项；本地菜单与桌面原生浮层共用同一组动作。
   * @param command - 菜单项的稳定标识。
   */
  function choose(command: string): void {
    if (command === 'custom') { setInvalid(false); setCustom(true); return }
    if (command === 'original') { void onExit(); return }
    if (command === 'mobile') { void onPreview({ width: 390, height: 844 }); return }
    if (command === 'tablet') { void onPreview({ width: 768, height: 1024 }) }
  }
  /** 打开桌面浮层并按按钮位置把菜单放进窗口；放不下时改到按钮上方。 */
  async function openDesktopMenu(): Promise<void> {
    const button = trigger.current
    if (overlay === null || button === null) return
    const rect = button.getBoundingClientRect()
    const padding = VIEWPORT_MENU_CARD.padding
    const viewWidth = VIEWPORT_MENU_CARD.width + padding * 2
    const viewHeight = VIEWPORT_MENU_CARD.height + padding * 2
    const maxX = Math.max(0, window.innerWidth - viewWidth)
    const maxY = Math.max(0, window.innerHeight - viewHeight)
    const cardX = Math.min(Math.max(0, rect.right - VIEWPORT_MENU_CARD.width), Math.max(0, window.innerWidth - VIEWPORT_MENU_CARD.width))
    const below = rect.bottom + 4
    const above = rect.top - 4 - VIEWPORT_MENU_CARD.height
    const cardY = below + VIEWPORT_MENU_CARD.height + padding <= window.innerHeight ? below
      : Math.max(0, above)
    const shown = await overlay.show({
      id: VIEWPORT_OVERLAY_ID,
      bounds: {
        x: Math.min(Math.max(0, cardX - padding), maxX),
        y: Math.min(Math.max(0, cardY - padding), maxY),
        width: viewWidth,
        height: viewHeight,
      },
      content: viewportMenuContent(items),
    })
    if (!shown) { setOpen(false); return }
    setOpen(true)
  }
  async function toggleMenu(): Promise<void> {
    if (disabled) return
    if (overlay === null) { setOpen(current => !current); return }
    if (open) {
      setOpen(false)
      await overlay.hide(VIEWPORT_OVERLAY_ID)
      return
    }
    await openDesktopMenu()
  }
  const latestEvent = useRef<(event: DesktopOverlayEvent) => void>(() => {})
  latestEvent.current = (event) => {
    if (event.id !== VIEWPORT_OVERLAY_ID) return
    setOpen(false)
    if (overlay !== null) void overlay.hide(VIEWPORT_OVERLAY_ID)
    if (event.type === 'command') choose(event.command)
  }
  useEffect(() => {
    if (overlay === null) return
    const stop = overlay.subscribe((event) => { latestEvent.current(event) })
    return () => {
      stop()
      void overlay.hide(VIEWPORT_OVERLAY_ID)
    }
  }, [overlay])
  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    const nextWidth = integer(width, 200, 3840)
    const nextHeight = integer(height, 200, 2160)
    if (nextWidth === null || nextHeight === null) { setInvalid(true); return }
    setInvalid(false)
    setCustom(false)
    void onPreview({ width: nextWidth, height: nextHeight })
  }
  return <div className={css.root} aria-label={text('viewport')}>
    <span className={css.status}>
      {previewing && currentWidth !== null && currentHeight !== null
        ? text('viewportPreview', { width: currentWidth, height: currentHeight })
        : text('viewportFit')}
    </span>
    <Menu open={overlay === null && open} onClose={() => { setOpen(false) }} portal compact keyboardNavigation
      anchor={<Tooltip label={text('viewport')} side="bottom"><button ref={trigger} type="button" className={css.trigger}
        aria-label={text('viewport')} aria-expanded={open} aria-haspopup="menu" disabled={disabled}
        onClick={() => { void toggleMenu() }}>
        <span>{text('viewport')}</span><IconChevronDownOutline14 size={12} />
      </button></Tooltip>}
      selectedId={selected}
      items={items.map(item => ({ id: item.command, label: item.label, disabled: item.disabled }))}
      onSelect={(id) => {
        setOpen(false)
        choose(id)
      }} />
    {previewing && <Tooltip label={text('viewportExit')} side="bottom"><button type="button" className={css.exit}
      aria-label={text('viewportExit')} disabled={disabled} onClick={() => { void onExit() }}>
      <IconCloseOutline16 size={14} />
    </button></Tooltip>}
    <Modal open={custom} onClose={() => { setCustom(false) }} title={text('viewportCustom')}
      closeLabel={text('closeCustomViewport')} trapFocus className={css.dialog ?? ''}
      footer={<div className={css.actions}>
        <Button size="sm" variant="outline" onClick={() => { setCustom(false) }}>{text('viewportCancel')}</Button>
        <Button size="sm" variant="primary" form={`viewport-custom-${sessionId}`} type="submit">{text('viewportApply')}</Button>
      </div>}>
      <form id={`viewport-custom-${sessionId}`} className={css.custom} onSubmit={submit}>
        <label htmlFor={`viewport-width-${sessionId}`}>{text('viewportCustomWidth')}</label>
        <Input id={`viewport-width-${sessionId}`} value={width} inputMode="numeric" autoFocus
          onChange={(event) => { setWidth(event.target.value); setInvalid(false) }} />
        <label htmlFor={`viewport-height-${sessionId}`}>{text('viewportCustomHeight')}</label>
        <Input id={`viewport-height-${sessionId}`} value={height} inputMode="numeric"
          onChange={(event) => { setHeight(event.target.value); setInvalid(false) }} />
        {invalid && <p role="alert" className={css.invalid}>{text('viewportInvalid')}</p>}
      </form>
    </Modal>
  </div>
}
