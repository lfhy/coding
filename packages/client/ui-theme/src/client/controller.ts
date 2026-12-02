/**
 * 主题页面的状态同步：把主题运行时的快照推进页面 store，并把页面上的选择
 * 交回 `ctx.theme.setTheme`。
 */
import type { BoundActions } from 'coding-client-ui-slots'
import type { createThemeGalleryStore, ThemeGallerySnapshot } from './gallery-store.ts'
import type { ThemeRuntime } from './theme-runtime.ts'

/** 页面注入的写操作。 */
export interface ThemeGalleryInjected {
  /** 切换到指定主题（内置偏好或内置主题 id）。 */
  selectTheme: (id: string) => void
}

/** 页面 store 与主题运行时之间的桥。 */
export class ThemeGalleryController {
  private readonly theme: ThemeRuntime
  private bound: BoundActions<ReturnType<typeof createThemeGalleryStore>> | undefined
  private revision = 0

  /**
   * @param theme - 主题运行时。
   * @param subscribe - 订阅 `theme/change`；返回释放函数。
   */
  constructor(theme: ThemeRuntime, subscribe: (listener: () => void) => () => void) {
    this.theme = theme
    subscribe(() => { this.publish() })
  }

  /**
   * 绑定页面 store 的写入口；框架装配后才拿得到。
   * @param actions - 页面 store 的动作面。
   */
  bind(actions: BoundActions<ReturnType<typeof createThemeGalleryStore>>): void {
    this.bound = actions
    this.publish()
  }

  /**
   * 切换主题。
   * @param id - 内置偏好或内置主题 id。
   */
  select(id: string): void {
    this.theme.setTheme(id)
  }

  /** 把当前快照推给页面 store。 */
  private publish(): void {
    const snapshot = this.theme.getTheme()
    const next: ThemeGallerySnapshot = {
      preference: snapshot.preference,
      activeId: snapshot.active.id,
      scheme: snapshot.active.colorScheme,
    }
    this.revision += 1
    this.bound?.sync(next, this.revision)
  }
}
