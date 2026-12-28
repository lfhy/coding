/**
 * 右侧工作台会话级 Agent 浏览器标签与 `ego-browser` 设置卡；Host 负责会话、
 * 目标与设置命名空间校验。设置卡由设置页的插件槽位按命名空间派发，因此本包
 * 不依赖设置页实现，只在命名空间被 Host 服务时出现。
 */
import type { ClientContext } from 'coding-client-runtime/client'
import { createSnapshotStore } from 'coding-client-runtime/client'
import type { SessionId } from 'coding-session/types'
import type {} from 'coding-client-ui-open-in-app/client'
import type {} from 'coding-client-ui-layout/client'
import type {} from 'coding-client-locale/client'
import type {} from 'coding-client-ui-settings/client'
import { GuideArtworkBrowser, IconGlobeOutlineRegular } from 'coding-client-ui-icons'
import { nativeDesktopOverlay } from 'coding-client-ui-primitives'
import { BrowserEgoController } from './controller.ts'
import { watchActivity, WATCH_ID, WATCH_KIND } from './activity.ts'
import { validId, type EgoPage } from './wire.ts'
import { AgentBrowserPanel, type AgentBrowserActions, type AgentBrowserInjected } from './AgentBrowserPanel.tsx'
import { downloadsForSurface } from './downloads.ts'
import { nativeEgoSurface } from './native.ts'
import { EgoBrowserCard } from './settings-card.tsx'
import { EgoBrowserCardController } from './settings-card-controller.ts'
import { EGO_SETTINGS_NS, captureOf, type EgoBrowserCapture, type EgoBrowserSettings } from './settings.ts'
import { en, NS, zh, type BrowserEgoKey } from './locales.ts'

declare module 'coding-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** 当前右侧 Agent 浏览器面板与设置卡的展示文案。 */
    'browser-ego': BrowserEgoKey
  }
}

/** 依赖外部标签所有者与设置作用域；不连接旧浏览器控制服务。 */
export const inject = ['slots', 'locale', 'layout', 'sidebarRight', 'sidebarRightTabs', 'sessions', 'settingsScope']

function browserActions(controller: BrowserEgoController): AgentBrowserActions {
  return {
    show: (visible, targetId) => { controller.show(visible, targetId) },
    refresh: () => controller.refresh(),
    navigate: (targetId, action, url) => controller.navigate(targetId, action, url),
    raiseWindow: () => controller.raiseWindow(),
    send: (targetId, input) => controller.send(targetId, input),
    hover: (targetId, x, y) => controller.hover(targetId, x, y),
    resize: (targetId, width, height) => controller.resize(targetId, width, height),
    resetViewport: targetId => controller.resetViewport(targetId),
    previewViewport: (targetId, width, height) => controller.previewViewport(targetId, width, height),
    previewing: targetId => controller.previewing(targetId),
    previewSize: targetId => controller.previewSize(targetId),
    drawFrames: (enabled) => { controller.drawFrames(enabled) },
    setPointer: visible => controller.setPointer(visible),
  }
}

/** 对话链接只接受无凭据的绝对 HTTP(S) 地址，拒绝把网页协议或登录信息交给 Host。 */
function linkAddress(value: string): boolean {
  if (value.length === 0 || value.length > 4096 || /[\s\\\u0000-\u0008\u000e-\u001f\u007f]/u.test(value)) return false
  try {
    const url = new URL(value)
    const authority = value.match(/^https?:\/\/([^/?#\\\s]+)(?:[/?#]|$)/iu)?.[1]
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== ''
      && url.username === '' && url.password === '' && !!authority && !authority.includes('@')
  } catch { return false }
}

/**
 * 将面板作为工作台扩展项注册，并为 `ego-browser` 命名空间提供设置卡；
 * 父级槽位或设置页晚到时仍可安全接线。
 * @param ctx - Client 插件上下文。
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-browser-ego: dictionaries')
  const t = ctx.locale.bind(NS)
  // 桌面壳提供原生呈现时，面板不再订阅帧流；入口在挂载时读取一次即可。
  const surface = nativeEgoSurface()
  // 透明浮层只与原生页面配合；Web/CLI 继续用组件自己的 portal 菜单。
  const overlay = surface === null ? null : nativeDesktopOverlay()
  // 下载列表只在桌面壳提供原生呈现时存在；Web/CLI 不显示入口。
  const downloads = downloadsForSurface(surface)
  const controllers = new Map<string, BrowserEgoController>()
  const controllerFor = (sessionId: string): BrowserEgoController => {
    let controller = controllers.get(sessionId)
    if (controller === undefined) {
      controller = new BrowserEgoController(sessionId, undefined, undefined, undefined, surface !== null)
      controllers.set(sessionId, controller)
    }
    return controller
  }
  // 设置命名空间与面板共用同一绑定：卡片写用户层，面板只读采集后端投影。
  const settings = ctx.settingsScope.bind<EgoBrowserSettings>({ namespace: EGO_SETTINGS_NS })
  const capture = createSnapshotStore<EgoBrowserCapture>(captureOf(settings.getSnapshot().value))
  ctx.effect(() => settings.subscribe(() => {
    capture.set(captureOf(settings.getSnapshot().value))
  }), 'ui-browser-ego: capture settings')
  const card = new EgoBrowserCardController(settings)
  const synced = new Map<string, () => void>()
  const addressFor = (targetId: string): string =>
    `sidebar://${encodeURIComponent(WATCH_KIND)}/${encodeURIComponent(targetId)}`
  const fallback = `sidebar://${encodeURIComponent(WATCH_KIND)}`
  // 显式点击可重开被关闭的视图，但 Host 页面必须先导航成功才选中相应标签。
  const links = {
    async open(sessionId: SessionId, url: string): Promise<void> {
      if (!linkAddress(url)) throw new Error(t('linkInvalid'))
      const session = ctx.sessions.list.getSnapshot().byId[sessionId]
      if (session === undefined) throw new Error(t('linkSessionUnavailable'))
      try {
        const response = await fetch('/api/ego/pages', { method: 'POST',
          headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId }) })
        if (!response.ok) throw new Error(t('linkFailed'))
        const payload: unknown = await response.json()
        if (!payload || typeof payload !== 'object' || !('ok' in payload) || payload.ok !== true
          || !('targetId' in payload) || !validId(payload.targetId)) throw new Error(t('linkFailed'))
        const targetId = payload.targetId
        if (ctx.sessions.list.getSnapshot().byId[sessionId] === undefined) throw new Error(t('linkSessionUnavailable'))
        // 先把目标页对应的标签选中，再让该标签里的页面导航；这样用户看到的是
        // “新标签出现 → 页面跳转”，而不是链接先在其他位置打开后才冒出标签。
        ctx.sidebarRight.openResourceForSession(sessionId, addressFor(targetId),
          { kind: WATCH_KIND, reuseAddress: true, params: { targetId } })
        // 让标签先完成一帧可见更新，再发起页面导航，用户不会只看到最终结果。
        await new Promise<void>((resolve) => {
          const frame = (globalThis as { requestAnimationFrame?: (callback: FrameRequestCallback) => number })
            .requestAnimationFrame
          if (typeof frame === 'function') frame.call(globalThis, () => { resolve() })
          else setTimeout(resolve, 0)
        })
        const navigation = await fetch('/api/ego/navigation', { method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId, targetId, action: 'navigate', url }) })
        if (!navigation.ok) throw new Error(t('linkFailed'))
        const result: unknown = await navigation.json()
        if (!result || typeof result !== 'object' || !('ok' in result) || result.ok !== true) {
          throw new Error(t('linkFailed'))
        }
      } catch {
        if (ctx.sessions.list.getSnapshot().byId[sessionId] === undefined) throw new Error(t('linkSessionUnavailable'))
        throw new Error(t('linkFailed'))
      }
    },
  }
  ctx.provide('chatBrowserLinks', links)
  const pageTitle = (page: EgoPage): string => {
    if (page.title && page.title !== 'about:blank') return page.title
    try {
      const url = new URL(page.url)
      if (url.protocol === 'http:' || url.protocol === 'https:') return url.hostname
    } catch { /* 未知或本地页面使用通用标题，避免将内部地址放在标签上。 */ }
    return t('page')
  }
  // 只有目录变化才更新标签。逐帧通知里的旧目录不能删除另一栏刚从 Host 创建的网页。
  const directories = new WeakMap<BrowserEgoController, readonly EgoPage[]>()
  const onPages = (sessionId: SessionId, controller: BrowserEgoController): void => {
    const view = controller.view.getSnapshot()
    if (view.phase !== 'ready') { directories.delete(controller); return }
    const previous = directories.get(controller)
    if (previous === view.pages) return
    directories.set(controller, view.pages)
    if (previous?.length === view.pages.length && previous.every((page, i) => {
      const next = view.pages[i]
      return next?.targetId === page.targetId && pageTitle(page) === pageTitle(next)
    })) return
    const firstPage = view.pages.find(page => page.active) ?? view.pages[0]
    ctx.sidebarRight.syncTabsForSession(sessionId, {
      kind: WATCH_KIND,
      fallback: { address: fallback, name: t('title') },
      pages: view.pages.map(page => ({
        address: addressFor(page.targetId),
        name: pageTitle(page), params: { targetId: page.targetId },
      })),
      ...(firstPage ? { firstSeen: addressFor(firstPage.targetId) } : {}),
    })
  }
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: WATCH_ID,
    kind: WATCH_KIND,
    keepMounted: true,
    icon: IconGlobeOutlineRegular,
    multiple: true,
    reuseAddress: true,
    title: () => t('title'),
    guide: [{ id: 'browser-ego-watch', order: 90, title: () => t('title'), icon: GuideArtworkBrowser,
      create: async (sessionId) => {
        const response = await fetch('/api/ego/pages', { method: 'POST',
          headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId }) })
        if (!response.ok) throw new Error('page creation failed')
        const payload: unknown = await response.json()
        if (!payload || typeof payload !== 'object' || !('ok' in payload) || payload.ok !== true
          || !('targetId' in payload) || typeof payload.targetId !== 'string'
          || !/^[a-zA-Z0-9._~-]{1,128}$/u.test(payload.targetId)) throw new Error('invalid page')
        // 并排时主栏可能还在展示前一个目录。先让该订阅接收已确认的目标，再替换发起新建的菜单。
        const controller = controllers.get(sessionId)
        if (controller?.view.getSnapshot().phase === 'ready') await controller.refresh()
        return { address: addressFor(payload.targetId), params: { targetId: payload.targetId } }
      } }],
  }), 'ui-browser-ego: tab definition')
  ctx.slots.inject('sidebar.right.pane.tab', () => {
    const dispose = ctx.slots.register({
      name: 'sidebar.right.pane.tab', key: WATCH_ID, locale: NS,
      inject: (sessionId: SessionId): AgentBrowserInjected => {
        const controller = controllerFor(sessionId)
        if (!synced.has(sessionId)) {
          synced.set(sessionId, controller.view.subscribe(() => { onPages(sessionId, controller) }))
        }
        return {
          hooks: {
            browserEgo: controller.view,
            browserEgoSettings: capture,
            // 根布局投影的工作台状态：对话浮窗压在工作台上时原生视图必须先让位。
            workbenchLayout: ctx.layout.workbench(sessionId),
          },
          ...browserActions(controller),
          createSibling: () => {
            const peer = controller.fork()
            return {
              ...browserActions(peer),
              subscribe: notify => peer.view.subscribe(notify),
              getSnapshot: () => peer.view.getSnapshot(),
              attach: () => {
                const stop = peer.view.subscribe(() => {
                  // 可见主栏优先负责目录同步。主栏停留在文件等内容时，第二栏继续更新页面标题。
                  if (controller.view.getSnapshot().phase !== 'ready') onPages(sessionId, peer)
                })
                return () => { stop(); peer.dispose(true) }
              },
            }
          },
          surface,
          downloads,
          overlay,
        }
      },
    }, AgentBrowserPanel)
    return () => {
      dispose()
      for (const stop of synced.values()) stop()
      synced.clear()
      for (const controller of controllers.values()) controller.dispose()
      controllers.clear()
    }
  })
  // 设置页在组合后才声明该槽位；卡片按命名空间成为其中一项，读取的是同一绑定。
  ctx.slots.inject('settings.plugin.item', () => ctx.slots.register({
    name: 'settings.plugin.item', key: EGO_SETTINGS_NS, locale: NS,
    inject: () => card.inject(),
  }, EgoBrowserCard))
  // 只展开用户正在看的会话：后台会话跑浏览器时展开，只会把不属于当前对话的面板推上来。
  ctx.effect(() => watchActivity((rawId) => {
    const sessionId = rawId as SessionId
    const snapshot = ctx.sessions.list.getSnapshot()
    if (snapshot.byId[sessionId] === undefined) {
      throw new Error('browser session is not loaded yet')
    }
    if (snapshot.current !== sessionId) return false
    const controller = controllerFor(sessionId)
    const page = controller.view.getSnapshot().pages.find(item => item.active)
      ?? controller.view.getSnapshot().pages[0]
    ctx.sidebarRight.openResourceForSession(sessionId, page ? addressFor(page.targetId) : fallback,
      { kind: WATCH_KIND, reuseAddress: true, ...(page ? { params: { targetId: page.targetId } } : {}) })
    return true
  }), 'ui-browser-ego: activity')
}
