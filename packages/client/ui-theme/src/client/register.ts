/**
 * 主题特征自己的设置界面：设置里的「主题外观」分区页。
 *
 * 分区注册在主题插件自己的 fiber 上：主题特征拥有自己的界面，别的分区不
 * 因为多了一个外观设置而改动。
 */
import type { ClientContext } from 'coding-client-runtime/client'
import type { BoundActions } from 'coding-client-ui-slots'
import type { ThemeGalleryController, ThemeGalleryInjected } from './controller.ts'
import type { createThemeGalleryStore } from './gallery-store.ts'
import { ThemeGallery } from './ThemeGallery.tsx'

/** 本特征设置界面的文案命名空间。 */
export const SETTINGS_NS = 'settings.theme'

/**
 * 注册「主题外观」设置分区。
 * @param ctx - 客户端插件上下文。
 * @param controller - 页面状态桥。
 * @param store - 页面 store 句柄。
 */
export function registerThemeGallery(
  ctx: ClientContext,
  controller: ThemeGalleryController,
  store: ReturnType<typeof createThemeGalleryStore>,
): void {
  const t = ctx.locale.bind(SETTINGS_NS)
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'appearance',
    order: 11,
    label: () => t('page.title'),
    locale: SETTINGS_NS,
    store,
    inject: (actions: BoundActions<typeof store>): ThemeGalleryInjected => {
      controller.bind(actions)
      return { selectTheme: (id) => { controller.select(id) } }
    },
  }, ThemeGallery))
}
