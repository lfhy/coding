# `coding-web-app`

dsh 浏览器表层组合包。[`cordis.patch.yml`](cordis.patch.yml) 叠加在 [`dsh-base`](../base/README.md) 之上：设置 coding persona，插入 Web 宿主行（webserver、API 网关、workspace、投影缓存、存储）、浏览器插件名录与始终挂载的客户端插件重载链（[`dsh-client-hmr`](../../client/hmr/README.md)，在重建 watcher 改写客户端 bundle 之前保持空闲），并挂载本包的 `web-runtime` 粘合插件（配置为 `{openBrowser, printUrl, surfaceContext, trustedHosts}`）。该插件通过 `coding-web-frontend` 的 exports 解析已构建的前端 dist，只采样一次依赖 bind 的 LAN 信任信息并将其作为 `webRuntime` 提供给浏览器信任栅栏和客户端名录，挂载 [`frontend-static`](../../host/frontend-static/README.md) 回退席位所有者，并在 `surfaceContext` 为 true 时注册 Harness 源码提示词段落。自身 Loader 配置树结算后，它在 `printUrl` 为 true 时打印 `dsh web:` URL 行；`openBrowser` 为 true 且继承的 `SSH_CONNECTION` 与 `SSH_TTY` 均为空或不存在时，才会用默认浏览器打开规范宿主机 URL。SSH 启动仍保留 URL 行，但会跳过浏览器交接，因为本地转发地址由 SSH 客户端或编辑器持有。交接前，运行时会打印英文提示 `dsh web: opening the default browser; pass --no-open to disable`。短生命周期 Node helper 使用规范的脱敏子进程环境运行受维护的平台 opener。在 Windows 上，helper 会保持存活，直至短生命周期的 PowerShell launcher 退出，因为 `open` 会在 launcher 把 URL 交给 shell 之前、仅在 spawn 时返回；其他平台则在 opener 接受 spawn 后结束。helper 失败时会向 stderr 写入包含原因和手动访问 URL 的诊断，不会停止服务器，且任何路径都不会等待浏览器退出。本组合包还持有应用命令行：普通 `web-startup` 提供方（[`src/startup.ts`](src/startup.ts)）注入 `ctx.cmdlineArgs`（[`dsh-cmdline`](../../boot/cmdline/README.md)），解析 `--host`、`--port`、可重复的 `--trusted-host`、`--no-open` 以及应用自己的 `--help`，再提供 `webStartup`；本机启动默认会打开浏览器，`--no-open` 则只对本次调用关闭该行为。它会在发布该服务前拒绝 `--host 0.0.0.0`，因为 CLI 目前有意不支持绑定所有网络接口。由 flag 配置的行会注入该服务，并在惰性配置中直接读取它，因此参数解析完成前不会有任何东西绑定端口，`dsh --profile web --help` 也不会启动服务器。[`dsh-headless`](../headless/README.md) 是同一 base 之上的同级表层，不挂载本组合包。

本组合开启[按需工具](../../core/tools/README.md#按需工具)。浏览器与 MCP 工具通过 `tool_search` 查询，支持 Code Mode 的会话在 `run_code` 中按名调用，纯原生会话使用 `tool_call`。

本层挂载[浏览器实时观察面板](../../client/ui-browser-ego/src/client/index.ts)，复用 base 的 ego-lite 宿主与预设里的[受控浏览器工具](../../browser/tool-browser-ego/src/index.ts)。右侧工作台通过外部标签展示当前 Session 的浏览器页面与实时画面：可选择已打开页面、刷新列表，并在画面可用时点击、滚动或在选中焦点后插入文字；没有旧浏览器的人工地址栏、前进后退、刷新页面或新建空白页面控件。Host 画面路由只在本机 Web 宿主装配，远程工作区不提供本机浏览器操作；面板隐藏时停止预览，不结束 Agent 的浏览器任务。模型工具按会话权限审批，截图写文件只读会话不可用；实际浏览器需本机安装 Edge、Chrome 或 Chromium。[浏览器使用指南](../../../docs/user/guide/index.md#让-agent-使用浏览器)说明操作与限制。

本层关闭基础组合的全局[进度提醒](../../guard/progress-reminder/README.md)，交给非 Codex 预设按作用域挂载；Codex 模式及其派生会话不加载提醒，其他随包模式保留连续 40 次工具调用的提醒节奏。当前进度工具和状态行自动跟随独立保留。

## 模型重试默认值

Web 使用共享的有界 normal 默认值，在首次请求后最多再重试五次符合条件的失败。`deepseek-official` 与由 settings 新增的 pi-ai 路由在省略 `retryPolicy` 时使用该默认值；显式提供方策略仍然优先。Web 不再增加重试专用的组合覆盖，因此非 Web profile 的省略行为与之相同。

## 模型体验

### Harness 源码上下文

#### 模型看到的内容

`surfaceContext` 为 true 时，`harness:source` 段落标明磁盘上的 Harness 实现，但不把源码目录当作工作目录。Web GUI 地址不注入模型提示词，也不发布到受管 Bash 环境；运行时仍可在启动时打印 URL 并交给默认浏览器。`surfaceContext` 为 false 时不注册该段落。

#### Token 影响

每个会话一行源码说明；不附加 GUI 地址或开发服务操作指令。

#### KV Cache 影响

源码路径在进程生命周期内保持稳定，因此不会使跨轮次缓存失效。

## 已知限制与延期工作

- **前端 dist 必须已构建**：对 dist 的 `require.resolve` 在激活时明确报错并给出构建提示；没有从源码直接服务的回退路径。
- **`lanAddresses` 是启动期快照**：启动后的网卡变化不会重新公告；打印的 LAN URL 始终与配置的信任栅栏一致。
- **只观测交接启动**：平台 opener 接受 spawn 后即结束观察，但 Windows 会等待其短生命周期 PowerShell launcher 退出；之后的浏览器退出不会上报，已打印 URL 仍是手动访问的回退路径。
- **SSH 转发持有浏览器 URL**：打印出的规范 URL 指向远端宿主机 loopback 端点；自动交接会被跳过，SSH 客户端或编辑器必须暴露并打开其本地转发地址。
- **浏览器命令覆盖只能来自启动环境**：被发现的 `.env` 不得设置 `BROWSER`；只有继承值可以抵达会读取该变量的 opener 路径，避免 checkout 为自动交接选择可执行文件。
