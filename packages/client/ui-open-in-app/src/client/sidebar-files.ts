/** 官方文件插件按分栏持有目录与搜索。Coding 只在这里把树的键映射到会话内的 provider 段链。 */
import {
  childPath, createFilesStore, createSearchPreferenceBook, filesFace, SEARCH_PREFERENCES_KEY,
  type FilesInjected,
} from '@deepseek-ai/dsh-client-ui-sidebar-files/coding'
import { createSnapshotStore, type ClientContext } from 'coding-client-runtime/client'
import type { HostObservable } from 'coding-client-ui-slots'
import type { SessionId } from 'coding-session/types'
import type { WorkspaceSearchOptions } from 'coding-host-open-in-app/shared'
import type { OpenInAppController } from './controller.ts'
import type { SidebarRightController } from './sidebar-tab-service.ts'
import type { WorkspaceFileEntry } from './wire.ts'
import { NS } from './locales.ts'
import { WorkspaceFiles } from './WorkspaceFiles.tsx'

type FilesController = Pick<OpenInAppController, 'listFiles' | 'searchFiles'>
type SearchPreferences = ReturnType<typeof createSearchPreferenceBook>
/** 每个会话共享一个官方文件插件的状态容器，其中每个分栏独立维护导航。 */
export type FileStore = ReturnType<typeof createFilesStore>

/** 向导航器注入当前会话的目录条目、标签操作和展示路径。 */
export type FileSource = FilesInjected & {
  entry: (path: string) => WorkspaceFileEntry | undefined
  binding: (id: string) => ReturnType<SidebarRightController['fileBinding']>
  hooks: { displayPath: HostObservable<string | undefined> }
}

const REFRESH_MS = 5_000

/** 目录节点已由插件按展开、可见性和标签寿命管理。切出应用时暂停轮询。 */
async function* directoryChanges(_id: SessionId, _location: unknown, signal: AbortSignal) {
  const ended = () => signal.aborted
  yield 'ready' as const
  while (!ended()) {
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer)
        signal.removeEventListener('abort', finish)
        resolve()
      }
      const timer = setTimeout(finish, REFRESH_MS)
      signal.addEventListener('abort', finish, { once: true })
    })
    if (!ended() && !document.hidden) yield 'change' as const
  }
}

/**
 * 绑定一份会话的官方文件页。展示路径只用作插件内部的树键，不会作为读取、写入或系统动作的目标。
 * @param sessionId 所属会话。
 * @param store 渲染器持有的会话实例。
 * @param controller 工作区目录和搜索协议。
 * @param preferences 按工作区保存的显示与搜索偏好。
 * @param binding 取得已提交标签的命令和取消信号。
 * @returns 共享给该会话各个文件页、预览和开关的注入对象。
 */
export function createFileSource(
  sessionId: SessionId, store: ReturnType<FileStore['create']>, controller: FilesController,
  preferences: SearchPreferences, binding: FileSource['binding'],
): FileSource {
  const displayPath = createSnapshotStore<string | undefined>(undefined)
  const entries = new Map<string, WorkspaceFileEntry>()
  let root: string | undefined
  // 文件地址在打开时固定。改名会生成新标签身份，旧标签的 signal 随之终止。
  const navigation = createSnapshotStore({ revision: 0 })
  const face = filesFace(
    async (_id: SessionId, { path }: { path: string }, signal: AbortSignal) => {
      const segments = path === root ? [] : entries.get(path)?.segments
      if (!segments) return { ok: false, error: { code: 'workspace-file/not-found' } }
      try {
        const result = await controller.listFiles(sessionId, segments, signal)
        if (!signal.aborted) {
          if (!segments.length) displayPath.set(result.path)
          for (const entry of result.entries) entries.set(childPath(path, entry.name), entry)
        }
        return { ok: true, value: result }
      } catch (error) {
        return { ok: false, error: { code: 'gateway/internal', message: String(error) } }
      }
    },
    directoryChanges, createSnapshotStore(() => true), () => navigation,
    async (_id: SessionId, { path }: { path: string }, options: WorkspaceSearchOptions, signal: AbortSignal) => {
      const answer = await controller.searchFiles(sessionId, options, signal)
      const matches = answer.matches.map((match) => {
        // 搜索可以命中从未展开过的目录；父节点也必须能执行右键菜单的操作。
        let key = path
        for (const [index, name] of match.segments.entries()) {
          key = childPath(key, name)
          if (!signal.aborted) entries.set(key, index === match.segments.length - 1 ? match : {
            name, type: 'directory', segments: match.segments.slice(0, index + 1),
          })
        }
        return { path: match.segments.join('/'), type: match.type }
      })
      return { ok: true, value: { ...answer, matches } }
    },
    preferences,
  )(sessionId, store, () => () => {})
  return {
    ...face, binding, entry: path => entries.get(path),
    hold: (paneId, cwd) => {
      if (root !== cwd) {
        root = cwd
        entries.clear()
        displayPath.set(undefined)
      }
      return face.hold(paneId, cwd)
    },
    hooks: { ...face.hooks, displayPath },
  }
}

/**
 * 复用 dsh 文件插件的会话 store 和导航器，使用 Coding 的会话插槽接替上游的组件工厂。
 * @param ctx 注册工作台的客户端上下文。
 * @param controller 工作区目录和搜索提供方。
 * @param sidebar 管理标签寿命的工作台服务。
 */
export function registerWorkspaceFiles(ctx: ClientContext, controller: FilesController, sidebar: SidebarRightController): void {
  const handle: FileStore = createFilesStore()
  const sources = new WeakMap<object, FileSource>()
  const preferences = createSearchPreferenceBook(createSnapshotStore<unknown>({}, { persist: { name: SEARCH_PREFERENCES_KEY } }))
  const store: FileStore = {
    ...handle,
    create(key) {
      const instance = handle.create(key)
      const sessionId = key as SessionId
      sources.set(instance.actions, createFileSource(sessionId, instance, controller, preferences,
        id => sidebar.fileBinding(sessionId, id)))
      return instance
    },
  }
  ctx.slots.inject('workbench.files', () => ctx.slots.register({
    name: 'workbench.files', locale: NS, store,
    inject: (_sessionId: SessionId, actions: object) => {
      const source = sources.get(actions)
      if (!source) throw new Error('workbench.files: missing session store')
      return source
    },
  }, WorkspaceFiles))
}
