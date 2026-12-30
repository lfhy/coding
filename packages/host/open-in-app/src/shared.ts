/**
 * Host 路由与浏览器包共享的路径和 wire 载荷，通过 `./shared` 子路径发布。
 * 本模块只包含常量、类型和无依赖的协议校验，可安全内联到浏览器 bundle。
 */

/** 返回当前 Host 已探测应用 id 的 GET 路由。 */
export const OPEN_IN_APP_APPS_ROUTE = '/open-in-app/apps'

/** 返回工作区应使用本地应用还是内置文件页的 POST 路由。 */
export const OPEN_IN_APP_TARGET_ROUTE = '/open-in-app/target'

/** 为每个应用返回 PNG 图标的 GET 前缀。 */
export const OPEN_IN_APP_ICON_PREFIX = '/open-in-app/icon'

/** 在一个工作区目录上启动应用的 POST 路由。 */
export const OPEN_IN_APP_OPEN_ROUTE = '/open-in-app/open'

/** 按 Session 工作区逐层列出目录的 POST 路由。 */
export const OPEN_IN_APP_FILES_ROUTE = '/open-in-app/files'

/** 从当前会话的工作区根搜索文件名和相对路径。 */
export const OPEN_IN_APP_SEARCH_ROUTE = '/open-in-app/search'

/** 在 Session 的执行世界中把一条路径解析为工作区段链的 POST 路由。 */
export const OPEN_IN_APP_LOCATE_ROUTE = '/open-in-app/locate'

/** 读取一个 Session 工作区文件预览的 POST 路由。 */
export const OPEN_IN_APP_READ_ROUTE = '/open-in-app/read'

/** 读取一个工作区媒体文件原始字节的 POST 路由；响应体是文件内容，不是 JSON。 */
export const OPEN_IN_APP_MEDIA_ROUTE = '/open-in-app/media'

/** 在工作区条目上执行系统动作（用默认应用打开、在系统文件管理器中显示）的 POST 路由。 */
export const OPEN_IN_APP_ENTRY_ACTION_ROUTE = '/open-in-app/entry-action'

/** 按读取版本保存一个 Session 工作区文本文件的 POST 路由。 */
export const OPEN_IN_APP_SAVE_ROUTE = '/open-in-app/save'

/** 在同一目录内给一个 Session 工作区条目改名的 POST 路由。 */
export const OPEN_IN_APP_RENAME_ROUTE = '/open-in-app/rename'

/** 把一个 Session 工作区条目移动到另一个目录的 POST 路由。 */
export const OPEN_IN_APP_MOVE_ROUTE = '/open-in-app/move'

/** 删除一个 Session 工作区条目（目录需显式递归）的 POST 路由。 */
export const OPEN_IN_APP_DELETE_ROUTE = '/open-in-app/delete'

/** 将本地拖放文件保存到全局文件库的 POST 路由。 */
export const OPEN_IN_APP_ATTACH_ROUTE = '/open-in-app/attach'

/** 启动或重新连接当前会话的用户终端。 */
export const OPEN_IN_APP_TERMINAL_ROUTE = '/open-in-app/terminal'

/** 只有声明支持恢复帧的工作台连接才交给选装插件。 */
export const TERMINAL_RESUME_PROTOCOL = 'coding.terminal.resume.v1'

/** 应用目录响应，按菜单顺序排列已探测到的 catalog id。 */
export interface OpenInAppAppsPayload {
  readonly apps: readonly string[]
}

/** 工作区目标探测请求。 */
export interface OpenInAppTargetRequest {
  readonly path: string
}

/** 工作区目标探测响应；`files` 会使用内置文件管理页。 */
export type OpenInAppTargetPayload =
  | { readonly kind: 'local'; readonly apps: readonly string[] }
  | { readonly kind: 'files'; readonly apps: readonly [] }

/** 本地应用启动请求。 */
export interface OpenInAppOpenPayload {
  readonly app: string
  readonly path: string
}

/** 启动请求结果；目标在请求间切成远端时会要求客户端打开文件页。 */
export interface OpenInAppOpenResult {
  readonly ok: true
  readonly action: 'launched' | 'files'
}

/** 内置工作台的一次 Session 绑定路径请求。 */
export interface OpenInAppFilesRequest {
  readonly sessionId: string
  readonly segments: readonly string[]
}

/**
 * 一次 Session 内的路径定位请求：`path` 是模型或界面给出的原始路径
 * （工作区相对、执行世界里的绝对路径或 `~` 形式），由 Host 在 Session 的执行世界里解析。
 */
export interface OpenInAppLocateRequest {
  readonly sessionId: string
  readonly path: string
}

/** 路径定位结果：从 Session 工作区根开始的 provider 段链。 */
export interface OpenInAppLocatePayload {
  readonly segments: readonly string[]
}

/** 文件管理页中的一项；不向浏览器暴露 provider target key。 */
export interface OpenInAppFileEntry {
  readonly name: string
  readonly type: 'file' | 'directory' | 'other'
  readonly size?: number
}

/** 一层目录响应；`displayPath` 来自文件系统 provider。 */
export interface OpenInAppFilesPayload {
  readonly displayPath: string
  readonly entries: readonly OpenInAppFileEntry[]
  readonly truncated: boolean
}

/** 官方文件页发送的搜索条件。排除项是名称或相对路径，不解释为 glob。 */
export interface WorkspaceSearchOptions {
  readonly query: string
  readonly includeHidden: boolean
  readonly respectGitignore: boolean
  readonly excludedPaths: readonly string[]
}

/** 搜索命中保留每个父目录的原始名称，点击后仍走普通的分段文件协议。 */
export interface WorkspaceSearchPayload {
  readonly matches: readonly (OpenInAppFileEntry & { readonly segments: readonly string[] })[]
  readonly truncated: boolean
  readonly incomplete: boolean
}

/** 一个工作区文件预览请求；最后一段必须匹配普通文件。 */
export interface OpenInAppReadRequest {
  readonly sessionId: string
  readonly segments: readonly string[]
}

/** 所有文件预览响应共有的展示信息。 */
export interface OpenInAppReadBase {
  readonly displayPath: string
  readonly name: string
  readonly truncated: boolean
  /** 读取时观察到的不透明文件版本；编辑器保存时必须原样回传。 */
  readonly version: string
}

/** 文件预览响应；过大或非 UTF-8 的文件不会把内容带到浏览器。 */
export type OpenInAppReadPayload = OpenInAppReadBase & (
  | {
    readonly kind: 'text'
    readonly format: 'markdown' | 'code' | 'html' | 'svg' | 'text'
    readonly text: string
  }
  | {
    readonly kind: 'image'
    readonly mime: string
    readonly dataBase64: string
  }
  | {
    /** 视频由独立字节路由提供，预览响应只声明类型与大小，不内联内容。 */
    readonly kind: 'video'
    readonly mime: string
  }
  | {
    readonly kind: 'unsupported'
    readonly reason: 'binary' | 'too-large'
  }
)

/** 媒体字节请求；最后一段必须是普通视频文件。 */
export interface OpenInAppMediaRequest {
  readonly sessionId: string
  readonly segments: readonly string[]
}

/** 在一个工作区条目上执行的系统动作。 */
export type OpenInAppEntryAction = 'open' | 'reveal'

/** 系统动作请求；目录与文件都可执行。 */
export interface OpenInAppEntryActionRequest {
  readonly sessionId: string
  readonly segments: readonly string[]
  readonly action: OpenInAppEntryAction
}

/** 系统动作结果；`launched` 表示系统已接管。 */
export interface OpenInAppEntryActionPayload {
  readonly ok: true
  readonly action: 'launched'
}

/** 按读取版本保存已有文本文件；内容上限由 Host 配置强制执行。 */
export interface OpenInAppSaveRequest {
  readonly sessionId: string
  readonly segments: readonly string[]
  readonly baseVersion: string
  readonly content: string
}

/** 保存成功后返回的新版本与写入类型。 */
export interface OpenInAppSavePayload {
  readonly displayPath: string
  readonly name: string
  readonly version: string
  readonly operation: 'create' | 'update'
}

/** 成功保存文件后返回绝对物理路径，供当前草稿引用。 */
export interface OpenInAppAttachPayload {
  readonly path: string
}

/** 浏览器发给用户终端的封闭控制帧。 */
export type OpenInAppTerminalClientFrame =
  | { readonly type: 'input'; readonly data: string }
  | { readonly type: 'resize'; readonly cols: number; readonly rows: number }
  | { readonly type: 'close' }

/**
 * 校验由 Host 分配的终端恢复标识。它只用于定位终端，不能代替会话和来源校验。
 * @param value - URL 或就绪帧中的标识。
 * @returns 是否为小写的标准随机 UUID。
 */
export function isTerminalResumeId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(value)
}

/** Host 发给浏览器的封闭终端帧。 */
export type OpenInAppTerminalServerFrame =
  | {
    readonly type: 'ready'
    readonly resumeId?: string
    readonly pid: number
    readonly shell: { readonly name: string; readonly path: string }
    readonly cwd: string
    readonly cols: number
    readonly rows: number
  }
  | { readonly type: 'output'; readonly data: string }
  | { readonly type: 'exit'; readonly exitCode: number | null; readonly signal: string | null }
  | {
    readonly type: 'error'
    readonly code: 'bad-frame' | 'terminal-unavailable' | 'terminal-failed'
    readonly message: string
  }

/** 在同一目录内改名；`name` 是新名称，不含路径分隔符。 */
export interface OpenInAppRenameRequest {
  readonly sessionId: string
  readonly segments: readonly string[]
  readonly name: string
}

/** 移动到另一个目录；`directory` 是目标目录段链，`name` 省略时保留原名。 */
export interface OpenInAppMoveRequest {
  readonly sessionId: string
  readonly segments: readonly string[]
  readonly directory: readonly string[]
  readonly name?: string
}

/** 删除请求；目录必须显式 `recursive`，避免一次调用静默清空整棵子树。 */
export interface OpenInAppDeleteRequest {
  readonly sessionId: string
  readonly segments: readonly string[]
  readonly recursive?: boolean
}

/** 改名或移动后的条目身份；`segments` 可直接用于后续读取与保存。 */
export interface OpenInAppMutatePayload {
  readonly segments: readonly string[]
  readonly name: string
  readonly type: 'file' | 'directory' | 'other'
}

/** 删除结果：被删除条目的类型。 */
export interface OpenInAppDeletePayload {
  readonly type: 'file' | 'directory' | 'other'
}
