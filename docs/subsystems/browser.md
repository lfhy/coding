# 浏览器使用

默认浏览器由 [`coding-browser-ego-host`](../../packages/browser/browser-ego-host/README.md) 在 `ctx.egoBrowser` 上提供受限工具定义、按会话隔离的 ego-lite 页面和经 Host 信任检查的实时观察路由；[模型工具消费方](../../packages/browser/tool-browser-ego/README.md)按会话权限与审批策略注册 `browser_*`，右侧[Agent 浏览器面板](../../packages/client/ui-browser-ego/README.md)按会话同步页面列表，按页面保留预览尺寸。`ctx.egoBrowser` 不直接向模型注册 `ego_*`；会话空间名从完整 Session id 派生，不信任模型指定的空间。宿主实现与未开放的上游操作以包 README 为准。

[工具栏](../../packages/client/ui-browser-ego/README.md#浏览器工具栏)按面板宽度安排操作入口。Web/CLI 在面板内绘制画面流。[桌面端](../../packages/client/ui-browser-ego/README.md#桌面端原生呈现)由面板上报可见矩形，主进程将原生网页限制在工具栏和终端底栏分隔条之间。底栏展开或调整高度时，页面继续运行。

`ctx.egoBrowser.recordViewport` 的 [`ViewportRecording`](../../packages/browser/browser-ego-host/src/recording.ts) 在 `data` 中返回一张 JPEG 拼图。`columns` 和 `rows` 标明列数和行数，`timestampsMs` 依次列出各帧相对首帧的毫秒数。消费方只把持久附件引用和帧序信息写入工具结果，具体用法见[网页动效采样](../../packages/browser/tool-browser-ego/README.md#网页动效采样)。

以下 `ctx.browserUse` 与其命令／引用类型属于未装配在默认组合中的可选旧服务：[`coding-browser`](../../packages/browser/browser/README.md) 定义接口，Playwright 和 Electron guest 提供方只能在显式自定义组合中使用；其旧 `browser.control` 与截图路由不作为 ego-lite 的后备。下面生成区域仍记录该可选服务的准确 API。

以下跨包类型声明来自 [`packages/browser/browser/src/types.ts`](../../packages/browser/browser/src/types.ts)。服务方法的完整签名与 JSDoc 由下方 Cordis API 区域生成。

## 命令与引用

`BrowserCommand` 和 `BrowserHumanCommand` 是封闭的判别联合。`click` 与 `fill` 使用最近观测中的不透明元素 `ref` 和 `revision`，而不是选择器或脚本；提供方必须拒绝跨标签页及过期引用。`upload` 用同一个 `ref` 与 `revision` 把 1–8 个绝对路径交给文件输入控件，由提供方直接写入而不打开系统文件选择框；模型工具消费方在审批前把路径解析成真实路径并限制在会话工作区内，提供方仍复核引用身份。`close` 释放会话浏览器资源。人工命令在同一会话中建立、选择、关闭标签页或导航活跃标签页，标签页 id 关闭后不可复用。`open-url` 在同一提供方队列中新建、选中并导航标签页，不覆盖当前页；Assistant 正文 HTTP(S) 链接的普通激活通过此命令打开当前 Session 的右侧浏览器工作台，接纳后即展示等待中的页面，导航失败则在该标签内显示错误与重试入口，不弹出外部窗口。桌面原生 guest 的人工 `open-url` 和 `navigate` 在本次目标主 frame 的 `did-navigate` 提交并核验目标 URL 后就绪，`loadURL` 完成亦可作为就绪结果；缓慢子资源、顶层 DOM ready 和严格观测不阻塞人工操作。同代、同活跃标签的较新事件状态可以作为成功返回，浏览器代次、活动标签变化或会话关闭则不能。它属于用户操作，不产生模型工具调用或模型审批；Host 仍只接受已附着的本地 Session 并拒绝远程工作区，具体 RPC 限制见[网关 README](../../packages/host/apiproxy/README.md)。`set-viewport` 调整会话所有页面的 CSS 视口，状态暴露当前宽高；尺寸改变使旧截图、元素引用和审批失效。模型命令 `viewport` 请求同一件事，用相同的宽高边界重设会话视口并立即重新采集活跃页，供模型核对响应式布局；提供方各自决定如何承载它（Playwright 改真实页面视口，Electron guest 用 CDP 设备度量覆盖面板尺寸），桌面面板重新呈现时回到面板尺寸。视口边界与 PNG 像素密度由[提供方](../../packages/browser/browser-playwright/README.md)持有，交互坐标始终按 CSS 视口计算。`browserGeneration` 标识会话浏览器资源，`generation` 标识标签页的页面代际；状态每次发布后递增 `stateRevision`，因此切离又切回也不能沿用旧审批。`loading` 是原生 guest 可选的实时加载状态，人工就绪后也可能为真，直至页面停止加载；Web 等提供方可不提供。模型取得会话操作权后调用 `prepareTarget` 只刷新目标身份，不发布页面观测；它区分无会话和已有标签页，把 `expectedTarget` 交给审批及执行队列复核，无论该调用是否需要审批。页面在两次调用之间自行导航可绑定新目标，审批期间的再次变化仍拒绝本次调用；空白标签页也暴露 generation。

```ts type-equiv
/**
 * 一次会话浏览器操作。元素引用只在产生它的标签页与观测修订版中有效。
 * `upload` 直接把文件交给文件输入控件，不打开系统文件选择框；`files` 是提供方执行世界中的绝对路径。
 */
export type BrowserCommand =
  | { readonly kind: 'navigate'; readonly url: string }
  | { readonly kind: 'snapshot' }
  | { readonly kind: 'click'; readonly ref: string; readonly revision: number }
  | { readonly kind: 'fill'; readonly ref: string; readonly text: string; readonly revision: number }
  | { readonly kind: 'upload'; readonly ref: string; readonly revision: number; readonly files: readonly string[] }
  | { readonly kind: 'scroll'; readonly direction: 'up' | 'down'; readonly pixels: number }
  | { readonly kind: 'viewport'; readonly width: number; readonly height: number }
  | { readonly kind: 'screenshot' }
  | { readonly kind: 'close' }
```

```ts type-equiv
/** 会话内标签页的稳定身份；关闭后不可复用。 */
export type BrowserTabId = string & { readonly __browserTabId: unique symbol }
```

```ts type-equiv
/** 审批前目标；会话状态每次发布后递增，切离又切回也不能复用旧审批。 */
export type BrowserExpectedTarget =
  | { readonly kind: 'none' }
  | {
    readonly kind: 'tab'
    readonly browserGeneration: string
    readonly stateRevision: number
    readonly tabId: BrowserTabId
    readonly generation: string
    readonly url?: string
  }
```

```ts type-equiv
/** 人工操作仅作用于当前会话，不进入模型工具历史；open-url 在同一提供方队列中新增、选中并导航标签页。 */
export type BrowserHumanCommand =
  | { readonly kind: 'ensure-tab' }
  | { readonly kind: 'new-tab' }
  | { readonly kind: 'open-url'; readonly url: string }
  | { readonly kind: 'select-tab'; readonly tabId: BrowserTabId }
  | { readonly kind: 'close-tab'; readonly tabId: BrowserTabId }
  | { readonly kind: 'navigate'; readonly url: string }
  | { readonly kind: 'back' }
  | { readonly kind: 'forward' }
  | { readonly kind: 'reload' }
  | { readonly kind: 'set-viewport'; readonly width: number; readonly height: number }
```

```ts type-equiv
/** 标签页在最近一次队列操作完成时的导航状态。 */
export interface BrowserTabSummary {
  readonly id: BrowserTabId
  readonly generation: string
  readonly url: string
  readonly title: string
  readonly canGoBack: boolean
  readonly canGoForward: boolean
  /** 原生 guest 的实时加载状态；Web 等提供方可以不提供。 */
  readonly loading?: boolean
}
```

```ts type-equiv
/** 只读会话状态；修订版使画面请求不能跨标签页使用旧截图。 */
export interface BrowserSessionState {
  readonly browserGeneration: string
  readonly stateRevision: number
  readonly viewport: { readonly width: number; readonly height: number }
  readonly tabs: BrowserTabSummary[]
  readonly activeTabId: BrowserTabId | null
  readonly observation: BrowserObservation | null
  readonly hasFrame: boolean
}
```

## 观测与截图

成功的模型命令发布一份 `BrowserObservation`；桌面原生 guest 的人工导航只返回页面状态，不保证同时发布观测或截图。模型导航等待完整加载并执行严格观测。`generation` 改变时旧修订版和元素引用全部失效；`latest(sessionId)` 只返回活跃标签页最近成功发布的捕获，不执行页面操作，尚无观测或关闭后返回 `undefined`。`state(sessionId)` 可读取空白标签页而不启动页面操作。拒绝或取消不会发布新的观测。`png` 与可序列化的观测分开保存，可能为 `null`；Web/CLI 以它绘制操作后的页面，桌面 Client 不以 PNG 替代 live guest。面向模型的工具仅在显式截图时持久化图像附件。

```ts type-equiv
/** 成功操作后的纯 JSON 观测；generation 改变时旧修订版及元素引用全部失效。 */
export interface BrowserObservation {
  readonly tabId: BrowserTabId
  readonly generation: string
  readonly revision: number
  readonly url: string
  readonly title: string
  readonly snapshot: string
  readonly viewport: { readonly width: number; readonly height: number }
  readonly cursor: {
    readonly x: number
    readonly y: number
    readonly kind: 'click' | 'fill' | 'scroll'
    readonly at: number
  } | null
}
```

```ts type-equiv
/** 同一成功操作产生的结构化观测与可选 PNG 字节；字节不属于 JSON 观测。 */
export interface BrowserCapture {
  readonly observation: BrowserObservation
  readonly png: Uint8Array | null
}
```

## 失败与生命周期

`BrowserUseError.code` 供消费方区分无效 URL、过期引用、已关闭会话、策略拒绝、浏览器不可用与其他操作失败；调用方取消则保留 `AbortSignal` 的原因。`closeSession(sessionId)` 等待资源停稳，不存在资源时正常完成。页面与最近捕获只存在于提供方运行期间，不定义重启恢复或跨会话共享。桌面原生导航超时若能停止并证明停稳，已有页面的人工或模型导航失败仍保留同一 guest，后续模型快照须作为新调用重新取得审批；人工 `open-url` 失败回滚新建标签，无法停稳只关闭该 Session。未呈现的 guest 可发布不含 PNG 的 DOM 观测；后台模型操作在管理器私有的独立隐藏窗口内保持同一 guest 的完整布局视口，并恢复隐藏绘制，因此显式截图、元素命中与交互仍可执行；隐藏承载不向真人显示或接收输入。截图超时只关闭该 Session。私有桥请求超时、取消及连接断开仍使桌面连接与全部 guest 失效，不会改道到 Playwright；具体时限与限制见[Electron 提供方](../../packages/browser/browser-electron/README.md)。

```ts type-equiv
/** 可供消费方识别的浏览器失败种类；调用方取消保留 AbortSignal 的原因。 */
export type BrowserUseErrorCode =
  | 'BROWSER_INVALID_URL'
  | 'BROWSER_STALE_REF'
  | 'BROWSER_CLOSED'
  | 'BROWSER_DENIED'
  | 'BROWSER_UNAVAILABLE'
  | 'BROWSER_FAILED'
```

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog`; regenerate with `pnpm run gen-cordis-catalog`) — this section is byte-identical in both language sides of the page. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxbrowseruse--browseruseservice-abstract-seam"></a>

### `ctx.browserUse` — `BrowserUseService` (abstract seam)

每个 SessionId 独占浏览器上下文与标签页的可替换服务。

```ts cordis-catalog
/**
 * 在审批开始前独占会话的人工入口，并等待此前已接纳的操作完成；调用者必须在 finally 释放。
 * @param sessionId - 要独占的浏览器会话。
 * @param signal - 等待期间的取消信号。
 * @returns 幂等的释放函数；获得后才可采样审批目标。
 */
abstract acquireOperation(sessionId: SessionId, signal: AbortSignal): Promise<() => void>

/**
 * 查询会话是否正被模型操作占用，即使浏览器资源尚未创建也可查询。
 * @param sessionId - 要查询的会话。
 * @returns 模型操作从审批到执行结束的占用状态。
 */
abstract operationActive(sessionId: SessionId): boolean

/**
 * 在取得操作权后刷新当前目标的身份，不读取页面内容或截图。
 * 静态提供方默认从已发布状态绑定目标；有活页的提供方应覆盖以处理页面自行导航。
 * @param sessionId - 要绑定的浏览器会话。
 * @param signal - 等待目标刷新期间的取消信号。
 * @returns 审批及后续执行共用的确切目标身份。
 */
prepareTarget(sessionId: SessionId, signal: AbortSignal): Promise<BrowserExpectedTarget>

/**
 * 对指定会话执行一个命令，成功时发布对应的观测与可选截图。
 * 元素操作必须拒绝跨标签页或过期 revision；拒绝与取消不得发布虚假的新观测。
 * `act` 在同一文档内顺序执行多步元素操作，全部步骤共用一个 revision，只在批次结束时观测一次；
 * 页面在批次中途导航即停止，改用新页面的观测，并由 `BrowserCapture.steps` 报告实际执行的步骤。
 * @param sessionId - 独占浏览器上下文的会话身份。
 * @param command - 导航、快照、交互或关闭命令。
 * @param signal - 中止当前操作；提供方应保留调用方给出的中止原因。
 * @param expectedTarget - 审批前采样的可选空会话或活跃标签页与状态修订版，执行队列中必须再次核对。
 * @returns 成功命令产生的观测和可选 PNG 字节。
 */
abstract execute(sessionId: SessionId, command: BrowserCommand, signal: AbortSignal, expectedTarget?: BrowserExpectedTarget): Promise<BrowserCapture>

/**
 * 同步读取最近一次队列操作完成后的会话状态，不启动或导航页面。
 * @param sessionId - 要读取的会话身份。
 * @returns 资源不存在时为 undefined；空白标签页没有观测。
 */
abstract state(sessionId: SessionId): BrowserSessionState | undefined

/**
 * 串行执行人工导航、标签页或有界页面视口操作，取消时释放不确定的会话状态。
 * @param sessionId - 独占浏览器上下文的会话身份。
 * @param command - 人工操作，标签页 id 只在当前会话有效。
 * @param signal - 调用方中止信号。
 * @param guard - 可选的异步准入复核，在提供方执行队列中、操作页面前调用。
 * @returns 操作后的状态；关闭最后一个标签页时为 undefined。
 */
abstract control(sessionId: SessionId, command: BrowserHumanCommand, signal: AbortSignal, guard?: () => Promise<void>): Promise<BrowserSessionState | undefined>

/**
 * 读取指定会话最近一次成功发布的观测，不启动浏览器操作。
 * @param sessionId - 要读取的会话身份。
 * @returns 已发布的捕获；尚无观测或资源已关闭时为 undefined。
 */
abstract latest(sessionId: SessionId): BrowserCapture | undefined

/**
 * 停止并释放指定会话的浏览器资源；调用方等待资源完全停稳。
 * @param sessionId - 要关闭的会话身份。
 * @returns 清理完成后兑现；没有该会话资源时也完成。
 */
abstract closeSession(sessionId: SessionId): Promise<void>
```

Types: [SessionId](core.md)

Source: [`packages/browser/browser/src/index.ts:24`](../../packages/browser/browser/src/index.ts)

<a id="ctxegobrowser--egobrowserhost"></a>

### `ctx.egoBrowser` — `EgoBrowserHost`

服务只收集上游工具定义；模型工具由按 Agent 权限审批的消费方注册。

```ts cordis-catalog
/**
 * 暴露上游完整工具集合给按 Agent 权限审批的消费方；本服务不碰 ctx.tools。
 * @returns 每次调用都复核调用会话的工具定义。
 */
toolDefinitions(): readonly ToolDefinition[]

/**
 * 把 Agent 浏览器换成真实可见窗口（用户在面板里主动要求时使用）。
 *
 * 默认的无窗口模式无法完成登录扫码或人机验证，因此这一步由用户触发；
 * 运行时的 `--open` 会把无窗口实例换成同 profile 的有窗口实例，标签页随
 * profile 恢复。命令成功只表示请求被接受，具体页面仍以面板轮询为准。
 * @returns 浏览器进程正常退出（退出码 0）时为 true。
 */
async raiseWindow(): Promise<boolean>

/**
 * 仅为空会话创建自己的任务空间页面；CLI 在该空间创建或使用空白锚页，不选全局标签。
 * 空间自带的空白锚页就是本会话的首张页面：直接导航它，与 `pages` 入口和模型侧
 * `ego_navigate` 的复用规则一致，不在标签栏里留下一张多余的「新标签页」。
 * 状态文件里可能留着上一个浏览器进程的 target，调用方已确认会话此刻没有活页面时
 * 用 `pagesGone` 跳过这条限制，否则一次重启就会让该会话再也打不开页面。
 * @param sessionId - 已在 sessions 服务中确认存在的会话。
 * @param url - Host 已验证的绝对导航地址。
 * @param options.pagesGone - 调用方已确认该会话没有活页面，旧 id 不阻止重新开页。
 * @param options.reuse - 空间里已有页面时导航第一张而不是再开一张。
 * @returns 页面归属写入会话空间并确认仍存在时为 true。
 */
async createSessionPage(sessionId: SessionId, url: string, options: { readonly pagesGone?: boolean; readonly reuse?: boolean } = {}): Promise<boolean>

/**
 * 在会话自己的 Agent 浏览器空间里打开一页本地 HTML 并截图。
 *
 * 页面进的是该会话的正常空间，因此右侧「Agent 浏览器」标签会像别的页面一样显示它；
 * 截图与页面共用同一个标签，不额外开一套渲染通道。同路径再次捕获时导航到
 * 唯一 URL，等待新文档完成加载后才截图；截图期间临时隐藏浏览器自身的光标标记，
 * 随后恢复页面。调用方负责先写好本地文件。
 * @param options - 会话、本地页面路径、视口尺寸与输出路径。
 * @returns 截图写入成功时为 true。
 */
async captureSessionPage(options: { /** 会话身份；页面进入它的浏览器空间。 */ readonly sessionId: SessionId /** 本地 HTML 的绝对路径。 */ readonly htmlPath: string /** 视口宽度（CSS 像素），与 HTML 的画布宽度一致。 */ readonly width: number /** 视口高度（CSS 像素）。 */ readonly height: number /** 要写入的 PNG 绝对路径。 */ readonly outPath: string /** 等待整页稳定的毫秒数；缺省 300。 */ readonly settleMs?: number }): Promise<boolean>

/**
 * 从本会话的同一标签页取样并拼成一张带相对时间的 JPEG。可在首帧后执行一次
 * 显式指定的输入，失败时动作可能已经生效，不自动重试。
 * @param options 调用会话、采样参数与负责终止采集进程的取消信号。
 * @returns 按行排列的视口拼图与每帧的采样时刻，由调用方提交附件。
 * @throws Error 参数非法、页面不属于本会话、采集不完整或调用已取消。
 */
async recordViewport(options: { readonly sessionId: SessionId readonly input: Record<string, unknown> readonly signal: AbortSignal }): Promise<ViewportRecording>

/**
 * 为当前活动页设置或清除设备模拟视口。
 *
 * 模型要在别的宽度或移动端语义下判断响应式布局时使用：覆盖由 CDP 挂在该页上，
 * 本组装的常驻执行器让它跨工具调用保持，直到再次调用并 `reset` 或页面关闭。
 * 结果里的宽高是页面自身读回的实测值，不是请求值的回显。
 * 同时记一次可见活动，让工作台为会话展开浏览器面板——布局变化是用户能看到的。
 * @param options - 调用会话与模型给出的原始视口参数。
 * @returns 实测视口，或可操作的失败原因（会话已结束、没有页面、脚本失败）。
 * @throws Error - 参数缺失、越界或互相矛盾时抛出面向模型的说明。
 */
async emulateViewport(options: { readonly sessionId: SessionId readonly input: Record<string, unknown> }): Promise<ViewportOutcome>

/**
 * 人工尺寸预览：只作用于已核验归属的页面，支持随后复位到面板原尺寸。
 * @param options - 会话、目标页面、目标尺寸与可选移动端语义。
 * @returns 页面实际生效的视口，失败时为 null。
 */
async previewViewport(options: { readonly sessionId: SessionId readonly targetId: string readonly width: number readonly height: number readonly mobile?: boolean }): Promise<ViewportOutcome | null>

/**
 * 退出人工预览时清除移动端与尺寸覆盖。桌面直接跟随原生内容区，Web 恢复采集视口。
 * @param options - 会话、目标页面与最新可用的面板尺寸。
 * @returns 清除后页面实测的视口，失败时为 null。
 */
async restoreViewport(options: { readonly sessionId: SessionId readonly targetId: string readonly width: number readonly height: number }): Promise<ViewportOutcome | null>

/**
 * 隐藏或显示页面上的 Agent 指针。
 *
 * 用户在工作台里嫌指针挡画面时使用。指针会在每次动作与每次导航后重画，重画它的
 * 进程（默认是常驻 `--serve`）与本进程无关，因此开关写成运行时状态文件而不是
 * 进程内标志或环境变量——后者只在子进程启动时读一次，对已经在跑的常驻进程无效。
 * 写完立刻让当前页重画一次，把界面上已经画出来的指针也收掉；没有页面可重画时
 * 状态已经生效，下一个打开的页面同样不会显示指针。重画失败则把状态回滚，
 * 免得开关显示的和页面实际行为不一致。
 * @param sessionId - 请求来自哪个会话；会话已关闭时不做任何事。
 * @param visible - 期望的可见性；false 表示隐藏。
 * @returns 状态与当前页面都已按请求处理时为 true。
 */
async setPointerVisible(sessionId: SessionId, visible: boolean): Promise<boolean>

/**
 * 在指定身份的活动页里求值一段 Host 提供的表达式，并取回 JSON 结果。
 *
 * 只接受本进程拼装的表达式，不接受模型或客户端传来的 JS：设置页的渠道登录用它
 * 在已登录的控制台页面里读取登录态、创建 key 与拉取目录，表达式内容由 Host 常量
 * 与已校验的字段拼成。
 * @param sessionId - 页面所属身份；可以是会话，也可以是设置页专用身份。
 * @param expression - 在页面上下文求值的表达式字符串。
 * @param maxBytes - stdout/stderr 各自的字节上限。
 * @returns 页面返回的可序列化值；没有页面、进程失败或结果不可解析时为 undefined。
 */
async evaluateSessionPage(sessionId: SessionId, expression: string, maxBytes: number = 65_536): Promise<unknown>

/**
 * 读取指定身份活动页所在浏览器上下文的 cookie。
 *
 * 登录渠道需要把控制台留在 HttpOnly cookie 里的续期凭据带到后台续期，页面内的
 * `document.cookie` 读不到它，只有 CDP 能取到。读取范围由调用方给出的地址限定，
 * 不会把整个 Profile 的 cookie 带出来。
 * @param sessionId - 页面所属身份；可以是会话，也可以是设置页专用身份。
 * @param urls - 只读取这些地址下的 cookie；必须是非空的无凭据 HTTP(S) 地址。
 * @returns 属于这些地址的 cookie 列表；没有页面、进程失败或结果不可解析时为 undefined。
 */
async readSessionCookies( sessionId: SessionId, urls: readonly string[], ): Promise<readonly { name: string; value: string; domain: string; path: string }[] | undefined>

/**
 * 为人工工作台在指定会话空间新建一张空白页；同会话的请求串行执行，首张页面复用空间锚页。
 * @param sessionId - 页面所属的会话。
 * @returns 复核归属后的目标 id；会话不存在、页面已满或创建失败时为 null。
 */
async createBlankPage(sessionId: SessionId): Promise<string | null>

/**
 * 浏览器重启后仅为该会话重开它原先打开的页面。
 *
 * 页面在会话自己的任务空间与隔离 context 中重建，网址来自运行时记录的受限列表；
 * 其它会话的页面不会被这一调用打开。同一个会话重复调用是幂等的。
 * @param sessionId - 已在 sessions 服务中确认存在的会话。
 * @returns 运行时确认恢复成功时为 true。
 */
async restoreSessionPages(sessionId: SessionId): Promise<boolean>
```

Types: [SessionId](core.md) · [ToolDefinition](tools.md)

Source: [`packages/browser/browser-ego-host/src/index.ts:74`](../../packages/browser/browser-ego-host/src/index.ts)
<!-- END GENERATED cordis-surface -->
