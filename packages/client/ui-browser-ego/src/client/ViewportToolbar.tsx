/** 预览工具条只编辑 CSS 尺寸和显示比例，不负责页面、会话或原生视图的寿命。 */
import { useId, useState, type KeyboardEvent } from 'react'
import { Icon } from 'coding-client-ui-icons'
import { Input, Tooltip } from 'coding-client-ui-primitives'
import type { PropsLocale } from 'coding-client-ui-slots'
import type { NS } from './locales.ts'
import { VIEWPORT_LIMITS, VIEWPORT_PRESETS, viewportDimension, type BrowserViewportChoice } from './viewport-layout.ts'
import css from './ResponsiveViewport.module.css'

interface Props extends PropsLocale<typeof NS> {
  size: BrowserViewportChoice
  zoom: number | null
  scale: number
  busy: boolean
  onSize: (next: BrowserViewportChoice) => void
  onZoom: (value: number | null) => void
  onExit: () => void
}

/**
 * 预设、数字输入与旋转共用同一条提交路径。两个输入框之间移动焦点时保留未提交的编辑。
 * @param props 当前显示的尺寸、缩放及面板回调。
 * @returns 尺寸工具栏，含可独立退出预览的按钮。
 */
export function ViewportToolbar({ size, zoom, scale, busy, onSize, onZoom, onExit, t }: Props) {
  const [draft, setDraft] = useState<{ width: string; height: string } | null>(null)
  const [invalid, setInvalid] = useState(false)
  const hint = useId()
  const values = draft ?? { width: String(size.width), height: String(size.height) }
  const width = viewportDimension(values.width, 'width')
  const height = viewportDimension(values.height, 'height')
  const preset = Object.entries(VIEWPORT_PRESETS).find(([, value]) =>
    size.width === value.width && size.height === value.height)?.[0] ?? 'custom'
  const rotationBlocked = size.width > VIEWPORT_LIMITS.height[1]
  function cancel(): void {
    setDraft(null)
    setInvalid(false)
  }
  function submit(): void {
    if (!draft) return
    if (width === null || height === null) { setInvalid(true); return }
    cancel()
    if (width !== size.width || height !== size.height) onSize({ width, height })
  }
  const input = (axis: keyof BrowserViewportChoice) => {
    const value = axis === 'width' ? width : height
    const keyDown = (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.nativeEvent.isComposing) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        cancel()
      } else if (event.key === 'Enter') {
        event.preventDefault()
        submit()
      } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault()
        const [min, max] = VIEWPORT_LIMITS[axis]
        const step = (event.shiftKey ? 10 : 1) * (event.key === 'ArrowUp' ? 1 : -1)
        const next = Math.max(min, Math.min(max, (value ?? size[axis]) + step))
        setInvalid(false)
        setDraft({ ...values, [axis]: String(next) })
      }
    }
    return <Input className={css.dimension} inputMode="numeric" value={values[axis]}
      aria-label={t(axis === 'width' ? 'viewportCustomWidth' : 'viewportCustomHeight')}
      aria-invalid={invalid && value === null} aria-describedby={invalid ? hint : undefined}
      onFocus={(event) => { event.currentTarget.select() }} onKeyDown={keyDown}
      onChange={(event) => { setInvalid(false); setDraft({ ...values, [axis]: event.currentTarget.value }) }} />
  }
  return <>
    <div role="group" className={css.bar} aria-label={t('viewportToolbar')} aria-busy={busy}>
      <span className={css.label}>{t('viewportSize')}</span>
      <label className={css.preset}>
        <span>{preset === 'mobile' ? t('viewportPhoneLabel') : preset === 'tablet'
          ? t('viewportTabletLabel') : t('viewportResponsive')}</span>
        <Icon name="workbench-chevron" size={12} />
        <select aria-label={t('viewportPreset')} value={preset} onChange={(event) => {
          const value = event.currentTarget.value
          if (value === 'responsive' || value === 'mobile' || value === 'tablet') {
            cancel()
            onSize(VIEWPORT_PRESETS[value])
          }
        }}>
          {preset === 'custom' && <option value="custom" hidden>{t('viewportResponsive')}</option>}
          <option value="responsive">{t('viewportResponsive')} 1280 × 800</option>
          <option value="mobile">{t('viewportMobile')}</option>
          <option value="tablet">{t('viewportTablet')}</option>
        </select>
      </label>
      <div className={css.fields} onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) submit()
      }}>
        {input('width')}<span aria-hidden="true">×</span>{input('height')}
      </div>
      <Tooltip label={t(rotationBlocked ? 'viewportRotateUnavailable' : 'viewportRotate')} side="top">
        <button type="button" className={css.tool} aria-label={t('viewportRotate')} disabled={rotationBlocked}
          onClick={() => { cancel(); onSize({ width: size.height, height: size.width }) }}>
          <Icon name="browser-rotate" size={16} />
        </button>
      </Tooltip>
      <label className={css.zoom}>
        <span>{Math.round(scale * 100)}%</span><Icon name="workbench-chevron" size={12} />
        <select aria-label={t('viewportZoom')} value={zoom ?? 'fit'} onChange={(event) => {
          const value = event.currentTarget.value
          onZoom(value === 'fit' ? null : Number(value))
        }}>
          <option value="fit">{t('viewportFit')}</option>
          {[0.25, 0.5, 0.75, 1].map(value => <option key={value} value={value}>{value * 100}%</option>)}
        </select>
      </label>
      <Tooltip label={t('viewportExit')} side="top">
        <button type="button" className={css.exit} aria-label={t('viewportExit')} disabled={busy}
          onMouseDown={(event) => { event.preventDefault() }} onClick={onExit}>
          <Icon name="workbench-close" size={14} />
        </button>
      </Tooltip>
    </div>
    {invalid && <p id={hint} role="alert" className={css.error}>{t('viewportInvalid')}</p>}
  </>
}
