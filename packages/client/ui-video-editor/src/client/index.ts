/** 剪辑页面的浏览器入口：外侧导航、独立页面与视频会话准备。 */
import type { ConnectionHandle } from 'coding-api-remotes/client'
import type { ClientContext, SessionId, WorkspaceId } from 'coding-client-runtime/client'
import type {} from 'coding-client-locale/client'
import type {} from 'coding-client-ui-layout/client'
import { VideoNavigationEntry } from './VideoNavigationEntry.tsx'
import { VideoPage, type VideoPageFace } from './VideoPage.tsx'
import { en, NS, zh, type VideoEditorKey } from './locales.ts'

declare module 'coding-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** 剪辑页面与外侧入口文案。 */
    'video-editor': VideoEditorKey
  }
}

const PAGE = 'video-editor'
const PRESET = 'video'
/** 页面座位刚挂载时允许入口等待一小段时间，避免首击早于根布局接线。 */
const PAGE_OPEN_RETRY_MS = 32
const PAGE_OPEN_RETRY_LIMIT = 30

/** 剪辑页面只依赖已有的工作区、会话、导航和预设 RPC。 */
export const inject = ['slots', 'locale', 'layout', 'sessions', 'workspaces', 'connection']

/**
 * 空白会话才允许切换为视频模式；已经开始的会话保留原有模式。
 * @param ctx - 客户端插件上下文。
 * @param sessionId - 要准备的会话。
 * @returns 是否已确认目标会话可用于视频创作。
 */
async function ensureVideoPreset(ctx: ClientContext, sessionId: SessionId): Promise<boolean> {
  const summary = ctx.sessions.list.getSnapshot().byId[sessionId]
  if (summary?.agentPreset === PRESET || (summary !== undefined && !summary.blank)) return true
  const api = (ctx.get('connection') as ConnectionHandle).api
  const response = await api.agentPresets.select({ sessionId, agentPreset: PRESET })
  if (!response.result.ok || response.result.value.agentPreset !== PRESET) return false
  ctx.sessions.noteAgentPreset(sessionId, PRESET)
  return true
}

/**
 * 为剪辑入口准备一个会话锚点；有当前会话时直接复用，没有当前会话时才在 Host 用户主目录创建承载会话。
 * @param ctx - 客户端插件上下文。
 * @returns 可打开的会话 id。
 */
async function videoSession(ctx: ClientContext): Promise<SessionId> {
  const current = ctx.sessions.list.getSnapshot().current
  const target = current ?? await ctx.workspaces.connectHome()
  if (!await ensureVideoPreset(ctx, target)) throw new Error('video preset unavailable')
  return target
}

/**
 * 注册外侧剪辑入口与固定一屏页面。
 * @param ctx - 客户端插件上下文。
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-video-editor: dictionaries')

  const openSession = (sessionId: SessionId): void => {
    ctx.sessions.open(sessionId)
    ctx.layout.closePage()
  }
  const startVideo = async (): Promise<void> => { openSession(await videoSession(ctx)) }
  const openWorkspace = async (workspaceId: WorkspaceId): Promise<void> => {
    const sessionId = await ctx.workspaces.connectWorkspace(workspaceId)
    if (!await ensureVideoPreset(ctx, sessionId)) throw new Error('video preset unavailable')
    openSession(sessionId)
  }
  const face: VideoPageFace = { startVideo, openWorkspace }

  ctx.slots.inject('shell.navigation.entry', () => ctx.slots.register({
    name: 'shell.navigation.entry', id: PAGE, order: 15, locale: NS,
    inject: () => ({ hooks: { videoPage: ctx.layout.page }, openVideo: openVideoFor(ctx) }),
  }, VideoNavigationEntry))
  ctx.slots.inject('shell.page', () => ctx.slots.register({
    name: 'shell.page', key: PAGE, locale: NS,
    inject: () => face,
  }, VideoPage))
}

/** 外侧导航入口的幂等打开动作。 */
function openVideoFor(ctx: ClientContext): () => Promise<void> {
  let opening: Promise<void> | undefined
  return () => {
    opening ??= (async () => {
      const page = ctx.layout.page.getSnapshot()
      const current = ctx.sessions.list.getSnapshot().current
      const origin = page?.returnSessionId ?? current
      const target = current ?? await ctx.workspaces.connectHome()
      ctx.sessions.open(target)
      // 根布局尚未接线时页面动作会抛错；下一帧起按固定节奏重试。
      for (let attempt = 0; attempt < PAGE_OPEN_RETRY_LIMIT; attempt++) {
        try {
          ctx.layout.togglePage(PAGE, target, origin)
          ctx.layout.setPageAssistant(false)
          return
        } catch {
          await new Promise<void>((resolve) => { setTimeout(resolve, PAGE_OPEN_RETRY_MS) })
        }
      }
      throw new Error('video editor page unavailable')
    })().finally(() => { opening = undefined })
    return opening
  }
}
