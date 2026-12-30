/** 浏览器工作台对 Host shared 约定的展示投影。 */

import {
  OPEN_IN_APP_DELETE_ROUTE,
  OPEN_IN_APP_ENTRY_ACTION_ROUTE,
  OPEN_IN_APP_FILES_ROUTE,
  OPEN_IN_APP_SEARCH_ROUTE,
  OPEN_IN_APP_LOCATE_ROUTE,
  OPEN_IN_APP_MEDIA_ROUTE,
  OPEN_IN_APP_MOVE_ROUTE,
  OPEN_IN_APP_RENAME_ROUTE,
  OPEN_IN_APP_READ_ROUTE,
  OPEN_IN_APP_SAVE_ROUTE,
  OPEN_IN_APP_TERMINAL_ROUTE,
} from 'coding-host-open-in-app/shared'
import type {
  OpenInAppEntryAction,
  OpenInAppEntryActionPayload,
  OpenInAppTerminalClientFrame,
  OpenInAppTerminalServerFrame,
} from 'coding-host-open-in-app/shared'

/** 本包所有 Host 请求使用的集中路由表。 */
export interface OpenInAppRoutes {
  readonly files: string
  readonly search: string
  readonly locate: string
  readonly readFile: string
  readonly media: string
  readonly entryAction: string
  readonly saveFile: string
  readonly rename: string
  readonly move: string
  readonly remove: string
  readonly terminal: string
}

/** 默认值直接来自 Host shared；本包不复制协议路径。 */
export const OPEN_IN_APP_ROUTES: OpenInAppRoutes = {
  files: OPEN_IN_APP_FILES_ROUTE,
  search: OPEN_IN_APP_SEARCH_ROUTE,
  locate: OPEN_IN_APP_LOCATE_ROUTE,
  readFile: OPEN_IN_APP_READ_ROUTE,
  media: OPEN_IN_APP_MEDIA_ROUTE,
  entryAction: OPEN_IN_APP_ENTRY_ACTION_ROUTE,
  saveFile: OPEN_IN_APP_SAVE_ROUTE,
  rename: OPEN_IN_APP_RENAME_ROUTE,
  move: OPEN_IN_APP_MOVE_ROUTE,
  remove: OPEN_IN_APP_DELETE_ROUTE,
  terminal: OPEN_IN_APP_TERMINAL_ROUTE,
}

/** 路径定位结果：Host 在自己的执行世界里解析出的 provider 段链。 */
export interface WorkspaceLocatedPath {
  readonly segments: readonly string[]
}

/** 文件树条目携带 provider 返回的完整 segment 地址。 */
export interface WorkspaceFileEntry {
  readonly name: string
  readonly type: 'file' | 'directory' | 'other'
  readonly segments: readonly string[]
  readonly size?: number
}

/** 一层目录响应；`path` 仅用于显示，后续请求只回传 segments。 */
export interface WorkspaceFilesPayload {
  readonly path: string
  readonly entries: readonly WorkspaceFileEntry[]
  readonly truncated: boolean
}

/** Host 已分类的可预览内容。 */
export type WorkspaceFileContent =
  | { readonly kind: 'markdown'; readonly text: string }
  | { readonly kind: 'code'; readonly text: string; readonly language?: string }
  | { readonly kind: 'html'; readonly text: string }
  | { readonly kind: 'svg'; readonly text: string }
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'image'; readonly mimeType: string; readonly data: string }
  | { readonly kind: 'video'; readonly mimeType: string }
  | { readonly kind: 'unsupported'; readonly mimeType?: string; readonly reason?: 'binary' | 'too-large' }

/** 单文件读取响应。 */
export interface WorkspaceFilePayload {
  readonly path: string
  readonly version: string
  readonly content: WorkspaceFileContent
}

/** 版本化保存的封闭结果；冲突与权限拒绝保留为可恢复的结构化失败。 */
export type WorkspaceFileSaveResult =
  | { readonly ok: true; readonly value: WorkspaceFileSavePayload }
  | { readonly ok: false; readonly error: WorkspaceFileFailure }

/** 保存失败；status 与 code 来自 Host 的稳定工作区协议。 */
export interface WorkspaceFileFailure {
  readonly status: number
  readonly code: string
}

/** 一次成功保存的投影。 */
export interface WorkspaceFileSavePayload {
  readonly path: string
  readonly version: string
  readonly operation: 'create' | 'update'
}

/** 改名或移动的封闭结果；同名冲突与权限拒绝保留为可恢复的结构化失败。 */
export type WorkspaceEntryMutationResult =
  | { readonly ok: true; readonly value: WorkspaceEntryMutationPayload }
  | { readonly ok: false; readonly error: WorkspaceFileFailure }

/** 一次成功改名或移动的投影：新段链可直接用于后续读取与保存。 */
export interface WorkspaceEntryMutationPayload {
  readonly segments: readonly string[]
  readonly name: string
  readonly type: 'file' | 'directory' | 'other'
}

/** 删除的封闭结果。 */
export type WorkspaceEntryRemovalResult =
  | { readonly ok: true; readonly value: { readonly type: 'file' | 'directory' | 'other' } }
  | { readonly ok: false; readonly error: WorkspaceFileFailure }

/** 条目系统动作：用默认应用打开，或在系统文件管理器中定位。 */
export type WorkspaceEntryAction = OpenInAppEntryAction

/** 条目系统动作的封闭结果；关闭成功后的载荷只声明系统已接管。 */
export type WorkspaceEntryActionResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: WorkspaceFileFailure }

/** 浏览器发往 Host 的终端帧。 */
export type TerminalClientFrame = OpenInAppTerminalClientFrame

/** Host 发往浏览器的终端帧。 */
export type TerminalServerFrame = OpenInAppTerminalServerFrame

/** 条目系统动作成功响应的 wire 形状。 */
export type WorkspaceEntryActionPayload = OpenInAppEntryActionPayload
