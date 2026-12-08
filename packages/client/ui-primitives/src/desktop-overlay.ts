/**
 * 桌面壳原生浮层桥。
 *
 * 原生网页视图不参与 DOM 层级；桌面壳为菜单、下拉框、Popover 与弹窗提供一块
 * 透明 WebContentsView，浮层内容由调用方生成 HTML/CSS 后交给它呈现。该入口只在
 * preload 暴露完整桥能力时存在，Web 与 CLI 继续使用各组件自己的 DOM 浮层。
 */

/** 相对窗口内容区的整数矩形。 */
export interface DesktopOverlayBounds {
  x: number
  y: number
  width: number
  height: number
}

/** 浮层内容；HTML 中的 `[data-overlay-command]` 会回传为命令。 */
export interface DesktopOverlayContent {
  html: string
  css: string
}

export interface DesktopOverlayRequest {
  id: string
  bounds: DesktopOverlayBounds
  content: DesktopOverlayContent
  /** 是否接管键盘焦点；通知类浮层传 false，避免把焦点从页面抢走。 */
  focus?: boolean
  /** 失焦时是否自动关闭；常驻通知传 false，由调用方按自己的生命周期关闭。 */
  dismissOnBlur?: boolean
}

export type DesktopOverlayEvent =
  | { id: string; type: 'command'; command: string }
  | { id: string; type: 'dismiss' }

/** preload 提供的受限浮层能力。 */
export interface DesktopOverlayBridge {
  show(request: DesktopOverlayRequest): Promise<boolean>
  hide(id?: string): Promise<void>
  subscribe(listener: (event: DesktopOverlayEvent) => void): () => void
}

interface RawBridge {
  show?: unknown
  hide?: unknown
  subscribe?: unknown
}

const ID = /^[a-zA-Z0-9._~-]{1,128}$/u
const COMMAND = /^[a-zA-Z0-9._~:-]{1,128}$/u

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 只接受符合协议的浮层事件，畸形推送整条丢弃。 */
export function parseDesktopOverlayEvent(value: unknown): DesktopOverlayEvent | null {
  if (!record(value) || typeof value.id !== 'string' || !ID.test(value.id)) return null
  if (value.type === 'dismiss') return { id: value.id, type: 'dismiss' }
  if (value.type !== 'command' || typeof value.command !== 'string' || !COMMAND.test(value.command)) return null
  return { id: value.id, type: 'command', command: value.command }
}

/**
 * 读取主页面主题变量并展开其中的 `var()`，供独立浮层页面复用当前主题。
 * @param name - `--dsw-*` 自定义属性名。
 * @param fallback - 属性缺失或环境没有 DOM 时使用的值。
 * @returns 可直接写入浮层 CSS 的字符串。
 */
export function desktopOverlayToken(name: string, fallback: string): string {
  if (typeof document === 'undefined') return fallback
  const read = (property: string, depth: number): string => {
    if (depth > 8) return fallback
    const value = getComputedStyle(document.body).getPropertyValue(property).trim()
    if (value === '') return fallback
    return value.replace(/var\((--[a-z0-9-]+)\)/giu,
      (_match, nested: string) => read(nested, depth + 1))
  }
  return read(name, 0)
}

/**
 * 读取桌面壳的原生浮层入口。
 * @returns 四个浮层方法都可用时为桥对象，否则为 null。
 */
export function nativeDesktopOverlay(): DesktopOverlayBridge | null {
  const desktop = (globalThis as { codingDesktop?: { overlay?: unknown } }).codingDesktop
  const raw = desktop?.overlay
  if (!record(raw)) return null
  const bridge = raw as RawBridge
  if (typeof bridge.show !== 'function' || typeof bridge.hide !== 'function'
    || typeof bridge.subscribe !== 'function') return null
  return {
    async show(request) {
      const result: unknown = await (bridge.show as (input: unknown) => Promise<unknown>)
        .call(raw, request)
      return record(result) && result.ok === true
    },
    async hide(id) {
      await (bridge.hide as (input?: unknown) => Promise<unknown>).call(raw, id)
    },
    subscribe(listener) {
      const stop = (bridge.subscribe as (cb: (value: unknown) => void) => unknown).call(raw,
        (value: unknown) => {
          const event = parseDesktopOverlayEvent(value)
          if (event !== null) listener(event)
        })
      return typeof stop === 'function' ? stop as () => void : () => {}
    },
  }
}
