---
description: "Host 工作区协议：提供跨平台本地应用启动、Session 绑定文件预览与版本化保存，以及本地和 Remote-SSH 用户终端。"
kind: "package-reference"
---

# coding-host-open-in-app

## 概述

本包决定人类如何打开和浏览一个工作区。普通本地工作区可以在已验证的编辑器、Git GUI、终端或文件管理器中启动。Remote-SSH marker、损坏的 marker 或经 SSH 启动的 Host 都会 fail-closed 到固定工作台，绝不交给本地应用。文件列表、搜索与预览按会话确定工作区，并经 `ctx.fs` 访问对应的文件系统。用户终端绑定同一 Session 的 live Agent，从 `agent.ctx` 取得 `subprocess` provider，因此本地 POSIX、本地 Windows 与 Remote-SSH 都在 Agent execution world 内运行。

## 目录

- [使用本包](#use-this-package)
- [路由与安全](#routes-and-security)
- [应用解析](#application-resolution)
- [工作区文件](#workspace-files)
- [用户终端](#browser-terminal)
- [模型体验](#model-experience)
- [已知限制与延后工作](#已知限制与延后工作)
- [子系统类型参考](#子系统类型参考)

-----

<a id="use-this-package"></a>
## 使用本包

把本包挂进携带 `webServer`、`connection`、`subprocess`、`fs`、`sessions`、`agents` 与 [`fileLibrary`](../../attachment/file-library/README.md) 的组合，通常与 [`dsh-client-ui-open-in-app`](../../client/ui-open-in-app/README.md) 并排。

```yaml
- name: 'coding-host-open-in-app'
  config:
    probeTimeoutMs: 10000
    iconTimeoutMs: 10000
    launchWatchMs: 1000
```

| 字段 | 含义 |
|---|---|
| `probeTimeoutMs` | 应用发现命令的逐命令期限，包括 Windows 注册表读取。 |
| `iconTimeoutMs` | macOS 与 Windows 图标提取命令的逐命令期限。 |
| `launchWatchMs` | 早期失败窗口；关闭时仍存活的启动器视为已启动，且不会被终止。 |
| `previewMaxBytes` | 单个预览与编辑保存允许的完整文件字节数；默认 2 MiB，最大 32 MiB。 |
| `mediaMaxBytes` | 单个视频文件允许读入浏览器播放的完整字节数；默认 512 MiB。 |
| `searchMaxEntries` | 每次搜索最多检查的目录项数，默认 100,000，范围 1 至 1,000,000。 |
| `searchMaxResults` | 每次搜索最多返回的匹配项数，默认 512，范围 1 至 2,000。 |
| `searchTimeoutMs` | 单次搜索的超时时间，默认 30,000 毫秒，范围 1 至 600,000。 |
| `terminalReconnectMs` | 本地工作台终端的断线保留期，默认 60,000 毫秒，范围 0 至 300,000。设为 0 时断线即回收。 |
| `terminalMaxDetached` | Host 可同时保留的断线终端上限，默认 12，范围 1 至 64。超限优先回收最早断开的进程。 |
| `terminalScrollback` | 断线恢复的历史行数，默认 1,000，范围 0 至 5,000，另保留可见屏幕。 |
| `terminalBufferBytes` | 每条连接的输出队列上限，默认 2 MiB，范围 64 KiB 至 8 MiB。 |

<a id="子系统类型参考"></a>
## 子系统类型参考

工作区文件与终端类型见 [workspace.md](../../../docs/subsystems/workspace.md) 和 [terminal.md](../../../docs/subsystems/terminal.md)；文件引用与目录选择的类型归属见[会话引用](../../../docs/subsystems/session-reference.md)与[工作区](../../../docs/subsystems/workspace.md)页。

<a id="routes-and-security"></a>
## 路由与安全

每条 HTTP 路由和 WebSocket upgrade 都先调用 composition connection 服务的 `requestRejection()`。该接口只接受 loopback Host，并在浏览器提供来源标记时要求同源；`trustedHosts` 不会扩大这组宿主原生能力，拒绝发生在读取载荷、查找 Session 或分配 PTY 之前。它是 DNS rebinding／跨站可达性栅栏，不是用户认证。JSON POST 路由要求 `application/json` essence，把普通请求 body 限制在 64 KiB；保存路由按 `previewMaxBytes` 的 JSON 转义上界放宽，配置为默认 2 MiB 时上限约 12 MiB，最大配置时约 192 MiB。所有路由都拒绝多余或畸形字段；文件暂存路由另行限制回环来源、原始字节和 32 MiB 大小。响应不返回继承凭据或 provider target key。

| 路由 | 契约 |
|---|---|
| `GET /open-in-app/apps` | 按菜单顺序返回已安装 catalog id。 |
| `POST /open-in-app/target` | 把绝对 `cwd` 分类为 `local` 或 `files`；本地响应包含已安装 id。 |
| `GET /open-in-app/icon/<id>` | 返回缓存的 PNG/SVG 应用图标，或 404。 |
| `POST /open-in-app/open` | 启动已验证的本地应用；目标已变成远端时返回 `action: files`。 |
| `POST /open-in-app/files` | 用 `{ sessionId, segments }` 在 Session 工作区内列出一层目录。 |
| `POST /open-in-app/search` | 用 `{ sessionId, query, includeHidden, respectGitignore, excludedPaths }` 搜索工作区，返回 `{ matches, truncated, incomplete }`。 |
| `POST /open-in-app/locate` | 用 `{ sessionId, path }` 在 Session 的执行世界里把一条原始路径定位成工作区内的 `{ segments }`。 |
| `POST /open-in-app/read` | 用 `{ sessionId, segments }` 返回有界文本、图片、视频声明或 unsupported 预览，并附带不透明 `version`。 |
| `POST /open-in-app/media` | 用 `{ sessionId, segments }` 返回视频文件原始字节，响应体的 `content-type` 是视频 MIME。 |
| `POST /open-in-app/entry-action` | 用 `{ sessionId, segments, action }` 在本机执行 `open`（系统默认应用）或 `reveal`（系统文件管理器）。 |
| `POST /open-in-app/save` | 用 `{ sessionId, segments, baseVersion, content }` 条件保存已有文本文件，返回新 `version`。 |
| `POST /open-in-app/rename` | 用 `{ sessionId, segments, name }` 在同一目录内改名，返回新 `segments` 与条目类型；同名冲突返回 409。 |
| `POST /open-in-app/move` | 用 `{ sessionId, segments, directory, name? }` 移动到另一目录（`name` 省略保留原名），返回新 `segments`。 |
| `POST /open-in-app/delete` | 用 `{ sessionId, segments, recursive? }` 删除条目；目录必须显式 `recursive`，返回被删除条目的类型。 |
| `POST /open-in-app/attach` | 用 `x-session-id`、`x-file-name` 和原始字节保存文件到全局文件库，返回绝对 `{ path }`。 |
| `WS /open-in-app/terminal` | 用 `sessionId`、`cols`、`rows` 启动用户终端，重连时可带 `resumeId`。 |

target 与 open 路由会在读取应用可用性前检查 Remote-SSH marker。有效 marker、无效 marker 或继承的 SSH 启动都不能进入本地启动分支。该顺序保证 Windows marker 目录不会交给 Explorer，POSIX marker 也不会交给 Finder。

<a id="application-resolution"></a>
## 应用解析

编译期 catalog 覆盖文件管理器、编辑器与 IDE、Git GUI 和终端。一趟惰性解析把每个条目落实为 Host 实际持有的构件：

- **macOS：**检查已知 `.app` 位置并跟随 `xcode-select -p`；以 argv 启动，绝不使用 Shell 字符串。
- **Windows：**批量读取 `App Paths` 与 Uninstall 注册表、验证已知安装路径和版本化 JetBrains 目录，并处理 GitHub Desktop 自带 CLI。PATH/PATHEXT 名称经 `ctx.subprocess.resolveExecutable` 解析。Explorer 使用共享原生路径打开器，因为直接 `explorer.exe <dir>` 不能可靠地抬起窗口。
- **Linux：**使用 PATH 解析和已验证的 XDG desktop 条目；纯 GUI 条目要求显示服务器。

应用 argv 进程使用清理过凭据的 subprocess 环境并 detached 启动。Windows GUI 默认保持可见，只有显式适配器隐藏 CLI helper。可执行文件缺失时只刷新该 catalog 条目并重试一次。macOS bundle、Windows 可执行文件与 Linux desktop 图标按需提取并缓存。

<a id="workspace-files"></a>
## 工作区文件

文件路由先用 `sessionId` 查找 live Session，没有时回落到持久化 header 的 `cwd`（Host 重启后尚未恢复的会话也能列目录、搜索、读文件与保存），并从该 `cwd` 解析根；列目录与读取预览的客户端除了 Session id 只能提交 provider 返回的 `segments`，不能提供根目录或展示路径。每个路径段只能精确匹配 `ctx.fs.listDir` 返回的子项，并在进入下一层或读取文件前用 `ctx.fs.contains` 复核 containment；浏览器字符串从不拼成 OS 路径。因此同一协议覆盖本地、SSH Host、Remote-SSH marker、Windows 盘符与 UNC 展示路径。

`locate` 是这条路径链唯一的入口翻译：模型给出的工具路径可能是工作区相对路径、本地占位目录下的绝对路径，也可能是 Remote-SSH 执行世界里的远端绝对路径，浏览器无法自己换算。它用 `ctx.fs.resolve(path, { cwd })` 在 Session 自己的执行世界解析一次，要求结果仍被 `ctx.fs.contains` 判定在工作区根内，再逐层用 `ctx.fs.listDir` 子项名称拼出段链；末段必须是普通文件，越级、工作区外、无法解析和目录一律 404，不返回 provider 诊断或解析后路径。调用方拿到的段可以继续交给 `files`／`read`，因此远端文件与本地文件走同一份预览。

`search` 从会话工作区根递归查找文件和目录。`query` 去掉首尾空白后必须非空，按子串匹配名称，含 `/` 时匹配相对路径，均忽略大小写。`includeHidden` 控制是否包含以点开头的条目，`respectGitignore` 控制是否应用沿途的 `.gitignore`。`excludedPaths` 只接受名称或工作区相对路径，名称适用于任意层级，排除目录会跳过其后代。搜索跳过版本控制元数据目录，不跟随符号链接。

每个匹配项带有 provider 返回的原始 `segments`。匹配数超过返回上限时，`truncated` 为 `true`。达到遍历上限、路径超限或部分子目录、忽略文件读取失败时，`incomplete` 为 `true`。断开连接会取消搜索，超时返回 504 `search-timeout`。

只有目录 target 可以推进名称链，预览的最后一段必须仍是普通文件。列表响应包含 `displayPath`、普通 entry 元数据和 `truncated`，单层最多 2,000 项。预览在 `previewMaxBytes` 内完整读取：Markdown、HTML、SVG、代码和其他严格 UTF-8 文本返回 `kind: text` 与对应 format；支持的图片返回 `kind: image`、MIME 与 base64；视频按扩展名返回 `kind: video` 与 MIME，不内联内容，字节由 `media` 路由在 `mediaMaxBytes` 内发送；含 NUL、无效 UTF-8 或超限文件返回 `kind: unsupported`，不返回原始内容。超限响应以 `truncated: true` 明确区分。所有预览响应都带读取时 `ctx.fs.stat` 得到的不透明 `version`。

保存只接受已存在的普通文本文件，完整内容受同一个 `previewMaxBytes` 限制。Host 重新校验会话 cwd、路径段与 containment 后，以 `replaceIfVersion` 调用 `ctx.fs.writeText`；策略存在时传入按该 Session 解析的 `SandboxExecutionPolicy`（会话是冷的时按部署默认策略解析，工作区根仍取该会话 cwd）。基础版本过期或文件消失返回 409 `file-conflict`，只读或沙箱拒绝返回 403 `file-readonly`，超限返回 413，非文本目标返回 400。成功返回新 `version` 与 `operation`，不返回 provider target key。客户端不会用新内容盲目覆盖外部改动。

上传请求使用 `Content-Type: application/octet-stream`、`x-session-id: <live session id>` 和 `x-file-name: encodeURIComponent(file.name)`，body 是原始文件字节。仅本机回环同源、有普通本地工作区的 live Session 可上传；经 SSH 启动的 Host、Remote-SSH marker（包括损坏 marker）、缺少或替换的工作区均拒绝。文件由 `ctx.fileLibrary` 保存到解析后的 Coding home 的 `files/uploads/` 并在 SQLite 登记，工作区不创建 `.dsh-uploads/`。文件名合成重音，只保留 Unicode 字母数字、空格及 `._-`；其他字符替换为 `_`，保留安全扩展名并按 UTF-8 字节截短。空名、无法解码或无可见名称拒绝。字节写完后服务复核原 live Session、cwd 与工作区身份，登记成功才返回绝对 `{ path }`，可供本地 `@file` 引用；跨会话文件列表由文件库持有。原始流超过 32 MiB（或声明长度已超限）返回 413；无本机工作区、远端或存储失败返回 409；无 live Session 返回 404，其他无效请求返回 4xx。失败响应不包含内部路径。

<a id="browser-terminal"></a>
## 用户终端

终端 upgrade 要求 `sessionId`、`cols`、`rows` 各出现一次，允许额外携带一个小写 UUID v4 格式的 `resumeId`，并要求该身份同时拥有相互对应的 live Session 与 live Agent。进程从 `agent.ctx.get('subprocess')` 取得执行 provider，在 `Session.header.cwd` 所在执行世界中启动，不回退到无法证明同一执行世界的 Host provider。Shell 按 `zsh`、`bash`、`fish`、`pwsh`、`powershell`、`cmd` 顺序探测；POSIX Shell 使用 `-i`，PowerShell 使用 `-NoLogo`，`cmd` 不附加 POSIX 参数。

server-to-client 帧封闭为 `ready`、`output`、`exit`、`error`，client-to-server 帧封闭为 `input`、`resize`、`close`。输入、消息和终端尺寸都有固定上限；二进制、额外字段和越界值会关闭连接。合法 resize 会调用统一的 `SubprocessTerminalHandle.resize()`：本地 `node-pty` 覆盖 POSIX 与 Windows，本地 Remote-SSH provider 把请求交给 Go agent 的 Unix PTY 或 Windows ConPTY，其他 provider 由 seam 的同一方法承担。显式关闭标签会释放对应进程。收起底栏或切换面板不会关闭连接。

本地工作台协商 `coding.terminal.resume.v1` 后，Host 使用 dsh 的 `BrowserTerminal` 保存屏幕与尚在运行的进程，通过 `ready.resumeId` 返回本次 Host 生命周期内的随机标识。重新连接时仍需通过相同的来源、Agent 实例和工作区检查。活跃连接不能被另一窗口抢占，断线后也不会自动重发按键。进程已回收时重新分配并返回新标识。

独立多主机终端页、Remote-SSH 工作区和经 SSH 启动的 Host 都按连接持有 PTY。关闭连接会结束这些进程。Agent 卸载和 Host 退出时会回收所属的活跃与断线终端。

## 进一步探索

- [Client 包](../../client/ui-open-in-app/README.md)——页头分流、固定文件工作台与 xterm 底栏。
- [文件系统子系统](../../../docs/subsystems/filesystem.md)——provider target 身份与 Remote-SSH 路由。
- [原生命令工具](../../util/native-command/README.md)——免 Shell 命令与平台路径打开。
- 功能决策——包归属与替代方案。

<a id="model-experience"></a>
## 模型体验

无，因为这些经认证的人类界面路由不会改变提示词、工具、Session 事件或模型结果。

#### KV 缓存影响

无；本包从不组装或发送 provider 请求。

## 已知限制与延后工作

- **应用 catalog 在构建期固定。** 自定义 handler 需要独立的设置与命令校验契约。
- **macOS 发现只检查已知应用根。** 改名或移出这些根的 bundle 不会被找到。
- **图标保真度取决于平台标准 API。** Windows 提取为 32 px；Linux 跟随 hicolor/pixmaps 而非当前主题。
- **工作区文件列表不分页，保存只覆盖已有文本文件。** 最多列出 2,000 个直接子项；超限预览不提供局部内容。
- **远端条目不能交给本机应用。** `entry-action` 在 Remote-SSH marker 或经 SSH 启动的 Host 上按 `workspace-unavailable` 拒绝：条目只存在于远端执行世界。
- **本地终端只在本次 Host 生命周期内恢复。** 快照保留在内存中。进程退出、Agent 更换或超过保留期后，旧标识不能恢复原进程。

**运行时 invariant：** companion 只保留包归属，不增加关系。真实 Loader/WebServer 测试覆盖认证路由、upgrade 注册及释放；聚焦测试固定 Session containment、预览上限、封闭帧、Shell 参数和 PTY 清理。
