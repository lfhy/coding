---
description: "会话页头的本地打开入口、按类型渲染标签的右侧工作台，以及独立保留的底栏终端。"
kind: "package-reference"
---

# coding-client-ui-open-in-app

## 概述

Coding 的右侧工作台按会话管理标签、分栏、浮窗和焦点。[布局适配层](src/client/dock.ts)复用 dsh 0.4.0-rc.1 的 DockKit 纯布局引擎。[面板宿主](src/client/WorkbenchDock.tsx)、文件操作、文件预览、Git 历史和终端由 Coding 提供。[EGO 插件](../ui-browser-ego/README.md)把会话中的浏览器页面映射为工作台标签，关闭标签只移除视图，Host 页面仍可供浏览器工具使用。

文件页、目录树、预览导航器、搜索和分栏状态直接使用 `@deepseek-ai/dsh-client-ui-sidebar-files` 0.4.0-rc.1 的源码。[pnpm 补丁](../../../patches/@deepseek-ai__dsh-client-ui-sidebar-files@0.4.0-rc.1.patch)适配 Coding 的共享组件和插槽，[文件适配层](src/client/sidebar-files.ts)把目录树节点与 Host 提供的路径段关联起来。

本包还提供工作区打开入口和独立的底栏终端。会话页头紧邻 Session log 提供本地工作区分体按钮，主按钮打开内置工作台，菜单可选择本地应用；Remote-SSH 工作区或经 SSH 启动的 Host 只显示固定工作台按钮。终端底栏与右侧边栏开关位于会话页头右侧。

## 使用本包

把本 Client 插件与 [`coding-host-open-in-app`](../../host/open-in-app/README.md) 及提供 `workspace.gitHistory` 的 [`coding-host-apiproxy`](../../host/apiproxy/README.md) 并排挂载。布局 owner 必须声明 root scope 的 `workbench` 与 `workbench.bottom` slot；工作台通过 `useSessions` 读取当前 Session，底栏接收 owner 的当前 Session id。[`ctx.layout`](../ui-layout/README.md#use-this-package) 按会话提供右栏动作与状态源、按工作区提供底栏动作；会话壳须声明 `conversation.session.header.utilities` 与欢迎页的 `conversation.hero.actions`。Host shared 必须提供本地应用目标／启动路由、会话工作区搜索路由、`sessionId + segments` 文件列表、读取与版本化保存路由、`sessionId + path` 路径定位路由，以及 Session 终端 WebSocket 路由和封闭帧类型。

本包通过 `ctx.workspaceFiles` 向其他 Client 插件提供同一组 Session 绑定文件操作：`list`、`read`、`save`、`rename`、`move`、`remove` 与 `locate`。`read` 返回不透明的 `version`，`save` 必须原样回传该版本；`rename`／`move` 返回新的 provider 段链，调用方据此改写已打开标签；`remove` 对目录要求显式递归。HTTP 拒绝以 `{ ok: false, error: { status, code } }` 返回，传输或协议错误仍抛出。右侧工作台的文件树右键菜单也使用 `rename` 与 `remove`：改名成功后重写已打开标签的段链与名称并重读父目录，删除目录会关闭其后代标签；其余编辑消费方（如 IDE）直接使用这四个变更动作，不自行访问 Host 路由。

## 行为

本地工作区的主按钮默认打开内置工作台，下拉菜单先列出内置页面，再列出 Host 已验证且 locale 词典认识的应用，选中项保存在 `dsh.open-in-app.choice`。选择应用后主按钮改为在 macOS、Windows 或 Linux 上启动它；选择内置页面，或记录的应用已经从 catalog 消失时，主按钮回到内置工作台。启动请求若发现执行世界已切换为远端，Client 会改为打开工作台，不会把远端路径交给本机应用。

Remote-SSH、SSH Host 及本包的标签和文件预览入口均用 `ctx.layout.openWorkbench(sessionId)` 展开目标会话的工作台。后台完成的资源打开仅在目标会话记录标签与展开状态，不改变当前会话的工作台。本包不注册 `conversation.view`，也不增加文件 conversation tab；入口始终进入固定工作台。

每个 Session 首次打开工作台时显示三项内置功能菜单：变更记录、终端、文件；外部插件可按需提供“浏览器”等入口。选择变更记录会创建或激活唯一的 Git 历史标签，用提交父边和分支引用展示类似 GitLens 的只读提交树。选择终端每次新建右侧终端标签，选择文件则创建或激活当前分栏的文件管理器标签。

工作台宽度达到 640px 时可用“向右分栏”并排显示两栏。每栏有独立的标签行和选中项。拖动标签可以排序或移到另一栏，拖动分隔条可调整宽度，双击恢复等宽。通过标签右键菜单可将内容移到浮窗。浮窗位于当前应用窗口内，每个浮窗容纳一个标签，可移动、调整大小或停靠回右侧栏。移动标签保留所属会话和实例 id。

点击顶栏 `+` 只新增并选中当前会话的“新标签页”，不创建 Host 页面或终端。成功选择功能后在该位置加入新标签，或激活已有的单实例标签；外部插件可提供异步资源新建动作，仅在创建成功且发起时的入口仍被选中时替换该入口，失败保留入口并可重试。从该入口选择“浏览器”会新建独立空白页面，从其他入口打开则查看已有页面；直接关闭入口只移除本地标签。

未打开过右栏的会话默认收起；切换会话恢复各自的右栏、标签和选中项。只有右栏已展开且当前会话没有标签时，才补一个承载功能菜单的空闲“新标签页”。用户关闭、Host 移除页面或外部定义卸载导致最后一个标签消失时，收起右栏并保留已显示的底栏，下次打开再补标签。空闲新标签页只查看现有内容，不创建页面或终端。“返回功能菜单”切回已有的新标签页，没有则补一个；原标签仍在工作台中，外部标签正文是否保持挂载由插件定义决定。

最右侧停靠栏的顶栏提供最大化按钮，工作台最大化后显示还原图标。点击最右端的侧栏图标可收起工作台并保留标签。全屏或窄屏接管主内容时另提供终端底栏开关，并排模式下终端与右侧边栏开关位于会话页头右侧。两个开关独立，底栏可在右栏收起时单独显示。空白会话使用欢迎页右上角入口；没有当前会话时该入口可先创建会话。

Git 历史标签仅在可见时向 `workspace.gitHistory` 请求当前 Session 工作目录的提交记录；默认读取 60 条，用户点击“查看更多提交”时按 60 条递增，最多在单次视图显示 300 条。顶部输入框在已加载条目中按主题、作者、哈希与 refs 本地筛选，不会据此查询整个仓库；刷新会重新读取。取消、隐藏或切换 Session 时终止过期读取，不会覆盖后来选择的会话；非仓库、空仓库、加载失败分别显示明确状态，失败可以重试。紧凑的提交树显示短哈希、主题、作者时间、refs 与父提交连线；点击主题展开完整哈希并可复制。该视图不会执行 checkout、提交或 fetch，远程工作区依 Host 权限拒绝并显示错误。

“浏览器”以 `ego-browser:watch` 外部类型和 keyed 内容加入工作台。浏览器插件按会话页面目录同步多个实例，同一 `targetId` 只保留一个视图，页面被 Host 移除时清理相应标签，清空后的右侧边栏随之收起。用户关闭视图后，目录轮询不会立即将同一页面重新打开；关闭视图不关闭 Host target，浏览器工具仍可操作它。工作台不提供额外的浏览器内层标签、底部输入栏或独立网页导航逻辑，当前页面的地址栏、后退／前进、网页刷新与画面输入均由[浏览器面板](../ui-browser-ego/README.md)实现。定义未装配时不显示浏览器入口。

欢迎页右上角按从左到右的顺序注册终端底栏与右侧边栏入口到 `conversation.hero.actions`。点击入口只显示对应面板，再次点击关闭对应面板，不折叠导航栏。底栏终端按工作区共享：同一工作区的不同会话看到同一组标签与显隐状态，切换会话不会重建或释放终端；PTY 仍属于首次打开它的会话，因此跨会话不重放历史输出。已有会话时直接切换对应面板；尚无会话时先连接最近工作区，若没有工作区则在 Host 用户 HOME 创建未分组会话。连接尚未完成时两个入口在同一新对话意图和同一工作区内复用创建，最后一次点击决定打开的面板。创建失败时按钮旁显示错误并允许重试；异步创建期间用户若已切换会话或点击新对话，旧入口不会抢占选择，也不会复用旧请求的连接。欢迎页打开的右栏在该会话发送首条消息后继续显示。

欢迎页操作行只在空白阶段可见；有内容的会话使用页头右侧操作行。全屏与窄屏工作台遮住会话列时，侧边栏新对话行不显示重复入口。

面板按钮使用 [`ui-icons`](../ui-icons/README.md) 的语义图标：右侧边栏入口使用右向侧栏图形，底栏使用终端图形，旋转与第三方图标选择不进入本包。页头与欢迎页右侧按钮的提示和无障碍名称随整个工作台的显隐在“打开右侧边栏”与“收起右侧边栏”之间切换。

桌面壳在工作台顶栏空白区域提供窗口拖拽，标签和工具按钮保持可点击。外部面板不参与顶栏拖拽。

文件管理器标签始终以整页显示目录树。点击文件会打开或激活独立预览标签。预览标题行的文件夹按钮可切换文件树，宽度不足时文件树覆盖在预览上方。按 `Esc` 可收起预览旁的文件树。左右两栏可各自打开文件页。同一栏内的文件页和预览共享目录展开状态与搜索，导航器宽度和开合状态也按栏保存。

右键点击目录树中的条目可选择**打开**、**用系统应用打开**、**在系统文件管理器中显示**、**重命名**或**删除**。打开目录会切换展开状态，打开文件会进入预览。系统动作由 Host 执行，远端工作区返回 `workspace-unavailable` 并提示条目不在本机。重命名与删除需在对话框中确认，操作结果通过 Toast 提示。失败时对话框保留，可直接重试。

文件页的放大镜可打开工作区搜索。显示与搜索偏好按工作区保存。默认隐藏以点开头的条目，搜索默认遵循 `.gitignore`。“显示隐藏项”同时作用于目录树和搜索结果，排除列表与 `.gitignore` 规则只影响搜索。查询由 [Host](../../host/open-in-app/README.md#workspace-files) 在整个会话工作区执行，匹配项保留原始路径段。

文件树和搜索结果打开条目时只回传当前会话 id 和 Host 提供的路径段，不提交根目录或拼接系统路径。来自聊天产物或正文文件引用的工作区内路径先由 Client 按当前 Session cwd 安全转换为 provider segments，再写入同一 Session 的 retained workbench store、展示右侧工作台并创建或激活预览标签。本地工作区里无法安全映射、工作台未挂载或路径位于工作区外时由对话层回退到 Host 的系统打开器；Remote-SSH 工作区的 cwd 只是本地占位目录，远端执行世界里的工具路径由 Client 调用 `locate` 路由交给 Host 定位成段链后再进同一预览，定位失败或工作台未挂载时以明确错误结束，绝不把只存在于远端主机上的路径交给本机打开器。

Markdown 使用共享 `MarkdownText`；Host 分类为代码的文件以文件扩展名选择共享 `CodeBlock` 的语法，按主题高亮并保留原始换行与横向滚动，尚未加载或不支持的语法显示原文。普通文本也保留换行，图片使用 Host 校验后的 MIME 与 base64 内容，其它类型显示明确的 unsupported 状态。

右侧与底栏均使用 `@xterm/xterm` 与 `@xterm/addon-fit`。右侧菜单每次选择终端都会新建一个终端标签；底栏首次显示时才建立首个终端，底栏自己的 `+` 可继续新建。两处标签及选中状态独立，每个终端标签独占 WebSocket、PTY、xterm 和滚屏；右侧菜单不会打开底栏，页头、欢迎页与工作台顶栏的底栏入口继续显示底栏终端。根 scope 的两个占用者按 Session 保留已激活的终端树；切换标签、切换 Session 或隐藏所属面板只改变可见性，切回时沿用原连接与进程。关闭对应标签释放其连接并结束进程。会话从列表移除、插件卸载或页面关闭时释放对应终端树。

工作台通过 `coding.terminal.resume.v1` 协商[本地工作台终端恢复](../../host/open-in-app/README.md#browser-terminal)。收到 `ready.resumeId` 后，原标签重连时携带这个标识。首个底栏终端另按会话将标识暂存在当前页面的 `sessionStorage` 中，刷新后在原会话重新展开可尝试恢复。其余标签只在挂载期间保留标识。页面不保存屏幕内容或终端输入。

Shell 退出时，Client 在同一连接收到 exit 帧并断开后移除对应标签；意外断连或连接错误保留标签以供重连。关闭最后一个右侧终端标签时，工作台继续显示其他类型标签，没有标签则收起右侧边栏；底栏状态不受影响。关闭最后一个底栏标签时收起底栏，重新展开空底栏会创建新终端；底栏右端关闭按钮只隐藏底栏。Client 发送输入和 fit 后的 resize 帧，接收 ready、output、exit 与 error 帧。Client 对可见终端先根据实测空间 fit，再以对应的列／行建立连接；建连期间和连接就绪后的尺寸变化仍向同一 PTY 同步，避免 Shell 使用与显示区不符的尺寸重绘历史输入。底栏终端使用带 dsh 图标的 28px 紧凑标签。底栏和右侧工作台终端共用[终端显示设置](../ui-primitives/README.md#终端输出)，光标颜色随所在单元格的背景调整。鼠标圈选终端字符时，选区背景使用主题前景色、字符（包括原有 ANSI 色字符）统一使用主题背景色，失焦选区也保持相同反差，切换明暗主题时立即更新。点击标签、新建终端或重新显示所属面板会聚焦终端，方向键切换标签则把焦点留在标签上，连接就绪不会抢占焦点。组件卸载会释放 xterm、ResizeObserver 和 WebSocket。本地 POSIX、本地 Windows 和 Remote-SSH 的实际 resize 与进程树语义由 Session Agent 的 subprocess provider 实现。

响应式行为以 768px 与 375px 参考视口固定：两者都由布局壳让工作台接管 rail 外主内容；768px 下隐藏文件大小列，375px 下顶栏和按钮收紧。停靠栏宽度不超过 640px 或标签移到浮窗时，文件管理器标签让文件树占满内容区，文件预览标签则独占内容区而不显示文件树。切回文件管理器标签或从功能菜单选择文件即可显示文件树。停靠栏更宽时，文件管理器与文件预览标签均显示文件树。终端底栏继续横跨主内容，并按每次可见尺寸重新 fit。

工作台顶栏的标签和工具按钮默认高 28px。各类标签共用宽度范围和图标位置，两个相邻的未选中标签之间显示细分隔线。长标题在末尾渐隐。指针悬停或键盘聚焦时，关闭按钮叠在标题末端，其他标签保持原位。空间不足时，只有标签行横向滚动，工具按钮保持可见。

### 外部标签扩展

Client 插件向 `ctx.sidebarRightTabs.register(definition)` 注册标签类型。`id` 唯一标识实现，用作内容、标题与引导项的注册键。`kind` 用于打开某一类标签，`tab.id` 标识会话内的具体实例。下面的插件在“新标签页”中增加“查看资源地址”入口，打开后显示当前资源的地址。

```tsx
import type { Context } from '@deepseek-ai/cordis'
import type {} from 'coding-client-ui-open-in-app/client'
import type { PropsRuntime } from 'coding-client-ui-slots'

export const inject = ['slots', 'sidebarRightTabs']

export function apply(ctx: Context) {
  const id = 'example.resource-address'
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id, kind: 'resource-address', title: () => '资源地址',
    guide: [{ id: 'show', order: 10, title: () => '查看资源地址' }],
  }), 'example.resource-address')
  ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab', key: id,
  }, Address))
}

function Address({ useTabInfo }: PropsRuntime<'sidebar.right.pane.tab'>) {
  return <code>{useTabInfo().tab.navigation.address}</code>
}
```

`ctx.effect` 随插件卸载撤销定义，工作台按定义 id 清理各会话的实例。`ctx.slots.inject` 让组件注册跟随插槽声明与插件的生命周期。定义的 `guide` 项按 `order` 排序，可提供 `icon` 和异步 `create`。若 `canOpen` 拒绝类型入口，默认引导项不可用。

| 插槽 | 类型与作用域 | 插件可提供的内容 |
| --- | --- | --- |
| `sidebar.right.pane.tab` | keyed，session | 标签正文 |
| `sidebar.right.pane.tab.title` | keyed，session | 标签标题，省略时显示默认图标与保存的标题 |
| `sidebar.right.tab.guide` | chain，session | 整个引导页，未匹配时显示内置功能菜单 |
| `sidebar.right.tab.guide.entry` | keyed，session | 单个引导项，同一定义的多个入口按 `entryId` 区分 |
| `sidebar.right.tab.guide.actions` | list，root | 引导页“更多”菜单，接收入口列表以及打开、固定和关闭菜单的回调 |
| `sidebar.right.tab.menu.item` | list，session | 标签右键菜单项，接收 `tab` 和 `dismiss` |

#### 导航与布局

插件通过 [`ctx.sidebarRight`](src/client/sidebar-tab-service.ts) 在当前会话打开标签。下面列出该服务的三种导航方式和布局选项。

- `openTab(kind, { params })` 打开类型入口。默认在目标栏内复用同类页面，`multiple: true` 允许多实例。目录型插件可同时设置 `reuseAddress: true`，按地址复用视图，没有指定目标时优先切回已打开的资源。
- `openResource(address, { kind, params })` 默认复用同一类型、同一地址的标签，更新导航参数并递增 `revision`。传 `revealIfOpened: false` 可重复打开同一地址。省略 `kind` 时按 URI 的 `patterns`、优先级和 `canOpen` 路由，显式指定类型时跳过模式匹配，仍须通过 `canOpen`。没有可用实现时抛错。
- `openContent(kind, content, { key })` 用 `key` 生成稳定的资源地址，省略时每次分配新地址。导航参数只接受可序列化的 JSON，`title(address)` 决定初始标题。

`openTab` 和 `openResource` 可用 `paneId` 指定停靠栏，或用 `preferNewPane` 请求在空间允许时新建分栏。`openResource` 和 `openContent` 可通过 `destination: 'float'` 将标签移到浮窗。插件还可调用 `split(paneId)`、`float(tabId)` 与 `dock(paneId)` 调整布局。

组件内可调用 `useTabInfo().tab.actions` 的 `openTab`、`openResource` 和 `close`。这些动作绑定到标签所属会话，用户切换会话后，异步操作仍会作用于原会话。`tab.actions.openResource` 按地址路由，传 `replaceTab: true` 可替换当前标签。

要操作指定会话，可调用 `openTabForSession`、`openResourceForSession`、`focusTab`、`updateTab` 和 `closeTab`。其中 `updateTab` 可修改已有标签的地址、参数和标题。`syncTabsForSession(sessionId, { kind, fallback, pages })` 根据目录添加新地址、移除已消失的视图，用户手动关闭的视图在该地址仍属当前目录时保持关闭。目录同步不会关闭远端资源。

#### 可见性与关闭

正文和标题通过 [`useTabInfo()`](src/client/sidebar-tab-contract.ts) 读取 `sidebar`、`panel` 和 `tab`。`tab.navigation` 提供地址、参数、修订号和打开模式。`tab.visible` 表示当前插槽的可见性，未选中的标签也可显示标题。原有的 `shown`、`tabDomId`、`panelDomId`、`selectTab` 与 `closeTab` 仍可使用。

省略 `openMode` 时按 `foreground` 打开。新开后台标签时，`background-eager` 和 `background-lazy` 都保留当前选择。设置 `keepMounted: true` 后，前者立即挂载正文，后者等到首次查看才挂载，此后两者在当前会话中隐藏时都保留正文。未设置 `keepMounted` 时只挂载可见正文。切换会话会重挂外部标签组件。

`ctx.sidebarRight.openTabs` 提供各会话已打开的标签摘要。标题与正文共享同一个 [`tab.signal`](src/client/sidebar-tab-lifetime.ts)，隐藏、移栏和切换会话都不会取消它。关闭标签或回收会话时，宿主先更新目录，再触发取消信号并停用该实例的动作。

插件可用 `tab.actions.bindCommands({ refresh })` 绑定刷新，组件清理时调用返回的解除函数。每个 `kind` 可通过 `registerCloseHandler` 注册一个关闭前回调，回调抛错会阻止本次关闭。

默认浏览器由 [EGO](../ui-browser-ego/README.md) 提供。官方 `@deepseek-ai/dsh-client-ui-sidebar-browser` 仅作为开发依赖，在[装配测试](tests/external-tab-integration.client.spec.tsx)中通过 [Coding 加载器](../modules/README.md) 验证。其他 dsh 插件需分别核对模块依赖、宿主服务和插槽契约。

## 实现

根作用域的 `workbench` 按会话保存标签与 DockKit 布局。会话作用域的 `workbench.files` 子插槽通过 [`WorkspaceFiles`](src/client/WorkspaceFiles.tsx) 渲染文件页（`page`）、预览导航器（`navigator`）或标题行开关（`toggle`）。三者共用 `createFilesStore` 按栏管理的目录与搜索状态。页头与欢迎页用同一会话 id 订阅布局投影，底栏终端用 `workspaceKeyOf(sessionId)` 归组。

工作台使用 `open-in-app` 中英文词典，文件组件复用官方插件的中英文词典。组件样式使用 CSS Modules 和共享 `--dsw-*` token。

## 模型体验

无。本包只贡献工作台界面与本地启动入口，不组装模型请求，也没有任何内容进入会话日志。

#### KV 缓存影响

无；本包不发送提供方请求。

## 已知限制与延后工作

- 工作台文件树支持通过右键菜单重命名和删除文件，暂不支持保存文本和拖动文件改变目录。`save`／`move` 仍供 IDE 等编辑消费方使用。
- 视频预览把整段素材读入内存后交给 `<video>`，`mediaMaxBytes` 之外的文件按不支持处理，不提供 Range 分段或转码。
- 文件内容由 Host 完整返回；大文件截断、大小上限和二进制分类由 Host 契约负责。
- 文件页和预览导航器只在可见时按需读取目录，展开的目录通过可取消的定时请求刷新。页面在后台时暂停自动刷新。目录和文件预览均可手动重新读取。
- 文件预览支持 Markdown、代码、普通文本、HTML、SVG、常见图片（PNG、JPEG、GIF、WebP 等）与常见视频（MP4、WebM、MOV、M4V、OGV、MKV、MPEG）。文本文件可在“预览”和“原文”之间切换；HTML 预览使用无权限沙箱 iframe，SVG 通过图片资源展示，不把工作区内容直接插入应用 DOM。视频由独立媒体路由读取字节并转成对象 URL 播放，关闭预览或重新读取时释放。PDF、Office 尚未接入。
- 刷新网页仅支持恢复同一会话的首个底栏终端。禁用站点存储时，仍可在未卸载的终端标签中重连。

**运行时 invariant：** companion 只保留包归属，不安装额外关系。真实 SlotRegistry 测试验证页头开关、欢迎页、工作台和底栏 entry 会随插件 fiber 一起释放。
