import { useEffect, useLayoutEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { desktopOverlayToken, type DesktopOverlayBridge } from './desktop-overlay.ts'
import css from './Toast.module.css'

/** Full-opacity hold before the fade starts. Must agree with the stylesheet's
 * toast-fade delay (Toast.module.css) or the banner unmounts mid-fade. */
const HOLD_MS = 3000
/** Fade duration. Must agree with the stylesheet's toast-fade duration. */
const FADE_MS = 1000
let toastSequence = 0

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/gu, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character] ?? character)
}

/** 生成原生通知内容；与 DOM Toast 共用对比色与阴影，但由透明视图承载。 */
function nativeToastContent(text: string): { html: string; css: string } {
  const background = desktopOverlayToken('--dsw-alias-button-contrast-fill', 'CanvasText')
  const label = desktopOverlayToken('--dsw-alias-label-primary-inverted', 'Canvas')
  const font = desktopOverlayToken('--dsw-font-family', 'sans-serif')
  const shadow = desktopOverlayToken('--dsw-shadow-lv3', '0 12px 32px rgba(0, 0, 0, .16)')
  return {
    html: `<div class="ovt-wrap"><div class="ovt" role="status">${escapeHtml(text)}</div></div>`,
    css: `
      :root { color-scheme: light dark; }
      html, body { font-family: ${font}; }
      .ovt-wrap { display: flex; align-items: center; justify-content: center; width: 100%; height: 100%; }
      .ovt { box-sizing: border-box; max-width: 100%; padding: 12px 16px; border-radius: 14px;
        background: ${background}; color: ${label}; font: 14px/22px ${font};
        box-shadow: ${shadow}; text-align: center; animation: ovt-in 160ms ease-out; }
      @keyframes ovt-in { from { opacity: 0; transform: translateY(-6px); } to { opacity: 1; transform: none; } }
      @media (prefers-reduced-motion: reduce) { .ovt { animation: none; } }
    `,
  }
}

/**
 * Transient top-center banner: slides in, holds at full opacity, fades out,
 * then reports done so the owner can unmount it. Re-showing the same text
 * restarts the cycle when the owner remounts the component (key it by a
 * per-show sequence). Rendered through a body portal so an owner inside a
 * transformed or filtered ancestor cannot trap the fixed banner in that
 * ancestor's box.
 *
 * @param props.text - resolved banner copy; the owner passes localized text.
 * @param props.icon - optional leading glyph (e.g. a warning icon).
 * @param props.anchor - optional element whose horizontal center the banner
 * follows (e.g. the composer card, so the banner centers over the chat column
 * rather than the whole window); omitted, it centers on the viewport.
 * @param props.overlay - 桌面原生页面存在时使用透明浮层，否则走 body portal。
 * @param props.onDone - called once the fade completes; unmount the toast here.
 * @returns the floating banner.
 */
export function Toast({ text, icon, anchor, overlay, onDone }: {
  text: string
  icon?: ReactNode
  anchor?: HTMLElement | null
  /** 桌面原生页面存在时，把通知放到页面之上的透明层，避免被网页视图遮住。 */
  overlay?: DesktopOverlayBridge | null
  onDone: () => void
}) {
  const [nativeId] = useState(() => `desktop-toast-${++toastSequence}`)
  const [nativeShown, setNativeShown] = useState(overlay != null)
  useEffect(() => {
    const timer = setTimeout(onDone, HOLD_MS + FADE_MS)
    return () => { clearTimeout(timer) }
  }, [onDone])
  useEffect(() => {
    if (overlay == null) { setNativeShown(false); return }
    let cancelled = false
    const width = Math.min(560, Math.max(240, text.length * 14 + 32))
    const height = 72
    void overlay.show({
      id: nativeId,
      bounds: {
        x: Math.max(0, Math.round((window.innerWidth - width) / 2)),
        y: 120,
        width,
        height,
      },
      content: nativeToastContent(text),
      focus: false,
      dismissOnBlur: false,
    }).then((shown) => {
      if (!cancelled) setNativeShown(shown)
    }).catch(() => {
      if (!cancelled) setNativeShown(false)
    })
    return () => {
      cancelled = true
      void overlay.hide(nativeId)
    }
  }, [overlay, nativeId, text])
  // Anchor-centered placement re-measures on window resizes; the banner lives
  // four seconds, so sub-window layout drift within that span stays out of
  // scope.
  const [left, setLeft] = useState<number | null>(null)
  useLayoutEffect(() => {
    if (anchor == null) return
    const measure = (): void => {
      const rect = anchor.getBoundingClientRect()
      setLeft(rect.left + rect.width / 2)
    }
    measure()
    window.addEventListener('resize', measure)
    return () => { window.removeEventListener('resize', measure) }
  }, [anchor])
  if (nativeShown) return null
  return createPortal(
    <div className={css.toast} role="alert" style={left === null ? undefined : { left }}>
      {icon !== undefined && <span className={css.icon} aria-hidden>{icon}</span>}
      <span className={css.text}>{text}</span>
    </div>,
    document.body,
  )
}
