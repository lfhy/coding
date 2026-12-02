/**
 * 主题外观页面的 slot store：主题运行时快照的镜像。
 *
 * 插件体的 `theme/change` 监听是唯一写入方；组件经 `props.useStore` 读。
 * `preference` 决定选中态，`scheme` 用来点亮当前明暗的标签。
 */
import { defineStore, type EngineStoreHandle } from 'coding-client-runtime/client'

/** 页面需要的全部状态。 */
export interface ThemeGalleryState {
  /** 持久化的主题选择。 */
  preference: string
  /** 当前生效的主题 id。 */
  activeId: string
  /** 解析后的明暗。 */
  scheme: 'light' | 'dark'
  /** 服务序号；-1 表示还没同步过。 */
  revision: number
}

/** 不含序号的页面状态。 */
export type ThemeGallerySnapshot = Omit<ThemeGalleryState, 'revision'>

/** 对外声明的写入口，保证工厂返回类型稳定。 */
type ThemeGalleryActions = {
  sync: (draft: ThemeGalleryState, next: ThemeGallerySnapshot, revision: number) => void
}

/**
 * 声明页面状态与写入面。
 * @returns 页面 store 句柄。
 */
export function createThemeGalleryStore(): EngineStoreHandle<ThemeGalleryState, ThemeGalleryActions> {
  return defineStore({
    init: (): ThemeGalleryState => ({ preference: 'system', activeId: 'light', scheme: 'light', revision: -1 }),
    actions: {
      sync: (draft, next, revision) => {
        if (revision <= draft.revision) return
        draft.preference = next.preference
        draft.activeId = next.activeId
        draft.scheme = next.scheme
        draft.revision = revision
      },
    },
  })
}
