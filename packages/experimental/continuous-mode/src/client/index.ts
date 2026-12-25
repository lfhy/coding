// 持续模式 UI 通过模块加载器运行，组件边界由宿主 slot 契约负责。
/* oxlint-disable -- 该文件是内置浏览器模块的自包含渲染实现。 */
// @ts-nocheck
window.__ModuleLoader__.load({
  id: 'coding-continuous-mode',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    const CHIP_STYLE_ID = 'dsh-continuous-mode-chip-style'
    const POLL_INTERVAL_MS = 3000
    const HIDDEN_POLL_INTERVAL_MS = 5000
    const STATUS_EVENT = 'coding-continuous-mode:status'
    const CRYSTAL_TAU = Math.PI * 2

    // 星光轨道使用固定的尘埃与散景粒子分布，保证每次绘制风格一致。
    let crystalSeed = 0xC0FFEE
    const crystalRandom = () => {
      crystalSeed = (Math.imul(crystalSeed, 1664525) + 1013904223) >>> 0
      return crystalSeed / 4294967296
    }
    const CRYSTAL_DUST = Array.from({ length: 58 }, (_, i) => ({
      u: crystalRandom(),
      v: crystalRandom(),
      r: 0.75 + crystalRandom() * 1.55,
      dir: i % 2 ? 1 : -1,
      speed: 0.018 + crystalRandom() * 0.043,
      tw: 1.6 + crystalRandom() * 3.6,
      ph: crystalRandom() * CRYSTAL_TAU,
      tint: crystalRandom() > 0.72 ? 1 : 0,
      glint: i % 13 === 0,
    }))
    const CRYSTAL_BOKEH = Array.from({ length: 9 }, (_, i) => ({
      u: crystalRandom(),
      v: 0.22 + crystalRandom() * 0.56,
      r: 0.10 + crystalRandom() * 0.13,
      dir: i % 2 ? -1 : 1,
      speed: 0.010 + crystalRandom() * 0.021,
      ph: crystalRandom() * CRYSTAL_TAU,
      tint: i % 3 === 0 ? 1 : 0,
    }))

    function crystalMod01(value) {
      return value - Math.floor(value)
    }

    function paintCrystalGlass(g, width, height, time) {
      if (!g || width <= 0 || height <= 0) return
      const W = width
      const H = height
      const radius = H / 2
      const top = 0
      const cy = H / 2
      const x = 0
      const railW = W
      const rr = (rx, ry, rw, rh, r) => {
        g.beginPath()
        g.roundRect(rx, ry, rw, rh, Math.max(0, Math.min(r, Math.abs(rw) / 2, Math.abs(rh) / 2)))
      }
      const fillRR = (rx, ry, rw, rh, r, fill) => {
        rr(rx, ry, rw, rh, r)
        g.fillStyle = fill
        g.fill()
      }
      const circle = (cx, cy0, r, fill, stroke = null, lineWidth = 1) => {
        g.beginPath()
        g.arc(cx, cy0, r, 0, CRYSTAL_TAU)
        if (fill) {
          g.fillStyle = fill
          g.fill()
        }
        if (stroke) {
          g.strokeStyle = stroke
          g.lineWidth = lineWidth
          g.stroke()
        }
      }
      const blob = (bx, by, rx, ry, color, alpha) => {
        g.save()
        g.translate(bx, by)
        g.scale(1, ry / rx)
        const gradient = g.createRadialGradient(0, 0, 0, 0, 0, rx)
        gradient.addColorStop(0, `rgba(${color[0]},${color[1]},${color[2]},${alpha})`)
        gradient.addColorStop(0.55, `rgba(${color[0]},${color[1]},${color[2]},${alpha * 0.54})`)
        gradient.addColorStop(1, `rgba(${color[0]},${color[1]},${color[2]},0)`)
        g.fillStyle = gradient
        g.beginPath()
        g.arc(0, 0, rx, 0, CRYSTAL_TAU)
        g.fill()
        g.restore()
      }

      g.save()
      g.clearRect(0, 0, W, H)
      rr(0, 0, W, H, radius)
      g.clip()

      const glassBase = g.createLinearGradient(x, cy, x + railW, cy)
      glassBase.addColorStop(0, '#4A278B')
      glassBase.addColorStop(0.22, '#653DB2')
      glassBase.addColorStop(0.46, '#8056CB')
      glassBase.addColorStop(0.58, '#7449BD')
      glassBase.addColorStop(0.78, '#6036A9')
      glassBase.addColorStop(1, '#5B32A4')
      g.fillStyle = glassBase
      g.fillRect(0, 0, W, H)

      const inner = g.createLinearGradient(x, top, x + railW, top + H)
      inner.addColorStop(0, 'rgba(176,129,255,.19)')
      inner.addColorStop(0.36, 'rgba(205,166,255,.12)')
      inner.addColorStop(0.72, 'rgba(128,110,255,.08)')
      inner.addColorStop(1, 'rgba(45,25,105,.16)')
      g.fillStyle = inner
      g.fillRect(x, top, railW, H)

      for (const cloud of CRYSTAL_BOKEH) {
        const travel = railW + H * 1.5
        const bx = x - H * 0.75 + crystalMod01(cloud.u + cloud.dir * cloud.speed * time) * travel
        const by = cy + (cloud.v - 0.5) * H * 0.64 + Math.sin(time * 0.64 + cloud.ph) * H * 0.035
        const br = cloud.r * railW
        blob(bx, by, br, br * 0.72, cloud.tint ? [186, 207, 255] : [224, 187, 255], cloud.tint ? 0.115 : 0.09)
      }

      const dustScale = Math.max(0.54, H / 74)
      const innerTravel = railW - H * 1.15
      for (const star of CRYSTAL_DUST) {
        const u = crystalMod01(star.u + star.dir * star.speed * time)
        const sx = x + H * 0.56 + u * innerTravel
        const sy = cy + (star.v - 0.5) * H * 0.62 + Math.sin(time * 0.9 * star.dir + star.ph) * H * 0.014
        const edge = Math.min(1, u / 0.055, (1 - u) / 0.055)
        const twinkle = 0.5 + 0.5 * Math.sin(time * star.tw + star.ph)
        const alpha = (0.24 + 0.62 * twinkle) * edge
        const rad = star.r * dustScale
        const color = star.tint ? '#D7DCFF' : '#FFFFFF'
        g.save()
        g.globalAlpha = alpha
        if (star.glint) {
          const gr = Math.max(2, rad * 3.4)
          const glow = g.createRadialGradient(sx, sy, 0, sx, sy, gr)
          glow.addColorStop(0, 'rgba(255,255,255,.48)')
          glow.addColorStop(1, 'rgba(255,255,255,0)')
          g.fillStyle = glow
          g.beginPath()
          g.arc(sx, sy, gr, 0, CRYSTAL_TAU)
          g.fill()
          g.strokeStyle = color
          g.lineWidth = Math.max(0.62, rad * 0.72)
          g.lineCap = 'round'
          g.beginPath()
          g.moveTo(sx - gr * 0.82, sy)
          g.lineTo(sx + gr * 0.82, sy)
          g.moveTo(sx, sy - gr * 0.64)
          g.lineTo(sx, sy + gr * 0.64)
          g.stroke()
        }
        circle(sx, sy, rad, color)
        g.restore()
      }

      const sweepX = x - railW * 0.35 + crystalMod01(time * 0.115) * railW * 1.7
      const sheen = g.createLinearGradient(sweepX - H * 1.55, 0, sweepX + H * 1.55, 0)
      sheen.addColorStop(0, 'rgba(255,255,255,0)')
      sheen.addColorStop(0.46, 'rgba(236,223,255,.105)')
      sheen.addColorStop(0.55, 'rgba(255,255,255,.15)')
      sheen.addColorStop(0.68, 'rgba(255,255,255,.04)')
      sheen.addColorStop(1, 'rgba(255,255,255,0)')
      g.fillStyle = sheen
      g.fillRect(x, top, railW, H)

      const highlight = g.createLinearGradient(x, 0, x + railW, 0)
      highlight.addColorStop(0, 'rgba(255,255,255,.05)')
      highlight.addColorStop(0.16, 'rgba(255,255,255,.55)')
      highlight.addColorStop(0.47, 'rgba(255,255,255,.24)')
      highlight.addColorStop(0.77, 'rgba(255,255,255,.12)')
      highlight.addColorStop(1, 'rgba(255,255,255,.06)')
      fillRR(x + H * 0.16, top + H * 0.085, railW - H * 0.32, H * 0.105, H * 0.055, highlight)

      const volume = g.createLinearGradient(0, top, 0, top + H)
      volume.addColorStop(0, 'rgba(255,255,255,.08)')
      volume.addColorStop(0.22, 'rgba(255,255,255,0)')
      volume.addColorStop(0.64, 'rgba(24,9,67,0)')
      volume.addColorStop(1, 'rgba(19,7,55,.36)')
      g.fillStyle = volume
      g.fillRect(x, top, railW, H)

      g.strokeStyle = 'rgba(48,20,108,.38)'
      g.lineWidth = 1.15
      rr(0.575, 0.575, W - 1.15, H - 1.15, Math.max(0, radius - 0.575))
      g.stroke()
      g.restore()
    }

    function CrystalCanvas() {
      const canvasRef = useRef(null)
      useEffect(() => {
        const canvas = canvasRef.current
        if (!canvas || typeof canvas.getContext !== 'function') return undefined
        const context = canvas.getContext('2d')
        if (!context) return undefined
        let stopped = false
        let raf = 0
        let width = 0
        let height = 0
        let dpr = 2
        const reduced = typeof window.matchMedia === 'function'
          && window.matchMedia('(prefers-reduced-motion: reduce)').matches
        const started = performance.now()
        const paintAt = (time) => {
          if (width <= 0 || height <= 0) return
          context.setTransform(dpr, 0, 0, dpr, 0, 0)
          paintCrystalGlass(context, width, height, reduced ? 4.2 : time)
        }
        const resize = () => {
          const rect = canvas.getBoundingClientRect()
          const nextWidth = Math.max(0, rect.width)
          const nextHeight = Math.max(0, rect.height)
          const nextDpr = Math.min(3, Math.max(2, window.devicePixelRatio || 1))
          if (nextWidth === width && nextHeight === height && nextDpr === dpr) return
          width = nextWidth
          height = nextHeight
          dpr = nextDpr
          canvas.width = Math.max(1, Math.round(width * dpr))
          canvas.height = Math.max(1, Math.round(height * dpr))
          if (reduced) paintAt(4.2)
        }
        resize()
        const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null
        observer?.observe(canvas)
        const draw = (now) => {
          if (stopped) return
          paintAt((now - started) / 1000)
          raf = requestAnimationFrame(draw)
        }
        // 减少动态效果时只绘制一帧静态星光；组件仅在持续模式开启时挂载，关闭即停止动画。
        if (!reduced) raf = requestAnimationFrame(draw)
        return () => {
          stopped = true
          cancelAnimationFrame(raf)
          observer?.disconnect()
        }
      }, [])
      return h('canvas', { ref: canvasRef, 'aria-hidden': true })
    }

    function ensureChipStyle() {
      if (typeof document === 'undefined' || !document.head) return
      let style = document.getElementById(CHIP_STYLE_ID)
      if (!style) {
        style = document.createElement('style')
        style.id = CHIP_STYLE_ID
        document.head.appendChild(style)
      }
      style.textContent = `
.dsh-continuous-chip__starlight{
  position:relative;
  flex:1 1 auto;
  min-width:0;
  height:30px;
  box-sizing:border-box;
  border-radius:999px;
  overflow:hidden;
  box-shadow:0 2px 8px rgba(65,27,148,.22),inset 0 0 0 1px rgba(50,21,112,.25);
}
.dsh-continuous-chip__starlight canvas{
  position:absolute;
  inset:0;
  display:block;
  width:100%;
  height:100%;
  pointer-events:none;
}
.dsh-continuous-chip__infinity-button{
  flex:none;
  margin-left:auto;
  width:32px;
  height:32px;
  box-sizing:border-box;
  display:grid;
  place-items:center;
  padding:0;
  border:1px solid #d9dde7;
  border-radius:50%;
  appearance:none;
  -webkit-appearance:none;
  background:linear-gradient(180deg,#fff 0%,#f8f9fb 100%);
  color:#6b49be;
  cursor:pointer;
  transition:background-color .16s ease,border-color .16s ease,color .16s ease;
}
.dsh-continuous-chip__infinity-button:hover:not(:disabled){border-color:rgba(107,74,193,.4);background:#f3edff}
.dsh-continuous-chip__infinity-button:focus-visible{outline:2px solid #7a5be0;outline-offset:2px}
.dsh-continuous-chip__infinity-button:disabled{opacity:.45;cursor:default}
.dsh-continuous-chip__infinity-button[aria-checked="true"]{background:#ede5ff;border-color:#c7a8ff;color:#5b31ad}
.dsh-continuous-chip__infinity{display:block;width:18px;height:18px}

@media (prefers-color-scheme:dark){
  .dsh-continuous-chip__infinity-button{border-color:#4a4c5c;background:#2b2d38;color:#c6a8ff}
  .dsh-continuous-chip__infinity-button:hover:not(:disabled){border-color:rgba(193,160,255,.42);background:#3a334a}
  .dsh-continuous-chip__infinity-button[aria-checked="true"]{background:#4a3575;border-color:#8a63d2;color:#f0e5ff}
}

/* 开启持续模式时显示在输入框模型名旁的状态标记。 */
.dsh-cm-model-label{display:inline-flex;align-items:center;gap:4px;max-width:100%;min-width:0;vertical-align:baseline;white-space:nowrap}
.dsh-cm-model-label__name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-cm-model-badge{flex:none;display:inline-flex;align-items:center;justify-content:center;height:16px;padding:0 5px;box-sizing:border-box;border-radius:5px;background:#e8f1ff;color:#2469c7;font-family:inherit;font-size:10px;font-weight:650;line-height:16px;letter-spacing:.01em;vertical-align:baseline}
.dsh-cm-model-badge[data-tone="neutral"]{background:#eeeef2;color:#666977}
.dsh-cm-model-badge[data-tone="success"]{background:#e5f7ec;color:#247e4e}
.dsh-cm-model-badge[data-tone="warning"]{background:#fff2dc;color:#96601a}
.dsh-cm-trigger-mode{flex:none;display:inline-flex;align-items:center;gap:3px;margin-left:1px;color:#6a3fc0;font-weight:500;letter-spacing:.01em}
.dsh-cm-trigger-mode::before{content:"✦";display:inline-block;font-size:9px;line-height:1;color:#8152d6;transform:translateY(-.5px)}
@media (prefers-color-scheme:dark){
  .dsh-cm-model-badge{background:#213552;color:#8fc1ff}
  .dsh-cm-model-badge[data-tone="neutral"]{background:#343541;color:#c4c5d0}
  .dsh-cm-model-badge[data-tone="success"]{background:#1d3a2c;color:#86dfb0}
  .dsh-cm-model-badge[data-tone="warning"]{background:#423523;color:#f3c77a}
  .dsh-cm-trigger-mode{color:#c8a5ff}
  .dsh-cm-trigger-mode::before{color:#b58cff}
}
`
    }

    function sameState(left, right) {
      if (left === right) return true
      if (!left || !right) return false
      const lg = left.goal
      const rg = right.goal
      const ls = left.lastStop
      const rs = right.lastStop
      return left.sessionId === right.sessionId
        && left.enabled === right.enabled
        && left.waiting === right.waiting
        && (left.phase ?? null) === (right.phase ?? null)
        && Boolean(left.reasoningBoosted) === Boolean(right.reasoningBoosted)
        && (left.lastError ?? null) === (right.lastError ?? null)
        && (lg?.id ?? null) === (rg?.id ?? null)
        && (lg?.revision ?? null) === (rg?.revision ?? null)
        && (lg?.phase ?? null) === (rg?.phase ?? null)
        && (lg?.activation ?? null) === (rg?.activation ?? null)
        && (lg?.roundsStarted ?? null) === (rg?.roundsStarted ?? null)
        && (lg?.maxGoalRounds ?? null) === (rg?.maxGoalRounds ?? null)
        && (ls?.reason ?? null) === (rs?.reason ?? null)
        && (ls?.at ?? null) === (rs?.at ?? null)
        && left.paused === right.paused
        && JSON.stringify(left.review ?? null) === JSON.stringify(right.review ?? null)
        && JSON.stringify(left.companion ?? null) === JSON.stringify(right.companion ?? null)
        && left.stage === right.stage
        && left.reviewing === right.reviewing
        && left.iteration === right.iteration
        && left.roundsBanked === right.roundsBanked
        && Math.floor((left.elapsedMs ?? 0) / 60000) === Math.floor((right.elapsedMs ?? 0) / 60000)
    }

    const COPY = {
      zh: {
        triggerWork: '持续',
        triggerAudit: '打磨',
        onTitle: '持续模式已开启（深度工作）：自动续跑直到工作目标完成，然后继续进入独立复查与打磨阶段。再次点击 ∞ 可关闭并恢复原生推理档位',
        auditTitle: '持续模式已开启（独立复查与打磨）：正在继续查漏补缺并验证。再次点击 ∞ 可关闭并恢复原生推理档位',
        aria: '持续模式',
        ariaOn: '关闭持续模式',
        ariaOff: '开启持续模式',
      },
      en: {
        triggerWork: 'Persistent',
        triggerAudit: 'Polish',
        onTitle: 'Persistent mode is on. Click ∞ again to switch off and restore your reasoning setting',
        auditTitle: 'Persistent mode is running its independent review. Click ∞ again to switch off and restore your reasoning setting',
        aria: 'Persistent mode',
        ariaOn: 'Turn off persistent mode',
        ariaOff: 'Turn on persistent mode',
      },
    }

    function language() {
      const lang = (typeof document !== 'undefined' && document.documentElement?.lang)
        || (typeof navigator !== 'undefined' && navigator.language)
        || 'zh'
      return /^zh/i.test(lang) ? COPY.zh : COPY.en
    }

    function requestUrl(sessionId) {
      return `/continuous-mode/api-v2/status?sessionId=${encodeURIComponent(sessionId)}`
    }

    function broadcastStatus(sessionId, state) {
      if (typeof window === 'undefined' || typeof CustomEvent !== 'function') return
      try {
        window.dispatchEvent(new CustomEvent(STATUS_EVENT, {
          detail: {
            sessionId,
            enabled: state?.enabled === true,
            phase: state?.phase === 'audit' ? 'audit' : 'work',
          },
        }))
      } catch {}
    }

    function badgeText(value) {
      if (typeof value === 'string') return value
      if (!value || typeof value !== 'object') return ''
      const lang = language() === COPY.zh ? 'zh' : 'en'
      if (lang === 'zh') {
        const text = value.zh ?? value['zh-cn'] ?? value['zh-hans'] ?? value['zh-tw'] ?? value.en
        return typeof text === 'string' ? text : ''
      }
      return typeof value.en === 'string' ? value.en : ''
    }

    function ModelBadge({ badge }) {
      const text = badgeText(badge?.text)
      if (!text) return null
      return h('span', {
        className: 'dsh-cm-model-badge',
        'data-tone': badge?.tone || 'neutral',
      }, text)
    }

    // 只有触发器位置的标签轮询状态，其余模型行只复用原生文本与徽标布局。
    function TriggerModelLabel({ model, sessionId }) {
      const [live, setLive] = useState(null)
      useEffect(() => {
        if (!sessionId) return undefined
        let active = true
        let timer
        const apply = (next) => {
          if (!active) return
          setLive(previous => {
            if (previous && previous.enabled === next.enabled && previous.phase === next.phase) return previous
            return next
          })
        }
        const onStatus = (event) => {
          const detail = event?.detail
          if (!detail || detail.sessionId !== sessionId) return
          apply({
            enabled: detail.enabled === true,
            phase: detail.phase === 'audit' ? 'audit' : 'work',
          })
        }
        const poll = async () => {
          if (!active) return
          if (typeof document !== 'undefined' && document.hidden) {
            timer = setTimeout(poll, HIDDEN_POLL_INTERVAL_MS)
            return
          }
          try {
            const response = await fetch(requestUrl(sessionId), {
              method: 'GET',
              cache: 'no-store',
              credentials: 'same-origin',
            })
            const payload = await response.json().catch(() => null)
            if (response.ok && payload?.ok) {
              apply({
                enabled: payload.state?.enabled === true,
                phase: payload.state?.phase === 'audit' ? 'audit' : 'work',
              })
            }
          } catch {
            // 菜单内的开关负责展示错误详情，输入框旁的标记不干扰原生模型选择器。
          } finally {
            if (active) timer = setTimeout(poll, POLL_INTERVAL_MS)
          }
        }
        if (typeof window !== 'undefined') window.addEventListener(STATUS_EVENT, onStatus)
        void poll()
        return () => {
          active = false
          clearTimeout(timer)
          if (typeof window !== 'undefined') window.removeEventListener(STATUS_EVENT, onStatus)
        }
      }, [sessionId])

      const badge = model.badge ? h(ModelBadge, { key: 'badge', badge: model.badge }) : null
      const marker = live?.enabled
        ? h('span', {
          key: 'mode',
          className: 'dsh-cm-trigger-mode',
          'data-continuous-phase': live.phase,
        }, language()[live.phase === 'audit' ? 'triggerAudit' : 'triggerWork'])
        : null
      return h('span', { className: 'dsh-cm-model-label' },
        badge,
        h('span', { key: 'name', className: 'dsh-cm-model-label__name' }, model.name),
        marker,
      )
    }

    function ContinuousModelLabel(props) {
      if (props.placement === 'trigger' && props.sessionId) {
        return h(TriggerModelLabel, { model: props.model, sessionId: props.sessionId })
      }
      const badge = props.model.badge ? h(ModelBadge, { key: 'badge', badge: props.model.badge }) : null
      return h('span', { className: 'dsh-cm-model-label' },
        h('span', { key: 'name', className: 'dsh-cm-model-label__name' }, props.model.name),
        props.placement === 'trigger' ? null : badge,
      )
    }

    function ContinuousChip(props) {
      const sessionId = props.sessionId
      const locked = props.locked === true || props.disabled === true
      const [state, setState] = useState(null)
      const [pending, setPending] = useState(false)
      const [requestError, setRequestError] = useState('')
      const alive = useRef(true)
      const pollAbort = useRef(null)
      const pendingRef = useRef(false)
      const requestGeneration = useRef(0)
      const stateRef = useRef(null)
      stateRef.current = state

      useEffect(() => {
        if (!sessionId) return undefined
        alive.current = true
        // 切换会话后，旧会话未完成的请求不得覆盖新会话的状态。
        requestGeneration.current += 1
        let active = true
        let timer
        setState(null)
        setRequestError('')
        setPending(false)
        pendingRef.current = false

        const poll = async () => {
          if (!active) return
          if (pendingRef.current) {
            timer = setTimeout(poll, POLL_INTERVAL_MS)
            return
          }
          if (typeof document !== 'undefined' && document.hidden) {
            timer = setTimeout(poll, HIDDEN_POLL_INTERVAL_MS)
            return
          }
          const controller = typeof AbortController === 'function' ? new AbortController() : null
          pollAbort.current = controller
          const generation = requestGeneration.current
          try {
            const response = await fetch(requestUrl(sessionId), {
              method: 'GET',
              cache: 'no-store',
              credentials: 'same-origin',
              signal: controller?.signal,
            })
            const payload = await response.json().catch(() => null)
            if (!response.ok || !payload?.ok) throw new Error(payload?.error || `HTTP ${response.status}`)
            if (active && requestGeneration.current === generation) {
              setState(previous => sameState(previous, payload.state) ? previous : payload.state)
              setRequestError('')
              broadcastStatus(sessionId, payload.state)
            }
          } catch (error) {
            if (error?.name !== 'AbortError' && active && requestGeneration.current === generation) {
              setRequestError(String(error?.message || error))
            }
          } finally {
            if (active) timer = setTimeout(poll, POLL_INTERVAL_MS)
          }
        }

        void poll()
        return () => {
          active = false
          alive.current = false
          clearTimeout(timer)
          pollAbort.current?.abort()
        }
      }, [sessionId])

      const toggle = useCallback(async (explicitEnabled) => {
        if (!sessionId || pendingRef.current || locked) return false
        const previousState = stateRef.current
        const currentEnabled = previousState?.enabled === true
        const enabled = typeof explicitEnabled === 'boolean' ? explicitEnabled : !currentEnabled
        if (enabled === currentEnabled) return true
        pendingRef.current = true
        setState(previous => ({
          ...(previous ?? { sessionId, goal: null, lastError: null, lastStop: null }),
          sessionId,
          enabled,
          waiting: enabled,
          phase: enabled ? 'work' : previous?.phase,
          lastStop: enabled ? null : previous?.lastStop ?? null,
        }))
        broadcastStatus(sessionId, {
          enabled,
          phase: enabled ? 'work' : previousState?.phase,
        })
        setPending(true)
        setRequestError('')
        pollAbort.current?.abort()
        const generation = ++requestGeneration.current
        try {
          const response = await fetch('/continuous-mode/api-v2/toggle', {
            method: 'POST',
            cache: 'no-store',
            credentials: 'same-origin',
            headers: {
              'content-type': 'application/json',
              'x-continuous-mode': 'toggle',
            },
            body: JSON.stringify({ sessionId, enabled }),
          })
          const payload = await response.json().catch(() => null)
          if (!response.ok || !payload?.ok) throw new Error(payload?.error || `HTTP ${response.status}`)
          if (alive.current && requestGeneration.current === generation) {
            setState(payload.state)
            setRequestError('')
            broadcastStatus(sessionId, payload.state)
          }
          return true
        } catch (error) {
          if (alive.current && requestGeneration.current === generation) {
            setState(previousState)
            setRequestError(String(error?.message || error))
            broadcastStatus(sessionId, previousState)
          }
          return false
        } finally {
          if (alive.current && requestGeneration.current === generation) {
            pendingRef.current = false
            requestGeneration.current += 1
            setPending(false)
          }
        }
      }, [sessionId, locked])

      if (!sessionId) return null
      const copy = language()
      const enabled = state?.enabled === true
      const switchLabel = enabled ? copy.ariaOn : copy.ariaOff
      const tooltip = requestError
        ? requestError
        : enabled
          ? (state?.phase === 'audit' ? copy.auditTitle : copy.onTitle)
          : switchLabel

      // 开启时在原生滑杆的位置展示星光轨道；关闭时这里只渲染右侧的 ∞ 开关，
      // 不输出额外的档位标题、说明文字或第二条推理滑杆。
      const starlight = enabled
        ? h(
          'span',
          { key: 'starlight', className: 'dsh-continuous-chip__starlight', 'aria-hidden': true },
          h(CrystalCanvas),
        )
        : null
      const toggleSwitch = h(
        'button',
        {
          key: 'toggle-switch',
          type: 'button',
          role: 'switch',
          className: 'dsh-continuous-chip__infinity-button',
          'data-continuous-mode': enabled ? 'on' : 'off',
          'data-continuous-pending': pending ? 'true' : undefined,
          'data-continuous-issue': requestError ? 'true' : undefined,
          'aria-checked': enabled ? 'true' : 'false',
          'aria-label': switchLabel,
          title: tooltip,
          disabled: pending || locked,
          onClick: (event) => {
            event.stopPropagation()
            void toggle(!enabled)
          },
          onPointerDown: (event) => event.stopPropagation(),
        },
        h(
          'svg',
          {
            className: 'dsh-continuous-chip__infinity',
            viewBox: '0 0 24 24',
            fill: 'none',
            'aria-hidden': true,
            focusable: 'false',
          },
          h('path', {
            d: 'M12 12c-2-2.67-4-4-6-4a4 4 0 1 0 0 8c2 0 4-1.33 6-4Zm0 0c2 2.67 4 4 6 4a4 4 0 0 0 0-8c-2 0-4 1.33-6 4Z',
            stroke: 'currentColor',
            strokeWidth: '2.05',
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
          }),
        ),
      )
      return h(React.Fragment, null, starlight, toggleSwitch)
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ensureChipStyle()
        ctx.slots.inject('conversation.input.model.options', () => ctx.slots.register({
          name: 'conversation.input.model.options',
          id: 'coding-continuous-mode',
          order: 12,
        }, ContinuousChip))
        ctx.slots.inject('conversation.input.model.label', () => ctx.slots.register({
          name: 'conversation.input.model.label',
          id: 'coding-continuous-mode',
          order: 12,
        }, ContinuousModelLabel))
      },
    }
  },
})
