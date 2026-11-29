---
description: "会话页头的本地打开入口、按类型渲染标签的右侧工作台，以及独立保留的底栏终端。"
kind: "package-reference"
---

# coding-client-ui-open-in-app

## 概述

右侧工作台的标签、功能菜单与显隐按 Session 管理；文件管理器、文件预览、Git 历史、终端和外部插件内容共用顶栏。Agent 浏览器由[外部插件](../ui-browser-ego/README.md)将所属会话的每个浏览器页面映射成一个工作台标签；本包仅保存视图身份、顺序和选中状态，不创建、导航或关闭 Host 页面。关闭浏览器工作台标签只移除视图，不向 Host 发送关闭 target 请求。

本包拥有工作区打开能力的 Client 入口、右侧工作台和底栏终端。工作台把文件、Git 历史、终端会话和外部插件标签放在同一行，按标签类型绘制内容；底栏终端有独立入口和标签。会话页头紧邻 Session log 提供本地工作区分体按钮，主按钮打开内置工作台，菜单可选择本地应用；Remote-SSH 工作区或经 SSH 启动的 Host 只显示固定工作台按钮。终端底栏与右侧边栏开关位于会话页头右侧；全屏或窄屏接管主内容时，工作台顶栏另提供终端底栏开关。

## 使用本包

把本 Client 插件与 [`dsh-host-open-in-app`](../../host/open-in-app/README.md) 及提供 `workspace.gitHistory` 的 [`dsh-host-apiproxy`](../../host/apiproxy/README.md) 并排挂载。布局 owner 必须声明 root scope 的 `workbench` 与 `workbench.bottom` slot；工作台通过 `useSessions` 读取当前 Session，底栏接收 owner 的当前 Session id。[`ctx.layout`](../ui-layout/README.md#use-this-package) 按会话提供右栏动作与状态源、按工作区提供底栏动作；会话壳须声明 `conversation.session.header.utilities` 与欢迎页的 `conversation.hero.actions`。Host shared 必须提供本地应用目标／启动路由、`sessionId + segments` 文件列表、读取与版本化保存路由、`sessionId + path` 路径定位路由，以及 Session 终端 WebSocket 路由和封闭帧类型。

本包通过 `ctx.workspaceFiles` 向其他 Client 插件提供同一组 Session 绑定文件操作：`list`、`read`、`save`、`rename`、`move`、`remove` 与 `locate`。`read` 返回不透明的 `version`，`save` 必须原样回传该版本；`rename`／`move` 返回新的 provider 段链，调用方据此改写已打开标签；`remove` 对目录要求显式递归。HTTP 拒绝以 `{ ok: false, error: { status, code } }` 返回，传输或协议错误仍抛出。右侧工作台继续只读，IDE 等编辑消费方使用这四个变更动作，不直接访问 Host 路由。

## 行为

本地工作区的主按钮默认打开内置工作台，下拉菜单先列出内置页面，再列出 Host 已验证且 locale 词典认识的应用，选中项保存在 `dsh.open-in-app.choice`。选择应用后主按钮改为在 macOS、Windows 或 Linux 上启动它；选择内置页面，或记录的应用已经从 catalog 消失时，主按钮回到内置工作台。启动请求若发现执行世界已切换为远端，Client 会改为打开工作台，不会把远端路径交给本机应用。

Remote-SSH、SSH Host 及本包的标签和文件预览入口均用 `ctx.layout.openWorkbench(sessionId)` 展开目标会话的工作台。后台完成的资源打开仅在目标会话记录标签与展开状态，不改变当前会话的工作台。本包不注册 `conversation.view`，也不增加文件 conversation tab；入口始终进入固定工作台。

每个 Session 首次打开工作台时显示三项内置功能菜单：变更记录、终端、文件；外部插件可按需贡献 Agent 浏览器等入口。选择变更记录会创建或激活唯一的 Git 历史标签，用提交父边和分支引用展示类似 GitLens 的只读提交树。选择终端每次新建右侧终端标签，选择文件则创建或激活当前 Session 唯一的文件管理器标签。文件管理器和文件预览是不同标签，目录树中点击文件仍会打开独立预览标签。顶栏同一行显示已打开的 Git 历史、文件管理器、文件预览、终端会话和外部标签，选中标签决定内容类型。

点击顶栏 `+` 只新增并选中当前会话的“新标签页”，不创建 Host 页面或终端。成功选择功能后在该位置加入新标签，或激活已有的单实例标签；外部插件可提供异步资源新建动作，仅在创建成功且发起时的入口仍被选中时替换该入口，失败保留入口并可重试。Agent 浏览器从该入口选择时新建独立空白页面，其它入口选择仍查看已有页面；直接关闭入口只移除本地标签。

未打开过右栏的会话默认收起；切换会话恢复各自的右栏、标签和选中项。只有右栏已展开且当前会话没有标签时，才补一个承载功能菜单的空闲“新标签页”。用户关闭、Host 移除页面或外部定义卸载导致最后一个标签消失时，收起右栏并保留已显示的底栏，下次打开再补标签。空闲新标签页只查看现有内容，不创建页面或终端。“返回功能菜单”切回已有的新标签页，没有则补一个；菜单出现时原标签与内容保持挂载。

右侧工作台顶栏始终提供最大化与关闭按钮；全屏或窄屏接管主内容时另提供终端底栏开关，并排模式下终端与右侧边栏开关位于会话页头右侧。两个开关独立，底栏可在右栏收起时单独显示。空白会话使用欢迎页右上角入口；没有当前会话时该入口可先创建会话。

Git 历史标签仅在可见时向 `workspace.gitHistory` 请求当前 Session 工作目录的提交记录；默认读取 60 条，用户点击“查看更多提交”时按 60 条递增，最多在单次视图显示 300 条。顶部输入框在已加载条目中按主题、作者、哈希与 refs 本地筛选，不会据此查询整个仓库；刷新会重新读取。取消、隐藏或切换 Session 时终止过期读取，不会覆盖后来选择的会话；非仓库、空仓库、加载失败分别显示明确状态，失败可以重试。紧凑的提交树显示短哈希、主题、作者时间、refs 与父提交连线；点击主题展开完整哈希并可复制。该视图不会执行 checkout、提交或 fetch，远程工作区依 Host 权限拒绝并显示错误。

Agent 浏览器以 `ego-browser:watch` 外部类型和 keyed 内容加入同一工作台顶栏；浏览器插件按会话页面目录同步多个实例，同一 `targetId` 只保留一个视图，页面被 Host 移除时清理相应标签，清空后的右侧边栏随之收起。用户关闭视图后，目录轮询不会立即将同一页面重新打开；关闭视图不关闭 Host target，浏览器工具仍可操作它。工作台不提供额外的浏览器内层标签、底部输入栏或独立网页导航逻辑，当前页面的地址栏、后退／前进、网页刷新与画面输入均由[浏览器面板](../ui-browser-ego/README.md)实现。定义未装配时不显示浏览器入口；文件管理器、文件预览标签、筛选与展开状态继续按 Session 保留。

欢迎页右上角按从左到右的顺序注册终端底栏与右侧边栏入口到 `conversation.hero.actions`。点击入口只显示对应面板，再次点击关闭对应面板，不折叠导航栏。底栏终端按工作区共享：同一工作区的不同会话看到同一组标签与显隐状态，切换会话不会重建或释放终端；PTY 仍属于首次打开它的会话，因此跨会话不重放历史输出。已有会话时直接切换对应面板；尚无会话时先连接最近工作区，若没有工作区则在 Host 用户 HOME 创建未分组会话。连接尚未完成时两个入口在同一新对话意图和同一工作区内复用创建，最后一次点击决定打开的面板。创建失败时按钮旁显示错误并允许重试；异步创建期间用户若已切换会话或点击新对话，旧入口不会抢占选择，也不会复用旧请求的连接。欢迎页打开的右栏在该会话发送首条消息后继续显示。

欢迎页操作行只在空白阶段可见；有内容的会话使用页头右侧操作行。全屏与窄屏工作台遮住会话列时，侧边栏新对话行不显示重复入口。

面板按钮使用 [`ui-icons`](../ui-icons/README.md) 的语义图标：右侧边栏入口使用右向侧栏图形，底栏使用终端图形，旋转与第三方图标选择不进入本包。页头与欢迎页右侧按钮的提示和无障碍名称随整个工作台的显隐在“打开右侧边栏”与“收起右侧边栏”之间切换。

桌面壳在工作台顶栏空白区域提供窗口拖拽，标签和最大化、关闭按钮保持可点击；外部面板不参与顶栏拖拽。

文件树只把当前 Session id 与 Host 返回的 provider segment 数组回传给 list/read 路由，不提交工作区根，也不拼接 Windows、POSIX 或 UNC 路径。来自聊天产物或正文文件引用的工作区内路径先由 Client 按当前 Session cwd 安全转换为 provider segments，再写入同一 Session 的 retained workbench store、展示右侧工作台并创建或激活预览标签。本地工作区里无法安全映射、工作台未挂载或路径位于工作区外时由对话层回退到 Host 的系统打开器；Remote-SSH 工作区的 cwd 只是本地占位目录，远端执行世界里的工具路径由 Client 调用 `locate` 路由交给 Host 定位成段链后再进同一预览，定位失败或工作台未挂载时以明确错误结束，绝不把只存在于远端主机上的路径交给本机打开器。工作台视觉关闭时不请求目录；首次显示后才读取根目录，避免隐藏 entry 在 Session 尚未就绪时留下错误状态。目录按文件夹优先排序，展开时才读取下一层；筛选只作用于已加载层，点击文件会打开或激活中间标签。Markdown 使用共享 `MarkdownText`；Host 分类为代码的文件以文件扩展名选择共享 `CodeBlock` 的语法，按主题高亮并保留原始换行与横向滚动，尚未加载或不支持的语法显示原文。普通文本也保留换行，图片使用 Host 校验后的 MIME 与 base64 内容，其它类型显示明确的 unsupported 状态。

右侧与底栏均使用 `@xterm/xterm` 与 `@xterm/addon-fit`。右侧菜单每次选择终端都会新建一个终端标签；底栏首次显示时才建立首个终端，底栏自己的 `+` 可继续新建。两处标签及选中状态独立，每个终端标签独占 WebSocket、PTY、xterm 和滚屏；右侧菜单不会打开底栏，页头、欢迎页与工作台顶栏的底栏入口继续显示底栏终端。根 scope 的两个占用者按 Session 保留已激活的终端树；切换标签、切换 Session 或隐藏所属面板只改变可见性，切回时沿用原连接与进程。关闭对应标签释放其连接，Host 随 socket 生命周期终止对应 PTY；会话从列表移除、插件卸载或页面关闭时释放对应终端树。

Shell 退出时，Client 在同一连接收到 exit 帧并断开后移除对应标签；意外断连或连接错误保留标签以供重连。关闭最后一个右侧终端标签时，工作台继续显示其他类型标签，没有标签则收起右侧边栏；底栏状态不受影响。关闭最后一个底栏标签时收起底栏，重新展开空底栏会创建新终端；底栏右端关闭按钮只隐藏底栏。Client 发送输入和 fit 后的 resize 帧，接收 ready、output、exit 与 error 帧。Client 对可见终端先根据实测空间 fit，再以对应的列／行建立连接；建连期间和连接就绪后的尺寸变化仍向同一 PTY 同步，避免 Shell 使用与显示区不符的尺寸重绘历史输入。xterm 的光标跟随主题前景色；鼠标圈选终端字符时，选区背景使用主题前景色、字符（包括原有 ANSI 色字符）统一使用主题背景色，失焦选区也保持相同反差，切换明暗主题时立即更新。点击标签、新建终端或重新显示所属面板会聚焦终端，方向键切换标签则把焦点留在标签上，连接就绪不会抢占焦点。组件卸载会释放 xterm、ResizeObserver 和 WebSocket。本地 POSIX、本地 Windows 和 Remote-SSH 的实际 resize 与进程树语义由 Session Agent 的 subprocess provider 实现。

响应式行为以 768px 与 375px 参考视口固定：两者都由布局壳让工作台接管 rail 外主内容；768px 下隐藏文件大小列，375px 下顶栏和按钮收紧。工作台容器自身宽度不超过 640px 时，文件管理器标签让文件树占满内容区，文件预览标签则独占内容区而不显示文件树；切回文件管理器标签或从功能菜单选择文件即可显示文件树。容器更宽时，文件管理器与文件预览标签均显示文件树。终端底栏继续横跨主内容，并按每次可见尺寸重新 fit。

Git 历史、文件管理器、文件预览、终端和外部插件标签共用宽度范围、图标与关闭按钮占位、文本截断及选中、悬停、聚焦状态；各标签仍按所属 Session 管理。

### 外部标签扩展

其他 Client 插件可以向 `ctx.sidebarRightTabs.register(definition)` 注册右侧工作台的标签类型。`ctx.sidebarRight.openTab(kind, { params? })` 在当前 Session 打开类型入口；`openTabForSession(sessionId, kind, { params? })` 定向打开，`openResourceForSession(sessionId, address, { kind?, params? })` 按地址路由。`syncTabsForSession(sessionId, { kind, fallback, pages })` 以最新页面目录同步多实例标签：新地址只打开一次，消失的地址移除视图，用户关闭的地址在仍属当前目录时不会被重新打开；它不对远端资源执行关闭操作。`focusTab`、`updateTab`、`closeTab` 操作指定 Session 的实例 id，而非定义 id。定义的 `id` 标识内容提供方，`kind` 标识默认单实例去重类别；`multiple: true` 允许同类资源多个实例，目录类型可设置 `reuseAddress: true`，让同一地址的再次打开切回已有视图、无目标入口切回本类现有视图。`params` 仅接受可序列化 JSON。类型可用 URI `patterns`、`priority` 和 `canOpen` 选择地址，显式 `kind` 不检查 pattern 但仍须通过 `canOpen`；无可用类型时打开失败。定义的 `title(address)` 生成并保存实例标题，`updateTab` 可更新地址、参数和标题。

定义可提供按 `order` 排列的 `guide` 入口；这些入口和内置功能共用工作台的 `+` 菜单，可选 `icon` 使用贡献者提供的图标组件，未提供时沿用通用添加图标；`canOpen` 否决类型入口时该项不可用。内容注册到 Session 级 keyed slot `sidebar.right.pane.tab`，可选的标签标题注册到 `sidebar.right.pane.tab.title`，两者的注册键均为定义 `id`，不是实例 id；标题未贡献时使用保存的实例标题。owner 提供 `tab`（含实例 id、地址、参数和修订号）、`shown`、`tabDomId`、`panelDomId`、`selectTab` 与 `closeTab`，不传 React 节点或服务对象。`keepMounted: true` 使内容在当前 Session 切换标签或隐藏工作台时保留挂载；切换 Session 会重挂内容，未设置时仅绘制当前可见实例。工作台状态按 Session 隔离。注册用插件自身的 `ctx.effect()` 持有 disposer，slot 贡献用 `ctx.slots.inject(...)` 跟随声明和插件生命周期撤销；定义卸载时按定义 id 关闭各 Session 已打开的对应实例。

该扩展只在现有单个右侧工作台中显示标签，不提供分栏、浮动窗或跨 Session 移动。上游 Better Sidebar v0.24.1 仅作为交互设计参考：其二进制插件依赖 DSH 0.2 和本项目没有的 `ui-sidebar-right`，不能直接安装或加载。浏览器实时画面与人工操作归 Agent 浏览器插件和其 Host 服务，本包不提供浏览器后备实现。

## 实现

工作台 entry 的 root scope store 按会话保存标签、选中项、筛选、展开目录和已加载目录。页头与欢迎页用同一会话 id 订阅布局投影；底栏终端用 `workspaceKeyOf(sessionId)` 归组。

所有可见文案在 `open-in-app` namespace 中维护中文与英文词典。组件样式使用 CSS Modules 和共享 `--dsw-*` token；768px 规则固定平板文件树宽度，375px 手机视口使用单面板布局。

## 模型体验

无。本包只贡献工作台界面与本地启动入口，不组装模型请求，也没有任何内容进入会话日志。

#### KV 缓存影响

无；本包不发送提供方请求。

## 已知限制与延后工作

- 右侧工作台的文件视图只读，不提供保存、重命名或删除；`ctx.workspaceFiles.save`／`rename`／`move`／`remove` 供 IDE 等编辑消费方使用，工作台本身不调用它们。
- 文件内容由 Host 完整返回；大文件截断、大小上限和二进制分类由 Host 契约负责。
- 文件树不监听实时文件系统变更，用户可显式刷新根目录或文件预览。
- 文件预览支持 Markdown、代码、普通文本、HTML、SVG 以及常见图片（PNG、JPEG、GIF、WebP 等）。文本文件可在“预览”和“原文”之间切换；HTML 预览使用无权限沙箱 iframe，SVG 通过图片资源展示，不把工作区内容直接插入应用 DOM。PDF、Office 尚未接入。
- 已激活终端只在当前页面与 WebSocket 生命周期内保留；Session 从列表移除、网络断开或插件释放会终止对应 PTY，重新连接会创建新终端而不是接回旧进程。

**运行时 invariant：** companion 只保留包归属，不安装额外关系。真实 SlotRegistry 测试验证页头开关、欢迎页、工作台和底栏 entry 会随插件 fiber 一起释放。
