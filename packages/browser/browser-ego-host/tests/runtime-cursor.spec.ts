// @vitest-environment jsdom
/** 用实际发给页面的自包含脚本验证光标，假时钟只控制按下、输入和空闲时序。 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createContext, runInContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'

type Overlay = HTMLElement & { __egoShadow: ShadowRoot; __egoDispose(): void }
const host = () => document.getElementById('ego-agent-cursor-overlay') as Overlay | null
let dir: string | undefined

async function fixture() {
  dir = await mkdtemp(join(tmpdir(), 'coding-agent-pointer-'))
  vi.stubEnv('EGO_LINUX_STATE_DIR', dir)
  vi.stubEnv('EGO_LINUX_CURSOR_NAME', 'Agent')
  vi.stubEnv('EGO_LINUX_CURSOR', '1')
  vi.resetModules()
  const { createCursorApi, CURSOR_PROBE_EXPRESSION } = await import('../runtime/ego-linux/src/cursor.mjs')
  vi.useFakeTimers()
  const context = createContext({
    window, document, NodeFilter, navigator: { language: 'zh-CN' },
    setTimeout, clearTimeout, Date,
  })
  const draw = () => Promise.withResolvers<undefined>()
  let pending = draw()
  let pageLoad: (() => void) | undefined
  const api = createCursorApi({
    attachedHint: () => 'fixture',
    onShimEvent: (_event: string, callback: () => void) => { pageLoad = callback },
    call: async (method: string, args: Record<string, unknown>) => {
      if (method === 'Runtime.evaluate' && typeof args.expression === 'string') {
        try { runInContext(args.expression, context); pending.resolve(undefined) }
        catch (error) { pending.reject(error) }
      }
      return { sessionId: 'fixture' }
    },
  }, { listTabs: () => ({ tabs: [] }) })
  const render = async (action: () => void) => {
    pending = draw()
    action()
    await pending.promise
  }
  const probe = (): unknown => runInContext(CURSOR_PROBE_EXPRESSION, context)
  const idle = () => host()?.__egoShadow.getElementById('marker')?.classList.contains('idle')
  return { api, render, probe, idle, load: () => { pageLoad?.() }, state: join(dir, 'agent-cursor.json') }
}

afterEach(async () => {
  host()?.__egoDispose()
  document.getElementById('dsh-agent-pointer-style')?.remove()
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  if (dir) await rm(dir, { recursive: true, force: true })
  dir = undefined
})

describe('Agent 页面指针', () => {
  it('停手 1.5 秒后淡出，同位置再次移动能唤醒，计时从最后一次操作开始', async () => {
    const b = await fixture()
    await b.render(() => { b.api.moveTo(80, 75) })
    const node = host()
    expect(node?.style.pointerEvents).toBe('none')
    expect(node?.getAttribute('aria-hidden')).toBe('true')
    expect(node?.__egoShadow.getElementById('text')?.textContent).toBe('Agent')
    expect(node?.__egoShadow.getElementById('dot')).toBeNull()
    expect(b.idle()).toBe(false)
    vi.advanceTimersByTime(1200)
    await b.render(() => { b.api.moveTo(80, 75) })
    vi.advanceTimersByTime(1499)
    expect(b.probe()).toMatchObject({ x: 80, y: 75 })
    vi.advanceTimersByTime(1)
    expect(b.idle()).toBe(true)
    expect(b.probe()).toBeNull()
    window.dispatchEvent(new Event('scroll'))
    expect(b.idle()).toBe(true)
    await b.render(() => { b.api.moveTo(80, 75) })
    expect(host()).toBe(node)
    expect(b.idle()).toBe(false)
    expect(b.probe()).toMatchObject({ x: 80, y: 75 })
  })

  it('按住期间不消失，松手后隐藏，换页和用户关闭优先于动作重画', async () => {
    const b = await fixture()
    const target = document.createElement('button')
    target.textContent = '敏感的页面正文'
    document.body.append(target)
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => target })
    try {
      await b.render(() => { b.api.press(15, 22) })
      expect(host()?.__egoShadow.getElementById('text')?.textContent).toBe('Agent')
      vi.advanceTimersByTime(3500)
      expect(b.idle()).toBe(false)
      await b.render(() => { b.api.release(20, 26) })
      expect(b.probe()).toMatchObject({ x: 20, y: 26 })
      vi.advanceTimersByTime(1500)
      expect(b.idle()).toBe(true)
      await b.render(b.load)
      expect(b.probe()).toMatchObject({ x: 28, y: 28 })
      const rule = document.createElement('style')
      rule.id = 'dsh-agent-pointer-style'
      rule.textContent = '#ego-agent-cursor-overlay { display: none !important }'
      document.head.append(rule)
      await writeFile(b.state, JSON.stringify({ visible: false }))
      await b.render(() => { b.api.refresh() })
      expect(host()).toBeNull()
      await b.render(() => { b.api.moveTo(11, 12) })
      await b.render(b.load)
      expect(host()).toBeNull()
      expect(rule.isConnected).toBe(true)
      await writeFile(b.state, JSON.stringify({ visible: true }))
      await b.render(() => { b.api.moveTo(70, 90) })
      expect(b.idle()).toBe(false)
      expect(rule.isConnected).toBe(false)
      await b.render(() => { b.api.hide() })
      expect(host()).toBeNull()
      await b.render(() => { b.api.show() })
      expect(b.probe()).toMatchObject({ x: 70, y: 90 })
    } finally { Reflect.deleteProperty(document, 'elementFromPoint') }
  })

  it('减少动态效果时不扫描网页，阅读状态仍可自动隐藏', async () => {
    const b = await fixture()
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    try {
      await b.render(() => { b.api.reading() })
      expect(host()?.__egoShadow.getElementById('text')?.textContent).toBe('Agent · 正在阅读')
      expect(host()?.__egoShadow.querySelector('.band.read')).toBeNull()
      vi.advanceTimersByTime(1500)
      expect(b.idle()).toBe(true)
      await b.render(() => { b.api.clearReadingLabel() })
      expect(b.idle()).toBe(true)
    } finally { vi.unstubAllGlobals() }
  })

  it('提示只显示本次动作纯文本，窄窗右下角的气泡往左上翻转', async () => {
    const b = await fixture()
    await b.render(() => { b.api.moveTo(window.innerWidth - 1, window.innerHeight - 1) })
    const badge = host()?.__egoShadow.getElementById('badge')
    if (!badge) throw new Error('缺少指针提示')
    Object.defineProperties(badge, { offsetWidth: { value: 170 }, offsetHeight: { value: 26 } })
    await b.render(() => { b.api.setTaskState('<strong>标题</strong>') })
    expect(badge.textContent).toBe('Agent · <strong>标题</strong>')
    expect(badge.querySelector('strong')).toBeNull()
    expect(badge.style.transform).toBe(`translate3d(${window.innerWidth - 181}px,${window.innerHeight - 37}px,0)`)
    await b.render(() => { b.api.moveTo(5, 9) })
    expect(badge.textContent).toBe('Agent')
    await b.render(() => { b.api.typed() })
    expect(badge.textContent).toBe('Agent · 正在输入')
    await b.render(() => { vi.advanceTimersByTime(700) })
    expect(badge.textContent).toBe('Agent')
    vi.advanceTimersByTime(800)
    expect(b.idle()).toBe(true)
  })
})
