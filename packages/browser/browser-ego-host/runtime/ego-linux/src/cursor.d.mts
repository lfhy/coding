/** 运行时由 ego CLI 直接加载。伴随声明记录组件测试使用的指针和页面传输接口。 */
export interface CursorTransport {
  attachedHint?: () => string | undefined
  claimSession?: (sessionId: string) => void
  onShimEvent?: (event: 'Page.loadEventFired', callback: () => void) => void
  call(method: string, args: Record<string, unknown>, sessionId?: string): Promise<unknown>
}

type Outcome = { done: boolean; reason?: string }

export interface CursorApi {
  watchPage(): Promise<Outcome>
  moveTo(x: number, y: number): Outcome
  press(x: number, y: number): void
  release(x: number, y: number): void
  reading(label?: string): Outcome
  clearReadingLabel(): void
  setTaskState(taskState: unknown): Outcome
  typed(): void
  highlight(target: string | { selector?: string; text?: string }, options?: { note?: string }): Promise<Outcome & { lines: number }>
  clearHighlight(): Outcome
  refresh(): Outcome
  hide(): void
  show(): void
}

/** 读取可见光标状态的页面表达式，空闲时返回 null。 */
export const CURSOR_PROBE_EXPRESSION: string

/**
 * 创建一个运行时的光标控制器。
 * @param cdp 所属浏览器的会话和事件通道。
 * @param options 按任务空间读取当前页面列表。
 * @returns 只控制视觉提示、不触发页面操作的光标接口。
 */
export function createCursorApi(cdp: CursorTransport, options: {
  listTabs(): { tabs: { targetId: string; active: boolean }[] } | Promise<{ tabs: { targetId: string; active: boolean }[] }>
}): CursorApi
