// 持续模式 UI 通过模块加载器运行，组件边界由宿主 slot 契约负责。
/* oxlint-disable -- 该文件是内置浏览器模块的自包含渲染实现。 */
// @ts-nocheck
window.__ModuleLoader__.load({
  id: 'coding-continuous-mode',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState, useSyncExternalStore } = React

    const CHIP_STYLE_ID = 'dsh-continuous-mode-chip-style'
    const POLL_INTERVAL_MS = 3000
    const HIDDEN_POLL_INTERVAL_MS = 5000
    const CRYSTAL_TAU = Math.PI * 2

    // The tube uses the same deterministic star populations as the promo film.
    // They are drawn at device-pixel resolution onto a tiny live canvas instead
    // of approximating the scene with CSS gradients and DOM particles.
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

      // Keep the stardust legible when the menu-sized tube is only 34px tall.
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

      // A single capsule-shaped rim; no internal edges or moving gradients.
      g.strokeStyle = 'rgba(48,20,108,.38)'
      g.lineWidth = 1.15
      rr(0.575, 0.575, W - 1.15, H - 1.15, Math.max(0, radius - 0.575))
      g.stroke()
      g.restore()
    }

    // GPT Persistent mode styling: a quiet, native-looking neutral pill that
    // keeps a miniature reasoning slider inside it. When enabled the slider
    // turns into the same deep-violet starfield, and its white infinity thumb
    // glides to the right. The pill itself stays understated so it belongs in
    // the composer instead of competing with the conversation.
    function ensureChipStyle() {
      if (typeof document === 'undefined' || !document.head) return
      let style = document.getElementById(CHIP_STYLE_ID)
      if (!style) {
        style = document.createElement('style')
        style.id = CHIP_STYLE_ID
        document.head.appendChild(style)
      }
      style.textContent = `
@keyframes dsh-cm-stars-far{0%,100%{transform:translate3d(-44px,.2px,0)}22%{transform:translate3d(-22px,-.8px,0)}47%{transform:translate3d(2px,.6px,0)}73%{transform:translate3d(-19px,.9px,0)}}
@keyframes dsh-cm-stars-near{0%,100%{transform:translate3d(18px,-.2px,0)}26%{transform:translate3d(-8px,.7px,0)}51%{transform:translate3d(-34px,-.5px,0)}76%{transform:translate3d(-5px,.6px,0)}}
@keyframes dsh-cm-twinkle-near{0%,100%{opacity:.68}50%{opacity:1}}
@keyframes dsh-cm-twinkle-far{0%,100%{opacity:.38}50%{opacity:.86}}
@keyframes dsh-cm-turbid{0%,100%{transform:translate3d(-10%,0,0) scale(1.04) rotate(-1deg);opacity:.76}24%{transform:translate3d(4%,1%,0) scale(1.15) rotate(1.8deg);opacity:1}52%{transform:translate3d(12%,-1%,0) scale(1.08) rotate(.4deg);opacity:.82}77%{transform:translate3d(-2%,1%,0) scale(1.17) rotate(-1.6deg);opacity:1}}
@keyframes dsh-cm-aurora{from{transform:translateX(-8%) scaleX(.95);opacity:.72}to{transform:translateX(8%) scaleX(1.05);opacity:1}}
@keyframes dsh-cm-burst-glow{0%{transform:scale(.25);opacity:.95}32%{opacity:.66}100%{transform:scale(14);opacity:0}}
@keyframes dsh-cm-burst-ring{0%{transform:scale(.3);opacity:.9}48%{opacity:.5}100%{transform:scale(4.5);opacity:0}}

.dsh-continuous-chip{
  --cm-bg:#f1f2f4;
  --cm-bg-hover:#e8eaed;
  --cm-ink:#2b2d31;
  --cm-ink-hover:#111214;
  --cm-focus:#764bc6;
  --cm-badge-bg:#ebe4fa;
  --cm-badge-ink:#5e38b4;
  position:relative;
  isolation:isolate;
  overflow:hidden;
  appearance:none;
  -webkit-appearance:none;
  height:30px;
  box-sizing:border-box;
  display:inline-flex;
  align-items:center;
  justify-content:center;
  gap:7px;
  padding:0 4px 0 11px;
  margin:0;
  border:0;
  border-radius:999px;
  background:var(--cm-bg);
  color:var(--cm-ink);
  font:inherit;
  font-size:12.5px;
  font-weight:500;
  line-height:1;
  letter-spacing:.01em;
  white-space:nowrap;
  cursor:pointer;
  opacity:1;
  touch-action:none;
  user-select:none;
  -webkit-user-select:none;
  -webkit-tap-highlight-color:transparent;
  box-shadow:inset 0 0 0 1px rgba(15,23,42,.045),0 1px 1px rgba(15,23,42,.035);
  transition:transform .32s cubic-bezier(.22,1.35,.36,1),background-color .24s ease,color .22s ease,box-shadow .28s ease,filter .2s ease;
}
.dsh-continuous-chip:hover:not([data-continuous-pending="true"]):not([aria-disabled="true"]):not([data-continuous-dragging="true"]){
  background:var(--cm-bg-hover);
  color:var(--cm-ink-hover);
  box-shadow:inset 0 0 0 1px rgba(15,23,42,.065),0 1px 3px rgba(15,23,42,.07);
}
.dsh-continuous-chip:active:not([data-continuous-dragging="true"]):not([aria-disabled="true"]){
  transform:scale(.965);
  transition:transform 75ms ease-out,background-color .2s ease,color .2s ease,box-shadow .15s ease;
}
.dsh-continuous-chip:focus-visible{outline:2px solid var(--cm-focus);outline-offset:2px}
.dsh-continuous-chip[data-continuous-pending="true"],.dsh-continuous-chip[data-continuous-loading="true"]{cursor:progress}
.dsh-continuous-chip[data-continuous-pending="true"] .dsh-continuous-chip__label{opacity:.72}
.dsh-continuous-chip[data-continuous-dragging="true"]{cursor:grabbing}

.dsh-continuous-chip[data-continuous-mode="on"]{
  --cm-bg:#f1eef8;
  --cm-bg-hover:#e9e4f4;
  --cm-ink:#6941bd;
  --cm-ink-hover:#5430a5;
  font-weight:600;
  letter-spacing:.015em;
  box-shadow:inset 0 0 0 1px rgba(112,74,194,.09),0 1px 2px rgba(59,31,125,.055);
}
.dsh-continuous-chip[data-continuous-mode="on"]:hover:not([data-continuous-pending="true"]):not([aria-disabled="true"]):not([data-continuous-dragging="true"]){
  box-shadow:inset 0 0 0 1px rgba(112,74,194,.13),0 2px 5px rgba(74,42,150,.09);
}

.dsh-continuous-chip__label{
  position:relative;
  z-index:3;
  display:inline-block;
  line-height:1;
  transition:color .22s ease,opacity .18s ease;
}

.dsh-continuous-chip__rounds{
  position:relative;
  z-index:3;
  min-width:17px;
  height:17px;
  padding:0 5px;
  margin-left:-2px;
  box-sizing:border-box;
  display:inline-flex;
  align-items:center;
  justify-content:center;
  border-radius:999px;
  background:var(--cm-badge-bg);
  color:var(--cm-badge-ink);
  font-family:inherit;
  font-size:10.5px;
  font-weight:650;
  font-variant-numeric:tabular-nums;
  line-height:1;
  letter-spacing:0;
}

.dsh-continuous-chip__issue{
  position:relative;
  z-index:3;
  width:6px;
  height:6px;
  flex:0 0 6px;
  margin:0 -1px;
  border-radius:50%;
  background:#e49a3a;
  box-shadow:0 0 0 2px rgba(228,154,58,.15);
}

/* One continuous crystal tube. Its only state marks are the star field and
   the position of the glass thumb; there are no fixed track dots. */
.dsh-continuous-chip__track{
  --cm-knob-x:calc(1px + var(--cm-progress,0) * 48px);
  position:relative;
  z-index:2;
  display:block;
  width:70px;
  height:24px;
  flex:0 0 70px;
  box-sizing:border-box;
  border-radius:999px;
  overflow:hidden;
  background:linear-gradient(180deg,#e6e9ee 0%,#eceef1 48%,#e2e5ea 100%);
  box-shadow:inset 0 0 0 1px rgba(15,23,42,.075),inset 0 1px 2px rgba(15,23,42,.075),0 1px 0 rgba(255,255,255,.58);
  transition:background-color .26s ease,box-shadow .3s ease;
}
.dsh-continuous-chip[data-continuous-mode="on"] .dsh-continuous-chip__track,
.dsh-continuous-chip[data-continuous-dragging="true"] .dsh-continuous-chip__track{
  background:#2b125e;
  box-shadow:inset 0 0 0 1px rgba(50,21,112,.34),inset 0 1px 2px rgba(11,2,42,.42),0 1px 4px rgba(68,35,141,.20);
}
.dsh-continuous-chip[data-continuous-mode="on"]:hover:not([data-continuous-pending="true"]):not([aria-disabled="true"]):not([data-continuous-dragging="true"]) .dsh-continuous-chip__track{
  box-shadow:inset 0 0 0 1px rgba(50,21,112,.36),inset 0 1px 2px rgba(11,2,42,.42),0 2px 5px rgba(68,35,141,.25);
}

.dsh-continuous-chip__cosmos{
  position:absolute;
  inset:0;
  z-index:1;
  border-radius:inherit;
  overflow:hidden;
  opacity:0;
  pointer-events:none;
  background:linear-gradient(98deg,#563098 0%,#5f37a2 20%,#7047ad 46%,#6d45aa 62%,#643da3 78%,#6942a8 100%);
  transition:opacity .24s ease;
}
.dsh-continuous-chip[data-continuous-mode="on"] .dsh-continuous-chip__cosmos,
.dsh-continuous-chip[data-continuous-dragging="true"] .dsh-continuous-chip__cosmos{opacity:1}

.dsh-continuous-chip__aurora{
  position:absolute;
  inset:-18% -24%;
  pointer-events:none;
  background:radial-gradient(ellipse 38% 96% at 28% 52%,rgba(190,151,255,.34) 0%,rgba(164,122,242,.16) 40%,transparent 72%),radial-gradient(ellipse 30% 88% at 74% 44%,rgba(224,202,255,.24) 0%,rgba(174,137,242,.10) 44%,transparent 74%);
  will-change:transform;
  animation:dsh-cm-aurora 4.8s ease-in-out infinite alternate;
  animation-play-state:paused;
}
.dsh-continuous-chip[data-continuous-mode="on"] .dsh-continuous-chip__aurora,
.dsh-continuous-chip[data-continuous-dragging="true"] .dsh-continuous-chip__aurora{animation-play-state:running}

/* A milky suspension made only from soft alpha gradients. No filter or blend
   mode: compositing this layer over the tube must never create dark tile seams. */
.dsh-continuous-chip__turbid{
  position:absolute;
  inset:-22% -28%;
  pointer-events:none;
  background:
    radial-gradient(ellipse 25% 90% at 17% 50%,rgba(224,205,255,.21) 0%,rgba(182,148,250,.10) 42%,transparent 72%),
    radial-gradient(ellipse 31% 100% at 44% 40%,rgba(155,117,237,.27) 0%,rgba(135,100,226,.12) 46%,transparent 74%),
    radial-gradient(ellipse 26% 88% at 69% 60%,rgba(210,186,255,.23) 0%,rgba(168,134,246,.10) 42%,transparent 72%),
    radial-gradient(ellipse 18% 84% at 90% 35%,rgba(146,111,235,.18) 0%,rgba(149,114,235,.06) 46%,transparent 74%);
  will-change:transform;
  animation:dsh-cm-turbid 9.6s ease-in-out infinite;
  animation-play-state:paused;
}
.dsh-continuous-chip[data-continuous-mode="on"] .dsh-continuous-chip__turbid,
.dsh-continuous-chip[data-continuous-dragging="true"] .dsh-continuous-chip__turbid{animation-play-state:running}

/* Two crisp layers wander on their own closed, non-repeating routes. They
   cross and separate like dust in a slowly churning, cloudy crystal. */
.dsh-continuous-chip__stars{
  position:absolute;
  top:-8px;
  left:-56px;
  width:calc(100% + 112px);
  height:40px;
  pointer-events:none;
  background-repeat:no-repeat;
  will-change:transform,opacity;
  animation-play-state:paused;
}
.dsh-continuous-chip__stars--far{
  opacity:.46;
  background-image:radial-gradient(circle at 8% 22%,rgba(255,255,255,.66) 0 .55px,transparent .95px),radial-gradient(circle at 12% 68%,rgba(255,255,255,.74) 0 .55px,transparent .95px),radial-gradient(circle at 17% 42%,rgba(255,255,255,.62) 0 .5px,transparent .9px),radial-gradient(circle at 23% 82%,rgba(255,255,255,.76) 0 .55px,transparent .95px),radial-gradient(circle at 28% 17%,rgba(255,255,255,.64) 0 .5px,transparent .9px),radial-gradient(circle at 34% 58%,rgba(255,255,255,.72) 0 .55px,transparent .95px),radial-gradient(circle at 39% 31%,rgba(255,255,255,.64) 0 .5px,transparent .9px),radial-gradient(circle at 45% 74%,rgba(255,255,255,.78) 0 .55px,transparent .95px),radial-gradient(circle at 51% 46%,rgba(255,255,255,.62) 0 .5px,transparent .9px),radial-gradient(circle at 56% 18%,rgba(255,255,255,.72) 0 .55px,transparent .95px),radial-gradient(circle at 61% 66%,rgba(255,255,255,.68) 0 .55px,transparent .95px),radial-gradient(circle at 67% 86%,rgba(255,255,255,.76) 0 .55px,transparent .95px),radial-gradient(circle at 73% 28%,rgba(255,255,255,.64) 0 .5px,transparent .9px),radial-gradient(circle at 78% 55%,rgba(255,255,255,.74) 0 .55px,transparent .95px),radial-gradient(circle at 84% 21%,rgba(255,255,255,.66) 0 .5px,transparent .9px),radial-gradient(circle at 89% 73%,rgba(255,255,255,.78) 0 .55px,transparent .95px),radial-gradient(circle at 93% 38%,rgba(255,255,255,.66) 0 .5px,transparent .9px),radial-gradient(circle at 97% 62%,rgba(255,255,255,.72) 0 .55px,transparent .95px);
  animation:dsh-cm-stars-far 8.8s cubic-bezier(.37,0,.63,1) infinite,dsh-cm-twinkle-far 4.1s ease-in-out infinite;
}
.dsh-continuous-chip__stars--near{
  opacity:.86;
  background-image:radial-gradient(circle at 12% 62%,rgba(255,255,255,.98) 0 1.05px,rgba(255,255,255,.26) 1.7px,transparent 2.5px),radial-gradient(circle at 19% 28%,rgba(255,255,255,.95) 0 .92px,transparent 1.75px),radial-gradient(circle at 27% 74%,rgba(255,255,255,.9) 0 .82px,rgba(255,255,255,.18) 1.5px,transparent 2.2px),radial-gradient(circle at 35% 41%,rgba(255,255,255,.96) 0 .95px,rgba(255,255,255,.17) 1.65px,transparent 2.3px),radial-gradient(circle at 44% 66%,rgba(255,255,255,.98) 0 1.05px,rgba(255,255,255,.24) 1.7px,transparent 2.5px),radial-gradient(circle at 52% 26%,rgba(255,255,255,.92) 0 .88px,transparent 1.7px),radial-gradient(circle at 59% 56%,rgba(255,255,255,.94) 0 .92px,rgba(255,255,255,.16) 1.6px,transparent 2.2px),radial-gradient(circle at 68% 34%,rgba(255,255,255,.9) 0 .84px,transparent 1.65px),radial-gradient(circle at 76% 70%,rgba(255,255,255,.97) 0 1px,rgba(255,255,255,.22) 1.65px,transparent 2.4px),radial-gradient(circle at 84% 26%,rgba(255,255,255,.92) 0 .88px,transparent 1.7px),radial-gradient(circle at 91% 58%,rgba(255,255,255,.94) 0 .92px,rgba(255,255,255,.16) 1.6px,transparent 2.2px),radial-gradient(circle at 96% 42%,rgba(255,255,255,.88) 0 .8px,transparent 1.55px);
  animation:dsh-cm-stars-near 6.9s cubic-bezier(.37,0,.63,1) infinite,dsh-cm-twinkle-near 3.3s ease-in-out infinite;
}
.dsh-continuous-chip[data-continuous-mode="on"] .dsh-continuous-chip__stars,
.dsh-continuous-chip[data-continuous-dragging="true"] .dsh-continuous-chip__stars{animation-play-state:running}

/* Glass sits above the particles, but only adds vertical curvature. Side-end
   vignettes were removed because they read as dark seams inside the short tube. */
.dsh-continuous-chip__glass{
  position:absolute;
  inset:0;
  z-index:3;
  border-radius:inherit;
  pointer-events:none;
  opacity:0;
  background:linear-gradient(180deg,rgba(255,255,255,.32) 0%,rgba(255,255,255,.10) 19%,rgba(255,255,255,0) 44%,rgba(7,2,26,.06) 68%,rgba(7,2,26,.36) 100%);
  transition:opacity .22s ease;
}
.dsh-continuous-chip__glass::before{
  content:"";
  position:absolute;
  left:8px;
  right:8px;
  top:2.5px;
  height:3px;
  border-radius:999px;
  background:linear-gradient(90deg,transparent 0%,rgba(255,255,255,.16) 12%,rgba(255,255,255,.56) 35%,rgba(255,255,255,.36) 62%,transparent 100%);
}
.dsh-continuous-chip__glass::after{
  content:"";
  position:absolute;
  left:6px;
  right:6px;
  bottom:1.5px;
  height:1px;
  border-radius:999px;
  background:linear-gradient(90deg,transparent 0%,rgba(212,181,255,.24) 28%,rgba(255,255,255,.22) 58%,transparent 100%);
}
.dsh-continuous-chip[data-continuous-mode="on"] .dsh-continuous-chip__glass,
.dsh-continuous-chip[data-continuous-dragging="true"] .dsh-continuous-chip__glass{opacity:1}
.dsh-continuous-chip__knob{
  position:absolute;
  z-index:4;
  left:0;
  top:2px;
  width:20px;
  height:20px;
  box-sizing:border-box;
  display:grid;
  place-items:center;
  border-radius:50%;
  background:linear-gradient(180deg,#fff 0%,#fafbfe 70%,#f1f2f8 100%);
  color:#686e78;
  box-shadow:0 1px 2.5px rgba(15,23,42,.24),0 0 0 1px rgba(15,23,42,.055),inset 0 1px 0 rgba(255,255,255,.9);
  transform:translate3d(var(--cm-knob-x),0,0);
  transition:transform .44s cubic-bezier(.2,1.3,.3,1),color .22s ease,box-shadow .26s ease,background-color .22s ease;
  will-change:transform;
  pointer-events:none;
}
.dsh-continuous-chip[data-continuous-mode="on"] .dsh-continuous-chip__knob,
.dsh-continuous-chip[data-continuous-dragging="true"] .dsh-continuous-chip__knob{
  color:#6438bc;
  background:linear-gradient(180deg,#fff 0%,#fdfcff 68%,#f0eafd 100%);
  box-shadow:0 1px 3px rgba(21,7,58,.42),0 0 0 1px rgba(255,255,255,.30),0 0 7px rgba(207,178,255,.22),inset 0 1px 0 rgba(255,255,255,.96);
}
.dsh-continuous-chip[data-continuous-dragging="true"] .dsh-continuous-chip__knob{
  box-shadow:0 2px 5px rgba(21,7,58,.46),0 0 0 1px rgba(255,255,255,.32),0 0 0 3px rgba(199,166,255,.20),inset 0 1px 0 rgba(255,255,255,.96);
  transition:color .1s ease,box-shadow .16s ease;
}
.dsh-continuous-chip__infinity{display:block;width:14px;height:14px;overflow:visible;pointer-events:none}

.dsh-continuous-chip__burst{position:absolute;z-index:6;width:0;height:0;pointer-events:none}
.dsh-continuous-chip__burst::before{content:"";position:absolute;left:-6px;top:-6px;width:12px;height:12px;border-radius:50%;background:radial-gradient(circle,rgba(255,255,255,.98) 0%,rgba(174,141,255,.74) 24%,rgba(126,83,218,.22) 46%,transparent 70%);animation:dsh-cm-burst-glow .54s cubic-bezier(.15,.75,.2,1) forwards}
.dsh-continuous-chip__burst::after{content:"";position:absolute;left:-6px;top:-6px;width:12px;height:12px;box-sizing:border-box;border-radius:50%;border:1.2px solid rgba(122,80,216,.46);animation:dsh-cm-burst-ring .62s cubic-bezier(.12,.75,.2,1) forwards}

@media (prefers-color-scheme:dark){
  .dsh-continuous-chip{--cm-bg:#2b2c31;--cm-bg-hover:#34363c;--cm-ink:#e6e7ea;--cm-ink-hover:#fff;box-shadow:inset 0 0 0 1px rgba(255,255,255,.055),0 1px 1px rgba(0,0,0,.22)}
  .dsh-continuous-chip:hover:not([data-continuous-pending="true"]):not([aria-disabled="true"]):not([data-continuous-dragging="true"]){box-shadow:inset 0 0 0 1px rgba(255,255,255,.085),0 1px 3px rgba(0,0,0,.3)}
  .dsh-continuous-chip[data-continuous-mode="on"]{--cm-bg:#2d263e;--cm-bg-hover:#362d49;--cm-ink:#cbb0ff;--cm-ink-hover:#e0d0ff;--cm-badge-bg:#423361;--cm-badge-ink:#eadfff;box-shadow:inset 0 0 0 1px rgba(192,163,255,.1),0 1px 2px rgba(0,0,0,.23)}
  .dsh-continuous-chip[data-continuous-mode="on"]:hover:not([data-continuous-pending="true"]):not([aria-disabled="true"]):not([data-continuous-dragging="true"]){box-shadow:inset 0 0 0 1px rgba(192,163,255,.16),0 2px 6px rgba(0,0,0,.3)}
  .dsh-continuous-chip__track{background:linear-gradient(180deg,#24272e 0%,#2c2f36 48%,#24272e 100%);box-shadow:inset 0 0 0 1px rgba(255,255,255,.055),inset 0 1px 2px rgba(0,0,0,.24)}
}

/* ── Integrated model-menu card ───────────────────────────────────────────
   The crystal tube lives inside DSH's native model/reasoning popover. It is
   styled as a compact GPT-like selector: centered state copy above one wide
   starry track, with a single infinity thumb and no discrete degree marks. */
.dsh-continuous-chip.dsh-continuous-chip--menu{
  --cm-bg:#f9f8fc;
  --cm-bg-hover:#f4f2f8;
  --cm-ink:#393b48;
  --cm-ink-hover:#292b36;
  --cm-subtitle:#7c7e8d;
  --cm-focus:#6b42bc;
  --cm-edge:rgba(45,36,82,.075);
  --cm-lift:rgba(42,28,88,.055);
  position:relative;
  display:flex;
  flex-direction:column;
  align-items:stretch;
  justify-content:flex-start;
  gap:8px;
  width:100%;
  height:auto;
  min-height:92px;
  box-sizing:border-box;
  padding:9px 8px 8px;
  margin:0;
  border-radius:16px;
  color:var(--cm-ink);
  font-size:inherit;
  font-weight:400;
  line-height:normal;
  letter-spacing:normal;
  white-space:normal;
  text-align:center;
  cursor:grab;
  overflow:hidden;
  box-shadow:inset 0 0 0 1px var(--cm-edge),0 1px 2px var(--cm-lift);
  transition:transform .24s cubic-bezier(.22,1.25,.36,1),background-color .28s ease,color .24s ease,box-shadow .28s ease;
}
.dsh-continuous-chip.dsh-continuous-chip--menu:hover:not([data-continuous-pending="true"]):not([aria-disabled="true"]):not([data-continuous-dragging="true"]){
  background:var(--cm-bg-hover);
  color:var(--cm-ink-hover);
  box-shadow:inset 0 0 0 1px rgba(74,52,132,.115),0 2px 6px rgba(45,28,94,.075);
}
.dsh-continuous-chip.dsh-continuous-chip--menu:active:not([data-continuous-dragging="true"]):not([aria-disabled="true"]){
  transform:scale(.986);
  transition:transform 75ms ease-out,background-color .24s ease,box-shadow .2s ease;
}
.dsh-continuous-chip.dsh-continuous-chip--menu[data-continuous-dragging="true"]{cursor:grabbing;transform:scale(1)}
.dsh-continuous-chip.dsh-continuous-chip--menu:focus-visible{outline:2px solid var(--cm-focus);outline-offset:-1px}
.dsh-continuous-chip.dsh-continuous-chip--menu:disabled{opacity:.54;cursor:default}
.dsh-continuous-chip.dsh-continuous-chip--menu[data-continuous-mode="on"]{
  --cm-bg:#f8f5ff;
  --cm-bg-hover:#f4effe;
  --cm-ink:#653bb8;
  --cm-ink-hover:#552da6;
  --cm-subtitle:#7c6c9c;
  --cm-edge:rgba(100,64,179,.12);
  --cm-lift:rgba(64,34,134,.075);
  font-weight:400;
  letter-spacing:normal;
  box-shadow:inset 0 0 0 1px var(--cm-edge),0 1px 3px var(--cm-lift);
}
.dsh-continuous-chip.dsh-continuous-chip--menu[data-continuous-mode="on"]:hover:not([data-continuous-pending="true"]):not([aria-disabled="true"]):not([data-continuous-dragging="true"]){
  background:var(--cm-bg-hover);
  color:var(--cm-ink-hover);
  box-shadow:inset 0 0 0 1px rgba(100,64,179,.17),0 2px 7px rgba(64,34,134,.10);
}
.dsh-continuous-chip--menu[data-continuous-pending="true"] .dsh-continuous-chip__heading{opacity:.68}

.dsh-continuous-chip__heading{
  position:relative;
  z-index:3;
  display:flex;
  flex-direction:column;
  align-items:center;
  justify-content:center;
  gap:2px;
  min-height:37px;
  padding:0 18px;
  pointer-events:none;
  transition:opacity .18s ease;
}
.dsh-continuous-chip__title{
  display:block;
  color:var(--cm-ink);
  font-family:inherit;
  font-size:15px;
  font-weight:650;
  line-height:20px;
  letter-spacing:.035em;
  text-indent:.035em;
  transition:color .24s ease;
}
.dsh-continuous-chip__subtitle{
  display:block;
  max-width:100%;
  overflow:hidden;
  color:var(--cm-subtitle);
  font-family:inherit;
  font-size:11.5px;
  font-weight:400;
  line-height:16px;
  letter-spacing:.012em;
  text-overflow:ellipsis;
  white-space:nowrap;
  transition:color .24s ease;
}

/* One wide crystal tube, sized for the 240px native model menu. */
.dsh-continuous-chip.dsh-continuous-chip--menu .dsh-continuous-chip__track{
  --cm-knob-x:calc(2px + var(--cm-progress,0) * 182px);
  position:relative;
  z-index:2;
  display:block;
  width:100%;
  max-width:216px;
  height:34px;
  flex:0 0 34px;
  align-self:center;
  box-sizing:border-box;
  border-radius:999px;
  overflow:hidden;
  pointer-events:none;
  background:linear-gradient(180deg,#ece9f3 0%,#f2eff7 48%,#e8e4f0 100%);
  box-shadow:inset 0 0 0 1px rgba(45,36,82,.085),inset 0 1px 2px rgba(45,36,82,.075),0 1px 0 rgba(255,255,255,.72);
  transition:background-color .26s ease,box-shadow .3s ease;
}
.dsh-continuous-chip.dsh-continuous-chip--menu[data-continuous-mode="on"] .dsh-continuous-chip__track,
.dsh-continuous-chip.dsh-continuous-chip--menu[data-continuous-dragging="true"] .dsh-continuous-chip__track{
  background:#2b125e;
  box-shadow:inset 0 0 0 1px rgba(50,21,112,.38),inset 0 1px 2px rgba(11,2,42,.44),0 1px 5px rgba(68,35,141,.22);
}
.dsh-continuous-chip--menu .dsh-continuous-chip__stars{top:-5px;left:-60px;width:calc(100% + 120px);height:44px}
.dsh-continuous-chip--menu .dsh-continuous-chip__aurora{animation-duration:5.4s}
.dsh-continuous-chip.dsh-continuous-chip--menu .dsh-continuous-chip__knob{
  top:2px;
  width:30px;
  height:30px;
  color:#74717f;
  background:linear-gradient(180deg,#fff 0%,#fbfaff 68%,#f0edf6 100%);
  box-shadow:0 1px 3px rgba(39,28,77,.24),0 0 0 1px rgba(37,29,66,.055),inset 0 1px 0 rgba(255,255,255,.96);
  transition:transform .44s cubic-bezier(.2,1.3,.3,1),color .22s ease,box-shadow .26s ease,background-color .22s ease;
}
.dsh-continuous-chip.dsh-continuous-chip--menu[data-continuous-mode="on"] .dsh-continuous-chip__knob,
.dsh-continuous-chip.dsh-continuous-chip--menu[data-continuous-dragging="true"] .dsh-continuous-chip__knob{
  color:#6438bc;
  background:linear-gradient(180deg,#fff 0%,#fefdff 68%,#f2ecff 100%);
  box-shadow:0 1px 3px rgba(21,7,58,.44),0 0 0 1px rgba(255,255,255,.34),0 0 8px rgba(207,178,255,.24),inset 0 1px 0 rgba(255,255,255,.98);
}
.dsh-continuous-chip.dsh-continuous-chip--menu[data-continuous-dragging="true"] .dsh-continuous-chip__knob{
  box-shadow:0 2px 6px rgba(21,7,58,.46),0 0 0 1px rgba(255,255,255,.36),0 0 0 4px rgba(199,166,255,.18),inset 0 1px 0 rgba(255,255,255,.98);
  transition:color .1s ease,box-shadow .16s ease;
}
.dsh-continuous-chip--menu .dsh-continuous-chip__infinity{width:18px;height:18px}
.dsh-continuous-chip--menu .dsh-continuous-chip__cosmos{transition:opacity .12s linear}
.dsh-continuous-chip--menu .dsh-continuous-chip__glass{transition:opacity .12s linear}

/* The status word added beside the native model name while this session's
   continuous goal is switched on. The model and effort remain native. */
.dsh-cm-model-label{display:inline-flex;align-items:center;gap:4px;max-width:100%;min-width:0;vertical-align:baseline;white-space:nowrap}
.dsh-cm-model-label__name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-cm-model-badge{flex:none;display:inline-flex;align-items:center;justify-content:center;height:16px;padding:0 5px;box-sizing:border-box;border-radius:5px;background:#e8f1ff;color:#2469c7;font-family:inherit;font-size:10px;font-weight:650;line-height:16px;letter-spacing:.01em;vertical-align:baseline}
.dsh-cm-model-badge[data-tone="neutral"]{background:#eeeef2;color:#666977}
.dsh-cm-model-badge[data-tone="success"]{background:#e5f7ec;color:#247e4e}
.dsh-cm-model-badge[data-tone="warning"]{background:#fff2dc;color:#96601a}
.dsh-cm-trigger-mode{flex:none;display:inline-flex;align-items:center;gap:3px;margin-left:1px;color:#6a3fc0;font-weight:500;letter-spacing:.01em}
.dsh-cm-trigger-mode::before{content:"✦";display:inline-block;font-size:9px;line-height:1;color:#8152d6;transform:translateY(-.5px)}
@media (prefers-color-scheme:dark){
  .dsh-continuous-chip.dsh-continuous-chip--menu{--cm-bg:#25232e;--cm-bg-hover:#2b2836;--cm-ink:#e2dff0;--cm-ink-hover:#f2efff;--cm-subtitle:#a19eb3;--cm-edge:rgba(230,220,255,.075);--cm-lift:rgba(0,0,0,.22);box-shadow:inset 0 0 0 1px var(--cm-edge),0 1px 2px var(--cm-lift)}
  .dsh-continuous-chip.dsh-continuous-chip--menu[data-continuous-mode="on"]{--cm-bg:#2c2540;--cm-bg-hover:#332a49;--cm-ink:#cfb3ff;--cm-ink-hover:#e1d0ff;--cm-subtitle:#b3a2d2;--cm-edge:rgba(199,170,255,.15);--cm-lift:rgba(28,12,62,.30);box-shadow:inset 0 0 0 1px var(--cm-edge),0 1px 3px var(--cm-lift)}
  .dsh-continuous-chip.dsh-continuous-chip--menu:hover:not([data-continuous-pending="true"]):not([aria-disabled="true"]):not([data-continuous-dragging="true"]),
  .dsh-continuous-chip.dsh-continuous-chip--menu[data-continuous-mode="on"]:hover:not([data-continuous-pending="true"]):not([aria-disabled="true"]):not([data-continuous-dragging="true"]){background:var(--cm-bg-hover);color:var(--cm-ink-hover);box-shadow:inset 0 0 0 1px rgba(207,180,255,.18),0 2px 7px rgba(0,0,0,.28)}
  .dsh-continuous-chip.dsh-continuous-chip--menu .dsh-continuous-chip__track{background:linear-gradient(180deg,#292834 0%,#302e3d 48%,#282733 100%);box-shadow:inset 0 0 0 1px rgba(255,255,255,.065),inset 0 1px 2px rgba(0,0,0,.28),0 1px 0 rgba(255,255,255,.035)}
  .dsh-cm-model-badge{background:#213552;color:#8fc1ff}
  .dsh-cm-model-badge[data-tone="neutral"]{background:#343541;color:#c4c5d0}
  .dsh-cm-model-badge[data-tone="success"]{background:#1d3a2c;color:#86dfb0}
  .dsh-cm-model-badge[data-tone="warning"]{background:#423523;color:#f3c77a}
  .dsh-cm-trigger-mode{color:#c8a5ff}
  .dsh-cm-trigger-mode::before{color:#b58cff}
}

@media (prefers-reduced-motion:reduce){
  .dsh-continuous-chip,.dsh-continuous-chip *,.dsh-continuous-chip *::before,.dsh-continuous-chip *::after{animation:none!important;transition:none!important}
  .dsh-continuous-chip:hover,.dsh-continuous-chip:active{transform:none}
  .dsh-continuous-chip__burst{display:none}
  .dsh-continuous-chip__turbid{display:none}
}

/* ── Unified reasoning + Persistent instrument ─────────────────────────────
   OFF: an ordinary discrete strength slider with a separate circular ∞
   button. Entering Persistent dissolves that button into the rail; only then
   does the rail become the glass star tube, with the ∞ thumb at its far end. */
.dsh-continuous-chip.dsh-continuous-chip--menu{
  --cm-ink:#2f69df;
  --cm-ink-hover:#2459ce;
  --cm-subtitle:#7b7d89;
  --cm-focus:#2f6fed;
  position:relative;
  display:flex;
  flex-direction:column;
  align-items:stretch;
  justify-content:flex-start;
  gap:8px;
  width:100%;
  height:auto;
  min-height:92px;
  box-sizing:border-box;
  padding:9px 8px 8px;
  margin:0;
  border:0;
  border-radius:16px;
  background:transparent!important;
  color:var(--cm-ink)!important;
  font:inherit;
  font-weight:400;
  line-height:normal;
  letter-spacing:normal;
  white-space:normal;
  text-align:center;
  cursor:default!important;
  overflow:hidden;
  box-shadow:none!important;
  transform:none!important;
  transition:none;
}
.dsh-continuous-chip.dsh-continuous-chip--menu[data-continuous-mode="on"]{
  --cm-ink:#683cbe;
  --cm-ink-hover:#552da6;
  --cm-subtitle:#8675a4;
  --cm-focus:#6b42bc;
}
.dsh-continuous-chip--menu .dsh-continuous-chip__title{
  color:var(--cm-ink);
  font-weight:650;
  letter-spacing:.035em;
}
.dsh-continuous-chip--menu .dsh-continuous-chip__subtitle{color:var(--cm-subtitle)}
.dsh-continuous-chip__rail{
  position:relative;
  z-index:2;
  display:block;
  width:100%;
  max-width:216px;
  height:34px;
  margin:0 auto;
}
.dsh-continuous-chip.dsh-continuous-chip--menu .dsh-continuous-chip__rail .dsh-continuous-chip__track{
  --cm-knob-x:0px;
  position:absolute;
  left:0;
  top:0;
  z-index:2;
  display:block;
  width:calc(100% - 50px);
  max-width:none;
  height:34px;
  flex:none;
  box-sizing:border-box;
  padding:0;
  margin:0;
  border:0;
  border-radius:999px;
  overflow:hidden;
  appearance:none;
  -webkit-appearance:none;
  outline:none;
  color:inherit;
  font:inherit;
  text-align:left;
  pointer-events:auto;
  touch-action:none;
  user-select:none;
  -webkit-user-select:none;
  cursor:grab;
  background:linear-gradient(180deg,#e9ebef 0%,#f0f1f4 48%,#e7e9ed 100%);
  box-shadow:inset 0 0 0 1px rgba(31,41,68,.065),inset 0 1px 2px rgba(31,41,68,.065),0 1px 0 rgba(255,255,255,.72);
  transition:width .36s cubic-bezier(.2,.9,.25,1),background-color .26s ease,box-shadow .3s ease;
}
.dsh-continuous-chip__rail .dsh-continuous-chip__track:focus-visible{outline:2px solid var(--cm-focus);outline-offset:2px}
.dsh-continuous-chip--menu[data-continuous-dragging="true"] .dsh-continuous-chip__track{cursor:grabbing}
.dsh-continuous-chip--menu[data-continuous-pending="true"] .dsh-continuous-chip__track{cursor:progress}

.dsh-continuous-chip--menu .dsh-continuous-chip__rail .dsh-continuous-chip__track,
.dsh-continuous-chip--menu[data-continuous-dragging="true"] .dsh-continuous-chip__rail .dsh-continuous-chip__track{
  background:linear-gradient(180deg,#e9ebef 0%,#f0f1f4 48%,#e7e9ed 100%);
  box-shadow:inset 0 0 0 1px rgba(31,41,68,.065),inset 0 1px 2px rgba(31,41,68,.065),0 1px 0 rgba(255,255,255,.72);
}
.dsh-continuous-chip--menu[data-continuous-mode="on"] .dsh-continuous-chip__rail .dsh-continuous-chip__track,
.dsh-continuous-chip--menu[data-continuous-mode="on"][data-continuous-dragging="true"] .dsh-continuous-chip__rail .dsh-continuous-chip__track{
  width:100%;
  background:linear-gradient(90deg,#4A278B 0%,#653DB2 22%,#8056CB 46%,#7449BD 58%,#6036A9 78%,#5B32A4 100%);
  box-shadow:0 4px 12px rgba(65,27,148,.30),inset 0 0 0 1px rgba(50,21,112,.30);
}

.dsh-continuous-chip__fill{
  position:absolute;
  z-index:1;
  left:0;
  top:0;
  bottom:0;
  width:calc(var(--cm-progress,0) * 100%);
  border-radius:inherit;
  pointer-events:none;
  opacity:1;
  background:linear-gradient(90deg,#2a67f0 0%,#3477fa 52%,#4a8dff 100%);
  box-shadow:inset 0 1px 1px rgba(255,255,255,.20);
  transition:opacity .2s ease,width .00s linear;
}
.dsh-continuous-chip--menu[data-continuous-mode="on"] .dsh-continuous-chip__fill{opacity:0}

.dsh-continuous-chip__ticks{
  position:absolute;
  z-index:2;
  left:17px;
  right:17px;
  top:0;
  bottom:0;
  pointer-events:none;
  opacity:1;
  transition:opacity .18s ease;
}
.dsh-continuous-chip--menu[data-continuous-mode="on"] .dsh-continuous-chip__ticks{opacity:0}
.dsh-continuous-chip__tick{
  position:absolute;
  top:50%;
  width:4px;
  height:4px;
  border-radius:50%;
  transform:translate(-50%,-50%);
  background:rgba(103,111,128,.48);
  transition:background-color .14s ease,box-shadow .14s ease,opacity .14s ease;
  pointer-events:none;
}
.dsh-continuous-chip__tick[data-passed="true"]{
  background:rgba(255,255,255,.64);
  box-shadow:0 0 3px rgba(255,255,255,.24);
}

.dsh-continuous-chip__rail .dsh-continuous-chip__cosmos{opacity:0}
.dsh-continuous-chip__rail .dsh-continuous-chip__glass{opacity:0}
.dsh-continuous-chip--menu[data-continuous-dragging="true"] .dsh-continuous-chip__rail .dsh-continuous-chip__cosmos{opacity:0}
.dsh-continuous-chip--menu[data-continuous-dragging="true"] .dsh-continuous-chip__rail .dsh-continuous-chip__glass{opacity:0}
.dsh-continuous-chip--menu[data-continuous-mode="on"] .dsh-continuous-chip__rail .dsh-continuous-chip__cosmos{opacity:1}
.dsh-continuous-chip--menu[data-continuous-mode="on"] .dsh-continuous-chip__rail .dsh-continuous-chip__glass{opacity:1}
.dsh-continuous-chip--menu[data-continuous-mode="off"] .dsh-continuous-chip__stars{animation-play-state:paused}
.dsh-continuous-chip--menu[data-continuous-mode="off"] .dsh-continuous-chip__aurora{animation-play-state:paused}
.dsh-continuous-chip--menu[data-continuous-mode="on"] .dsh-continuous-chip__stars{animation-play-state:running}
.dsh-continuous-chip--menu[data-continuous-mode="on"] .dsh-continuous-chip__aurora{animation-play-state:running}

/* Pulling the ON thumb below the persistent threshold previews an ordinary
   blue strength slider immediately. Reaching the right edge restores glass. */
.dsh-continuous-chip--menu[data-continuous-preview="ordinary"][data-continuous-dragging="true"] .dsh-continuous-chip__rail .dsh-continuous-chip__track{
  width:100%;
  background:linear-gradient(180deg,#e9ebef 0%,#f0f1f4 48%,#e7e9ed 100%);
  box-shadow:inset 0 0 0 1px rgba(31,41,68,.065),inset 0 1px 2px rgba(31,41,68,.065),0 1px 0 rgba(255,255,255,.72);
}
.dsh-continuous-chip--menu[data-continuous-preview="ordinary"][data-continuous-dragging="true"] .dsh-continuous-chip__rail .dsh-continuous-chip__fill{opacity:1}
.dsh-continuous-chip--menu[data-continuous-preview="ordinary"][data-continuous-dragging="true"] .dsh-continuous-chip__rail .dsh-continuous-chip__ticks{opacity:0}
.dsh-continuous-chip--menu[data-continuous-preview="ordinary"][data-continuous-dragging="true"] .dsh-continuous-chip__rail .dsh-continuous-chip__cosmos,
.dsh-continuous-chip--menu[data-continuous-preview="ordinary"][data-continuous-dragging="true"] .dsh-continuous-chip__rail .dsh-continuous-chip__glass,
.dsh-continuous-chip--menu[data-continuous-preview="ordinary"][data-continuous-dragging="true"] .dsh-continuous-chip__rail .dsh-continuous-chip__knob .dsh-continuous-chip__infinity{opacity:0}
.dsh-continuous-chip--menu[data-continuous-preview="ordinary"][data-continuous-dragging="true"] .dsh-continuous-chip__rail .dsh-continuous-chip__stars,
.dsh-continuous-chip--menu[data-continuous-preview="ordinary"][data-continuous-dragging="true"] .dsh-continuous-chip__rail .dsh-continuous-chip__aurora{animation-play-state:paused}
.dsh-continuous-chip--menu[data-continuous-preview="ordinary"][data-continuous-dragging="true"] .dsh-continuous-chip__rail .dsh-continuous-chip__knob{
  color:#737783;
  background:linear-gradient(180deg,#fff 0%,#fbfbfd 70%,#f1f2f5 100%);
  box-shadow:0 2px 5px rgba(23,53,118,.25),0 0 0 1px rgba(37,71,145,.10),0 0 0 4px rgba(56,116,245,.12),inset 0 1px 0 rgba(255,255,255,.98);
}

.dsh-continuous-chip__thumb-lane{
  position:absolute;
  z-index:4;
  left:17px;
  right:17px;
  top:2px;
  bottom:2px;
  display:block;
  pointer-events:none;
}
.dsh-continuous-chip--menu .dsh-continuous-chip__rail .dsh-continuous-chip__knob{
  position:absolute;
  left:calc(var(--cm-progress,0) * 100%);
  top:0;
  width:30px;
  height:30px;
  margin:0;
  color:#737783;
  background:linear-gradient(180deg,#fff 0%,#fbfbfd 70%,#f1f2f5 100%);
  box-shadow:0 1px 3px rgba(26,36,58,.23),0 0 0 1px rgba(31,41,68,.06),inset 0 1px 0 rgba(255,255,255,.96);
  transform:translateX(-50%);
  transition:left .26s cubic-bezier(.2,1.15,.3,1),color .2s ease,box-shadow .24s ease,background-color .2s ease;
  will-change:left;
}
.dsh-continuous-chip--menu[data-continuous-mode="off"] .dsh-continuous-chip__rail .dsh-continuous-chip__knob,
.dsh-continuous-chip--menu[data-continuous-mode="off"][data-continuous-dragging="true"] .dsh-continuous-chip__rail .dsh-continuous-chip__knob{
  color:#737783;
  background:linear-gradient(180deg,#fff 0%,#fbfbfd 70%,#f1f2f5 100%);
  box-shadow:0 1px 3px rgba(26,36,58,.23),0 0 0 1px rgba(31,41,68,.06),inset 0 1px 0 rgba(255,255,255,.96);
}
.dsh-continuous-chip--menu[data-continuous-mode="off"][data-continuous-dragging="true"] .dsh-continuous-chip__rail .dsh-continuous-chip__knob{
  box-shadow:0 2px 5px rgba(23,53,118,.25),0 0 0 1px rgba(37,71,145,.10),0 0 0 4px rgba(56,116,245,.12),inset 0 1px 0 rgba(255,255,255,.98);
}
.dsh-continuous-chip--menu[data-continuous-mode="on"] .dsh-continuous-chip__rail .dsh-continuous-chip__knob{
  color:#6438bc;
  background:linear-gradient(180deg,#fff 0%,#fefdff 68%,#f2ecff 100%);
  box-shadow:0 2px 10px rgba(40,17,98,.36),0 0 0 1px rgba(76,41,155,.17),inset 0 1px 0 rgba(255,255,255,.96);
}
.dsh-continuous-chip--menu[data-continuous-dragging="true"] .dsh-continuous-chip__rail .dsh-continuous-chip__knob{
  transition:color .1s ease,box-shadow .16s ease,background-color .16s ease;
}
.dsh-continuous-chip__rail .dsh-continuous-chip__knob .dsh-continuous-chip__infinity{
  width:18px;
  height:18px;
  opacity:0;
  transform:scale(.62);
  transition:opacity .16s ease,transform .26s cubic-bezier(.22,1.3,.36,1);
}
.dsh-continuous-chip--menu[data-continuous-mode="on"] .dsh-continuous-chip__rail .dsh-continuous-chip__knob .dsh-continuous-chip__infinity{
  opacity:1;
  transform:scale(1);
}

.dsh-continuous-chip__infinity-button{
  position:absolute;
  z-index:5;
  right:0;
  top:50%;
  width:34px;
  height:34px;
  box-sizing:border-box;
  display:grid;
  place-items:center;
  padding:0;
  margin:0;
  border:1px solid #d9dde7;
  border-radius:50%;
  appearance:none;
  -webkit-appearance:none;
  background:linear-gradient(180deg,#fff 0%,#f8f9fb 100%);
  color:#6b49be;
  cursor:pointer;
  opacity:1;
  transform:translateY(-50%) scale(1) rotate(0deg);
  box-shadow:0 1px 2px rgba(23,36,66,.06),inset 0 1px 0 rgba(255,255,255,.96);
  transition:opacity .17s ease,transform .32s cubic-bezier(.22,1.25,.36,1),color .2s ease,background-color .2s ease,border-color .2s ease,box-shadow .22s ease;
  touch-action:manipulation;
}
.dsh-continuous-chip__infinity-button:hover:not(:disabled){
  color:#5836ae;
  border-color:rgba(107,74,193,.36);
  background:linear-gradient(180deg,#fbf9ff 0%,#f3edff 100%);
  box-shadow:0 1px 4px rgba(71,43,150,.12),inset 0 1px 0 rgba(255,255,255,.98);
}
.dsh-continuous-chip__infinity-button:active:not(:disabled){
  transform:translateY(-50%) scale(.92);
  transition-duration:.06s;
}
.dsh-continuous-chip__infinity-button:focus-visible{outline:2px solid var(--cm-focus);outline-offset:2px}
.dsh-continuous-chip__infinity-button:disabled{opacity:.45;cursor:default}
.dsh-continuous-chip__infinity-button .dsh-continuous-chip__infinity{width:18px;height:18px}
.dsh-continuous-chip--menu[data-continuous-mode="on"] .dsh-continuous-chip__infinity-button{
  opacity:0;
  transform:translateY(-50%) scale(.5) rotate(-28deg);
  pointer-events:none;
}

/* The 34px menu tube is the promo film's vector scene scaled down and rendered
   at device resolution. CSS clouds stay as a fallback for non-canvas hosts. */
.dsh-continuous-chip__rail .dsh-continuous-chip__cosmos,
.dsh-continuous-chip__rail .dsh-continuous-chip__glass{display:none}
.dsh-continuous-chip--menu .dsh-continuous-chip__rail .dsh-continuous-chip__crystal-canvas{
  position:absolute;
  z-index:3;
  inset:0;
  display:block;
  width:100%;
  height:100%;
  box-sizing:border-box;
  border-radius:inherit;
  pointer-events:none;
  opacity:0;
  transition:opacity .12s linear;
}
.dsh-continuous-chip--menu[data-continuous-mode="on"] .dsh-continuous-chip__rail .dsh-continuous-chip__crystal-canvas{opacity:1}
.dsh-continuous-chip--menu[data-continuous-preview="ordinary"][data-continuous-dragging="true"] .dsh-continuous-chip__rail .dsh-continuous-chip__crystal-canvas{
  opacity:0;
  transition:none;
}

@media (prefers-color-scheme:dark){
  .dsh-continuous-chip.dsh-continuous-chip--menu{--cm-ink:#8eb8ff;--cm-ink-hover:#b0ceff;--cm-subtitle:#a7aabc;--cm-focus:#8eb8ff;background:transparent!important}
  .dsh-continuous-chip.dsh-continuous-chip--menu[data-continuous-mode="on"]{--cm-ink:#d0b3ff;--cm-ink-hover:#e1d0ff;--cm-subtitle:#b3a2d2;--cm-focus:#c8a5ff;background:transparent!important}
  .dsh-continuous-chip.dsh-continuous-chip--menu[data-continuous-mode="off"] .dsh-continuous-chip__rail .dsh-continuous-chip__track,
  .dsh-continuous-chip.dsh-continuous-chip--menu[data-continuous-mode="off"][data-continuous-dragging="true"] .dsh-continuous-chip__rail .dsh-continuous-chip__track,
  .dsh-continuous-chip.dsh-continuous-chip--menu[data-continuous-preview="ordinary"] .dsh-continuous-chip__rail .dsh-continuous-chip__track{background:linear-gradient(180deg,#282b36 0%,#30333f 48%,#282b36 100%);box-shadow:inset 0 0 0 1px rgba(255,255,255,.065),inset 0 1px 2px rgba(0,0,0,.28),0 1px 0 rgba(255,255,255,.035)}
  .dsh-continuous-chip__tick{background:rgba(177,184,203,.46)}
  .dsh-continuous-chip__infinity-button{border-color:#4a4c5c;background:linear-gradient(180deg,#333541 0%,#2b2d38 100%);color:#c6a8ff;box-shadow:0 1px 2px rgba(0,0,0,.25),inset 0 1px 0 rgba(255,255,255,.06)}
  .dsh-continuous-chip__infinity-button:hover:not(:disabled){color:#dcc9ff;border-color:rgba(193,160,255,.42);background:#3a334a}
}

.dsh-continuous-chip__panel{
  position:relative;
  z-index:7;
  display:flex;
  width:100%;
  margin-top:8px;
  box-sizing:border-box;
  cursor:default;
}
.dsh-continuous-chip__panel-button{
  appearance:none;
  width:100%;
  border:1px solid rgba(108,83,173,.25);
  border-radius:10px;
  padding:6px 10px;
  background:rgba(255,255,255,.82);
  color:#4f3b8e;
  font:inherit;
  font-size:11px;
  font-weight:650;
  letter-spacing:.08em;
  cursor:pointer;
  transition:background .15s ease,border-color .15s ease,transform .12s ease;
}
.dsh-continuous-chip__panel-button:hover:not(:disabled){background:#fff;border-color:rgba(108,83,173,.5)}
.dsh-continuous-chip__panel-button:active:not(:disabled){transform:scale(.96)}
.dsh-continuous-chip__panel-button:focus-visible{outline:2px solid var(--cm-focus,#7a5be0);outline-offset:1px}
.dsh-continuous-chip__panel-button:disabled{opacity:.5;cursor:default}
@media (prefers-color-scheme:dark){
  .dsh-continuous-chip__panel-button{border-color:rgba(185,164,255,.22);background:rgba(55,55,76,.9);color:#d3c4ff}
  .dsh-continuous-chip__panel-button:hover:not(:disabled){background:#494869;border-color:rgba(185,164,255,.48)}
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
        off: '持续模式',
        on: '持续中',
        audit: '打磨中',
        menuOff: '持续模式',
        menuWork: '持续',
        menuAudit: '打磨中',
        menuSubtitleOff: '让 AI 自主设定目标并持续打磨',
        menuSubtitleWork: '使用额度消耗更快',
        menuSubtitleAudit: '独立复查 · 继续打磨细节',
        menuSubtitleWaiting: '等待 AI 理解任务并设定目标',
        menuSubtitleStrength: '拖动调节强度 · 右侧 ∞ 开启持续',
        menuSubtitleDragging: '松手应用这个推理强度',
        menuSubtitleApplying: '正在应用推理强度…',
        providerDefault: '默认',
        effortOff: '关闭思考',
        triggerWork: '持续',
        triggerAudit: '打磨',
        offTitle: '开启持续模式：由 AI 自己理解任务并设定目标，以更高推理档位持续完善，再独立复查打磨。也可以直接拖动开关',
        onTitle: '持续模式已开启（深度工作）：自动续跑直到工作目标完成，然后继续进入独立复查与打磨阶段。点击可关闭并暂停当前目标',
        auditTitle: '持续模式已开启（独立复查与打磨）：对已完成的结果继续查漏补缺、修正细节并验证，直到没有值得继续改进的实质问题。点击可关闭并暂停',
        waitingTitle: '持续模式已开启：等待 AI 理解你的任务并自行设定目标；普通闲聊或局部追问不会自动变成目标',
        completedTitle: '持续模式已关闭：深度工作与独立复查打磨都已完成，原推理档位已恢复。点击开启后，新消息将开始新一轮持续执行',
        abortedTitle: '持续模式已关闭：上一轮已中断',
        pausedTitle: '持续模式已关闭：当前目标已暂停',
        errorTitle: '持续模式已开启，但上次同步遇到问题',
        requestError: '无法连接持续模式服务',
        rounds: '当前阶段已自动执行 {n} 轮',
        waiting: '等待新消息',
        aria: '持续模式',
        ariaOn: '关闭持续模式',
        ariaOff: '开启持续模式',
        strengthAria: '推理强度。左右拖动或使用方向键调节；点击右侧无穷按钮开启持续模式',
        panelControls: '持续模式控制',
        panelPause: '暂停',
        panelResume: '继续',
      },
      en: {
        off: 'Continuous',
        on: 'Continuous on',
        audit: 'Polish pass',
        menuOff: 'Persistent',
        menuWork: 'Persistent',
        menuAudit: 'Polish pass',
        menuSubtitleOff: 'Let the assistant set a goal and refine it over multiple rounds',
        menuSubtitleWork: 'Uses quota faster',
        menuSubtitleAudit: 'Independent review · keep polishing details',
        menuSubtitleWaiting: 'Waiting for the assistant to define its own goal',
        menuSubtitleStrength: 'Drag to set effort · ∞ starts Persistent',
        menuSubtitleDragging: 'Release to apply this effort',
        menuSubtitleApplying: 'Applying reasoning effort…',
        providerDefault: 'Default',
        effortOff: 'Off',
        triggerWork: 'Persistent',
        triggerAudit: 'Polish',
        offTitle: 'Turn on Persistent mode: the assistant defines its own goal from your task, works deeply at a higher reasoning effort, then runs an independent audit and polish pass. You can also drag the switch directly',
        onTitle: 'Persistent mode is on (deep work). Automatic rounds continue until the work goal is complete, then a separate audit and refinement phase keeps improving and verifying the result. Click to switch off and pause',
        auditTitle: 'Persistent mode is on (independent audit and refinement). Keep reviewing, fixing details and verifying the finished result until no substantive improvement remains. Click to switch off and pause',
        waitingTitle: 'Persistent mode is on. The assistant will understand your task and define a goal itself; casual chat or small follow-ups do not automatically become goals',
        completedTitle: 'Persistent mode is off because both deep work and the independent refinement audit completed; your previous reasoning setting was restored. Turn it on, then send a new message to start again',
        abortedTitle: 'Continuous mode is off because the last turn was interrupted',
        pausedTitle: 'Continuous mode is off because the goal was paused',
        errorTitle: 'Continuous mode is on, but the last sync failed',
        requestError: 'Cannot reach the continuous mode service',
        rounds: '{n} automatic rounds in this phase',
        waiting: 'Waiting for a message',
        aria: 'Continuous mode',
        ariaOn: 'Turn off continuous mode',
        ariaOff: 'Turn on continuous mode',
        strengthAria: 'Reasoning effort. Drag or use arrow keys to adjust; press the infinity button to start Persistent mode',
        panelControls: 'Continuous mode controls',
        panelPause: 'Pause',
        panelResume: 'Resume',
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

    const STATUS_EVENT = 'coding-continuous-mode:status'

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

    // Only the trigger instance of the label slot polls. Every other model row
    // reuses the native text/badge layout without any network work.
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
            // The menu control owns detailed error reporting. A stale optional
            // inline marker must never disturb the native model selector.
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

    const EMPTY_MODEL_STATE = {
      current: null,
      routable: null,
      groups: [],
      failures: [],
      status: 'idle',
      pending: null,
      error: null,
    }
    // The glass tube is the single place where reasoning strength is chosen.
    // Normal efforts occupy 0..(n-1)/n of its travel; the last station is the
    // infinity/Persistent mode. Catalog order is the provider's low→high order.
    function deriveModelStrength(snapshot, defaultLabel, offLabel = 'Off') {
      const current = snapshot?.current ?? null
      if (!current) return { current, choices: [], activeIndex: 0, reasoning: null }
      let reasoning = null
      for (const group of snapshot?.groups ?? []) {
        if (group?.id !== current.provider) continue
        const model = (group.models ?? []).find(item => item?.id === current.model)
        reasoning = model?.reasoning ?? null
        break
      }
      if (!reasoning) return { current, choices: [], activeIndex: 0, reasoning: null }
      const efforts = Array.isArray(reasoning.efforts) ? reasoning.efforts : []
      const choices = []
      if (reasoning.defaultEffort === undefined) {
        choices.push({ id: undefined, label: defaultLabel })
      }
      for (const effort of efforts) {
        if (!effort || typeof effort.id !== 'string') continue
        choices.push({
          id: effort.id,
          label: effort.id === 'off' ? offLabel : (effort.name || effort.id),
        })
      }
      const effective = current.reasoningEffort ?? reasoning.defaultEffort
      const found = choices.findIndex(choice => choice.id === effective)
      return {
        current,
        reasoning,
        choices,
        activeIndex: found >= 0 ? found : 0,
      }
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
          // Reduced-motion users get one stable, crisp frame. Repaint it after
          // resizing because changing canvas dimensions clears the bitmap.
          if (reduced) paintAt(4.2)
        }
        resize()
        const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null
        observer?.observe(canvas)
        const draw = (now) => {
          if (stopped) return
          const host = canvas.closest('.dsh-continuous-chip--menu')
          const mode = host?.getAttribute('data-continuous-mode')
          const preview = host?.getAttribute('data-continuous-preview')
          const dragging = host?.getAttribute('data-continuous-dragging') === 'true'
          const visible = mode === 'on' && !(preview === 'ordinary' && dragging)
          if (visible) paintAt((now - started) / 1000)
          if (!reduced) raf = requestAnimationFrame(draw)
        }
        raf = requestAnimationFrame(draw)
        return () => {
          stopped = true
          cancelAnimationFrame(raf)
          observer?.disconnect()
        }
      }, [])
      return h('canvas', {
        ref: canvasRef,
        className: 'dsh-continuous-chip__crystal-canvas',
        'aria-hidden': true,
      })
    }

    function ContinuousChip(props) {
      const sessionId = props.sessionId ?? props.continuousSessionId
      const locked = props.locked === true || props.disabled === true
      const [state, setState] = useState(null)
      const [pending, setPending] = useState(false)
      const [requestError, setRequestError] = useState('')
      const [pulse, setPulse] = useState(null)
      const [dragging, setDragging] = useState(false)
      const [dragProgress, setDragProgress] = useState(0)
      const [settleProgress, setSettleProgress] = useState(null)
      const alive = useRef(true)
      const pollAbort = useRef(null)
      const pendingRef = useRef(false)
      const requestGeneration = useRef(0)
      const pulseCounter = useRef(0)
      const rootRef = useRef(null)
      const sliderRef = useRef(null)
      const dragRef = useRef(null)
      const suppressClickRef = useRef(false)
      const stateRef = useRef(null)
      stateRef.current = state
      const directory = props.continuousDirectory ?? null
      const subscribeDirectory = useCallback((listener) => (
        directory && typeof directory.subscribe === 'function' ? directory.subscribe(listener) : () => {}
      ), [directory])
      const getDirectorySnapshot = useCallback(() => (
        directory && typeof directory.getSnapshot === 'function' ? directory.getSnapshot() : EMPTY_MODEL_STATE
      ), [directory])
      const modelSnapshot = useSyncExternalStore(subscribeDirectory, getDirectorySnapshot, getDirectorySnapshot)
      const surfaceCopy = language()
      const strength = deriveModelStrength(modelSnapshot, surfaceCopy.providerDefault, surfaceCopy.effortOff)
      const effortChoices = strength.choices
      const effortCount = effortChoices.length
      const activeEffortIndex = Math.max(0, Math.min(effortCount - 1, strength.activeIndex))
      const choicesRef = useRef(effortChoices)
      choicesRef.current = effortChoices
      const activeEffortIndexRef = useRef(activeEffortIndex)
      activeEffortIndexRef.current = activeEffortIndex
      const modelSnapshotRef = useRef(modelSnapshot)
      modelSnapshotRef.current = modelSnapshot

      useEffect(() => {
        if (!sessionId) return undefined
        alive.current = true
        // A request belonging to the previous session must never be allowed
        // to paint its state onto the newly selected conversation.
        requestGeneration.current += 1
        let active = true
        let timer
        dragRef.current = null
        suppressClickRef.current = false
        setDragging(false)
        setDragProgress(0)
        setSettleProgress(null)
        setState(null)
        setRequestError('')
        setPending(false)
        pendingRef.current = false

        const poll = async () => {
          if (!active) return
          if (pendingRef.current || dragRef.current) {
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
            if (active && requestGeneration.current === generation && !dragRef.current) {
              setState((previous) => sameState(previous, payload.state) ? previous : payload.state)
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

        poll()
        return () => {
          active = false
          alive.current = false
          clearTimeout(timer)
          pollAbort.current?.abort()
        }
      }, [sessionId])

      const toggle = useCallback(async (explicitEnabled) => {
        if (!sessionId || pendingRef.current || locked) return false
        const currentEnabled = stateRef.current?.enabled === true
        const enabled = typeof explicitEnabled === 'boolean' ? explicitEnabled : !currentEnabled
        if (enabled === currentEnabled) return true
        pendingRef.current = true
        const previousState = stateRef.current
        // Paint the destination immediately; the native pause/create may take
        // a moment or interrupt the current turn.
        setState((previous) => ({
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
        setSettleProgress(enabled ? 1 : null)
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
            setSettleProgress(null)
          }
        }
      }, [sessionId, locked])

      const control = useCallback(async (action) => {
        if (!sessionId || pendingRef.current || locked) return false
        pendingRef.current = true
        setPending(true)
        setRequestError('')
        pollAbort.current?.abort()
        const generation = ++requestGeneration.current
        try {
          const response = await fetch('/continuous-mode/api-v2/control', {
            method: 'POST',
            cache: 'no-store',
            credentials: 'same-origin',
            headers: {
              'content-type': 'application/json',
              'x-continuous-mode': 'control',
            },
            body: JSON.stringify({ sessionId, action }),
          })
          const payload = await response.json().catch(() => null)
          if (!response.ok || !payload?.ok) throw new Error(payload?.error || `HTTP ${response.status}`)
          if (alive.current && requestGeneration.current === generation) {
            setState(payload.state)
            broadcastStatus(sessionId, payload.state)
          }
          return true
        } catch (error) {
          if (alive.current && requestGeneration.current === generation) {
            setRequestError(String(error?.message || error))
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

      const chooseEffort = useCallback(async (choice, targetProgress) => {
        const current = modelSnapshotRef.current?.current
        const select = props.continuousSelect
        if (!current || typeof select !== 'function') return false
        pendingRef.current = true
        const previousState = stateRef.current
        setPending(true)
        setSettleProgress(targetProgress)
        setRequestError('')
        pollAbort.current?.abort()
        const generation = ++requestGeneration.current
        try {
          const selection = { provider: current.provider, model: current.model }
          if (choice.id !== undefined) selection.reasoningEffort = choice.id
          const result = await select(selection)
          if (result && result.ok === false) {
            throw new Error(result.error?.message || result.error?.code || 'model selection failed')
          }
          return true
        } catch (error) {
          const message = String(error?.message || error)
          if (alive.current && requestGeneration.current === generation) {
            setRequestError(message)
            props.reportFailure?.(message)
            // The shared directory rolls its own optimistic snapshot back.
            setState(previousState)
          }
          return false
        } finally {
          if (alive.current && requestGeneration.current === generation) {
            pendingRef.current = false
            requestGeneration.current += 1
            setPending(false)
            setSettleProgress(null)
          }
        }
      }, [props.continuousSelect, props.reportFailure])

      const ordinaryProgress = useCallback((index, count) => (
        count > 1 ? index / (count - 1) : 0.5
      ), [])

      // Ordinary efforts are the stops of the neutral slider. Persistent is
      // an extra position, reachable only through the ∞ button. While the
      // glass tube is active, dragging away from its ∞ end returns to the
      // nearest ordinary effort (the bar then contracts back into the button).
      const commitOrdinary = useCallback(async (index) => {
        const choices = choicesRef.current
        const count = choices.length
        if (count === 0) return false
        const station = Math.max(0, Math.min(count - 1, index))
        const choice = choices[station]
        const target = ordinaryProgress(station, count)
        if (stateRef.current?.enabled === true) {
          const stopped = await toggle(false)
          if (!stopped) return false
          await chooseEffort(choice, target)
          return true
        }
        if (station === activeEffortIndexRef.current) return true
        await chooseEffort(choice, target)
        return true
      }, [toggle, chooseEffort, ordinaryProgress])

      const commitUnified = useCallback(async (value) => {
        const choices = choicesRef.current
        const count = choices.length
        const enabledNow = stateRef.current?.enabled === true
        const clamped = Math.max(0, Math.min(1, value))
        if (count === 0) return
        if (enabledNow) {
          // Keep the infinity state unless the thumb was actually pulled off
          // the end. Tiny pointer jitter while pressing the ∞ thumb must not
          // turn Persistent off.
          if (clamped >= 0.985) return
          const station = Math.round(clamped * Math.max(0, count - 1))
          await commitOrdinary(station)
          return
        }
        const station = Math.round(clamped * Math.max(0, count - 1))
        await commitOrdinary(station)
      }, [commitOrdinary])

      const stepUnified = useCallback((key) => {
        const count = choicesRef.current.length
        const enabledNow = stateRef.current?.enabled === true
        if (count === 0) return
        const last = count - 1
        if (key === 'Home') {
          void commitOrdinary(0)
          return
        }
        if (key === 'End') {
          // End belongs to the last ordinary effort; ∞ is entered from its
          // own button, so a normal slider never turns Persistent on by edge.
          if (!enabledNow) void commitOrdinary(last)
          return
        }
        if (key === 'ArrowRight') {
          if (enabledNow) return
          const next = Math.min(last, activeEffortIndexRef.current + 1)
          if (next !== activeEffortIndexRef.current) void commitOrdinary(next)
          return
        }
        if (key === 'ArrowLeft') {
          if (enabledNow) {
            void commitOrdinary(last)
            return
          }
          const current = activeEffortIndexRef.current
          if (current > 0) void commitOrdinary(current - 1)
        }
      }, [commitOrdinary])

      const addPulse = useCallback((x, y) => {
        pulseCounter.current += 1
        setPulse({ key: pulseCounter.current, x, y })
      }, [])

      const handlePointerDown = useCallback((event) => {
        if (!sessionId || pendingRef.current || dragRef.current || locked) return
        if (typeof event.button === 'number' && event.button !== 0) return
        const slider = sliderRef.current ?? event.currentTarget
        const root = rootRef.current
        if (!slider || !root) return
        const trackRect = slider.getBoundingClientRect?.()
        if (!trackRect || trackRect.width <= 34) return
        const rect = root.getBoundingClientRect()
        if (event.pointerId !== undefined) {
          try { slider.setPointerCapture(event.pointerId) } catch {}
        }
        addPulse(event.clientX - rect.left, event.clientY - rect.top)
        const enabledNow = stateRef.current?.enabled === true
        const count = choicesRef.current.length
        const resting = enabledNow
          ? 1
          : count > 0 ? ordinaryProgress(activeEffortIndexRef.current, count) : 0
        const travel = trackRect.width - 34
        const pointerPosition = event.clientX - trackRect.left - 17
        const knobPosition = resting * travel
        const onThumb = Math.abs(pointerPosition - knobPosition) <= 18
        const grabOffset = onThumb ? pointerPosition - knobPosition : 0
        const value = Math.max(0, Math.min(1, (pointerPosition - grabOffset) / travel))
        if (event.cancelable) event.preventDefault()
        dragRef.current = {
          pointerId: event.pointerId,
          left: trackRect.left,
          travel,
          grabOffset,
          value,
        }
        setDragging(true)
        setDragProgress(value)
      }, [sessionId, addPulse, locked, ordinaryProgress])

      const handlePointerMove = useCallback((event) => {
        const drag = dragRef.current
        if (!drag || drag.pointerId !== event.pointerId) return
        const pointerPosition = event.clientX - drag.left - 17
        const value = Math.max(0, Math.min(1, (pointerPosition - drag.grabOffset) / drag.travel))
        drag.value = value
        setDragProgress(value)
        if (event.cancelable) event.preventDefault()
      }, [])

      const handlePointerEnd = useCallback((event, cancelled) => {
        const drag = dragRef.current
        if (!drag || drag.pointerId !== event.pointerId) return
        dragRef.current = null
        try { sliderRef.current?.releasePointerCapture?.(event.pointerId) } catch {}
        setDragging(false)
        if (cancelled) return
        setDragProgress(drag.value)
        void commitUnified(drag.value)
      }, [commitUnified])

      const handleEnterPersistent = useCallback((event) => {
        event?.stopPropagation?.()
        if (pendingRef.current || locked || stateRef.current?.enabled === true) return
        if (event?.currentTarget && rootRef.current) {
          const button = event.currentTarget.getBoundingClientRect()
          const root = rootRef.current.getBoundingClientRect()
          addPulse(button.left - root.left + button.width / 2, button.top - root.top + button.height / 2)
        }
        void toggle(true)
      }, [toggle, addPulse, locked])

      // DSH's native menu currently renders Model and Reasoning-effort rows
      // before plugin options. There is no replacement slot for the second
      // row, so while this model exposes efforts we fold that one row into the
      // crystal tube below. Marking it disabled also removes it from the
      // native ArrowUp/ArrowDown focus cycle; cleanup fully restores the row.
      useEffect(() => {
        if (!strength.reasoning || effortCount === 0) return undefined
        const root = rootRef.current?.closest?.('[data-model-menu]')
        if (!root) return undefined
        let nativeRow = null
        const restore = (row) => {
          if (!row) return
          row.style.removeProperty('display')
          if (row.getAttribute('style') === '') row.removeAttribute('style')
          row.removeAttribute('disabled')
          row.removeAttribute('aria-hidden')
          row.removeAttribute('data-dsh-cm-native-effort')
        }
        const foldNativeEffort = () => {
          const nativeRows = Array.from(root.children).filter(child => (
            child.matches?.('button[role="menuitem"]') && child !== rootRef.current
          ))
          const candidate = nativeRows[1] ?? null
          if (!candidate || candidate === rootRef.current) return
          if (nativeRow && nativeRow !== candidate) restore(nativeRow)
          nativeRow = candidate
          if (candidate.style.getPropertyValue('display') !== 'none') {
            candidate.style.setProperty('display', 'none', 'important')
          }
          if (!candidate.disabled) candidate.disabled = true
          if (candidate.getAttribute('aria-hidden') !== 'true') candidate.setAttribute('aria-hidden', 'true')
          if (candidate.getAttribute('data-dsh-cm-native-effort') !== 'true') {
            candidate.setAttribute('data-dsh-cm-native-effort', 'true')
          }
        }
        foldNativeEffort()
        const observer = new MutationObserver(foldNativeEffort)
        observer.observe(root, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['style', 'disabled', 'aria-hidden', 'role'],
        })
        return () => {
          observer.disconnect()
          restore(nativeRow)
        }
      }, [strength.reasoning, effortCount])

      if (!sessionId) return null
      const copy = language()
      const enabled = state?.enabled === true
      const goal = state?.goal
      const rounds = enabled && goal && Number.isFinite(goal.roundsStarted) ? goal.roundsStarted : 0
      const waiting = enabled && state?.waiting === true
      const hasIssue = Boolean(requestError || state?.lastError)
      const stopReason = state?.lastStop?.reason
      const phase = enabled ? (state?.phase === 'audit' ? 'audit' : 'work') : 'dormant'
      const restingProgress = enabled
        ? 1
        : effortCount > 0 ? ordinaryProgress(activeEffortIndex, effortCount) : 0
      const progress = dragging ? dragProgress : settleProgress !== null ? settleProgress : restingProgress
      const previewing = dragging || settleProgress !== null
      const previewPersistent = enabled && (dragging ? dragProgress >= 0.985 : true)
      const previewIndex = effortCount > 0
        ? Math.max(0, Math.min(effortCount - 1, Math.round(progress * Math.max(0, effortCount - 1))))
        : 0

      let title
      if (requestError) title = `${copy.requestError}: ${requestError}`
      else if (state?.lastError) title = `${copy.errorTitle}: ${state.lastError}`
      else if (enabled && waiting) title = copy.waitingTitle
      else if (enabled && state?.phase === 'audit') title = copy.auditTitle
      else if (enabled) title = copy.onTitle
      else if (stopReason === 'goal-complete') title = copy.completedTitle
      else if (stopReason === 'goal-paused') title = copy.pausedTitle
      else if (stopReason === 'aborted' || stopReason === 'interrupted' || stopReason === 'agent-error') title = copy.abortedTitle
      else title = copy.offTitle
      if (enabled && rounds > 0 && !hasIssue) title += `\n${copy.rounds.replace('{n}', String(rounds))}`

      let headingTitle
      let headingSubtitle
      if (previewing) {
        if (previewPersistent) {
          headingTitle = enabled && phase === 'audit' ? copy.menuAudit : copy.menuWork
          headingSubtitle = enabled
            ? (waiting ? copy.menuSubtitleWaiting : phase === 'audit' ? copy.menuSubtitleAudit : copy.menuSubtitleWork)
            : copy.menuSubtitleWork
        } else if (effortCount > 0) {
          headingTitle = effortChoices[previewIndex]?.label ?? copy.menuOff
          headingSubtitle = dragging ? copy.menuSubtitleDragging : copy.menuSubtitleApplying
        } else {
          headingTitle = copy.menuOff
          headingSubtitle = dragging ? copy.menuSubtitleDragging : copy.menuSubtitleApplying
        }
      } else if (enabled) {
        headingTitle = phase === 'audit' ? copy.menuAudit : copy.menuWork
        headingSubtitle = waiting ? copy.menuSubtitleWaiting : phase === 'audit' ? copy.menuSubtitleAudit : copy.menuSubtitleWork
      } else if (effortCount > 0) {
        headingTitle = effortChoices[activeEffortIndex]?.label ?? copy.menuOff
        headingSubtitle = copy.menuSubtitleStrength
      } else {
        headingTitle = copy.menuOff
        headingSubtitle = copy.menuSubtitleOff
      }
      const heading = h(
        'span',
        { key: 'heading', className: 'dsh-continuous-chip__heading' },
        h('span', { key: 'title', className: 'dsh-continuous-chip__title' }, headingTitle),
        h('span', { key: 'subtitle', className: 'dsh-continuous-chip__subtitle' }, headingSubtitle),
      )
      const infinity = h(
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
      )

      const ticks = []
      if (effortCount > 1) {
        for (let index = 0; index < effortCount; index += 1) {
          const position = ordinaryProgress(index, effortCount)
          ticks.push(h('span', {
            key: `tick-${index}`,
            className: 'dsh-continuous-chip__tick',
            'data-passed': !enabled && position <= progress + 0.012 ? 'true' : 'false',
            style: { left: `${position * 100}%` },
          }))
        }
      }
      const track = h(
        'button',
        {
          key: 'track',
          ref: sliderRef,
          type: 'button',
          className: 'dsh-continuous-chip__track',
          role: 'slider',
          'aria-label': copy.strengthAria,
          'aria-valuemin': 0,
          'aria-valuemax': Math.max(1, effortCount),
          'aria-valuenow': enabled ? effortCount : activeEffortIndex,
          'aria-valuetext': headingTitle,
          'aria-disabled': pending || locked ? 'true' : undefined,
          'data-continuous-track': 'true',
          title: copy.strengthAria,
          onPointerDown: handlePointerDown,
          onPointerMove: handlePointerMove,
          onPointerUp: (event) => handlePointerEnd(event, false),
          onPointerCancel: (event) => handlePointerEnd(event, true),
          onLostPointerCapture: (event) => handlePointerEnd(event, true),
          onDragStart: (event) => event.preventDefault(),
          onClick: (event) => event.stopPropagation(),
          onKeyDown: (event) => {
            if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
              event.preventDefault()
              event.stopPropagation()
              if (!pendingRef.current && !locked) stepUnified(event.key)
            }
          },
        },
        h('span', { key: 'fill', className: 'dsh-continuous-chip__fill', 'aria-hidden': true }),
        h('span', { key: 'ticks', className: 'dsh-continuous-chip__ticks', 'aria-hidden': true }, ...ticks),
        h(
          'span',
          { key: 'cosmos', className: 'dsh-continuous-chip__cosmos', 'aria-hidden': true },
          h('span', { key: 'aurora', className: 'dsh-continuous-chip__aurora' }),
          h('span', { key: 'turbid', className: 'dsh-continuous-chip__turbid' }),
          h('span', { key: 'far', className: 'dsh-continuous-chip__stars dsh-continuous-chip__stars--far' }),
          h('span', { key: 'near', className: 'dsh-continuous-chip__stars dsh-continuous-chip__stars--near' }),
        ),
        h('span', { key: 'glass', className: 'dsh-continuous-chip__glass', 'aria-hidden': true }),
        h(CrystalCanvas, { key: 'crystal-canvas' }),
        h(
          'span',
          { key: 'thumb-lane', className: 'dsh-continuous-chip__thumb-lane', 'aria-hidden': true },
          h('span', { key: 'knob', className: 'dsh-continuous-chip__knob' }, infinity),
        ),
      )
      const infinityButton = h(
        'button',
        {
          key: 'infinity-button',
          type: 'button',
          className: 'dsh-continuous-chip__infinity-button',
          title: copy.ariaOff,
          'aria-label': copy.ariaOff,
          disabled: pending || locked || enabled,
          tabIndex: enabled ? -1 : 0,
          onClick: handleEnterPersistent,
          onPointerDown: (event) => event.stopPropagation(),
        },
        infinity,
      )
      const rail = h(
        'div',
        { key: 'rail', className: 'dsh-continuous-chip__rail' },
        track,
        infinityButton,
      )
      const showPanel = Boolean(state?.enabled)
      let panel = null
      if (showPanel) {
        panel = h(
          'div',
          {
            key: 'panel',
            className: 'dsh-continuous-chip__panel',
            role: 'group',
            'aria-label': copy.panelControls,
          },
          h('button', {
            type: 'button',
            className: 'dsh-continuous-chip__panel-button',
            disabled: pending || locked,
            onClick: () => { void control(state.paused ? 'resume' : 'pause') },
          }, state.paused ? copy.panelResume : copy.panelPause),
        )
      }
      const children = [heading, rail]
      if (panel) children.push(panel)
      if (pulse) {
        children.push(h('span', {
          key: `burst-${pulse.key}`,
          className: 'dsh-continuous-chip__burst',
          style: { left: `${pulse.x}px`, top: `${pulse.y}px` },
          'aria-hidden': true,
        }))
      }

      return h(
        'div',
        {
          ref: rootRef,
          className: 'dsh-continuous-chip dsh-continuous-chip--menu',
          role: 'group',
          style: { '--cm-progress': progress },
          'data-continuous-mode': enabled ? 'on' : 'off',
          'data-continuous-phase': phase,
          'data-continuous-waiting': waiting ? 'true' : undefined,
          'data-continuous-issue': hasIssue ? 'true' : undefined,
          'data-continuous-pending': pending ? 'true' : undefined,
          'data-continuous-dragging': dragging ? 'true' : undefined,
          'data-continuous-preview': enabled ? (previewPersistent ? 'glass' : 'ordinary') : undefined,
          'data-continuous-loading': state === null && !requestError ? 'true' : undefined,
          'aria-label': copy.aria,
          'aria-busy': pending,
          'aria-disabled': pending || locked ? 'true' : undefined,
          title,
        },
        ...children,
      )
    }
    return {
      inject: ['slots', 'modelDirectories'],
      apply(ctx) {
        ensureChipStyle()
        ctx.slots.inject('conversation.input.model.options', () => ctx.slots.register({
          name: 'conversation.input.model.options',
          id: 'coding-continuous-mode',
          order: 12,
          inject: (sessionId) => {
            const directory = ctx.modelDirectories.directoryFor(sessionId)
            return {
              continuousDirectory: directory.store,
              continuousSelect: (selection) => directory.select(selection),
            }
          },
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
