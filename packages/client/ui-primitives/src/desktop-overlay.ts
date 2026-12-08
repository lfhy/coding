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
