/** 页面尺寸预览：预设与自定义尺寸共用顶栏，退出交还所属面板恢复原尺寸。 */
import { useEffect, useState, type FormEvent } from 'react'
import { IconChevronDownOutline14, IconCloseOutline16 } from 'coding-client-ui-icons'
import { Button, Input, Menu, Modal, Tooltip } from 'coding-client-ui-primitives'
import type { InjectFace, PropsLocale } from 'coding-client-ui-slots'
import { NS, type BrowserEgoKey } from './locales.ts'
import css from './BrowserViewportControls.module.css'

export interface BrowserViewportChoice {
  readonly width: number
  readonly height: number
}

interface Props extends InjectFace<{
  onPreview: (choice: BrowserViewportChoice) => Promise<void>
  onExit: () => Promise<void>
  /** 菜单是 portal 浮层；桌面端需要据此先撤下压在最上层的原生页面。 */
  onMenuOpenChange: (open: boolean) => void
}>, PropsLocale<typeof NS> {
  sessionId: string
  targetId: string | null
  previewing: boolean
  currentWidth: number | null
  currentHeight: number | null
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
  sessionId, targetId, previewing, currentWidth, currentHeight, visible, disabled, onPreview, onExit,
  onMenuOpenChange, t,
}: Props) {
  const [open, setOpen] = useState(false)
  const [custom, setCustom] = useState(false)
  const [width, setWidth] = useState('1280')
  const [height, setHeight] = useState('800')
  const [invalid, setInvalid] = useState(false)
  const [page, setPage] = useState(targetId)
  if (page !== targetId) {
    setPage(targetId)
    setOpen(false)
    setCustom(false)
    setInvalid(false)
  }
  useEffect(() => {
    if (targetId !== null) return
    setOpen(false)
    setCustom(false)
    setInvalid(false)
  }, [targetId])
  // 面板隐藏、操作开始或菜单被关闭时都要通知所属面板，让原生页面及时归位。
  useEffect(() => { onMenuOpenChange(open) }, [open, onMenuOpenChange])
  useEffect(() => {
    if (visible && !disabled) return
    setOpen(false)
  }, [visible, disabled])
  const text = (key: BrowserEgoKey, params?: Record<string, unknown>): string => t(key, params)
  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    const nextWidth = integer(width, 200, 3840)
    const nextHeight = integer(height, 200, 2160)
    if (nextWidth === null || nextHeight === null) { setInvalid(true); return }
    setInvalid(false)
    setCustom(false)
    void onPreview({ width: nextWidth, height: nextHeight })
  }
  const selected = !previewing ? 'original'
    : currentWidth === 390 && currentHeight === 844 ? 'mobile'
      : currentWidth === 768 && currentHeight === 1024 ? 'tablet' : 'custom'
  return <div className={css.root} aria-label={text('viewport')}>
    <span className={css.status}>
      {previewing && currentWidth !== null && currentHeight !== null
        ? text('viewportPreview', { width: currentWidth, height: currentHeight })
        : text('viewportFit')}
    </span>
    <Menu open={open} onClose={() => { setOpen(false) }} portal compact keyboardNavigation
      anchor={<Tooltip label={text('viewport')} side="bottom"><button type="button" className={css.trigger}
        aria-label={text('viewport')} aria-expanded={open} disabled={disabled}
        onClick={() => { setOpen(current => !current) }}>
        <span>{text('viewport')}</span><IconChevronDownOutline14 size={12} />
      </button></Tooltip>}
      selectedId={selected}
      items={[
        { id: 'original', label: text('viewportOriginal'), disabled: !previewing },
        { id: 'mobile', label: text('viewportMobile') },
        { id: 'tablet', label: text('viewportTablet') },
        { id: 'custom', label: text('viewportCustom') },
      ]}
      onSelect={(id) => {
        setOpen(false)
        if (id === 'custom') { setInvalid(false); setCustom(true); return }
        if (id === 'original') { void onExit(); return }
        void onPreview(id === 'mobile' ? { width: 390, height: 844 } : { width: 768, height: 1024 })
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
