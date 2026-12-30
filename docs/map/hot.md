# 常改包条目

日常改动最常落在这些包上。每个条目回答四件事：**谁拥有它**、**它不拥有什么**、**改这里通常还要同步什么**、以及**最容易被违反的不变量**。路径与符号都经过核对；改到某个包时顺手更新它的条目，这是下一个 agent 少走弯路的地方。

包清单见 [packages.md](packages.md)（生成），装配关系见 [wiring.md](wiring.md)（生成）。下列跨包路线用于先确定文件范围；各包的配置、失败语义与扩展点仍以所属 README 为准。

## Web 启动与渲染

- **路线**：`apps/web/src/main.ts` 只取得 `#root` 并运行 `AppWebEntry`；`packages/client/web/src/boot.ts`/`src/platform.ts` 处理启动页、模块预载和 Loader 交接；`packages/client/modules/src/client/system.ts` 物化模块表；`packages/client/runtime/src/client/index.ts`/`slots.ts` 持有无 React 的会话、工作区和 slot 服务；`packages/client/ui-renderer/src/client/index.ts`/`app.tsx` 绑定 React 并挂载根 UI。
- **技术与边界**：浏览器 shell 使用 Vite，功能以动态 Cordis Client 插件装配；入口不复制状态或 JSX，业务对象在 runtime，React 订阅与 slot outlet 在 renderer。详细加载契约见 [client/web](../../packages/client/web/README.md)、[modules](../../packages/client/modules/README.md) 和 [ui-renderer](../../packages/client/ui-renderer/README.md)。
- **连带与验证**：改变动态模块或启动阶段时核对 `packages/bundle/web-app/cordis.patch.yml`、`packages/client/web/src/platform.ts` 与 browser loader 测试；改挂载/slot 时核对 `ui-renderer`、`runtime` 和消费方。定向运行 `pnpm exec vitest run packages/client/web/tests packages/client/modules/tests packages/client/ui-renderer/tests`；真实组装输出再跑 `DSH_SNAPSHOT=replay pnpm run test:web`。

## 浏览器与 Host 传输

- **路线**：`packages/client/connection/src/client/connection.ts` 管重连和双下行流，`src/client/web-api-client.ts` 发 `/api` 请求；Host 端 `packages/client/connection/src/index.ts`/`api-request-trust.ts` 管路由与信任栅栏，`packages/host/webserver/src/index.ts` 管 HTTP/upgrade 注册，`packages/host/apiproxy/src/api-proxy.ts` 管方法实现，`src/api/rpc.schema.ts` 与 `browser.schema.ts` 管 wire 校验；`packages/api/remotes/src/client/index.ts` 是另一套 Typert Remote 入口，先于 API Proxy 认领自己的方法。
- **技术与边界**：浏览器 unary/respond 用 HTTP POST，下行 `events.mux`/`events.host` 用 WebSocket；webserver 不实现业务，apiproxy 不注册 HTTP 路由。工作台浏览器按会话过滤的画面流与人工输入由 [Ego Host](../../packages/browser/browser-ego-host/README.md) 单独注册 `/api/ego/*`，入口先复用 connection 信任检查并限制本机同源；对话正文链接由 [浏览器面板](../../packages/client/ui-browser-ego/README.md) 经 `/api/ego/pages` 与 `/api/ego/navigation` 新建页面并在导航成功后打开会话工作台。旧 `browser.control` 仅供未装配的可选旧服务。另一套 Typert Remote 入口见 [remotes](../../packages/api/remotes/README.md)。
- **连带与验证**：协议变更同步 API schema、Client 调用、Host handler 与 keyless 回放；路由或升级变更同步信任拒绝测试，不能只验证回环成功路径。定向运行 `pnpm exec vitest run packages/client/connection/tests packages/host/apiproxy/tests packages/host/webserver/tests`，浏览器组装变化再跑 `DSH_SNAPSHOT=replay pnpm run test:web`。

## 桌面壳与 Host 启动

- **路线**：Electron 壳在 `apps/desktop-electron/src/main.ts`、`window.ts`、`native-chrome.ts`；Go helper `apps/desktop/cmd/electron-helper/main.go` 经 `apps/internal/hostlaunch/launcher.go` 启动 Host，并复用 `apps/desktop/internal/desktopremote/service.go` 与 `bridge.go`。helper stdio、远程连接 preload/main 授权分别在 `helper-client.ts`、`preload.ts`、`remote-ipc.ts`；工作台浏览器由 [Ego Host](../../packages/browser/browser-ego-host/README.md) 在受管 Host 进程运行，桌面不启动旧 guest/bridge，也不公开旧呈现 IPC。
- **技术与边界**：`make dev` 启动 Electron 开发态，`make install` 安装由 `pnpm run build:desktop` 组装的 `dist/Coding.app`。Web UI、RPC 和会话由共享 Client/Host 包拥有；开发 home 独立，生产配置共享 `~/.coding`（首次启动自动从 `~/.dsh` 迁移）且先取得安装版单实例锁。壳与 Host 边界见[桌面原生验收](../desktop-shell-comparison.md)，运行限制见 [Electron README](../../apps/desktop-electron/README.md)。
- **连带与验证**：Host 就绪记录或所有权改动核对 `packages/bundle/web-app/src/managed-host.ts`、`apps/internal/hostlaunch` 与 Go helper；远程连接协议改动核对 `desktopremote`、`helperwire`、Electron IPC 和 Client 工作区。打包资源同步 `scripts/build-electron-helper.ts`、`scripts/package-electron-macos-app.ts` 与对应测试。对话链接分别用 `pnpm run test:electron:chat-links` 和 `pnpm run test:electron:chat-links:packaged` 验证开发壳与签名包右栏真实页面；后者复制签名包并以短临时路径隔离 Go 单实例锁。SSH 另行原生验证，命令见[应用条目](#appsdesktop-electron)。

## 远程连接模式与能力

- **路线**：`packages/client/ui-workspace/src/client/WorkspacePicker.tsx` 与 `remote.ts` 持有模式选择和桌面调用；Electron `remote-ipc.ts` 经 `apps/desktop/internal/desktopremote/service.go` 与 `bridge.go` 连接 `apps/desktop/internal/remoteagent/manager_ssh.go`。基础模式由 `direct_sftp.go`、`direct_shell.go`、`direct_search.go`、`direct_exec.go`、`direct_process.go`、`direct_terminal.go` 与 `direct_code.go` 提供，Agent 模式由远端 Go agent 提供。
- **按需使用已有远程工作区**：打开或创建会话不调用 SSH；发送普通消息时才按该会话的 marker 检查连接。[`RemoteSSHReconnectWorkspace`](../../apps/desktop/internal/desktopremote/profiles.go) 优先复用匹配的活连接和世代，不能复用时按对应档案恢复。手动文件、终端等操作走 bridge 的按需恢复；向导提交直接建立连接。连接检查、工具授权和显式重绑的区别见 [Electron README](../../apps/desktop-electron/README.md#hostremote-ssh-与窗口)。
- **控制面与数据面**：POSIX 远端的基础模式复用一条常驻 `/bin/sh`（`direct_shell.go`）做列目录、路径规范化与单路径元数据，每次操作只付一次往返；文件内容、强版本与搜索仍走 SFTP。远端没有 POSIX Shell（含 Windows 远端）时控制面标记不可用并整条回退 SFTP；`manager_ssh.go` 的 `monitorBasic` 监视 SSH 传输，断线即摘除连接，后续操作快速失败。
- **能力边界**：`packages/subprocess/subprocess/src/remote-workspace.ts` 验证 marker、派生 target 并预检能力，bridge 再按活连接授权；`fs-local`、`subprocess-local`、Bash、搜索、LSP 与 Code Mode 的 Provider 在操作入口遵守模式。基础模式支持远端文件读写编辑、前后台命令、PTY、搜索及带远端 binding 的本机隔离 Code Mode，LSP 不可用；任一远端能力失败都不可转到本机工作区或 Host 进程。具体限制见[用户指南](../user/guide/index.md#选择开始方式)及所属包 README。
- **连带与验证**：模式字段或 bridge 路由变化时同步 Electron 壳、`ui-workspace`、`subprocess` 类型与[子系统页](../subsystems/subprocess.md#可执行文件查找)、相关能力包 README 与定向测试；原生 SSH fixture 和打包版验证分开运行，不把开发态覆盖等同于生产包或真实服务器验收。

## 侧栏工作区与目录选择

- **路线**：`packages/client/ui-sidebar/src/client/index.ts` 声明对话侧栏座位；独立主内容页由 `ui-layout` 的 `shell.page` owner 提供相同的折叠状态、实际宽度和切换动作，`ui-primitives/src/SidebarRoot.tsx` 承载文件管理与画图的页内侧栏；`packages/client/ui-workspace/src/client/index.ts` 占用 `sidebar.workspaces`、`conversation.hero.mode` 与 `conversation.hero.workspace`，持有会话行导航并声明两个 `directoryFlow` 子座位；浏览器目录流程由 `packages/client/ui-directory-picker-browse/src/client/index.ts`/`flow.ts` 占用，Host 能力由 `packages/host/directory-picker-*` 提供。Session/Workspace 状态的业务所有者是 `packages/client/runtime`，不是侧栏组件。
- **视图定位**：[`WorkspaceBrowser.tsx`](../../packages/client/ui-workspace/src/client/WorkspaceBrowser.tsx) 组合标题行、搜索与列表；[`WorkspaceViewTabs.tsx`](../../packages/client/ui-workspace/src/client/WorkspaceViewTabs.tsx) 与[对应样式](../../packages/client/ui-workspace/src/client/WorkspaceViewTabs.module.css) 持有工作区标题上方的「工作／对话／最近」图标胶囊切换；[`WorkspaceSessionTree.tsx`](../../packages/client/ui-workspace/src/client/WorkspaceSessionTree.tsx) 渲染真实工作区分组，[`WorkspaceSessionList.tsx`](../../packages/client/ui-workspace/src/client/WorkspaceSessionList.tsx) 渲染对话／最近平铺列表，[`WorkspaceSearchResults.tsx`](../../packages/client/ui-workspace/src/client/WorkspaceSearchResults.tsx) 渲染范围内搜索；[`stores.ts`](../../packages/client/ui-workspace/src/client/stores.ts) 保存上次页签及可编辑顺序；[`tree.ts`](../../packages/client/ui-workspace/src/client/tree.ts) 派生归属、可见性与搜索结果；[`session-order.ts`](../../packages/client/ui-workspace/src/client/session-order.ts) 处理工作／对话的可编辑顺序，不用于最近列表。
- **分组行新建**：[`WorkspaceRows.tsx`](../../packages/client/ui-workspace/src/client/WorkspaceRows.tsx) 的「＋」由 `WorkspaceSessionTree` 传入明确的工作区 id；[`WorkspaceRuntime`](../../packages/client/runtime/src/client/workspaces/service.ts) 复用或向 Host 创建该工作区的空白会话并安排导航，不等待 SSH。侧栏错误弹窗只处理此处的创建失败，按原工作区重试。冷重启验收目标见 [Electron README](../../apps/desktop-electron/README.md#开发运行)。
- **新对话开始方式**：[`NewConversationModeSwitch.tsx`](../../packages/client/ui-workspace/src/client/NewConversationModeSwitch.tsx) 复用 `WorkspaceViewTabs` 的图标与交互，以 `md`／`prominent` 呈现居中放大、带轻描边的「工作／对话」；侧栏沿用 `sm`、无外圈。两个注册共享一个 `createWorkspaceViewStore` handle；顶部动作只写侧栏 `view` 为 `work`／`conversations`，不读取它决定顶部模式。模式与创建动作由 [ui-conversation](../../packages/client/ui-conversation/README.md) 的空态 owner 持有：工作要求选择工作区，对话使用对话模式（`chat` 预设）的未分组会话，权限策略独立。单点侧栏任何页签只改变列表范围，不切换顶部模式，也不创建或切换会话。
- **技术与边界**：UI 依 slot 声明生命周期注册；工作区归属来自 Host 台账，不从会话目录或父子关系推断。最近列表及其搜索结果按 `updatedAt` 倒序、id 升序稳定排列，不使用手动顺序台账；三类视图均排除子代理、空白和已归档会话。目录后端是 browse、native 或 auto 的可替换 Provider，不能在组件内按平台自行选择。行为契约见 [ui-workspace](../../packages/client/ui-workspace/README.md) 与 [Host directory-picker](../../packages/host/directory-picker/README.md)。
- **连带与验证**：调整座位同步 `ui-sidebar`、`ui-workspace/src/client/contract/slots.ts`、目录占用插件与组合行；调整页签范围、排序或搜索时同步[包说明](../../packages/client/ui-workspace/README.md)、[用户指南](../user/guide/index.md#管理侧栏会话)与对应测试，核对本地选择恢复、窄轨道保留选择、切页回顶及内容命中不跨范围；顶部入口同步[对话路线](#对话输入命令与视图)、[设计规范](../../packages/client/UI_DESIGN.md#页面层级)和[开始方式指南](../user/guide/index.md#选择开始方式)，验收从最近单向切回工作／对话、侧栏筛选不触发创建或导航、非空会话隐藏入口、草稿与附件保留、失败重试及迟到请求不抢页面；目录协议变更同步 Host Provider 和 Client flow。定向运行 `pnpm exec vitest run packages/client/ui-sidebar/tests packages/client/ui-workspace/tests packages/client/ui-conversation/tests packages/client/ui-directory-picker-browse/tests`，组装交互再跑 `pnpm run test:gui`。

## 代码工作区三栏

- **拥有**：`packages/client/ui-ide` 注册 `shell.navigation.entry`、keyed `shell.page` 与**插件级** IDE store（`apply` 里创建一次，走 inject 的 `hooks` 面）。欢迎页选择目录或最近工作区；选中工作区后显示 `SidebarRoot` 的「打开的编辑器」与项目文件树、文件标签、可拖拽分屏的编辑器分组和页头助手开关。项目树文件可拖到目标分组：空分组固定打开，已有标签时按鼠标最近的左右上下边缘新建相邻分组固定打开；分组树支持任意深度混合嵌套，关闭叶分组逐层折叠；已经打开的文件只切换分组。`SidebarRootItem` 的可选拖拽源由 `ui-primitives` 提供。`shell.ide.welcome.directoryFlow` 由已装配的浏览式或原生目录选择包占用。
- **数据与边界**：目录注册、空白会话复用和会话选择归 `coding-client-runtime`；页面路由、侧栏几何与右侧共享助手归 `ui-layout`。文件 list/read/save/rename/move/remove/locate 统一经 `coding-client-ui-open-in-app` 的 `ctx.workspaceFiles`，Host 实现在 `coding-host-open-in-app`（Host 侧按 live 会话优先、持久化 header 其次解析 cwd，冷会话同样可读写）；IDE 不拼 OS 路径，不注册 `conversation`，也不直接渲染助手内容。保存带读取版本，409 保留草稿。页面状态按工作区隔离：进入页面显示欢迎页或本页上次的工作区，不读取对话页当前会话所属工作区；页内切换工作区只换本页的文件与助手上下文，并把页面锚点切到该工作区的空白会话。每个分组最多一个斜体预览标签，新预览替换旧预览，双击或产生草稿时固定。
- **不拥有**：右侧工作台与根底栏终端、模型工具调用联动、新建文件与新建目录、语法高亮与补全。文件重命名／移动／删除由本包的右键菜单与拖拽发起，实际磁盘变更归 `ctx.workspaceFiles`（`rename`／`move`／`remove`）与 `ctx.fs.move`／`ctx.fs.remove`。页内终端需要本包声明子 slot，由终端拥有包贡献，不能复用页面打开时隐藏的 `workbench.bottom`。
- **连带与验证**：修改目录选择时同步 `ui-directory-picker-browse`、`ui-directory-picker-native` 与目录占用测试；修改文件协议时同步 `ui-open-in-app` 的 wire/controller/service 与 `host/open-in-app` 的 shared/workspace/routes；改 cwd 解析（live／持久化）要同步 `host/open-in-app` 的 workspace 测试，覆盖 Host 重启后的冷会话；修改页面座位时核对 `ui-layout` 的 `ShellPageOwnerProps`。定向运行 `pnpm exec vitest run packages/client/ui-ide/tests packages/client/ui-open-in-app/tests packages/host/open-in-app/tests packages/client/ui-directory-picker-browse/tests/client-flow.client.spec.tsx packages/client/ui-directory-picker-native/tests/client-flow.client.spec.tsx`，可见输出补充 `DSH_SNAPSHOT=replay pnpm run test:web`。

## 终端页面

- **拥有**：`packages/client/ui-terminal` 注册 `shell.navigation.entry` 与 keyed `shell.page`（`terminal`），以及插件级终端 store（`apply` 里创建一次，走 inject 的 `hooks` 面）。左栏是 `SidebarRoot` 的主机列表：本机固定第一，其后是桌面端保存的 SSH 主机（`user@host[:port]`），中间是平面面板层加分隔条：`terminal-layout.ts` 的 `layoutRects` 把分屏树摊成比例矩形，面板按 `view.panes` 顺序挂在同一固定父级下、只用绝对定位摆放，每个窗口顶部自带标签（点击聚焦、叉关闭、拖到别的标签上交换位置），页面不画页头。一个分组一条 `@xterm/xterm` 连接；交换与增删分组不得让幸存分组重挂，否则 WebSocket 关闭会连带 Host 终止 PTY。把左栏主机拖到分组上按落点方向（左／右／上／下）拆出新分屏。「新连接」声明 `shell.terminal.host.remoteFlow`，由 `ui-workspace` 用同一套远端 SSH 向导占用。
- **数据与边界**：主机清单来自可选服务 `remoteHosts`，远端执行世界由可选服务 `remoteWorkspace.activate` 按 marker 恢复，两者都由 `ui-workspace` 在桌面桥存在时提供，Web 端缺失时列表只剩本机。连接一台远端主机先用工作区台账里的 marker 路径找到（没有时注册）工作区，再激活 SSH 路由并复用或新建空白会话。目录注册、空白会话复用与工作区连接归 `coding-client-runtime`；右侧助手、页内栏宽与页头开关归 `ui-layout` 的 `shell.page` owner。本包不渲染助手内容，也不复制对话输入栈：欢迎页把输入留给页面助手，连接时用 `api.agentPresets.select` 把空白会话切到 `terminal` 预设，已有历史的会话不改模式。终端地址复用 Host 的 `/open-in-app/terminal` WebSocket 路由，帧校验在 `terminal-frame.ts`；分屏树在 `terminal-layout.ts`，按连接保存在 store 里。
- **不拥有**：终端模式的工具面（`apps/cli/config/agent-presets/terminal/`）、跨主机命令工具（`packages/subprocess/tool-remote-host`，模型侧主机清单读取同一份 `$DSH_HOME/ssh_config.yaml` 投影，不经过 Client 服务）、PTY 后端与 Host 终端网关，以及 xterm 画面的基础样式——后者是 [ui-theme](../../packages/client/ui-theme/README.md) 全局样式表 `xterm.css` 的唯一来源，底栏终端与终端页面都只写自己的间距。SSH 档案本身（含加密凭据、主机密钥确认与远端目录选择）由 `ui-workspace` 的远程向导与桌面壳拥有，终端页只消费投影后的主机行，不保存凭据也不判断连接模式。
- **连带与验证**：改主机列表或连接流程时同步 `ui-terminal` 的 store、页面与测试；改可选服务 `remoteHosts`／`remoteWorkspace` 的契约同步 `coding-client-runtime` 的 `contract/remote-hosts.ts`、`ui-workspace` 的 provide 与终端页注入面；改预设名单同步 `ui-agent-preset` 的词典与名单断言、`apps/cli/tests/web-agent-presets.e2e.ts` 与菜单快照；改跨主机工具同步 `tool-remote-host` 的工具 schema、包 README 与 `docs/tool-catalog.md`。定向运行 `pnpm exec vitest run packages/client/ui-terminal/tests packages/client/ui-workspace/tests packages/client/ui-icons/tests packages/subprocess/tool-remote-host/tests packages/client/ui-agent-preset/tests packages/client/ui-directory-picker-browse/tests packages/client/ui-directory-picker-native/tests`，可见输出补充 `DSH_SNAPSHOT=replay pnpm run test:web`。

## 视频模式

- **拥有**：`apps/cli/config/agent-presets/video/` 持有视频会话的提示词、预设元数据、随包 `remotion-motion-graphics` 技能与 NOTICE；`ui-agent-preset` 持有模式名称和说明文案。会话本身通过 `agentPresets.select` 切换，没有独立剪辑页或外侧入口，浏览器端不安装或运行 Remotion、Chromium、FFmpeg。
- **数据与边界**：输入素材直接关联当前工作区路径或 `~/.coding/files` 下的文件库引用，模型可见引用从 session log 重建；成片按用户指定路径交付到 `~/.coding/files` 或工作区，实施前先确认目录。默认 Remotion 工程建在 `~/.coding/files/videos/<工程名>/`，与工作区仓库隔离；视频工程、素材副本、依赖、渲染缓存、抽帧截图和成片不参与工作区 Git commit。工作区里的无关代码仍按通用约定小步提交，不能夹带这些生成物。
- **连带与验证**：修改视频模式同步预设元数据、`ui-agent-preset` locale/名单断言、随包技能 NOTICE 与技能隔离测试；新增或移除模式顺序还要核对 `apps/cli/tests/web-agent-presets.e2e.ts` 的菜单快照。定向运行 `pnpm exec vitest run apps/cli/tests/video-preset.spec.ts packages/client/ui-agent-preset/tests/locales.client.spec.ts`，可见输出补充 `pnpm run test:gui`。

## Git seam 与克隆仓库

- **路线**：能力定义在 `packages/git/git/src/index.ts`（`ctx.git`，`capability()` 报告 `cli`／`js` 与可执行操作），本机实现在 `packages/git/git-local/src/index.ts`：`cli-process.ts` 负责子进程环境与超时，`cli-repository.ts` 负责状态／分支／历史／切换／推送／拉取，`credentials.ts` 持有凭据优先级与 askpass，`clone.ts` 是两条克隆路径，`http-node.ts` 是内置实现自己的 `node:http(s)` 传输。消费方是 `packages/host/apiproxy/src/api-proxy.ts` 的 `workspace.git*` RPC；客户端入口在 `packages/client/ui-workspace/src/client/`（选择器菜单“打开仓库”、克隆向导与认证弹窗，保存路径可借用同一个目录流程槽位挑选），注入面见 `contract/slots.ts`。
- **技术与边界**：`git` 子进程固定 `LC_ALL=C`，默认关闭终端提示、SSH 交互提示与宿主凭据助手；凭据只经一次性 askpass 提供，按“宿主助手 → 本机凭据存储 → 调用方显式凭据”解析。`workspace.gitClone` 不接收 `sessionId`，`path` 允许 `~` 前缀并由 Host 展开；目标非空以 `GIT_TARGET_EXISTS` 拒绝，失败或取消会删除本次创建的目录。未安装 `git` 时克隆走 `isomorphic-git` 加本包自己的 `node:http(s)` 适配器（只支持 http(s)），代理经 `coding-proxy-pool` 的拨号器建立隧道（HTTP(S) 与 SOCKS5，留空时读环境变量并尊重 `NO_PROXY`）；响应的 `mechanism` 说明本次实现；其余仓库 RPC 在该机器上以 `GIT_UNAVAILABLE` 失败。远端 marker 工作区一律拒绝使用本机 Git。
- **连带与验证**：改 seam 契约要同步两个 Provider、`workspace.git*` 的 schema 与 rpc-map、客户端注入面与文案；新增或调整克隆参数时同步 `packages/host/apiproxy/README.md`、两个 Git 包 README 与用户指南。定向运行 `pnpm exec vitest run packages/git/git-local/tests packages/host/apiproxy/tests/api-proxy-workspace.spec.ts packages/client/ui-workspace/tests`，可见界面再跑 `pnpm run test:gui`。克隆用例用 `git http-backend` 起真实智能 HTTP 远端，不要用替身替代协议往返。

## 设置界面与凭据

- **路线**：`packages/client/ui-settings/src/client/index.ts`/`settings-mirror.ts` 持有唯一的 `settings.describe` 镜像与设置 slot；`packages/client/ui-settings-general/src/client/SettingsRoot.tsx` 持有独立的全视口设置页面、左侧导航、返回控件及引导步骤协调；`packages/client/ui-settings-models/src/client/ModelsSection.tsx`/`ProviderEditor.tsx` 持有模型分区的提供方列表与详情，`VisionSection.tsx` 占用独立的图片识别分区，`ModelsOnboardingDialog.tsx` 复用模型配置来选择可启动的默认模型；`packages/client/ui-settings-search/src/client/controller.ts`/`SearchSettingsSection.tsx` 持有搜索来源选择及各提供方的独立配置；`packages/client/ui-files/src/client/FilesSection.tsx` 展示只读分页文件列表。设置与凭据的 Host 协议在 `packages/host/apiproxy/src/api/settings.schema.ts`/`credentials.schema.ts`，持久设置和机密分别由 `packages/settings/settings-*` 与 `packages/credentials/credentials-*` 管；文件列表由 `packages/attachment/file-library/src/routes.ts` 独立提供。
- **MCP 连接**由 [ui-settings-plugins](../../packages/client/ui-settings-plugins/README.md#mcp-连接) 注册为分区 `mcp`。[连接行](../../packages/client/ui-settings-plugins/src/client/McpConnectionRow.tsx)展开工具列表，[运行状态](../../packages/client/ui-settings-plugins/src/client/mcp-runtime.ts)按 `mcp/connections-updated` 通知重读。设置与凭据写入归 [mcp-controller.ts](../../packages/client/ui-settings-plugins/src/client/mcp-controller.ts)，连接状态和测试请求走 [mcp-manager](../../packages/mcp/mcp-manager/README.md#连接状态与测试) 的回环通道，握手、工具发现与重连归 [mcp-client](../../packages/mcp/mcp-client/README.md#连接与工具发现)。调整时同步[用户指南](../user/guide/index.md#管理-mcp-连接)并验证三个包及 [Web 交互](../../apps/web/tests/plugin-config.e2e.ts)。
- **主题外观**：`packages/client/ui-theme/src/client/ThemeGallery.tsx` 是「主题外观」分区（id `appearance`）。七套内置主题随包提供（`src/themes/data/`：轴伊 2 套、参考 dsh-Go 的 5 套；`catalog.ts` 把 dsh-Go 的锚点色插值成 `--dsw-*` 令牌），全部声明 `auto`——浅色／深色两套令牌跟随系统配色；`client/theme-entries.ts` 把缩略图键换成内联 data URL。主题自带的底纹经 `ThemeRuntime` 稀释画布与侧栏令牌（66%）后由呈现器写进 `--dsh-theme-backdrop`/`-size`，`src/styles/backdrop.css` 铺在 body 画布上，所以对话页背景也跟着换；工具行图标用的是 `--dsw-alias-state-business-primary`，随主题品牌色一起变。选择写在 `ui-theme` 设置分节的 `preference`，首屏引导脚本按它和系统配色先铺一层画布底色；旧的内嵌预设 id 自动回落 `system`。外壳底部主题入口由 `ui-layout` 渲染并调用 `ctx.settingsPanel.open('appearance')`。`src/styles/` 仍是 `--dsw-*` 令牌与全局样式表的唯一来源。
- **技术与边界**：普通设置的模型分区使用三列变体，内置渠道出站由 `ModelsSection.tsx` 置于只读目录上方并由 `ChannelOutboundRow.tsx` 写入渠道分节；模型请求 User-Agent 是渠道级字段，由 `ProviderEditor.tsx` 写进渠道 profile（内置渠道不提供）；图片识别使用独立的普通分区；文件管理（`ui-files`）是直连回环 Host 路由的只读分区，不经设置 RPC；欢迎引导在单独的阻断式弹窗中呈现提供方与模型两列，已有可用默认模型直接完成，否则须取得可用提供方及至少一个目录模型并选择默认值才能开始。各 UI 行从共享镜像派生作用域，机密配置只传引用，真实值归 Credentials Provider；详见 [ui-settings](../../packages/client/ui-settings/README.md)、[ui-settings-models](../../packages/client/ui-settings-models/README.md) 及所属 Provider README。
- **渠道与模型**：设置和欢迎引导共用 `ProviderEditor.tsx`、`ModelListEditor.tsx`；`CustomProviderCard.tsx` 是唯一新增表单，不选渠道类型，新路由写入 `llm-pi-ai.providers`。`llm-deepseek` 在升级时将旧渠道与完成标记一并写入通用设置；保存成功后由 `llm-pi-ai` 接管同 ID 路由，失败则保留旧适配器；pi-ai 模型用 `models[].api` 或 `modelOverrides.<模型 ID>.api`。思考档位按模型声明解析，协议变更只改变发送方式；清除协议覆盖后恢复继承，只有 Free 的协议固定且不展示。新会话默认 Agent 模式仍写入 `packages/preset/agent-presets` 的 `modelDefaults`，切换既有会话的模型不切模式。
- **连带与验证**：模型导航、欢迎引导或列布局变化时同步 `ui-settings-general`、`ui-settings-models` 与用户指南；搜索配置需同步 `ui-settings-search`、所属 Web 提供方和用户指南；搜索出站与模型渠道共用 `coding-proxy-pool` 的 `OutboundConfig`（直连／内置代理池／自定义代理），`pool` 模式按池自己的出站规则解析，因此改池规则要一并验证搜索请求路径；文件分区改动同步 `ui-files`、`file-library` 的列表协议与用户指南，并验证分页和同源拒绝；新 namespace 同步 schema、Host RPC、设置卡片和包 README；凭据字段不能只改表单，需验证来源及遮蔽拒绝。改主题目录时同步 `ui-theme` 的包 README、`NOTICE.md` 与用户指南：换缩略图后要重跑 `pnpm --filter coding-client-ui-theme gen:thumbnails`，改动配色后要看真实渲染（底纹是否透出、深浅两套是否都读得清）。定向运行 `pnpm exec vitest run packages/client/ui-settings/tests packages/client/ui-settings-general/tests packages/client/ui-settings-models/tests packages/client/ui-settings-search/tests packages/client/ui-theme/tests packages/host/apiproxy/tests/api-proxy-config.spec.ts`，可见界面再跑 `pnpm run test:gui`。

## ACP 外部执行渠道

- **路线**：[模型设置](../../packages/client/ui-settings-models/README.md#ACP-程序管理)通过 [ACP 管理服务](../../packages/acp/acp-manager/README.md)探测 CLI、安装和连接。[login.ts](../../packages/acp/acp-manager/src/login.ts)管理弹窗内的登录交互及本机登录状态。[profile.ts](../../packages/acp/acp-manager/src/profile.ts)选择本机默认、已有目录或应用独立配置。[connections.ts](../../packages/acp/acp-manager/src/connections.ts)分别管理 Codex 和 OpenCode 的握手及会话进程，[channel.ts](../../packages/acp/acp-manager/src/channel.ts)校验两份渠道记录。重启恢复目录，连接变动发出 `acp/channels-updated`。[API 网关](../../packages/host/apiproxy/README.md#外部执行渠道)把 `kind: "acp"` 分组交给设置和[会话模型菜单](../../packages/client/ui-model-selection/README.md)，用户在发送前选择的[执行目标](../../packages/core/agent/src/execution-target.ts)只写入当前会话。新会话继续使用原生默认模型。
- **管理与执行边界**：[主循环](../../packages/core/agent-loop/src/acp-turn.ts)复用 Agent、轮次和队列。[执行提供方](../../packages/acp/acp-execution/README.md)按 Agent 与目标隔离连接，管理服务在会话工作目录启动所选程序的独立进程，用 `acp/prompt` 的 `remoteSessionId` 恢复原线程。权限请求交给现有审批服务，只有本次获准才放行。外部正文经[对话节点](../../packages/client/ui-conversation/src/client/conversation-nodes/external-message.ts)按身份归并，不生成原生模型请求或本地工具调用。通信、独立的凭据配置计划、安装和代理解析见 [acp-client](../../packages/acp/acp-client/README.md)、[acp-profile](../../packages/acp/acp-profile/README.md)、[managed-install](../../packages/acp/managed-install/README.md) 和 [acp-outbound](../../packages/net/acp-outbound/README.md)。
- **连带与验证**：改渠道时同步管理服务、执行提供方、API 目录与事件转发、模型设置和会话选择。改外部执行时核对历史兼容性、持久化、审批及对话回放。定向运行 `pnpm exec vitest run packages/acp/acp-manager/tests packages/acp/acp-execution/tests packages/client/ui-settings-models/tests packages/client/ui-model-selection/tests`，用[渠道快照](../../apps/cli/tests/acp-channel.snapshot.ts)检查新会话默认值、重启续聊与断开后拒绝发送。核对双渠道并存、切换配置隔离历史、目录刷新和托管升级失败后旧连接仍然可用。改装配补 `pnpm run gen-code-map --check` 和 `pnpm run verify-cordis-config`，可见界面补 `pnpm run test:gui`。

## PPT 创作模式的工作台

- **路线**：`packages/client/runtime/src/client/contract/sessions.ts` 的会话摘要持有 `agentPreset` 与 `blank`；`packages/client/ui-ppt-workbench/src/client/index.ts` 只为当前已开始对话的 `ppt` 会话自动打开一个外部标签，不向工作台 `+` 菜单贡献入口。标签由 `packages/client/ui-open-in-app/src/client/sidebar-tab-service.ts` 按会话管理，面板控制器位于 `ui-ppt-workbench/src/client/controller.ts`。
- **数据与边界**：宿主 `packages/ppt/ppt-workbench/src/index.ts` 从本会话日志恢复最后打开的工程，读取指定目录不会聚焦、派生会话不继承选择；`ops.ts` 校验数组或单层 JSON 数组字符串、`element-patch.ts` 限定按元素种类可修改的字段，`store.ts` 检查版本并同步 `history.json`。`default-template.ts` 生成不自动配图的六页可编辑文字整稿，`source-design.ts` 和 `extract-template.ts` 将导入稿的可表达设计提取、正文泛化为用户模板，`import.ts` 的普通工程导入仍保留原文。`packages/ppt/tool-ppt/src/gallery-image.ts` 实现 `ppt_attach_gallery_image`（由 `src/index.ts` 注册），经[图像生成服务](../../packages/image/image-gen/README.md)仅从本次会话图库读取图片，经 PPT 宿主的 `upload` 调用 `store.ts` 校验 PNG／JPEG／GIF／WebP、8 MiB 上限及工程与媒体目录的符号链接边界（SVG 因同源脚本风险拒绝），再复制到工程 `media/`；图库、图片生成／编辑与可用性由 image-gen 拥有，PPT 只拥有工程媒体、页元素和版本。接入返回的 `source` 后仍要 `ppt_read` 取页与版本，再以 `ppt_edit` 插入图片；两步非原子，冲突可留下未引用媒体而不覆盖稿件。`routes.ts` 经已注入的连接服务检查本机同源请求，并只读提供默认整稿预览。面板可见时读取 `/api/ppt/state`，采用宿主当前工程快照并回执待处理的打开请求，不再次打开工程。`SlideSurface.tsx` 将元素／空白右键交给 `Stage.tsx` 管理画布菜单和聚焦后的键盘命令，并将表格单元格双击提交交给 `PptWorkbench.tsx` 转接控制器；后者也连接图片文件选择器。`controller.ts` 的剪贴板限于本会话同一工程、支持跨页粘贴，`clipboard.ts` 为粘贴元素生成新载荷并限制位置；图片上传后的编辑由宿主校验版本：`image-target.ts` 识别图片、矩形及其紧邻同尺寸的居中图片提示文字，`controller.ts` 通过 `replace_image` 原位替换，`ops.ts` 在一次修订中保留目标 id、几何与层级，并按需移除占位文字；普通文本不变。单元格提交按当前快照构造整表内容，属性面板仍可整表编辑。关闭标签后该会话不再自动弹出；切换其他会话不共享工程指针或标签。用户整稿模板由 `template-store.ts` 持久化；内置单页版式预览由 `builtin-templates.ts` 提供。
- **连带与验证**：默认新建、省略参数和设计提取联动 `model` 主题、Host 路由、`tool-ppt` 描述、Client 模板目录及 Inspector、用户指南；源图片和正文不能进入提取后的模板，原始导入仍保留原文。图库接入还须核对 `packages/ppt/tool-ppt/src/gallery-image.ts` 的同会话 ID 校验、`apps/cli/config/agent-presets/ppt/agent.cordis.yml` 的 image-gen 工具行、[图像生成路线](#图像生成与-ai-画布)的生图可用性、`ppt-workbench/src/store.ts` 的格式、8 MiB 与符号链接校验及 `ppt_edit` 冲突行为。运行 `pnpm exec vitest run packages/client/ui-ppt-workbench/tests packages/ppt/ppt-workbench/tests packages/ppt/tool-ppt/tests` 和 `pnpm run test:gui`，再用真实 Host 页面检查预览与交接。会话开始条件变化时另核对 `runtime` 的 `blank` 投影、`ui-open-in-app` 的标签去重与工作台显隐。

## 对话输入命令与视图

- **文件拖放路线**：整页拖放由 [ui-attachment](../../packages/client/ui-attachment/README.md) 按图片 MIME 分流；[ui-conversation](../../packages/client/ui-conversation/README.md) 的输入栏保留图片附件准入，其他文件经 [open-in-app](../../packages/host/open-in-app/README.md) 同源路由交给 [file-library](../../packages/attachment/file-library/README.md) 保存到全局受管理目录，再把完整绝对路径作为文件引用保存。图片输入在 Host 准入后另存一份到文件库，复制成功后同一条 `user/message` 在图片块之前写入本机路径与固有元数据（`<path>`／`<type>`／`<content>`），随会话日志持久化，让模型后续按路径回看原件；已挂载文件库却复制失败时整条 prompt 以 `FILE_LIBRARY_SAVE_FAILED` 拒绝并保留草稿，未挂载文件库的组合不复制也不写说明，远程工作区也不把这条本机路径当作远端路径。无工作区会话的上传、输入图片、生成图片和 PPT 导出会由外侧 [ui-files](../../packages/client/ui-files/README.md) 页面按 `scope=unscoped` 集中展示。`contract/staged-file-mention.ts` 识别受管理上传路径并从持久草稿恢复引用，`skeleton/InputBar.tsx` 与 `chat/MessageItem.tsx` 显示安全保存名，`chat/conversation-anchors.ts` 和 `queue/QueueDock.tsx` 将其投影到预览；模型提交、复制和会话日志仍用完整路径。文件库为上传保留持久元数据；Host 对非法文件名字符的替换及截断意味着路径与记录的 `name` 都只保留安全保存名，不能无损还原任意原名。剪贴板文件沿用图片分流；不支持解析的文件仍可保存路径，远端工作区拒绝暂存。更改此链路时一并检查 Host 来源与路径校验、草稿提交时序、PPT 工具读取限制，并以含空格文件名、重挂载、命令提交与消息回放的测试及真实页面拖放验证。
- **文件库存储**：`packages/attachment/file-library/src/index.ts` 把本机上传写入已解析的 `CODING_HOME/files/uploads`（默认 `~/.coding/files/uploads`），生成图片副本写入 `files/generated`，PPT 导出副本写入 `files/exports`；`src/spec.ts` 的元数据领域由装配层路由至 `files.sqlite`。记录按 Workspace 注册表自动保存 `workspaceId`，未分组会话不带归属，可按会话、工作区或未分组范围过滤。列表路由只返回记录的相对路径，不暴露本机绝对路径；磁盘与 SQLite 没有跨介质原子提交，需核对失败清理和重启读取。

- **路线**：`packages/client/ui-conversation/src/client/apply.ts` 声明对话座位，`input/hub.ts` 与 `skeleton/InputBar.tsx` 管每会话输入；`packages/client/ui-input-trigger/src/client/controller.ts` 管内联触发，`packages/client/ui-commands/src/client/service.ts` 管命令目录与弹层；`packages/client/ui-tool/src/client/apply.ts` 注册工具行，`packages/client/ui-trajectory/src/client/index.ts` 注册轨迹视图。
- **空态入口路线**：[`ConversationRoot.tsx`](../../packages/client/ui-conversation/src/client/skeleton/ConversationRoot.tsx) 仅在没有会话或空白会话的 Hero 渲染根作用域 `conversation.hero.mode`；[`hero-mode.ts`](../../packages/client/ui-conversation/src/client/contract/hero-mode.ts) 定义 owner 的 `mode: work | conversation`、`busy`、`onPick` 与 `id`，[`slots.ts`](../../packages/client/ui-conversation/src/client/contract/slots.ts) 声明 slot。[`hero-selection.ts`](../../packages/client/ui-conversation/src/client/skeleton/hero-selection.ts) 持有页内模式、忙碌和失败状态；对话方式不渲染 Agent 预设选择器、工作区或 Git 入口，直接使用对话模式，呈现与侧栏范围单向同步交给 [ui-workspace](#侧栏工作区与目录选择)。
- **常驻壳身份**：[`apply.ts`](../../packages/client/ui-conversation/src/client/apply.ts) 为 `conversation` 与 `conversation.composer.bar` 显式设置 `sessionIdentity: 'entry'`，跨会话保留根壳、输入栏及页内交接状态，框架数据仍绑定当前会话；其他 `session-maybe` slot 沿用默认重挂规则。通用契约由 [ui-slots](../../packages/client/ui-slots/README.md) 和 [ui-renderer](../../packages/client/ui-renderer/README.md) 持有。
- **标准对话准备**：[`blank-selection.ts`](../../packages/client/ui-conversation/src/client/input/blank-selection.ts) 取得未分组目标后，在导航权检查之间等待 `conversation/prepare-standalone(targetId)`，成功后才迁移输入并打开；工作分支不触发该事件。[ui-agent-preset](../../packages/client/ui-agent-preset/README.md) 的 [`index.ts`](../../packages/client/ui-agent-preset/src/client/index.ts) 接收事件，由 [`seat-store.ts`](../../packages/client/ui-agent-preset/src/client/seat-store.ts) 清除暂存选择、等待旧应用结束，再为目标选择 `standard` 并更新会话摘要，不写全局默认、不改来源工作会话；空名单部署沿用 Host 组装，失败不开放目标输入。验收旧暂存／旧应用竞态、非标准默认、复用目标、来源会话与默认不变、准备失败重试及导航失效。
- **草稿交接**：[`draft-transfer.ts`](../../packages/client/ui-conversation/src/client/input/draft-transfer.ts) 通过状态机粘贴事务重建目标引用，保留完整路径、来源与图片 id，不转移命令提交闭包；[`facade.ts`](../../packages/client/ui-conversation/src/client/input/facade.ts) 统一检查双端提交锁，并在镜像绑定时立即写入规范草稿，覆盖目标未挂载期间的交接。验收跨模式引用提交、切换后直接刷新、上传未结束时切换与菜单关闭，不以输入框显示文字代替持久检查。
- **消息发送与插队**：[`Session`](../../packages/client/runtime/src/client/sessions/session.ts) 持有本地首发回执，按载体生成的 `rpcId` 与 Host 交接。远端普通消息确认该会话的 SSH 连接可用后才提交，首发回执不等连接；连接失败由[输入区](../../packages/client/ui-conversation/README.md)保留草稿和原附件并提示重试。[`prompt-queue.ts`](../../packages/host/apiproxy/src/prompt-queue.ts) 投影已接纳队列及已领取项。`ChatView` 只呈现已开始发送的输入，仍在排队的项交给 `QueueDock`。验证要覆盖请求延迟、首步阻塞、失败保草稿，以及点击插队前后正文的区别。
- **空态选择时序**：[`blank-selection.ts`](../../packages/client/ui-conversation/src/client/input/blank-selection.ts) 从 Host 复用或创建工作区空白会话；未分组分支可复用已有空白会话，没有可复用空白时通过 Host HOME 新建。在仍拥有当前选择时才经 InputHub 迁移草稿／图片并打开结果；新选择、切换会话、新对话意图、打开独立主内容页或卸载会撤回旧请求的导航与输入迁移权，不删除 Host 已创建的会话。请求级会话与页面订阅记录离开事实，即使切回原会话或关闭独立页也不恢复旧请求的权限；设置浮层不在此取消范围。失败保留输入，顶部与工作区选择由会话壳显示共享 Toast；菜单无项目操作复用 owner 动作，错误留在选择器弹窗，关闭后可重选原入口。
- **技术与边界**：输入和视图通过 slot/领域注册表组合，持久事件仍由 Session/Host 拥有；工具卡片、轨迹、命令 UI 不往 runtime 增加中央事件 switch。参见 [ui-conversation](../../packages/client/ui-conversation/README.md)、[ui-commands](../../packages/client/ui-commands/README.md) 与 [ui-trajectory](../../packages/client/ui-trajectory/README.md)。
- **后台任务与子代理回执**：[`tool-action-title.ts`](../../packages/core/tools/src/tool-action-title.ts) 提供受控动作标题、启动任务身份与状态回执；[`ToolCallTree.tsx`](../../packages/client/ui-tool/src/client/tool/ToolCallTree.tsx) 仅从同会话已加载工具节点关联后台启动说明，[`background-task-descriptions.ts`](../../packages/client/ui-trajectory/src/client/background-task-descriptions.ts) 从轨迹窗口的已结算记录（含子调用）关联说明。两条视图均不从原始输出推断任务或宣称子代理已读；改动时核对匹配身份、窗口缺失、异常回执、展开详情与对应包测试。
- **运行进度路线**：[`tool-status`](../../packages/session/tool-status/README.md) 持有 `set_status`、逐轮次进度事实与 `turnStatus` 投影；待办写入及轮次边界清除手动覆盖。`chat/ChatView.tsx` 通过标准投影按手动进度、进行中待办、活跃目标、随机短语选择，`chat/TurnStatus.tsx` 只负责一行展示与计时；[`progress-reminder`](../../packages/guard/progress-reminder/README.md) 引导适时更新。定向测试与 `apps/web/tests/turn-status.e2e.ts` 覆盖实时接管、显式清除、轮次隔离、刷新恢复和无任务回退；不往 runtime 添加领域事件分发。
- **连带与验证**：改变输入提交要核对 `packages/client/runtime` 的 Session 与 Host RPC；改变持久 Chat 行须更新 `ConversationNodeDefinition` 和 keyed renderer；改模型可见内容还要核对 session 事件与 snapshot。定向运行 `pnpm exec vitest run packages/client/ui-conversation/tests packages/client/ui-commands/tests packages/client/ui-input-trigger/tests packages/client/ui-tool/tests packages/client/ui-trajectory/tests`，可见输出再跑 keyless `DSH_SNAPSHOT=replay pnpm run test:web`。

## 笔记目录

- **Word 与 Excel**：[笔记页](../../packages/client/ui-notes/README.md)管理 `.codingword` 与 `.codingexcel` 的创建、导入和标签，经 `notes.document.office` 挂载 [ui-office](../../packages/client/ui-office/src/client/index.ts) 的开源 Univer 编辑器，不进入 Markdown 草稿。[文件库](../subsystems/attachment.md#word-与-excel-文档快照)持有 `/api/notes/office/{create,import,read,save,export}`、本地格式转换及版本化写入；编辑器与[笔记助手](../../packages/notes/tool-notes-tabs/README.md#办公笔记操作)共用文件库的快照和路径校验。新建、导入、编辑、助手改写和可读的导出文件见 [Web 实装用例](../../apps/web/tests/notes-office.e2e.ts)；旧版本的保存与导出拒绝路径见[文件库用例](../../packages/attachment/file-library/tests/office-notes.spec.ts)。

- **思维导图**：[笔记页](../../packages/client/ui-notes/README.md)管理 `.codingmindmap` 的新建、导入和标签，通过 `notes.document.mindmap` 挂载 [ui-mindmap](../../packages/client/ui-mindmap/README.md)。浏览器调用文件库的 `/api/notes/mindmap/{create,import,read,edit}`；[文件库](../../packages/attachment/file-library/src/mindmap-notes.ts)持有格式校验与导入，将结构化写入与笔记目录移动、改名、删除串行化，HTTP 版本冲突返回 `409`，不覆盖现有内容。[笔记预设工具](../../packages/notes/tool-notes-tabs/README.md)通过同一服务读写，只有经校验的唯一活动标签可供无路径读取。[Web 导图用例](../../apps/web/tests/notes-mindmap.e2e.ts)覆盖两种导入、标签恢复和助手修改后画布更新；文件与权限边界由文件库及工具测试覆盖。

- **流程图**：[笔记页](../../packages/client/ui-notes/README.md)管理 `.codingflowchart` 的新建与标签，通过 `notes.document.flowchart` 挂载 [ui-flowchart](../../packages/client/ui-flowchart/README.md)。浏览器调用文件库的 `/api/notes/flowchart/{create,read,save}`；[文件库](../../packages/attachment/file-library/src/flowchart-notes.ts)持有单页 draw.io XML 的准入校验、版本化写入，并将结构化写入与笔记目录移动、改名、删除串行化，HTTP 版本冲突返回 `409`。[笔记预设工具](../../packages/notes/tool-notes-tabs/README.md#流程图操作)的 `notes_flowchart` 读取同一 XML 的节点／连线投影并提交有限编辑，只有经校验的唯一活动标签可供无路径读取。[编辑器](../../packages/client/ui-flowchart/src/client/FlowchartEditor.tsx)从 Web 产物的 `/drawio/index.html` 加载同源画布，负责 iframe 消息来源校验、初始化与文档加载超时重试、自动保存和冲突提示。保存成功仅更新版本与状态。文件库拒绝多页、非法结构和超限内容。验证时覆盖离线打开、保存后画布保持原位、冲突保留本地改动，以及[助手写入后的画布恢复与目录操作](../../apps/web/tests/notes-flowchart.e2e.ts)。

- **标签与正文**：`NotesPage.tsx` 协调目录、`NotesTabs.tsx` 顶栏和 `NotesDocument.tsx` 内容容器；`useNoteDraft.ts` 只持有活动 Markdown 草稿，切换或关闭前保存，冲突时保留原文。`notes-ui-store.ts` 按会话记住标签顺序、活动路径和展开目录，首次目录加载过滤消失的路径，文件或目录重命名、移动或删除同步标签。Markdown 正文从文件库读取，幻灯片（`.codingppt` 工程目录）通过 `notes.document.ppt` 子 slot 复用工作台。新建与导入幻灯片分别由 `/api/ppt/notes/create`、`/api/ppt/notes/import` 在 notes 根目录建出工程目录并写入内容，客户端随后按目录 `open` 跟随该工程；目录本身由文件库准入，工程文件由 PPT 宿主持有，Markdown 草稿不经 PPT 路由。助手标签工具只读取经过同源会话发布的实时标签事实，不能从目录树推断已打开文件；同时只在 notes 预设添加 PPT 工具。验收要覆盖新建文件、原文件外部改动与导入损失、助手路径完整性和刷新恢复。
- **连带与验收**：修改标签状态、草稿切换或正文布局时同步 [ui-notes 说明](../../packages/client/ui-notes/README.md)、[用户指南](../user/guide/index.md#笔记)及组件测试，核对切换／关闭、冲突、目录改名／移动／删除、跨页恢复和窄屏焦点；服务端文件边界与助手接线由各自所有者维护。
- **目录界面**：[`NotesDirectory`](../../packages/client/ui-notes/src/client/NotesDirectory.tsx)负责目录树、搜索、标题加号、行尾操作、右键菜单和原生拖拽落点。标题加号用共享 [`Menu`](../../packages/client/ui-primitives/README.md) 分列「新建」「导入」，行尾操作用 `SidebarRootItem.actions`。文件、普通目录与幻灯片工程可拖动，目录行中部移入、行边缘同级插入；搜索／创建时禁用，目录不能进入自身或后代。[`useNoteMove.ts`](../../packages/client/ui-notes/src/client/useNoteMove.ts) 在移动前保存活动 Markdown 草稿，成功后重映射标签、草稿、展开目录和写入检测路径，移动请求失败先刷新 Host 目录。目录组件只派发界面动作，创建、导入、改名、删除和移动由 `NotesPage` 协调。
- **路线**：`NoteNameDialog` 用笔记树提供新建位置选择，目录行和右键菜单预选所在目录；Markdown 新建经[文件库](../../packages/attachment/file-library/README.md)，幻灯片新建与导入经 `notesCreateSlide`／`notesImportSlide` → `/api/ppt/notes/create`／`/api/ppt/notes/import` → PPT 宿主的笔记工程目录服务。移动／排序由 `notesMove` → `POST /api/notes/move` → `FileLibrary.moveNote`／`NoteStore.moveNote` 处理；同目录只写顺序，跨目录保留名称且拒绝覆盖。文件库持有写入队列、真实父目录与权限校验、`.coding-notes-order.json` 及清单回退；HTTP 失败可能发生在磁盘移动之后，客户端必须刷新。删除仍由同一确认框发同源 `DELETE /api/notes/delete`；文件库检查根目录边界并删除笔记、目录或整个幻灯片工程目录，页面立即移除对应子树和打开的草稿。助手会话由 `navigation.ts` 选：`index.ts` 的 apply 订阅 `layout.page`，只在本次运行内记住笔记页显示过的会话，切走再回来接续它；没有这层记忆时取同目录的空白会话，没有就新建，让助手停在带历史列表的欢迎页，带历史的旧对话只在「最近对话」里手动接续。助手并排宽度属于根布局的 `pageAssistantWidth`，由 `AppFrame` 的 `assistant` 分隔条写入，笔记页不持有。
- **验证**：加号菜单需覆盖新建子项顺序、创建弹窗、独立导入和窄窗定位；共享菜单需覆盖同层焦点移动与键盘进入、退出子菜单。拖拽覆盖目录中部与行边缘、搜索／创建禁用、自身／后代、草稿保存失败和移动后 503 刷新；Host 覆盖同目录排序、跨目录、同名、符号链接、deck 父目录、深度／节点预算、清单回退和队列时序。保持笔记和目录使用同一确认流程，覆盖取消、非空目录、根目录与符号链接边界、保存与删除时序；跨页恢复要覆盖记住的笔记、已删除的笔记与新建会话从欢迎页开始三种情况；助手会话选择还要覆盖接续本次运行用过的对话、该对话已被删除、对话不在笔记目录与重开窗口后从欢迎页开始。共享侧栏改动还需检查文件管理与画图页不变。定向运行 `pnpm exec vitest run packages/client/ui-notes/tests packages/client/ui-primitives/tests/sidebar-root.client.spec.tsx packages/client/ui-primitives/tests/atoms.client.spec.tsx packages/attachment/file-library/tests packages/client/ui-layout/tests`，实装场景见 [Web 笔记用例](../../apps/web/tests/notes-page.e2e.ts)。

## 图像生成与 AI 画布

- **路线**：图片附件负责输入和持久字节；`packages/image/image-gen` 持有设置、提供方调用、比例尺寸表、会话图库／画布数据与包内灵感缩略图静态路由，`packages/image/tool-image-gen` 贡献按预设选择的模型工具。`packages/client/ui-image-gen` 在外层窄导航栏提供画图图标入口，工具结果可进入同会话画图工作台；主内容 `shell.page` 的「工作台／灵感／图库」子页切换位于页内 `SidebarRoot` 顶部的 `StudioTabs` 按钮组，收藏位于图库内；画廊打开时 `ui-layout` 用独立页覆盖整行，原对话侧栏与网格列宽保持挂载，页内 `SidebarRoot`（切换组 + 最近生成）承接同一折叠状态并在三个子页间保持挂载；工作台中央以图片预览和本次结果为默认视图；比例、分辨率档位与生成质量并排，图生图最多使用十张参考图。本机参考图通过同会话 Host 路由经附件准入后用于图生图；976 条灵感案例使用随包附带的 320px WebP 缩略图，不直连第三方 CDN。选择画图模式不会触发首条对话，也不会自动打开画廊；点击入口才打开页面。
- **数据与边界**：配置由 `image-generation` 命名空间持有，凭据经独立引用解析；关闭、缺少地址或模型时服务端拒绝生成与编辑，不能仅禁用浏览器按钮。生成或编辑图片经附件服务准入后，由 [file-library](../../packages/attachment/file-library/README.md) 在 `files/generated` 登记独立副本，再归入所属会话图库；导入的参考图只归入会话附件与图库，不登记全局副本。原附件保持不可变，会话图库和画布仍由会话日志持有；浏览器路由复核连接可信度与会话身份，右侧画布的有界节点由同会话图库身份引用。画图预设只决定会话的工具与 persona，已开始的普通会话不在前端强行切换预设。
- **连带与验收**：改提供方请求或图库字段时核对附件准入、文件库副本、模型工具、Host 同源路由和 UI 投影；改图像模式时同步预设名单、Codex 工具名称和菜单快照。验证服务端缺配置拒绝、批量局部失败、跨会话取图拒绝、画布并发冲突、设置保存与回读、入口进入画廊和窄屏工作台布局；定向测试后运行 `pnpm run test:gui`、`DSH_SNAPSHOT=replay pnpm run test:web`。

## 模式与预设分发（agent preset）

- **路线**：随包模式是 `apps/cli/config/agent-presets/<id>/` 下的一个目录（`agent.cordis.yml`、`preset.yml`，可选 `skills/`），由 [`apps/cli/src/profile-boot.ts`](../../apps/cli/src/profile-boot.ts) 的 `SHIPPED_PRESET_ROOT` 作为 `agent-presets` 行的 `roots` 注入；[`packages/preset/agent-presets`](../../packages/preset/agent-presets/src/index.ts) 负责发现、常驻挂载与按会话切换（`list`／`resolve`／`mount`／`recompose`），模式名与描述的本地化在 [`locales.ts`](../../packages/client/ui-agent-preset/src/client/locales.ts)。`standard` 是功能完整的编码 Agent 面；`chat` 复制 `standard` 的全部工具行、只换 persona（对话入口的联网优先提示词），两边的工具面由 `web-agent-presets.e2e.ts` 的等值断言固定；`minimal` 与 `codex` 是自成一体的工具栏，`cordis`、`reverse`、`webclone` 与 `longrun` 复制 `standard` 的行再加本模式独有的行（`reverse` 挂 `coding-mcp-client` 与自带 `skills/`，`webclone` 只额外挂自带 `skills/`，`longrun` 加 `wait_agent` 并把委派深度收到 1）。
- **技术与边界**：预设只贡献「一个会话向宿主注册表添加什么」，发布服务的行必须落进 `isolate` realm，否则挂载被拒；注册表、沙箱与审批栈、持久化、模型路由留在宿主组合。子代理经 `composeFrom()` 加入父方已在运行的常驻组装，因此**同一个 persona 也作用于子代理**：写角色差异的提示词要按「被委派者」分支描述，不能假设只有顶层会话读到。MCP 服务器挂在 preset 平面，`mcp__rea__*` 工具因此只对命名该预设的会话可见；预设自带的技能目录经 `skill-filesystem` 的 `customSkillDirs` 发现，路径由 `baseUrl` 解析，随目录一起复制与安装。
- **进度提醒路线**：Web 组合关闭基础层全局 `progress-reminder`，非 Codex 预设按作用域挂载，Codex 不加载；无预设 headless 保留基础层提醒。`apps/cli/tests/codex-preset.spec.ts` 用真实 Loader 与循环验证连续工具调用、模式共存、派生继承和空白切换的隔离；状态工具和待办自动跟随独立保留。
- **新增模式的连带清单**：组装与 [`preset.yml`](../../apps/cli/config/agent-presets/standard/preset.yml)（`name`／`description`／`order`，order 决定选择器顺序）；[`locales.ts`](../../packages/client/ui-agent-preset/src/client/locales.ts) 的 `AgentPresetSettingsKey` 联合、`en`／`zh` 两份词典与 `BUILT_IN_PRESET_KEYS` 映射；[`locales.client.spec.ts`](../../packages/client/ui-agent-preset/tests/locales.client.spec.ts) 的 `it.each` 名单；[`web-agent-presets.e2e.ts`](../../apps/cli/tests/web-agent-presets.e2e.ts) 与 [`reverse-preset.spec.ts`](../../apps/cli/tests/reverse-preset.spec.ts) 的名单断言；名单快照一共四处，都按 order 列出每个随包模式的本地化名称与描述——选择菜单 [`agent-preset-selection/menu.expected.md`](../../apps/web/tests/snapshots/agent-preset-selection/menu.expected.md) 与设置里的预设分区 [`agent-preset-authoring/`](../../apps/web/tests/snapshots/agent-preset-authoring/section.expected.md) 的 `section`／`created`／`damaged` 三份；[用户指南](../user/guide/index.md)（逆向分析模式有独立一节，长线任务模式同样）；[`python/sdk-runtime/package.json`](../../python/sdk-runtime/package.json)——`verify-runtime-closure` 要求组装里出现的每个插件包都已在运行时依赖中。改 `reverse` 还要保持技能目录、`NOTICE.md` 来源说明与测试清单一致，并同步 `rea-tool-workflow` 技能里的 REA 版本路由。`webclone` 同理：技能目录改写自 MIT 许可的 ai-website-cloner-template，[`webclone-preset.spec.ts`](../../apps/cli/tests/webclone-preset.spec.ts) 固定了技能清单、与 `standard` 一致的行集合，以及 persona 必须自己承载的规则（授权、登录续期、截图验证、交付口径）。
- **验证**：`pnpm run gen-code-map` 重写 `map/wiring.md`（新目录会多一节，pre-commit 也会重跑）；定向运行 `pnpm exec vitest run apps/cli/tests/reverse-preset.spec.ts apps/cli/tests/<id>-preset.spec.ts packages/client/ui-agent-preset/tests`；组装改行后跑 `pnpm run verify-cordis-config`；改到本地化名称或描述时重录菜单快照 `DSH_SNAPSHOT=refresh pnpm run test:web`。

## packages/core/agent

- **拥有**：`Agent` handle 接口、活跃 agent 注册表 `AgentRegistry`（ctx 键 `agents`）、进程内 initiator 作用域（`withInitiator`/`requireInitiator`）、`agent/*` 实时事件词汇，以及经 `setFactory` 暴露的 `create`/`resume` 创建 API。
- **不拥有**：具体驱动器与创建事务（`packages/core/agent-loop`）；持久会话日志与 `SessionHeader`（`packages/core/session`）；subagent 委派传输（`packages/subagent/subagent-in-process-driver` 经工厂 API 消费）。
- **入口**：`packages/core/agent/src/index.ts`（默认导出 `AgentRegistry`；声明 `ctx.agents`、`ctx.agent` accessor 与 typert `agent` lookup）。
- **接线**：`packages/bundle/base/cordis.patch.yml` 的 `agent` 行；消费方 `packages/host/apiproxy/src/api-proxy.ts`、`packages/subagent/subagent-in-process-driver/src/index.ts`。
- **关键文件**：`packages/core/agent/src/index.ts`、`packages/core/agent/src/runtime-types.ts`、`packages/core/agent/src/dispatch.ts`。
- **改这里要同步**：`packages/core/agent-loop/src/agent.ts`（接口实现方）、`docs/subsystems/core.md` 的生成区块（`pnpm run gen-cordis-catalog`）、包 README。
- **不变量**：`enter` 强制 `agent.id === agent.session.id`，并发 prepare 只有一个能 enter；`agent/created` 与 `agent/disposed` 必须成对，创建分发期间请求的 detach 延后到分发退栈。
- **测试**：`pnpm exec vitest run packages/core/agent/tests`

## packages/core/agent-loop

- **拥有**：唯一具体驱动器 `ReactLoopAgent` 与 `AgentLoop` 服务（ctx 键 `agentLoop`），实现 `AgentFactory` 并在构造时 `ctx.agents.setFactory(this)`；创建/恢复的回滚事务、有序 teardown、配置驱动 agent 启动与 `agent-loop/config-start-failed`。
- **不拥有**：`Agent` 接口与注册表（`packages/core/agent`）；会话日志与派生历史（`packages/core/session`）；模型流式 seam（`packages/llm/llm`）；钩子、压缩、沙箱、subagent 等扩展行为（都是监听事件的插件）。
- **入口**：`packages/core/agent-loop/src/index.ts`（默认导出 `AgentLoop`，`static inject = ['agents','sessions','llm','tools','systemPrompt']`；Config 为 `maxParallelToolCalls` + `agents[]`）。
- **接线**：`packages/bundle/base/cordis.patch.yml` 的 `agent-loop` 行（`agents: []`，由上层 overlay 填充）；消费方 `packages/host/apiproxy/src/api-proxy.ts`、`packages/experimental/agent-team`。
- **关键文件**：`packages/core/agent-loop/src/index.ts`、`packages/core/agent-loop/src/agent.ts`、`packages/core/agent-loop/src/tool-calls.ts`。
- **改这里要同步**：`docs/subsystems/core.md` 的生成区块、`docs/architecture.md` 的轮次流程、`packages/core/agent-loop/tests/` 下以行为命名的 spec。
- **不变量**：每个成功 provider 调用恰好追加一个 `assistant/message` 完成锚点（含无内容与 max-tokens 调用）；teardown 顺序固定为停机排空 → `scope.dispose` → detach agent → detach session；setup 只组合不驱动。
- **测试**：`pnpm exec vitest run packages/core/agent-loop/tests`

## packages/core/session

- **拥有**：仅追加的 `SessionEvent` 日志、内存存储 `SessionStore`（ctx 键 `sessions`）、`Session`（`append`/`deriveMessages`/`surface`/`firstLiveSeq`）、`SessionEventMap` 与 `SessionHeader` 类型所有权、surface 投影、请求头重建。
- **不拥有**：持久化（Service Definition 在 `packages/session/session-persistence`，后端在同级包）；事件目录是生成文档（`scripts/gen-persistence-catalog.ts`），不手工编辑。
- **入口**：`packages/core/session/src/index.ts`（默认导出 `SessionStore`；声明 `ctx.sessions` 与 `session/created|disposed|event|flush`）。
- **接线**：`packages/bundle/base/cordis.patch.yml` 的 `session` 行；被 `packages/core/agent-loop/src/index.ts`、`packages/session/session-persistence-jsonl/src/index.ts`、`packages/core/tools/src/index.ts` 消费。
- **关键文件**：`packages/core/session/src/index.ts`、`packages/core/session/src/surface.ts`、`packages/core/session/src/types.ts`。
- **改这里要同步**：`packages/core/session/src/known-event-types.ts` 与 `docs/persistence-catalog.md`（`pnpm run gen-persistence-catalog`）、各持久化后端、`packages/core/agent-loop`（派生历史的头号消费方）。
- **不变量**：`seq = log.length` 全程连续；模型可见即已记录——新增模型可见输入必须扩展 `SessionEventMap` 并能从日志渲染；derived cache 随 surface `replace` 整体重建，没有原始日志回退。
- **测试**：`pnpm exec vitest run packages/core/session/tests`

## packages/core/tools

- **拥有**：`ToolRuntime`（ctx 键 `tools`）注册表与作用域遮蔽（`presentAs`/`restrict`）、呈现模式（Config `mode: native|code|both`）、执行流水线 `tools/pre-execute` → guard → `tools/execute` → `tools/post-execute` → `finalizeContent` → `tools/result`、`defineTool` 与 JSON Schema 校验、code-mode 的 `run_code` 传输。
- **不拥有**：具体工具实现（各 `tool-*` 插件）；审批 seam（`packages/interaction/user-approval`，经 `ctx.get('approval')` 可选）；code runtime 执行（`packages/code-runtime/*`）；持久 `tool/result` 会话事件（由 agent-loop 追加）。
- **入口**：`packages/core/tools/src/index.ts`（默认导出 `ToolRuntime`，`static inject = ['systemPrompt']`）。
- **接线**：`packages/bundle/base/cordis.patch.yml` 的 `tools` 行；消费方 `packages/core/agent-loop/src/tool-calls.ts` 与全部 `tool-*` 插件。
- **关键文件**：`packages/core/tools/src/index.ts`、`packages/core/tools/src/schema.ts`、`packages/core/tools/src/code-mode.ts`。
- **操作说明的连带与验收**：`ToolRuntime.schemaOf` 只给缺少友好逐次说明且动作不能静态描述的原生与 Code Mode 工具 schema 注入可选 `summary`；已有 `description`、任务标题、嵌套描述的工具复用业务字段，等待、列表、截图和用户提问使用静态说明或自身状态，`render_ui` 使用 `spec.title` 和静态状态，`structured_output` 和 MCP 工具保留业务 `summary`，这些工具均不注入。[`display-description.ts`](../../packages/core/tools/src/display-description.ts) 校验并剥离被注入的展示字段，分类、策略、工具主体和 Host 呈现器使用业务参数，agent loop 与 Code Mode 子调用的会话事件保留原始参数以供重放。[`tool-action-title.ts`](../../packages/core/tools/src/tool-action-title.ts) 为 [Chat 工具行](../../packages/client/ui-tool/README.md)与[轨迹视图](../../packages/client/ui-trajectory/README.md)共用第一方动作标题及缺省对象提取：`apply_patch` 读取文件段目标，不在折叠行显示补丁正文；适用的新调用优先 `summary`，普通工具的旧日志兼容 `display_description`。[GenUI 工具行](../../packages/genui/genui/README.md)不读取新 `summary`，仅已结算旧日志可回放 `display_description`。轨迹的显式 Payload 保留原始输入。验证选择性原生／Code Mode schema、业务字段隔离、历史回放、GenUI 工具行及 Payload。
- **改这里要同步**：`docs/tool-catalog.md`（`pnpm run gen-tool-catalog`）、`docs/tool-execution-pipeline.md`、`docs/subsystems/tools.md` 的生成区块。
- **不变量**：waterfall 监听器必须调用 `next`；guard 拒绝是单调终局，后续 waterfall 不能翻案；保留名 `run_code` 不能被注册、遮蔽或移除。
- **测试**：`pnpm exec vitest run packages/core/tools/tests`

## packages/core/scope

- **拥有**：作用域注册原语库（无 ctx 键、非服务）：`createScope`/`scopeOf`/`scopeTarget`/`bindScopeParent`/`scopeChainOf`/`isScopeCarrier` 与 `Scoped<T>` brand；共享分层存储 `ScopeLayer`/`ScopedLayers`；可选 `./invariant` 配套入口。
- **不拥有**：任何具体作用域语义——agent 作用域的创建在 `packages/core/agent-loop/src/agent.ts`，各服务的 scoped 表层由 `packages/core/tools`、`packages/core/system-prompt`、`packages/core/session` 各自实现。它明确不是权限或沙箱边界。
- **入口**：`packages/core/scope/src/index.ts`（纯库导出，无默认导出、不注册 ctx 键）。
- **接线**：不在任何 `cordis.patch.yml` 中装配，作为 workspace 依赖被 `packages/core/agent`、`packages/core/session`、`packages/core/tools`、`packages/core/system-prompt` 直接导入。
- **关键文件**：`packages/core/scope/src/index.ts`、`packages/core/scope/src/store.ts`、`packages/core/scope/src/invariant.ts`。
- **改这里要同步**：`packages/core/scope/src/scoped-events.generated.ts`（`pnpm run gen-scoped-events`）、全部实现 `ScopeLayer` 或使用 `scopeTarget` 的包。
- **不变量**：带作用域的事件分发必须携带 `scopeTarget` 构造的载体，且载体键与 payload 主体严格相等；父链只绑定一次、rebind 仅经返回的句柄、拒绝闭环；注册视图沿链向下继承，事件放行沿链向上扩展，反向永不成立。
- **测试**：`pnpm exec vitest run packages/core/scope/tests`

## packages/llm/llm-deepseek

- **拥有**：`deepseek-official` 兼容路由的 `DeepSeekAdapter`、渠道配置与每请求解析的凭据和出站、模型目录与推理默认值、图片处理与错误映射。Chat Completions 保留 DeepSeek 原生编码和 SSE 解码；显式选择 Responses 或 Messages 时使用通用协议实现。
- **不拥有**：`LlmRuntime`／`ctx.llm` 与 `StreamChunk`（`packages/llm/llm`）；重试执行（`packages/llm/llm-retry`）；新建渠道和 pi-ai 目录路由（[llm-pi-ai](../../packages/llm/llm-pi-ai/README.md)）。
- **入口**：`packages/llm/llm-deepseek/src/index.ts`（函数插件：`name`/`inject = ['llm']`/`Config`/`apply`）。
- **接线**：`packages/bundle/base/cordis.patch.yml` 的 `llm-deepseek` 行；与 pi-ai 共用 `registerChannels` 管理注册、`streamChannelRequest` 管理流生命周期、`queryModelListing` 查询 OpenAI 兼容模型清单。存量 DeepSeek 清单地址仍按原规则生成，不受对话协议限制。
- **关键文件**：`packages/llm/llm-deepseek/src/` 下的 `index.ts`、`adapter.ts`、`sse.ts`、`protocol.ts`（通用协议）与 `discovery.ts`（清单地址兼容）。
- **改这里要同步**：包 README、[模型渠道用户指南](../user/guide/providers.md)、`docs/config-catalog.md`（`pnpm run gen-config-catalog`）、`tests/adapter.spec.ts` 与 `tests/mock-server.ts`。
- **不变量**：保留 `deepseek-official`、`llm-deepseek`、凭据引用、模型 ID 与出站设置，早期会话无需迁移。连接与凭据取自同一份设置快照，被拒的设置不生效；模型协议优先于渠道，均未设置时走原生 Chat Completions。显示名称或重试策略变化时原地更新注册，重复注册同一路由抛 `LlmError('DUPLICATE_ADAPTER')`。
- **测试**：`pnpm exec vitest run packages/llm/llm-deepseek/tests`

## packages/session/session-persistence-jsonl

- **拥有**：JSONL 物理存储后端：每会话一个仅追加 `.jsonl.zstd`（或 `.jsonl`）文件、项目/会话目录布局与 id 转义、Zstandard frame 编解码、撕裂尾部截断修复、Windows 原子发布。它是 session-persistence seam 的 Provider。
- **不拥有**：`SessionHeader`/`SessionEvent` 类型（`packages/core/session`）；写协调、批处理窗口、恢复与接管生命周期（`packages/session/session-persistence`）；SQLite 后端（`packages/session/session-persistence-sqlite`）。
- **入口**：`packages/session/session-persistence-jsonl/src/index.ts`（默认导出 `JsonlSessionPersistence`，`static inject = ['sessions']`；Config 的 `root` 必填无默认）。
- **接线**：`packages/bundle/base/cordis.patch.yml` 的 `session-persistence-jsonl` 行；消费方是 `packages/core/agent-loop/src/index.ts` 的 resume 路径与 `packages/host/apiproxy`。
- **关键文件**：`packages/session/session-persistence-jsonl/src/index.ts`、`packages/session/session-persistence-jsonl/src/format.ts`、`packages/session/session-persistence-jsonl/src/zstd.ts`。
- **改这里要同步**：`packages/session/session-persistence/src/coordinator.ts`（共享生命周期约定）、`packages/core/session/src/chunk-rows.ts`、包 README 与 `tests/zstd.compat.spec.ts`。
- **不变量**：仅追加——已 flush 事件绝不重写，`append` 首 seq 必须等于已存储的 next-seq；一个 root 只属于一种编码，相反 suffix 与平铺布局直接拒绝；header id 必须等于请求 id。
- **测试**：`pnpm exec vitest run packages/session/session-persistence-jsonl/tests`

## packages/bundle/web-app

- **拥有**：浏览器表层的组合包：`cordis.patch.yml`（叠加在 dsh-base 之上的 host 行覆盖/禁用 + `dsh.client` 浏览器插件名录）与 `web-runtime` 粘合插件（解析已构建前端 dist、`webRuntime` 服务、URL 打印与浏览器交接、Harness 源码定位）。
- **不拥有**：基础行（persona 基线、tools、session 层）由 `packages/bundle/base` 拥有，本包只覆盖或禁用；前端 dist 构建属于 `apps/web`；headless 表层属于 `packages/bundle/headless`。
- **入口**：`packages/bundle/web-app/src/index.ts`（`name = 'web-app'`，提供 `webRuntime`）；`packages/bundle/web-app/src/startup.ts`（解析 `--host/--port/--trusted-host/--no-open`）。
- **接线**：`apps/cli/src/profile-boot.ts` 按 `dsh.profile.bundles` 顺序叠加本包 patch；`dsh web` 别名在 `apps/cli/src/args.ts`。
- **关键文件**：`packages/bundle/web-app/cordis.patch.yml`、`packages/bundle/web-app/src/index.ts`、`packages/bundle/web-app/src/managed-host.ts`。
- **改这里要同步**：新增 client 插件要同时改三处——`tsconfig.client.json` 的 references、`cordis.patch.yml` 的 `dsh.client` 行、`packages/bundle/web-app/package.json` 的依赖；改装配后 `pnpm run gen-code-map`。
- **不变量**：patch 行整体替换目标行的 `config`，每行必须重述自己拥有的全部键；Web 表层把 agent 面行（`tool-bash`/`tool-fs`/`tool-subagent` 等）显式 `disabled: true` 而不是删除，防止 base 重排时静默复现。
- **测试**：`pnpm exec vitest run packages/bundle/web-app/tests`

## packages/extensions/cordis-client-runner

- **拥有**：动态双半插件包的浏览器半：把定义源码变成活的浏览器插件（`evaluateClientHalf` → guard 门面 → 模块表 → loader entry）、run 编排（`CordisRunOrchestrator`），以及 `ctx.dynamicCordisRunner`（`CordisRunnerFace`）。
- **不拥有**：host 半（定义留存、request-run 事件、guard 白名单正本）属于 `packages/extensions/cordis-host-runner`；wire 契约属于 `packages/api/remotes`；运行面板 UI 属于 `packages/extensions/ui-cordis`。
- **入口**：`packages/extensions/cordis-client-runner/src/client/index.ts`（`inject` 含 `remote.dynamicCordisRunner`）；node 半 `src/index.ts` 是空 apply，只让行出现在 host Loader。
- **接线**：`packages/bundle/web-app/cordis.patch.yml` 的 `cordis-client-runner` 行。
- **关键文件**：`packages/extensions/cordis-client-runner/src/client/runtime.ts`、`packages/extensions/cordis-client-runner/src/client/guard.ts`、`packages/extensions/cordis-client-runner/src/client/orchestrator.ts`。
- **改这里要同步**：guard 白名单是 `packages/extensions/cordis-host-runner/src/guard.ts` 的手抄孪生，两边必须同时改；wire 字段改动走 `packages/api/remotes`；`src/client/slot-catalog.ts` 与 `api-catalog.ts` 是生成物。
- **不变量**：激活时什么都不装，只有一页回答过一次 run 请求或用户主动发起才装载；渲染期失败通道纯事后诊断，绝不触碰 run 的最终回答，`renderFailures` 是页面本地事实。
- **测试**：`pnpm exec vitest run packages/extensions/cordis-client-runner/tests`

## packages/client/ui-layout

- **拥有**：浏览器窗口外壳与内层面板几何：唯一的 `root` entry（`WindowShell`）固定包裹 `AppFrame`，根注册声明 `sidebar`/`conversation`/`details`/`workbench`/`workbench.bottom`/`shell.navigation.entry`/`shell.settings`/`shell.overlay`/`shell.page` 子 slot，外层窄导航中部渲染 `shell.navigation.entry`，底部依次渲染全端唯一的侧栏开关、主题按钮和由 `shell.settings` 提供的设置入口；主题按钮通过 root inject 的 `hooks.theme` 绑定 `useTheme`，读取 `preference` 和 `active.colorScheme`，动作回调调用 `ctx.theme.setTheme`，本包还持有工作区偏好与会话覆盖的布局 store、`ctx.layout`，以及把 `ctx.theme` 快照投影到 DOM 的 `ThemePresenter`。
- **不拥有**：主题偏好、解析与持久化属于 [ui-theme](../../packages/client/ui-theme/README.md)；工作台内容（文件树/预览/终端）属于 `packages/client/ui-open-in-app`；`conversation` 座位的占用者是 `packages/client/ui-conversation`；设置触发控件与设置页由 [ui-settings-general](../../packages/client/ui-settings-general/README.md) 占用 `shell.settings` 提供，画图图标入口由 [ui-image-gen](../../packages/client/ui-image-gen/README.md) 占用 `shell.navigation.entry` 提供。
- **入口**：[`src/client/index.ts`](../../packages/client/ui-layout/src/client/index.ts)（`ctx.slots.register({ name: 'root', children, store: createLayoutStore, inject }, WindowShell)` 并 `ctx.reflect.provide('layout', layout)`）；node 半是空 apply。
- **接线**：`packages/bundle/web-app/cordis.patch.yml` 的 `ui-layout` 行；`'root'` slot 本体由 `packages/client/runtime/src/client/slots.ts` 预置，禁止第二者注册 root。
- **关键文件**：[`index.ts`](../../packages/client/ui-layout/src/client/index.ts)、[`WindowShell.tsx`](../../packages/client/ui-layout/src/client/WindowShell.tsx)、[`WindowShell.module.css`](../../packages/client/ui-layout/src/client/WindowShell.module.css)、[`AppFrame.tsx`](../../packages/client/ui-layout/src/client/AppFrame.tsx)、[`service.ts`](../../packages/client/ui-layout/src/client/service.ts)、[`stores.ts`](../../packages/client/ui-layout/src/client/stores.ts)。
- **改这里要同步**：工作台显隐动作需核对 `ui-open-in-app` 的定向会话 id，所有新对话入口需先调用 `beginNewConversation()`；新增或改座位还要同步 `SlotMap` 声明、根注册的 `children` 表、`PropsRenderSlots` 键集、各占用包与 README 的 slot 表。`shell.page` 的侧栏 owner 或跨页面返回会话改动要同步 `ui-files`、`ui-image-gen`、`ui-primitives` 的 `SidebarRoot`、对话 `ui-sidebar` 和用户指南；宽度与折叠来自同一个 root store，原对话 id 仅记录于临时页面路由，页面不另存业务状态。窗口几何或安全区变化需核对 `apps/desktop-electron/src/window.ts` 的桌面开关样式注入、`ui-sidebar`、`ui-workspace` 与 `ui-primitives` 的页内按钮可见性，设置入口变化需核对 `ui-settings-general`；同步[包说明](../../packages/client/ui-layout/README.md#布局行为)、[页面层级](../../packages/client/UI_DESIGN.md#页面层级)与[用户指南](../user/guide/index.md)。
- **不变量**：`WindowShell` 不新增 store 或业务状态，`shell.settings` 的 owner 为 `wide: boolean`，外层固定传 `false`，不随内层侧栏折叠变化；主题切换只在当前窗口记录何时回到 `system`，刷新只恢复设置里的主题偏好，详见[主题切换](../../packages/client/ui-layout/README.md#主题切换)；侧栏开关在所有端都只在外层导航底部，页内（对话区头、图标轨、页内侧栏）不渲染第二枚；`AppFrame` 按内层实际可用宽高求解；外壳不设独立顶栏，两张卡片四边各留 8px 窗口底色、顶部与底部同样不贴窗口上沿，原生安全区只占窄导航列顶部作为交通灯留白与窗口拖拽垫片，并原样传给内层各自避让，Web 不预留原生按钮安全区；窄导航列是带外框的独立卡片，宽度取桌面注入的 `--app-rail-inline-size`，与右侧圆角工作区之间隔 8px 窗口底色。右栏开合与最大化按会话保存，新会话不继承；工作区只共享工作台尺寸和终端底栏。
- **工作台布局**：[`computeWorkbenchColumns`](../../packages/client/ui-layout/src/client/columns.ts) 扣除左侧栏后，为对话预留 400px，为工作台预留 640px 或手动设置的宽度。空间不足时 `AppFrame` 将工作台作为抽屉覆盖在原布局上，向 `workbench` 传入 `drawer: true`。空间恢复时自动并排。`showConversation` 在抽屉模式下收起工作台，只有手动最大化时才展开对话浮窗。
- **面板状态**：独立页助手宽度是 root store 的单一偏好 `pageAssistantWidth`，由 `columns.ts` 的 `computePageAssistant` 求解并只在 `dock` 呈现渲染 `assistant` 分隔条；正文 640px 优先于助手，放不下 400px 时改抽屉且不改写偏好。单独显示底栏时右列为零宽，关闭右侧工作台保留已显示的底栏；视觉关闭只做零尺寸加 `inert`，不卸载固定 React 树位置。
- **验证**：`pnpm exec vitest run packages/client/ui-layout/tests packages/client/ui-sidebar/tests packages/client/ui-settings-general/tests`；核对外层主页、中部入口与底部开关和设置的顺序、跨页恢复原对话、内层侧栏展开／收起与拖拽、常驻内层，以及 Web 无顶部占位与桌面原生安全区。可见界面改动补充 `pnpm run test:gui` 与 `DSH_SNAPSHOT=replay pnpm run test:web`。

## packages/client/ui-slots

- **拥有**：slot 注册表纯核心与槽类型设计：`SlotMap` 声明合并、`SlotCore`（唯一 `register` 组合 API + 加载时校验 + 卸载级联）、四 share props 类型家族、`renderer.ts` 的安装约定（`SlotRenderer`/`SlotRendererHost`）。零运行时依赖，只有 React 类型。
- **不拥有**：cordis Service 层（`ctx.slots`、fiber 生命周期、`'slots/changed'`、`slots.inject`）在 `packages/client/runtime/src/client/slots.ts`；渲染实现（outlets、`SessionProvider`、uSES 适配）在 `packages/client/ui-renderer`。
- **入口**：`packages/client/ui-slots/src/index.ts`（静态单面包：无 `dsh.client`、无 `./client` 导出；`SlotCore` 构造时预置 `'root'`）。
- **接线**：不进 `cordis.patch.yml` 名录，作为基线外部件由 `packages/client/web/src/platform.ts` 的 `PLATFORM_MODULES` 预种。
- **关键文件**：`packages/client/ui-slots/src/index.ts`、`packages/client/ui-slots/src/renderer.ts`、`packages/client/ui-slots/src/store.ts`。
- **改这里要同步**：`register` 语义改动要同步 `packages/client/runtime/src/client/slots.ts` 与 `packages/client/ui-renderer/src/client/index.ts`，以及各包的 `SlotMap` 声明。
- **不变量**：一个 slot 只有一个声明者——向未声明 slot 注册、重复声明子 slot、chain 缺 `select`、同一共享 handle 挂两个 scope 都在 `register` 时抛出；disposer 递归折叠它声明的全部子 slot。
- **测试**：`pnpm exec vitest run packages/client/ui-slots/tests`

## packages/client/ui-conversation

- **拥有**：会话领域浏览器插件：常驻会话壳（`ConversationRoot`）、仅放模式与操作／视图切换的页头（`ConversationSessionHeader`，标题留给侧栏）、视图环（`conversation.view`）、Chat 流及其左缘轨迹定位细轨、Conversation Node 注册（`registerConversationNodes`/`registerChatNodeRenderers`）、输入区（`InputHub`/`InputBar`、composer 链、`ConversationController`）、审批面板、Todo/Queue dock、沿用对话页底色的概览卡、统计行，以及约 20 个 `conversation.*` slot 声明。
- **不拥有**：工具行展示属于 `packages/client/ui-tool`（占用 `conversation.chat.node`）；turn-tail 产物行属于 `packages/client/ui-deliverables`；轨迹视图属于 `packages/client/ui-trajectory`；侧边栏会话列表属于 `packages/client/ui-workspace`。
- **入口**：`packages/client/ui-conversation/src/client/index.ts`；组装点在 `packages/client/ui-conversation/src/client/apply.ts`。
- **接线**：`packages/bundle/web-app/cordis.patch.yml` 的 `ui-conversation` 行；`ConversationController` 以类插件形式自注册为 `conversation` 服务；node 半注册 `ui-conversation.busyEnter` settings 节。
- **关键文件**：`packages/client/ui-conversation/src/client/apply.ts`、`packages/client/ui-conversation/src/client/chat/ChatView.tsx`、`packages/client/ui-conversation/src/client/contract/slots.ts`、`packages/client/ui-conversation/src/client/service.ts`、`packages/client/ui-conversation/src/client/stores.ts`。
- **第三方数据**：`packages/client/ui-conversation/src/client/chat/turn-status-phrases/` 是移植来的轮换短语（MIT，四个包），来源、取舍与许可见[包内 NOTICE](../../packages/client/ui-conversation/NOTICE.md)；改词库只动该目录，轮换逻辑与阶段边界在同目录 `index.ts`。
- **改这里要同步**：新 slot 改 `contract/slots.ts` 与 `apply.ts` 的 children 表；跨域类型只进 `contract/`（`scripts/verify-client-domain-graph.ts` 强制领域目录互不 import）；下游占用包。
- **不变量**：Chat 业务行是彼此独立的注册表贡献——新行注册一个 `ConversationNodeDefinition` 加 keyed `conversation.chat.node` renderer，绝不把事件 switch 折进 `Session`/`SessionManager` 或中央 renderer；`match(event)` 只读当前事件且按 log `seq` 可确定性回放。ChatView 的定位细轨仅从当前已加载的持久用户／中途引导节点取标记，并与消息流使用同一滚动容器；加载旧页后才增补标记。
- **测试**：`pnpm exec vitest run packages/client/ui-conversation/tests`

## packages/client/ui-open-in-app

- **拥有**：工作区打开能力的浏览器半：会话页头分体入口（`OpenInAppAction`）及右侧边栏、终端底栏开关（`WorkbenchPanelToggles`），均占用 `conversation.session.header.utilities`；欢迎页开关占用 `conversation.hero.actions`；内置工作台（`WorkspaceWorkbench`，占用 root scope `workbench`）按 Session 持有功能菜单、唯一共享新增入口、文件管理器／文件预览／终端／外部标签、文件视图及右侧终端。会话级 `workbench.files` 子插槽接入官方文件页、目录树、预览导航器和搜索。工作台还声明 keyed `sidebar.right.pane.tab`／`.title` 子 slot；保留式底栏终端（`RetainedTerminalPanel`）独立占用 `workbench.bottom`；另有 `OpenInAppController` 与 `ctx.workspaceFiles`（list/read/save/rename/move/remove/locate）。
- **不拥有**：浏览器页面、实时画面及人工输入属于 `packages/browser/browser-ego-host` 和 `packages/client/ui-browser-ego`；Host 路由（应用启动、文件 list/search/locate/read/save、终端 WebSocket）属于 `packages/host/open-in-app`；workbench 壳层几何与 `ctx.layout` 属于 `packages/client/ui-layout`；`conversation.session.header.utilities` 与 `conversation.hero.actions` 座位声明属于 `packages/client/ui-conversation`。
- **入口**：`packages/client/ui-open-in-app/src/client/index.ts`（注入 `slots`、`locale`、`layout`、`sessions`、`workspaces`；通过 `ctx.slots.inject(...)` 在各座位注册）；node 半是空 apply。
- **接线**：`packages/bundle/web-app/cordis.patch.yml` 的 `ui-open-in-app` 行与 host 行 `open-in-app` 并排挂载；共享常量经 `coding-host-open-in-app/shared`。本包从 `@deepseek-ai/dsh-client-ui-sidebar-files/coding` 引入官方文件插件源码，适配入口见 [pnpm 补丁](../../patches/@deepseek-ai__dsh-client-ui-sidebar-files@0.4.0-rc.1.patch)。
- **关键文件**：`packages/client/ui-open-in-app/src/client/index.ts`、`packages/client/ui-open-in-app/src/client/controller.ts`、`packages/client/ui-open-in-app/src/client/wire.ts`、`packages/client/ui-open-in-app/src/client/store.ts`、`packages/client/ui-open-in-app/src/client/WorkspaceWorkbench.tsx`、[工作台文件视图](../../packages/client/ui-open-in-app/src/client/WorkspaceFiles.tsx)、[文件适配层](../../packages/client/ui-open-in-app/src/client/sidebar-files.ts)、`packages/client/ui-open-in-app/src/client/sidebar-tab-registry.ts`、`packages/client/ui-open-in-app/src/client/sidebar-tab-service.ts`、`packages/client/ui-open-in-app/src/client/TerminalPanel.tsx`、`packages/client/ui-open-in-app/src/client/RetainedTerminalPanel.tsx`。
- **改这里要同步**：路由或帧协议改动同步 `packages/host/open-in-app`；工作区搜索、文件预览格式、版本字段、预览／原文切换、安全呈现或条件保存改动同步 `packages/host/open-in-app` 的 shared/workspace、`packages/client/ui-open-in-app` 的 wire/controller/service 与包 README；工作台或底栏显隐语义改动同步 `packages/client/ui-layout`（`workbench` 的 `shown`、`fullscreen`、`drawer` 与 `bottomOpen`），页头与欢迎页入口变动核对 `packages/client/ui-conversation` 的座位；外部标签定义、实例状态或 keyed slot 变动同步本包 README 和对应插件贡献。
- **不变量**：目录树和搜索结果打开条目时只回传当前 Session id 与 Host 返回的 provider 路径段，不提交工作区根或自行拼接 Windows/POSIX/UNC 路径。菜单终端新建右侧标签，底栏入口显示独立底栏，两处标签分别独占 WebSocket 与 PTY；切换标签或 Session、隐藏底栏或工作台均不释放已激活终端，关闭对应标签释放该终端；外部标签按 Session 隔离，浏览器一个 target 同步为一个工作台实例，关闭视图不关闭 Host target，同一目录轮询不得重新打开用户关闭的视图；功能菜单本身是标题为“新标签页”的 launcher，右侧边栏只在有标签时显示——显示中该 Session 没有标签就先补一个空闲 launcher，关闭最后一个标签（含 Shell 退出关闭最后一个终端）时收起并保留底栏，本次清空不立即补回；只有共享 `+` 新建的 launcher 才在选中引导项时经贡献方创建新页面，且只在发起 launcher 仍选中时替换，空闲 launcher 与普通选择仅查看现有页；定义卸载时清理该定义的已打开实例，被动清理同样收起。
- **终端尺寸**：可见终端在建连前 fit，以实测 cols/rows 分配 PTY；尺寸在建连期间及 ready 后变化时同步到同一 PTY。右侧与底栏均走 `TerminalPanel`，隐藏/切换不重连。
- **测试**：`pnpm exec vitest run packages/client/ui-open-in-app/tests`

## packages/client/ui-browser

默认浏览器路线：[Ego Host](../../packages/browser/browser-ego-host/README.md) 在工具执行入口固定会话空间，负责会话过滤的画面／输入／导航路由、人工新建页面与悬停查询、活动回放（只广播会改变画面的调用）和 Host 信任校验；[浏览器工具消费方](../../packages/browser/tool-browser-ego/README.md)注册模型侧 `browser_*` 工具并执行会话审批，其中 `browser_viewport` 调用宿主 `emulateViewport` 设置或清除设备度量，`browser_record` 调用 `recordViewport` 返回带时间标记的单张拼图；[浏览器面板](../../packages/client/ui-browser-ego/README.md)接收活动后只为当前会话自动展开、断线重连并将每个页面映射到一个工作台外部标签，持有顶部 HTTP(S) 地址栏、后退／前进、网页刷新、页面鼠标指针与悬停提示、画面指针与键盘输入，以及视频失败时的单帧回退；人工预览由[面板控制器](../../packages/client/ui-browser-ego/src/client/controller.ts)按页面保留目标 CSS 尺寸，切页和收起工作台不清除。Web/CLI 等比显示完整画面，[桌面页面宿主](../../apps/desktop-electron/src/ego-page-host.ts)在工具栏与底栏之间按宽高等比缩小并居中，退出后按当前面板尺寸恢复。桌面菜单与通知由[通用浮层管理器](../../apps/desktop-electron/src/overlay-manager.ts)呈现，通知不抢焦点。桌面壳提供原生呈现入口（`codingDesktop.egoBrowser.present`）时，面板只向 Host 订阅会话页面目录，并上报内容区矩形；主进程把页面自己的 `WebContentsView` 移进窗口，见[桌面壳](../../apps/desktop-electron/README.md)；原生视图不受 DOM 层级约束，最大化工作台时压在工作台上的对话浮窗会让它先撤回并把面板切回帧流，浮窗收起后再交回；Web/CLI 的可见页面控制器串行补帧：后台页在上一条请求结束后间隔一秒取帧，活动页缺帧时自动重试，收到有效实时帧后停止额外读取；切页、隐藏和卸载取消旧请求及定时器，帧仍须匹配会话目标与视口。验证暂时取帧失败后的恢复、后台页持续更新及取消行为。工作台标签状态归 [ui-open-in-app](../../packages/client/ui-open-in-app/README.md)：共享新增标签入口可委托浏览器创建独立空白页面，关闭视图不关闭 Host target，不显示内部页面标签或底部输入栏。浏览器默认无窗口；可见窗口由用户主动请求。改这条路线时按归属同步 Host、Client、工具消费方与[用户指南](../user/guide/index.md#让-agent-使用浏览器)，验证会话隔离、同源拒绝及跨包页面生命周期。下方旧界面只属于可选源码，不是默认工作台后备。

- **拥有**：占用 `workbench.browser` 和 `workbench.browser.tabs` 的会话级人工地址栏／历史／页面标签，通过 `syncBrowserTabs()` 把每个 Host 页面同步为统一顶栏中的 `browser` 标签；Web/CLI 的截图坐标交互、观测轮询与图片 URL 生命周期；桌面端的原生 guest 呈现请求，不请求 PNG 镜像。
- **不拥有**：slot 声明、功能菜单、统一工作台标签状态、文件视图和终端（`packages/client/ui-open-in-app`）；Host 的 `browser.control` 实现与信任限制（`packages/host/apiproxy`、`packages/client/connection`）；浏览器状态与模型工具（`packages/browser/browser`、`packages/browser/tool-browser`）。
- **入口**：`packages/client/ui-browser/src/client/index.ts`（注入 `slots`、`locale`、`connection`，两个 slot 共用会话控制器）；node 半是空 apply。
- **接线**：默认组合不装配本包；其 `workbench.browser` 席位只供自定义旧组合声明，默认工作台不渲染。默认面板由 `packages/bundle/web-app/cordis.patch.yml` 的 `ui-browser-ego` 行占用 `sidebar.right.pane.tab`。
- **关键文件**：`packages/client/ui-browser/src/client/BrowserMirror.tsx`、`packages/client/ui-browser/src/client/controller.ts`、`packages/client/ui-browser/src/client/wire.ts`。
- **改这里要同步**：人工命令同步 `packages/host/apiproxy/src/api/browser.schema.ts` 与 `packages/browser/browser`；slot owner 改动同步 `ui-open-in-app`；用户可见操作同步[使用指南](../user/guide/index.md#让-agent-使用浏览器)。
- **不变量**：Web/CLI 页面只作为经校验的 PNG 画面进入 Client，截图等比缩小且不超过原生大小，坐标命令绑定当前画面身份；桌面端使用主进程持有的 `WebContentsView`，renderer 只呈现 guest 的位置，不使用 `<webview>` 或 PNG 镜像；Agent 操作持有 Host 操作权时控件禁用；旧 generation／revision 和晚到的截图不能覆盖新状态，Web/CLI Blob URL 在换帧、消失和卸载时释放。
- **测试**：`pnpm exec vitest run packages/client/ui-browser/tests`

## packages/client/ui-theme

- **拥有**：主题运行时与全局样式：`ThemeRuntime`（`ctx.theme`、偏好 `light`/`dark`/`system`、`ThemeSnapshot` 发布、`theme/change`、token 覆盖层）、`--dsw-*` token 样式表（`src/styles/`，随插件生命周期挂卸）、Appearance 设置行与 `ui-theme.preference` settings 节。
- **不拥有**：DOM 投影（`color-scheme`、`body[data-ds-dark-theme]`、`meta[name=theme-color]`）属于 `packages/client/ui-layout` 的 `ThemePresenter`——`ThemeRuntime` 绝不触碰 DOM；settings 传输与 scope 属于 `packages/client/ui-settings` 与 `packages/client/runtime`。
- **入口**：浏览器半 `packages/client/ui-theme/src/client/index.ts`；node 半 `packages/client/ui-theme/src/index.ts`（注册 settings schema 并经 `webServer.tapIndex` 注入引导脚本）。
- **接线**：`packages/bundle/web-app/cordis.patch.yml` 的 `ui-theme` 行（`dsh.client` 带 `immediately: true`）；Appearance 行占用 `packages/client/ui-settings-general` 的 `settings.general.item`。
- **关键文件**：`packages/client/ui-theme/src/client/index.ts`、`packages/client/ui-theme/src/boot-theme.ts`、`packages/client/ui-theme/src/styles/design-platform.css`、`packages/client/ui-theme/src/client/styles.ts`。
- **改这里要同步**：token 与样式改动同步 `docs/web-styling.md` 与滚动条消费者；样式表顺序要保持 `scrollbar.css` 在 `design-platform.css` 之后。
- **不变量**：全局样式表只经插件持有注入（`?inline` + `ctx.effect` 挂卸），绝不进入静态 Web 外壳；`scrollbar-width`/`scrollbar-color` 必须留在 `@supports not selector(::-webkit-scrollbar)` 内，否则引擎会丢弃全部 `::-webkit-scrollbar*` 规则。
- **测试**：`pnpm exec vitest run packages/client/ui-theme/tests`

## apps/cli

- **拥有**：`dsh` 启动器本身——launcher flag 解析（`parseDshArgs`）、profile patch 层叠加与 boot（`runProfile`）、`dsh plugin` 的 pnpm 转发与 bundle 清单对账（`runPlugin`）、`--dump-config`、有界进程关机（`createProcessShutdown`）与随附 agent-preset root 注入。
- **不拥有**：应用参数解析（归注入的应用插件，经 `packages/boot/cmdline` 的 `ctx.cmdlineArgs`）；profile/patch 装载算法（归 `packages/boot/app-boot`）；一切插件能力（归 `packages/*`）；桌面壳启动（归 `apps/desktop-electron`）。
- **入口**：`apps/cli/src/bin.ts`（shebang 入口，按 `parseDshArgs` 结果动态 import 分发 profile/plugin/dump-config 三种模式）。
- **接线**：`apps/cli/package.json` 的 `bin: {"dsh": "lib/bin.js"}`（由 `apps/cli/tsdown.config.ts` 构建）；profile 模板与 `DEFAULT_PROFILE_BUNDLES` 在 `packages/boot/app-boot/src/profile.ts`。
- **关键文件**：`apps/cli/src/args.ts`、`apps/cli/src/profile-boot.ts`、`apps/cli/src/plugin.ts`、`apps/cli/src/process-shutdown.ts`、`apps/cli/src/dump-config.ts`。
- **改这里要同步**：`apps/cli/README.md` 与 `apps/cli/reference/README.md`；生成的组合图 `apps/cli/composition.md`（`pnpm run gen-doc-graphs`）；新插件行还要进 `packages/bundle/*/cordis.patch.yml` 与 `apps/cli/package.json` 依赖。
- **不变量**：launcher flag 必须在最前，第一个不认识的 token 起是应用参数（交给 `provideCmdline` 注入的快照；启动器绝不解析应用 flag）；profile 根配置是空 entry list，每次启动在 `prepareProfile` 中重写，组合只经 patch 层按 id 覆盖。
- **测试**：`pnpm exec vitest run apps/cli/tests/args.spec.ts`

## apps/desktop Go helper 与远程连接

- **拥有**：Electron helper、远程 SSH 服务和回环 bridge、显式退出时的 Host 清理编排，以及供安装版使用的单实例锁。纯 Go 源码，没有 `package.json`，虽在 `apps/*` 通配下但不是 pnpm workspace 包。
- **不拥有**：Host 发现、启动与停止协议（归 `apps/internal/hostlaunch`）；窗口、菜单与托盘（归 `apps/desktop-electron`）；Host 与 UI 业务（归 `packages/*`、`apps/web`）；Electron 打包（归 `scripts/package-electron-macos-app.ts`）。
- **入口**：`apps/desktop/cmd/electron-helper/main.go`，由 Electron 主进程启动；helper 经 `hostlaunch` 启动 Host，Web 窗口导航至核验的回环 URL。
- **接线**：Host 侧以 `web --coding-host` 启动，该 flag 由 `packages/bundle/web-app/src/startup.ts` 解析，`packages/bundle/web-app/src/managed-host.ts` 发 `coding-host-ready` 记录。
- **关键文件**：`apps/desktop/internal/desktopremote/service.go`、`apps/desktop/internal/desktopremote/bridge.go`、`apps/desktop/internal/remoteagent/manager.go`、`apps/desktop/internal/instance/instance.go`、`apps/internal/hostlaunch/launcher.go`。
- **改这里要同步**：`apps/internal/hostlaunch`（启动与就绪记录契约）、Electron main/IPC（远程连接与进程协议）、`scripts/package-electron-macos-app.ts`（包资源）、`packages/bundle/web-app/src/managed-host.ts`（ready 记录格式）。
- **不变量**：开发版使用独立单实例锁与 `~/.dsh-electron-dev`，不得替换安装版的 Host；显式 `shutdown {}` 与 helper 异常退出都只经 hostlaunch 尝试停止本次启动且身份仍匹配的 Host，不扫描共享 Home 终止替代 Host；`DSH_HOME`/`DSH_CWD`/`DSH_APP_VERSION` 由 hostlaunch 独占写入；回环 origin 不是 bridge 授权。
- **测试**：`cd apps/desktop && go test ./cmd/electron-helper ./internal/desktopremote ./internal/helperwire ./internal/remoteagent ./internal/instance`

## apps/desktop-electron

- **拥有**：Electron 窗口、macOS 菜单和托盘、受限 preload/main IPC、Go helper 客户端与应用退出清理，以及开发与生产运行路径校验；旧 guest 源码不由 `main.ts` 启动，也不在默认包体运行闭包中。
- **不拥有**：Remote-SSH 实现与 bridge（归 `apps/desktop/internal/desktopremote`）、Host 生命周期协议（归 `apps/internal/hostlaunch`）、UI 和会话（归 Client/Host 插件）；默认浏览器归 [Ego Host](../../packages/browser/browser-ego-host/README.md) 与 [浏览器面板](../../packages/client/ui-browser-ego/README.md)，模型权限归 [浏览器工具包](../../packages/browser/tool-browser-ego/README.md)。
- **入口**：`apps/desktop-electron/src/main.ts`；Go 进程入口在 `apps/desktop/cmd/electron-helper/main.go`。`make dev` 与 `pnpm run dev:electron` 启动开发态；`build:desktop` 经 `scripts/package-electron-macos-app.ts` 组装生产包，`make install` 才将其安装到 `/Applications/Coding.app`。
- **关键文件**：`apps/desktop-electron/src/main.ts`、`window.ts`、`native-chrome.ts`、`preload.ts`、`overlay-manager.ts`、`overlay-preload.ts`、`overlay-ipc.ts`、`remote-ipc.ts`、`helper-client.ts`、`runtime-config.ts`、`apps/desktop/internal/helperwire/`。
- **改这里要同步**：Remote-SSH 输入与状态同步 `packages/client/ui-workspace/src/client/remote.ts`、`apps/desktop/internal/desktopremote` 与 `apps/desktop/cmd/electron-helper`；窗口安全区与侧栏开关（外层那一枚的归属）变化须同步 [ui-layout](#packagesclientui-layout)，并在浏览器与 macOS 桌面壳分别验收；生产路径及浏览器内嵌运行时资源同步 `scripts/build-electron-helper.ts`、`scripts/package-electron-macos-app.ts` 和 `apps/desktop-electron/README.md`。
- **不变量**：main 对每次 Remote IPC 核验窗口、主 frame 与 Host origin；helper 不经 renderer 转交 SSH 凭据。浮层视图始终叠在页面的 WebContentsView 之上，只按窗口内矩形呈现，失焦、缩放或隐藏时撤下；其预加载只把 `data-overlay-command`、Escape 与失焦回传，不执行内容脚本。生产配置使用共享 `~/.coding`，Go helper 在操作前取得安装版单实例锁；浏览器页面与 Profile 由 Ego Host 自己管理，不经 Electron guest 桥。
- **测试**：定向运行 `pnpm exec vitest run apps/desktop-electron/tests scripts/build-electron-helper.spec.ts scripts/package-electron-macos-app.spec.ts` 和 `cd apps/desktop && go test ./cmd/electron-helper ./internal/desktopremote ./internal/helperwire`；开发窗口另跑 `pnpm run test:electron:smoke`，回环 SSH fixture 分别运行 `pnpm run test:electron:remote-basic` 与 `pnpm run test:electron:remote-ssh`，打包版启动用 `pnpm run test:electron:packaged` 单独验证。

## packages/bundle/base

- **拥有**：所有 profile 共享的第一层 patch：`cordis.patch.yml` 的单一 insert（timer/hmr/llm/session/工具/持久化/沙箱/subagent/settings/credentials/telemetry），以及 bash/pwsh 双 shell 栈的平台门控。包本身没有运行时 API（`src/index.ts` 只有 `export {}`）。
- **不拥有**：模式专属配置值（归 `packages/bundle/web-app`、`packages/bundle/headless`——patch 整行替换 `config`，没有深度合并）；各行插件的实现（归行 `name` 指向的包）；可选的 Codex/Claude Code provider（明确排除在依赖闭包外）。
- **入口**：`packages/bundle/base/cordis.patch.yml`（经 `package.json` 的 `dsh.bundle.patch` 声明，组合器只按该字段解析，绝不 import 代码）。
- **接线**：`packages/boot/app-boot/src/profile.ts` 的 `PROFILE_TEMPLATES`（web/headless 都以 `coding-base` 开头）；`apps/cli/src/profile-boot.ts` 的 `composeProfile` 按 `dsh.profile.bundles` 顺序叠加。
- **关键文件**：`packages/bundle/base/cordis.patch.yml`、`packages/bundle/base/package.json`、`packages/bundle/base/src/invariant.ts`、`packages/bundle/base/tests/base.spec.ts`。
- **改这里要同步**：`apps/cli/package.json` 依赖；生成的 `apps/cli/composition.md`（`pnpm run gen-doc-graphs`）与 `docs/map/wiring.md`（`pnpm run gen-code-map`）；受影响行的包 README。
- **不变量**：patch 替换目标行的整个 `config`，模式差异值不放这里；`bash-sandbox`/`tool-bash` 与 `pwsh-sandbox`/`tool-pwsh` 用互逆的 `disabled: !!js process.platform === 'win32'` 门控，每宿主恰好挂一个 shell 栈。
- **测试**：`pnpm exec vitest run packages/bundle/base/tests/base.spec.ts`

## packages/host/open-in-app

- **拥有**：在工作区打开本地应用的 Host 半边——编译期应用 catalog 的惰性平台解析、图标提取、启动端点、Session 绑定的文件列表／工作区搜索／预览／版本化保存协议、用户终端 WebSocket upgrade，以及全部路由安全栅栏。
- **不拥有**：浏览器侧 UI 与分流（归 `packages/client/ui-open-in-app`）；HTTP 载体（归 `packages/host/webserver` 的 `ctx.webServer`）；认证栅栏服务 `requestRejection`（归 `packages/client/connection`）；PTY 与 subprocess 机制（归 `packages/subprocess`）；上传文件的磁盘与元数据存储（归 `packages/attachment/file-library`）。
- **入口**：`packages/host/open-in-app/src/index.ts`（函数插件 `name = 'open-in-app'`，注册 `/open-in-app/*` 路由与终端 upgrade）。
- **接线**：`packages/bundle/web-app/cordis.patch.yml` 的行 `open-in-app`，与客户端行 `ui-open-in-app` 成对。
- **关键文件**：`packages/host/open-in-app/src/index.ts`、`packages/host/open-in-app/src/attach.ts`、`packages/host/open-in-app/src/shared.ts`、`packages/host/open-in-app/src/workspace.ts`、`packages/host/open-in-app/src/terminal.ts`、`packages/host/open-in-app/src/resolver.ts`、`packages/host/open-in-app/src/catalog.ts`。
- **改这里要同步**：`packages/client/ui-open-in-app`（wire、controller 与 `ctx.workspaceFiles`）、`packages/client/ui-ide`（编辑器保存与冲突恢复）、`packages/attachment/file-library`（上传语义与元数据）、`docs/map/wiring.md`、包 README 的路由与安全表。
- **不变量**：每条 HTTP 路由与 upgrade 先调 connection 的 `requestRejection`（只收 loopback 且同源），拒绝发生在读载荷、查 Session、分配 PTY 之前；工作区根只从 `Session.header.cwd` 解析，路径逐段匹配 `ctx.fs.listDir` 子项并以 `ctx.fs.contains` 复核，浏览器字符串绝不拼成 OS 路径。搜索从会话工作区根开始，受遍历数、结果数和时间限制，命中项保留原始路径段。`locate` 是唯一把模型路径翻译成段链的入口，必须在 Session 的执行世界里 `ctx.fs.resolve` 并复核 containment，只回传工作区内普通文件的段；预览返回不透明版本，保存以 `replaceIfVersion` 写回并传入 Session 沙箱策略，版本冲突不得覆盖；Remote-SSH marker 或 SSH 启动一律 fail-closed 到 `files` 分支。
- **测试**：`pnpm exec vitest run packages/host/open-in-app/tests/host-routes.spec.ts`

## packages/host/directory-picker（含 -native、-browse、-auto）

- **拥有**：目录选择能力全家——`directory-picker` 是 Service Definition（抽象类 `DirectoryPicker` 注册 `ctx.directoryPicker`，能力联合类型 `DirectoryPickerCapabilities` 可声明合并扩展，`DirectoryPickerError` 带封闭错误码）；`-native` 是原生 OS 面板后端（macOS JXA/osascript、Linux Zenity/KDialog、Windows koffi 驱动的 `IFileOpenDialog`）；`-browse` 是应用内浏览后端（Node 标准库单层列举与建目录，服务远程客户端）；`-auto` 在启动时一次性判定后端，并把匹配后端作为内存根树 Loader 条目挂载（`BACKEND_PACKAGES`/`SURFACE_PACKAGES` 是固定组合词汇）。
- **不拥有**：客户端交互流（归 `packages/client/ui-directory-picker-browse`、`packages/client/ui-directory-picker-native`）；目录流 slot 定义（归 `packages/client/ui-workspace`）；免 shell 命令运行器（归 `packages/util/native-command`）。
- **入口**：`packages/host/directory-picker/src/index.ts`（`DirectoryPicker` 默认导出与 `ctx.directoryPicker` 声明）。
- **接线**：随包 web 组合在 `packages/bundle/web-app/cordis.patch.yml` 的行 `directory-picker` → `coding-host-directory-picker-browse`（配 `ui-directory-picker-browse`）；`-native` 与 `-auto` 由覆盖层显式选择。
- **关键文件**：`packages/host/directory-picker/src/index.ts`、`packages/host/directory-picker-browse/src/index.ts`、`packages/host/directory-picker-native/src/index.ts`、`packages/host/directory-picker-native/src/native-picker.ts`、`packages/host/directory-picker-auto/src/index.ts`。
- **改这里要同步**：对应的 client 包、`packages/client/ui-workspace` 的 slot 契约、web-app 组合行、各 README 的限制一节、`docs/map/wiring.md`。
- **不变量**：一个组合只挂一个后端——第二个会因为重复 `directoryPicker` 服务与 `single` slot 在加载期直接失败；能力对象在服务生命周期内必须稳定（消费方可跨调用捕获）；`-auto` 挂载的条目只进内存根树，绝不持久化进配置文件。
- **测试**：`pnpm exec vitest run packages/host/directory-picker/tests/seam.spec.ts packages/host/directory-picker-browse/tests/service.spec.ts packages/host/directory-picker-auto/tests/resolve.spec.ts`

## packages/terminal/terminal

- **拥有**：持久 PTY 能力三件套——`terminal` 是 Service Definition（`TerminalSessionService` 默认导出，注册 `ctx.terminals`，mint 不透明 `TerminalSessionId`，所有者限定、发布、授权与等待停稳）；`terminal-bash` 是唯一的 PTY 后端（函数插件，注册后端 type `shell`，bash 与 pwsh 双方言，基于 `ctx.subprocess.spawnTerminal`）；`tool-terminal` 是模型消费方（6 个 `terminal_*` 工具）。
- **不拥有**：PTY 与 node-pty 分配、环境清理、进程树终止（归 `packages/subprocess/subprocess-local`）；沙箱策略裁决（归 `packages/sandbox/sandbox-policy`，经 `ctx.sandboxPolicy.resolve`）；后台任务（归 `packages/jobs`）。
- **入口**：`packages/terminal/terminal/src/index.ts`（`TerminalSessionService` 服务类默认导出；类型与 `TerminalBackend` 接口在 `src/types.ts`）。
- **接线**：不进 base 或 web-app 组合，按 agent 平面组合在 `apps/cli/config/agent-presets/minimal/agent.cordis.yml` 的 `persistent-shell` group 内（`isolate: terminals: true`，行 `pty` 与互斥的 `terminal-bash`/`terminal-pwsh`）；opt-in 示例 `examples/acp-agent/pty.cordis.yml`。
- **关键文件**：`packages/terminal/terminal/src/index.ts`、`packages/terminal/terminal-bash/src/index.ts`、`packages/terminal/terminal-bash/src/session.ts`、`packages/terminal/tool-terminal/src/index.ts`。
- **改这里要同步**：消费它的 preset（`apps/cli/config/agent-presets/*/agent.cordis.yml` 与 `preset.yml`）、`packages/shell/tool-bash-persistent`/`tool-pwsh-persistent`（复用同一 registry）、`docs/map/wiring.md` 与工具目录生成物。
- **不变量**：每个操作限定完全相同的活跃 `Agent`（owner-scoped，跨 agent 不可见）；后端注册稳定 `type` 并返回尚未发布的 session，清理失败以 `TerminalBackendCleanupError` 保留；每宿主恰好一个 shell 栈（`disabled: !!js process.platform` 互逆表达式）；registry 是 agent 域服务，必须由 Loader 装配而不是手工 new。
- **测试**：`pnpm exec vitest run packages/terminal/terminal/tests/service.spec.ts packages/terminal/terminal-bash/tests/session.spec.ts packages/terminal/tool-terminal/tests/tools.spec.ts`

## packages/settings/settings 与 packages/credentials/credentials

- **拥有**：两个对称的 Service Definition seam——`SettingsProvider`（`ctx.settings`：namespace schema 注册、`schema 默认 → 组合 base → 用户分节` 三层解析、`describe({redactSecrets})`、`update`/`replace`/`mutate` 深合并与 `expectedRevision` 冲突拒绝）与 `CredentialProvider`（`ctx.credentials`：`credentialRef` 品牌化引用、`resolve`/`describe`/`set`/`unset`，配置只带引用不带机密）。
- **不拥有**：文档存储与热重载（归 `packages/settings/settings-file` 与 `packages/credentials/credentials-local`）；各消费方 namespace（例如 `llm-deepseek` 分节归适配器包）；设置 UI（归 `packages/client/ui-settings`、`packages/client/ui-settings-models`）。
- **入口**：`packages/settings/settings/src/index.ts`（`SettingsProvider` 抽象类）与 `packages/credentials/credentials/src/index.ts`（`CredentialProvider` 抽象类，`notifyUpdated` 扇出 `credentials/updated`）。
- **接线**：base 组合的行 `settings` → `coding-settings-file`、行 `credentials` → `coding-credentials-local`（主目录下的 `settings.yaml` 热重载，`.credentials.yaml` 受管存储）。
- **关键文件**：`packages/settings/settings/src/index.ts`、`packages/settings/settings/src/redact.ts`、`packages/credentials/credentials/src/index.ts`、`packages/settings/settings-file/src/index.ts`、`packages/credentials/credentials-local/src/index.ts`。
- **改这里要同步**：两个 provider 包的 README 与测试（写锁、原子写、watcher 语义成对演化）、消费方适配器（`apiKeyEnv` 引用按操作解析）、`./types` 子路径的事件声明与 client 投影。
- **不变量**：配置只携带对机密的引用（例如 `apiKeyEnv: DEEPSEEK_API_KEY`），值只在 provider 处；消费方按操作 `resolve`，绝不跨操作缓存；空存储值处处等于不存在；`set`/`unset` 被只读来源遮蔽时明确拒绝而不是表面成功；单个 listener 抛错不影响其余。
- **测试**：`pnpm exec vitest run packages/settings/settings/tests/settings.spec.ts packages/credentials/credentials/tests/credentials.spec.ts`

## packages/computer-use/computer-use 与 packages/computer-use/tool-computer-use

- **拥有**：宿主层的 macOS 电脑控制能力——`computer-use` 定义 `ctx.computerUse`（`ComputerUseService` 默认导出）并用 `providers/macos.ts` 驱动包内固定协议 Swift helper（观察、语义元素动作、定向指针输入、一次性确认令牌、按应用租约、截图产物），非 macOS 平台由 `providers/unsupported.ts` 报告不支持；`tool-computer-use` 是 agent 预设层的模型可见消费方（`dsh-computer-use` 技能、全局引导工具 `computer_use_activate`、技能加载后按 agent 暴露的 `computer_*` 执行工具）；`packages/client/ui-settings-computer-use` 是**设置 → 电脑操作**分区，读写 `computer-use` 命名空间里的开关、后端、按应用授权与交互策略。
- **不拥有**：审批语义与权限预设（归 `packages/interaction/user-approval` 与 `packages/sandbox/sandbox-policy`）；截图之后的理解与 OCR（本包只交付栅格与文件路径）；浏览器与网页任务（归 `packages/browser/*`）；会话与事件日志（归 `packages/core/session`）。
- **入口**：`packages/computer-use/computer-use/src/index.ts`（服务提供方默认导出，接缝类型在 `src/backend.ts`）与 `packages/computer-use/tool-computer-use/src/index.ts`（函数插件，`name`/`inject`/`apply`）。
- **接线**：宿主行 `computer-use` 在 `packages/bundle/base/cordis.patch.yml`（`disabled: !!js process.platform !== 'darwin'`，`helper.allowSourceBuild: true`）；工具行 `tool-computer-use` 在 `apps/cli/config/agent-presets/{standard,codex,longrun,reverse,webclone,chat}/agent.cordis.yml`，与宿主行同一门控——缺 `computerUse` 注入会让整份预设挂载失败。
- **关键文件**：`packages/computer-use/computer-use/src/service.ts`（观察、租约、确认与动作流水线）、`src/providers/native-helper.ts`（helper 完整性、固定 argv 协议、Agent 光标）、`src/leases.ts`、`native/macos/Sources/Helper/*.swift`、`packages/computer-use/tool-computer-use/src/exposure.ts`、`src/tools.ts`、`src/skill.ts`。
- **改这里要同步**：工具名或结果形状变动同步生成的[工具目录](../../docs/tool-catalog.md)与 `docs/subsystems/computer-use.md`；设置字段（`Config` 键、默认值、范围）变动同步 `packages/client/ui-settings-computer-use` 的 `decodeComputerUseSettings`／`collectChanges` 与它的文案字典；`remoteStatus`／`remoteCheck`／`remoteOpenPermissionSettings` 的签名或返回形状变动同步 `src/access.ts`、该包的 `/remote` 生成物、api-remotes 的挂载与客户端授权状态区；服务键或方法签名变动同步 `scripts/gen-cordis-catalog.ts` 的 `SERVICE_PAGE`/`LINK_MAP` 与 `scripts/gen-doc-graphs.ts` 的 `SERVICE_ROLES`；新增非 `lib` 运行时产物同步 `scripts/check-workspace-constraints.ts` 的 `packageFileExtras`；helper 版本改动同步 `native/macos/Sources/Helper/main.swift` 的 `helperVersion`（必须等于包版本）。
- **不变量**：`enabled` 关闭时本包不注册任何模型可见痕迹且服务入口以 `COMPUTER_DISABLED` 失败关闭；执行工具只在 Skill 加载后按 agent 暴露，全局视图里只有 `computer_use_activate`（`tool-computer-use/src/invariant.ts` 复查）；每次动作绑定一份未过期的观察，元素消失或坐标越界都在派发前失败关闭；密码等安全输入只以 `[secure]` 出现，绝不进入树文本或目标描述；指针输入只定向到选定进程，不移动系统光标、不进入全局事件流；文件沙箱不授予应用租约，`never` 只禁止需要发起的审批。
- **测试**：`pnpm exec vitest run packages/computer-use`
