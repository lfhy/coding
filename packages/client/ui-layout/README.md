---
description: "客户端固定布局壳：导航、对话、详情、会话工作台和横跨主内容的工作台底栏。"
kind: "package-reference"
---

# coding-client-ui-layout

## 概述

本包拥有浏览器根布局、瞬时面板几何和 `ctx.layout`。唯一 `root` entry 为 `WindowShell`：它固定渲染 `AppFrame`，并在外层窄导航中部承载 `shell.navigation.entry`、底部承载侧栏开关、主题外观入口与 `shell.settings`。`AppFrame` 承载导航栏、对话区、详情栏及 root scope 的 `workbench` 与 `workbench.bottom` slot。工作台占用者通过 `useSessions` 读取当前 Session，底栏占用者接收 owner 的当前 Session id；工作台按会话保留标签，终端底栏按工作区共享。工作台根据可用空间与对话并排显示或从右侧以抽屉展开，用户也可手动最大化。包内主题呈现器把 `ctx.theme` 的已解析快照投影到 document；功能插件只负责填充 slot，不直接操作根网格。

<a id="use-this-package"></a>
## 使用本包

把本插件作为唯一 `root` entry 挂载。一次注册声明以下子 slot：

| Slot | Scope | Owner 数据 |
| --- | --- | --- |
| `sidebar` | `root` | `collapsed`、实际 `width`、欢迎页操作行是否可见 |
| `conversation` | `session-maybe` | `sidebarCollapsed`。页面助手附加 `inPageAssistant`。仅在普通对话已开始且终端底栏开启时提供 `onMinimumHeightChange`，供对话上报所需的最小高度 |
| `details` | `session` | 空 owner share |
| `workbench` | `root` | `shown`、`fullscreen`、`drawer?`、`bottomOpen`。`fullscreen` 表示手动最大化，抽屉模式另传 `drawer: true`。占用者通过 `useSessions` 读取当前会话 |
| `workbench.bottom` | `root` | 当前 Session id 与底栏可见性；占用者按工作区保留终端标签 |
| `shell.navigation.entry` | `root` | 空 owner share 的有序 list，排在主页图标之后、底部主题外观入口和设置之前；注册者自带 36×36 图标按钮，[ui-image-gen](../ui-image-gen/README.md) 用它承载画图入口 |
| `shell.settings` | `root` | `wide: boolean`，外层固定传 `false`；[ui-settings-general](../ui-settings-general/README.md) 提供设置图标入口与设置页 |
| `shell.overlay` | `root` | 无 owner 数据的有序 list |
| `shell.page` | `session` | 按 `entryKey` 选择主内容页；owner 提供关闭动作、实际侧栏状态，以及助手的 `assistantOpen`、`assistantPanelId` 和 `toggleAssistant()` |

`ctx.layout` 提供全局的 `toggleSidebar()`、`openDetails()`、`closeDetails()`。`openWorkbench()`、`closeWorkbench()`、`toggleWorkbench()`、`toggleWorkbenchFullscreen()` 和 `workbench()` 接收会话 id；`workbench(sessionId)` 返回供页头、欢迎页和工作台占用者订阅的显隐投影，仅发布当前会话的可见状态：除了工作台开合、最大化与底栏，还带 `floating`，即该会话的对话是否正以小浮窗压在工作台内容之上。桌面端原生页面据此先让出窗口，DOM 层才谈得上层级。在已最大化的工作台里打开资源或插件时，工作台会保持最大化。从悬浮对话打开链接时退出最大化，按可用宽度恢复并排或抽屉。终端底栏动作接收工作区键；欢迎页的 `toggleHeroPanel(workspaceKey, panel, sessionId)` 同时定位两者。`beginNewConversation()` 重置可复用空白会话的右栏并更新新对话意图版本；等待创建会话的欢迎页操作须核对该版本，不能抢占后续选择。

`openPage(kind, sessionId, returnSessionId?)` 和 `togglePage(kind, sessionId, returnSessionId?)` 在主内容区打开会话所属页面。页面间切换须沿用已有 `returnSessionId`；未提供时返回当前页会话。若用户已切换会话或原对话已不存在，过期页面不会抢回选择。

`setPageAssistant('auto')` 为当前页面启用 AI 助手，空间充足时自动并排；显式设为 `true` 时，空间不足便以右侧抽屉显示。`false` 收起助手并保留草稿。`AppFrame` 在所有呈现中复用常驻 `conversation` 组件；关闭或替换页面清除助手偏好。调用方只提供关联同一对话容器的开关，无须再次渲染对话。并排呈现时助手左边界是一条可拖拽分隔条，宽度偏好保存在布局 store 的 `pageAssistantWidth`（默认 400px，范围 400–760px，`setPageAssistantWidth()` 写入）；求解时优先保证独立页正文 640px，剩余空间不足 400px 就改用抽屉，偏好本身不被改写。

`attachPageConversation(start)` 由页面插件登记助手头部的「新对话」入口：登记后助手页头才渲染该按钮，返回的注销函数收回入口；同一时刻只有一个登记方生效，旧实例的注销不会撤销后来的登记。`startPageConversation()` 转交一次点击，未登记或上一次尚未完成时忽略重复点击，失败不改变当前页面与会话，用户可再次点击重试。

`openWorkbench(sessionId)` 始终作用于发起动作的会话。打开当前会话的右栏会关闭详情栏；后台完成的资源打开只记录目标会话的右栏状态，不改变当前选择或当前详情栏。详情栏临时遮挡右栏时，关闭详情栏或点击当前页头的右栏开关可恢复右栏。

会话页头可单独切换底栏或右侧工作台；关闭一个不影响另一个。欢迎页打开一块面板时隐藏另一块，底栏单独显示时不占用右列。

右栏默认收起；仅当该会话打开工作台或资源时展开。切换会话恢复各自的开合和最大化，空白会话发送首条消息时保留自己的右栏。工作台与底栏尺寸、底栏显隐仍按 `workspaceKeyOf(sessionId)` 所指的工作区共享；没有工作区服务时使用会话 id。

欢迎页操作行仅在无会话或会话为空白，且工作台未以抽屉或最大化方式覆盖对话时可见。会话页头和欢迎页的面板开关分别由 `conversation.session.header.utilities` 与 `conversation.hero.actions` 的占用者提供。对话被覆盖时，可从工作台顶栏切换终端底栏。

`shell.page` 打开时覆盖整行：对话侧栏保留原网格列宽和挂载位置，但退出交互与可访问树；独立页通过 owner share 接收与对话侧栏相同的折叠状态、实际宽度及切换动作，并使用 `ui-primitives` 的 `SidebarRoot` 呈现自己的分类或最近内容。宽屏展开宽度跟随根布局的当前宽度，窄屏默认 56px；页面切换不重置状态，手动重新展开恢复上次拖拽宽度（初始为 280px）。原对话、详情和工作台子树继续挂载但不接收指针；关闭页面后侧栏按当前状态直接恢复，不会因切页播放从零宽展开的动画，拖拽手柄在页面打开期间隐藏。页面只保存临时会话 id、类型及可选的原对话 id，不把业务数据放进布局 store；关闭后先前面板、运行状态和草稿保持原状。

`ctx.layout.showConversation(sessionId)` 只响应当前会话的请求，并关闭该会话打开的独立主内容页。工作台并排时保留原布局，抽屉模式下收起右栏，手动最大化时保留最大化并展开同会话的对话浮窗。调用不切换会话，不改动草稿、底栏状态或工作台宽度偏好。

## 布局行为

`WindowShell` 固定占满 `100dvh`，整窗不随内容滚动，也不自带顶栏：导航卡与内层圆角容器四边各留 8px 窗口底色，不贴窗口上沿，原生窗口按钮由内层各自避让。桌面壳把 `--app-safe-area-inset-top`、`--app-safe-area-inset-right` 与 `--app-rail-inline-size` 注入 `:root`，导航列顶部按安全区留出交通灯位置并据此放宽到能连同交通灯一起被外框包住，同时提供窗口拖拽区域；侧栏开关在所有端都固定在外层窄导航底部、设置入口上方，页内不再渲染折叠按钮。普通 Web 没有原生安全区，导航按钮距顶部 8px；内层侧栏落在导航列右侧，不再重复预留顶部安全区，会话页头与工作台顶栏按右侧安全区避让 Windows caption，整窗覆盖的设置页按顶部安全区避让交通灯。外层不显示品牌文字，不绘制交通灯或前进／后退按钮。

左侧窄导航是一张带 1px 外框、16px 圆角的独立卡片，四边留出 8px 窗口底色后从顶部通到底部，与右侧圆角工作区之间隔 8px 窗口底色；宽度取 `--app-rail-inline-size`（Web 缺省 52px，窄屏 44px，macOS 桌面按交通灯占位注入 76px：灯组左右各留 12px，灯顶高于 16px 圆角，三颗按钮落在卡片直边之内而不压着圆角）。列内自上而下是主页图标「回到对话」、`shell.navigation.entry` 的中部图标入口和底部的侧栏开关、[主题外观入口](#主题外观入口)与 `shell.settings` 设置入口。中部与底部入口都以 36×36 图标盒排在列内，未注册时不占空间。侧栏的展开与收起在所有端都由这一枚底部开关完成，折叠与展开分别使用朝左与朝右的图标；宽度拖拽仍由内层控件提供。右侧圆角容器包含完整 `AppFrame`，与导航卡一样距窗口四边各 8px。整窗宽度不超过 620px 时，外层窄导航为 44px，顶部、右侧与底部间距各 4px。图标按入口着色：主页是业务蓝，`shell.navigation.entry` 的中部入口用图标强调绿（画图），底部设置入口保持中性灰，当前页只加重底色。

`AppFrame` 用 `ResizeObserver` 测量内层圆角工作区，按实际宽高计算面板尺寸。内层宽度低于 1024px 时，左侧栏默认收为 56px 图标轨。[`computeWorkbenchColumns`](src/client/columns.ts) 从内层宽度中扣除左侧栏实际宽度，根据剩余空间判断工作台能否与对话并排显示。

默认并排需要为对话保留 400px，为工作台保留 640px。工作台目标宽度是剩余空间的三分之二，最多 2400px，并优先保证对话的最小宽度。手动调整后，只有能同时容纳 400px 对话和工作台偏好宽度时才并排。工作台分隔条的调节范围为 300–2400px，上限还受对话最小宽度约束。

空间不足时，工作台从右侧以抽屉覆盖原布局，对话列保持原宽。同一层遮罩覆盖窗口主导航、会话列表和对话区，阻止点击和键盘焦点进入。点击左侧只会收起抽屉，终端底栏仍可操作。点击遮罩、使用顶栏收起按钮或在抽屉内按 `Esc` 可返回对话。内部弹层和预览文件树优先处理 `Esc`，终端接收的按键不会关闭抽屉。空间恢复后自动并排，切换过程中保留工作台宽度偏好和挂载位置。

「继续对话」浮窗入口可见时，布局在工作台上提供 `--layout-launcher-inset`，表示入口高度和上下留白。浏览器响应式预览用它避让底部手柄。

手动最大化后，工作台占满左侧栏以外的主内容区。此时若有当前会话且未打开 `shell.page`，点击底部「继续对话」可将原对话展开为悬浮小窗，复用同一输入框与草稿。点击小窗的收起按钮或按未被内部控件消费的 `Esc` 可返回胶囊。退出最大化、关闭工作台、切换会话或打开独立页面都会收起小窗。

小窗顶部手柄可拖动悬浮聊天并吸附到左下角、底部居中或右下角，收起胶囊沿用同一停靠位置；聚焦手柄后，左右方向键依次切换位置，Home／End 直接移到左／右。拖动取消或窗口失焦会恢复上次位置，视口、侧栏或底栏变化时保持不越界并避让底部终端；位置仅属于当前页面与当前会话，不写入文件，也不改变消息或草稿，小窗不提供自由缩放。小窗的显隐同时经 `ctx.layout` 投影为 `floating`，压在工作台上的内容（例如桌面端的原生浏览器页面）据此先让出窗口，浮窗才不会被原生层盖住。

工作台底栏横跨导航栏之外的主内容，默认高度 260px，拖拽范围为 160–480px。欢迎页和会话页头均可只显示底栏，保持对话区可用并把右列收为零宽。窄屏同样如此。视口过矮时，底栏会为上方工作区让出空间。

普通对话的输入区显示待办、目标或排队消息时，`AppFrame` 会先为页头、消息正文和输入区预留最小高度，再用剩余空间限制终端底栏的实际高度。自动限高不改写底栏高度偏好。面板全部消失后，对话上报 `0`，底栏按原偏好和可用空间恢复高度。

工作台、底栏、详情和对话在 React 树中的位置固定。关闭时通过零尺寸、`visibility`、`aria-hidden` 和 `inert` 隐藏，因此收起底栏或关闭工作台不会仅因布局切换而卸载已激活的终端组件。

每个尺寸分隔条使用 pointer capture，并把高频移动合并到 animation frame。pointer cancel、capture 丢失、窗口失焦和卸载都会取消待处理帧并结束拖拽。分隔条暴露 `separator` 角色、方向和值域，可用方向键、Home 和 End 调整；轨道动效遵守 `prefers-reduced-motion`。

桌面壳注入窗口拖拽样式时，尺寸分隔条仍保持 `no-drag`，指针拖拽只调整面板尺寸；浏览器未注入时没有窗口拖拽区域。

详情栏先缩到下限，再在对话区空间不足时自动隐藏。切换到另一个非空会话会关闭详情栏。文件管理器的整页目录树和预览标签内可切换的文件树由[工作台插件](../ui-open-in-app/README.md#行为)管理。

## 主题外观入口

外层窄导航底部有两枚与主题相关的按钮：侧栏开关之后是**明暗切换**，它沿用三档循环（从跟随系统或自定义主题开始点击时先切到相反的基础配色，再切到另一手动档，之后回到 `system`；系统配色在手动期间改变不会重排这两档）；再往后是**主题外观入口**，点击调用 `ctx.settingsPanel.open('appearance')` 直达设置里的「主题外观」页，挑一整套内置配色。两者都只经 `ctx.theme.setTheme` 与设置底座，不新增 store、设置 schema 或 API。

入口复用 `ctx.get('settingsPanel')`（可选服务）：设置底座没有组合时按钮仍在，只是点击没有目标。页面里的外观选择由 [`ui-theme`](../ui-theme/README.md) 的 `ctx.theme.setTheme` 沿既有设置路径持久化，刷新与重启恢复已保存的偏好。

## 主题呈现

ThemePresenter 设置根元素的 `color-scheme`、body 暗色属性和主题别名变量，并维护一个跟随实际 body 背景色的 `meta[name="theme-color"]`。dispose 只撤回自己写入的属性、变量和 metadata 节点。

<a id="model-experience"></a>
## 模型体验

无，因为布局状态只影响浏览器呈现，不会写入 Session log 或改变模型请求。

#### KV 缓存影响

无；本包既不组装也不发送 provider 请求。

## 已知限制与延后工作

- **布局状态仅保存在当前页面。** 刷新会恢复默认导航宽度、折叠状态、关闭详情与工作台，并重置工作台和底栏尺寸。独立页与对话页通过同一根布局状态同步折叠，不再维护第二份页内侧栏存储。
- **工作台 slot 只定义固定壳。** 文件树、文档预览和终端由各自插件注册，本包不拥有这些业务状态。
- **挤压重排不提供滚动锚定。** 面板尺寸变化可能移动对话区当前阅读位置。

**运行时 invariant：**布局 store 不发送 Cordis 事件；尺寸范围、互斥转换、响应式求解和服务转发由本包单元测试直接约束。
