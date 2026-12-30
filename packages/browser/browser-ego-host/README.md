# Ego 浏览器 Host

`coding-browser-ego-host` 将 [ego-lite](https://github.com/CitroLabs/ego-lite) 的 Node CLI/CDP 运行时接入 Host。需要 Node 22+、本机 Edge、Chrome 或 Chromium、`coding-session` 和 `coding-subprocess`；运行 Web 画面还需要 `coding-host-webserver` 与 `coding-client-connection`。包本身不注册任何 `ego_*` 模型工具：`ctx.egoBrowser.toolDefinitions()` 只返回经过会话检查的定义，由 [按 Agent 审批的消费方](../tool-browser-ego/README.md)决定是否注册为 `browser_*`。宿主不载入归档的上游 Host `apply`，故上游登录导入、设置网关、配对、FFmpeg 下载均不可通过本包访问。

## 当前能力

上游 v0.9.7 的 35 个工具全部移植：`status`、`auth_flush`、`login_import`、`space_open`、`space_close`、`snapshot`、`navigate`、`click`、`fill`、`js`、`cdp`、`screenshot`、`page_info`、`tabs`（列出/打开/切换/关闭）、`wait`、`wait_for_selector`、`wait_for_url`、`wait_for_response`、`key`、`hover`、`read_element`、`select`、`drag`、`scroll`、`upload`、`download`、`check`、`dialog`、`http`、`cli`、`captcha`、`wait_for_human`、`help`、`doctor`、`script`。消费方统一以 `browser_*` 注册，参数形状与上游 schema 一致；审批、远程工作区的本机文件边界与结果上限由消费方执行。Host 将省略的 `space`、空字符串与 `default` 都视为当前会话空间，并将 `space_open`／`space_close` 的 `name: "default"` 映射到本会话；显式指定其他空间仍拒绝，不能用空值绕过隔离。`cli`／`script` 执行前先进入当前会话空间，页面才会出现在该会话工作台。默认每个会话独立任务空间（上游 `sessionScopedSpaces`），浏览器 Profile 持久保存在用户目录，跨会话共享登录态但页面/标签隔离。桌面壳承载页面时（进程环境里有 `EGO_LINUX_CDP_URL`）不再为任务空间开独立 cookie jar：页面落在桌面壳的持久分区里，新登录跨会话与重启保留，空间之间只有页面级隔离。

宿主的 `third-party/upstream/src/` 是上游 Host 源码，构建产物 `third-party/upstream/lib/index.js` 才是运行时入口；`apply()` 收集全部工具定义并由本包暴露，同时注册上游观察窗路由。上游 `/api/ego/*` 与 `/ego/api/*` 统一经过本项目 `connection.requestRejection` 与回环同源栅栏；`spaces`、`stream`、`frame`、`input`、`navigation`、`close`、`status`、`history` 使用本项目按会话过滤的实现，其余上游路由（设置网关、登录导入、watch、video 等）在通过同一栅栏后可用。

`webServer` 和 `connection` 同时可用时才注册 `/api/ego/spaces?sessionId`、`/api/ego/stream?sessionId`、`/api/ego/frame?sessionId&targetId`、`/api/ego/activity` 以及 `POST /api/ego/input`、`POST /api/ego/navigation`、`POST /api/ego/pages`、`POST /api/ego/hover`、`POST /api/ego/viewport`、`POST /api/ego/pointer`。所有入口在读取载荷或启动 worker 前调用 `connection.requestRejection(req)` 并要求 loopback 同源；`spaces` 与 SSE 只发布该 Session 的 target，`frame` 只发布属于该 Session 的目标 JPEG，`activity` 向新连接回放存活会话最近一次活动，再广播新工具启动的会话与计数，不携带页面或画面；只有会改变用户所见画面的调用（导航、点击、输入、滚动、可见窗口等待、原始脚本，以及 `tabs` 的 `open`／`switch`／`close`）才广播，列标签、读页面、截图、等待、查状态、查环境、同步登录态与任务空间准备只写入动作历史，不触发界面展开侧栏。`pages` 只接受所属 Session，空会话复用空白锚页，否则在该空间新建页面；冷启动时画面 worker 可能晚于 CLI 连上浏览器，Host 在有界等待中持续复核会话与归属，直到目录收录新目标才返回成功；同会话并发请求串行化且页面数不超过 30。`hover` 接受经过边界映射的 CSS 视口坐标，先按空间登记核验归属，再由持有页面的 worker 按该页视口边界拒绝越界坐标，返回受限标准光标、标题及无凭据 HTTP(S) 链接；跨源子帧无法读取其 DOM。页面侧真实鼠标移动按目标合并、最小间隔 80ms 异步投递（`Input.dispatchMouseEvent` 要等渲染器确认，单条约 16ms，而画面只有约 1fps），游标与悬停提示由一条约 1ms 的 `Runtime.evaluate` 直接读取，所以面板的指针反馈不再等输入命令返回，鼠标快速划过时也不会把请求排成队列。worker 的封闭 `GET /api/frame` 只采集当前存在页面的画面与实测 CSS 视口 `{targetId,data,mime,vw,vh,ts}`：静止取帧走无损 WebP（质量 100，合法无损帧 base64 超过 1,200,000 字符时先按 `quality` 重采有损 JPEG，即使无损结果超过最终输出上限也不提前失败；最终帧必须是非空合法 base64 且不超过 2,800,000 字符，否则返回 503），实时推流用 `format=lossy` 直接要 JPEG，`mime` 随帧下发。会话画面流按 `cdpFps` 自调度取帧：连续两帧完全相同就补发一张无损帧并把探测降到 4fps，静止画面因此没有编码台阶，页面一变又立即回到实时推流。查询串只接受 `targetId` 与可选的 `quality`（1–100）、`maxWidth`（320–2560 设备像素）、`format`（`lossy`），前三者由 Host 按 `ego-browser` 设置的 `cdpQuality`／`cdpMaxWidth` 逐帧下发，缺省时用 worker 自身配置（有损默认质量 92），其他查询参数、重复字段一律拒绝；单帧按设备像素采集（`Page.captureScreenshot` 不再折算回 CSS 像素，宽度上限 2560 设备像素），HiDPI 面板拿到的是原生像素画面，`vw`／`vh` 仍是 CSS 视口以保持人工输入换算不变；页面目录的视口尺寸仅来自同一目标最近一次成功采集的画面，不读取可能滞后的布局指标；会话归属由 Host 再核验。`viewport` 接受 `{sessionId,targetId,width,height,pixelRatio?,mobile?,reset?}`（面板宽 320–3840、手动预览宽 200–3840，高 200–2160，像素比 1–3 且缺省为 1，多余字段拒绝；复位要求面板宽度至少 320），复核归属后在该页的持久采集会话上把 CDP 页面视口的 `deviceScaleFactor` 设成该像素比，并测量真实宽高；窗口最小宽度及无窗口模式均不阻止窄栏铺满，尺寸不符时失败而不报告虚假的成功。`input` 需要 JSON `{sessionId,targetId,type,...}`，严格核对目标存在且属于该 Session，鼠标坐标在视口内；文本输入有界，`keyDown`/`keyUp` 仅接受受限导航键的 `key`、`code`、`windowsVirtualKeyCode`、`modifiers` 并剔除其余 CDP 字段。错误不派发输入。画面使用只读 CDP 截图轮询；工作台隐藏时 Client 断开 SSE。未命中的 `/api/ego/*` 与 `/ego/api/*` 不由本包注册，不能访问上游 settings、login、watch、resize、close 或 FFmpeg 路由。

`POST /api/ego/navigation` 接受 JSON `{sessionId,targetId?,action,url?}`，`action` 仅为 `navigate`、`reload`、`back`、`forward`；`navigate` 必须带绝对无凭据 HTTP(S) 或严格本地 `file:///` URL，其他动作不得带 URL。Host 拒绝多余字段与跨会话 target，确认目标仍存在并清洗转发到 worker 封闭的 `POST /api/navigation`；worker 对已有 target 分别执行 CDP `Page.navigate`、`Page.reload`、`Page.getNavigationHistory` + `Page.navigateToHistoryEntry`，无历史项或 CDP 失败返回 `ok:false`，不调用模型工具。仅在该会话没有登记页面且没有提供 `targetId` 的 `navigate` 请求中，Host 用 ego-lite CLI 在本会话空间创建首张页面，再复核目标归属：空间自带的空白锚页直接导航到目标地址（与 `pages` 入口及模型侧 `ego_navigate` 的复用规则一致），没有锚页时才 `ego.createTab`；CLI 脚本以 `page` 为预置变量，Host 的局部变量不得与其同名。其他缺少目标的请求均拒绝。人工操作不写入模型输入或其他会话。

浏览器 Profile/状态由 ego-lite 在用户目录保存，不在 Coding 项目根：Unix/macOS 默认分别为 `~/.local/share/ego-lite-linux/profile` 与 `~/.local/state/ego-lite-linux/`，Windows 默认 `%LOCALAPPDATA%/ego-lite-linux/`；可使用 `XDG_DATA_HOME`、`XDG_STATE_HOME`、`EGO_LINUX_STATE_DIR` 与 `EGO_LINUX_PROFILE` 设置实际位置。这些目录可能含网站登录态、浏览记录和空间 target 信息，**不要提交或分享**。Web/CLI 下 Host 强制 `EGO_ISOLATE_SPACES=1`，每个任务空间使用独立 Chromium context；context 创建失败会拒绝运行而不是降级共用页面。桌面壳承载页面时改为共用它的持久分区，目的是让用户新登录的账号在重启后仍然有效。运行时依赖本机已经安装的浏览器，不下载浏览器或 FFmpeg。临时目录中隔离的真机 Edge 测试不会触碰默认 Profile。

除上游工具外，宿主另有 `emulateViewport`：为当前会话的活动页设置或清除 CDP 设备度量（宽 200–3840、高 200–2160、像素比 0.5–3），并读回页面自己的 `innerWidth`／`innerHeight`／`devicePixelRatio`；参数越界、`reset` 与尺寸同时出现、空间里没有页面都给出可操作说明，不启动浏览器进程。消费方据此注册 `browser_viewport`，让模型在一个普通调用里改尺寸再看布局。

人工面板的 `POST /api/ego/viewport` 只调整已核验归属的目标页。手动预览请求带 `mobile`，桌面端由 Host 设置目标 CSS 视口并传入 `dontSetVisibleSize: true`，可见尺寸交给[桌面页面宿主](../../../apps/desktop-electron/src/ego-page-host.ts)控制。Web/CLI 的自动适配、手动预览、复位和采帧前的尺寸复核在同一个目标页内串行执行，使用同一条持久采集连接调整视口，避免取帧时恢复上一次的面板尺寸。预览和复位响应包含页面实测的宽高与设备像素比。退出预览时 `reset: true` 清除设备模拟，桌面端随原生视图布局，Web/CLI 按最新面板宽高和像素比恢复采集。

设置页的「登录渠道」使用一个专用浏览器身份 `SETTINGS_BROWSER_SESSION`（`settings-channel-login`）：它不是会话，不进 `ctx.sessions`，因此不会出现在会话列表里，Agent 的会话浏览器也看不到它的页面。Host 路由对这个身份放行入口准入，页面归属仍由任务空间登记复核，所以它只能看到自己空间的页面。

`recordViewport` 在本会话的活动标签页或 `tab` 指定的本会话标签页上连续采集可见区域。默认只观察，调用记入动作历史，不展开工作台。指定 `trigger` 时，工具会展开浏览器面板，先截取初始画面，再执行一次悬停、点击或滚动，随后继续在同一标签页采样。消费方将拼图作为一张图片交给模型，调用参数和审批规则见[浏览器工具](../tool-browser-ego/README.md#网页动效采样)。

## 运行位置与交互细节

桌面壳原生呈现网页时，面板使用 `/api/ego/stream?sessionId=<id>&frames=off`；该连接只更新会话页面目录（`spaces`），不会启动后台帧采集。省略 `frames` 时，同一连接同时提供目录和帧流，供 Web 面板显示。原生视图依赖窗口尺寸，由截图临时调整的视口不得用作它的持续画面来源。

桌面工具没有已选定的标签时，优先在本会话空间内选中工作台实际呈现的页面，不会把排在前面的后台空白页当作活动页。其他会话呈现的页面不会成为候选。

- **外部 CDP 端点**：Host 进程环境里已有 `EGO_LINUX_CDP_URL` 时（桌面壳在启动 Host 前注入的虚拟端点），运行时的 `ensureBrowser` 直接连该端点而不启动本机浏览器，页面由桌面壳承载；此时 `/api/ego/stream` 与 `/api/ego/frame` 没有真实画面来源，工作台改走原生呈现，`--open` 也不再换出独立窗口；下载由桌面壳按 `Browser.setDownloadBehavior` 落盘并合成 `Page.downloadWillBegin`／`downloadProgress`，运行时的下载工具照常可用。
- **默认无窗口**：`headless` 默认开启，浏览器只在工作台面板里出现，不会把独立窗口弹到用户前台。配置为 `false` 才回到可见窗口。启动模式记录在浏览器状态文件里：复用一个旧状态（没有记录）或与当前配置不一致的实例时先关闭再按配置启动，因此切换设置或升级后不会继续沿用旧窗口；`--open` 打开的窗口有自己的意图记录，下一次工具调用不会把它关掉。用户在面板里主动要求换窗口时走 `POST /api/ego/window`（JSON `{sessionId}`，会话有效才执行），Host 用运行时的 `--open` 换成同 Profile 的可见窗口，登录扫码与人机验证都在这个入口完成。
- **默认窗口与面板视口**：运行时以 `--window-size=2560,1080`、`--force-device-scale-factor=1` 启动，独立的 Agent 页面按宽桌面布局渲染（Xvfb 虚拟屏幕同步为 2560×1080）；工作台展示时，页面在 worker 的持久 CDP 会话里按栏宽高重排，无窗口模式与宽度小于 Chromium 最小窗口宽度时仍可铺满。右栏走单页 `GET /api/frame` 原生视口截图；设置中的 `cdpMaxWidth` 默认 2560，仅限制独立视频采集接口的单帧宽度，不决定右栏截图尺寸。
- **会话页面截图**：`captureSessionPage` 在同一 HTML 路径内容更新后再次调用时重读新文档，复用同会话标签但不复用旧 DOM；新文档未确认加载时不截图。截图不包含 Agent 光标覆盖层，捕获结束恢复显示。
- **视口内截图不改窗口**：Chromium 带 `clip` 的 `Page.captureScreenshot` 会临时调整原生视图尺寸，有可见窗口时表现为页面整块闪一下。运行时在传输层把「从 (0,0) 起、未缩放、宽高等于内视口」的 `clip` 去掉再下发，取回的是同一张 surface；元素截图、整页截图（`captureBeyondViewport`）和读不到视口时仍按原参数截图。像素比不为 1（`clip.scale` 小于 1）的截图不在改写范围内。
- **页面光标标签**：`cursorName` 默认 `Agent`，通过 `EGO_LINUX_CURSOR_NAME` 传给运行时；模型渠道是逐会话选择的，因此默认标签只描述角色，不写具体厂商。面板的窗口入口复用同一份环境（由上游按当前设置计算），因此换成可见窗口后光标标签与启动模式仍与配置一致。
- **指针外观与空闲隐藏**：黑色圆角箭头带白色轮廓和深色气泡。气泡仅显示名称和当前动作，靠近窗口边缘时会换边。移动、点击、输入和阅读会唤醒指针，按住拖动期间保持可见，停止约 1.5 秒后箭头与气泡一同淡出。空闲计时由页面持有，不依赖工具进程继续运行。空闲不会修改用户的显示开关或清除主动添加的高亮。启用减少动态效果时不播放扫描、波纹和淡出动画。
- **隐藏页面指针**：`POST /api/ego/pointer`（JSON `{sessionId,visible}`，多余字段与非法布尔值拒绝）做两件事：把可见性写进状态目录的 `agent-cursor.json`，并在当前活动页注入／摘除一条只匹配运行时指针元素（`#ego-agent-cursor-overlay`）的隐藏规则。两层缺一不可——页面里的规则立刻生效，而且不依赖指针由谁绘制、运行时的代码是新是旧；状态文件则让之后启动的运行时进程在每次渲染、每次导航后自己跳过指针，因为指针会在每次动作与导航后重画，重画它的是另一次工具调用的进程（默认是常驻 `--serve`）。脚本只在运行时提供 `ego.setAgentCursorVisible` 时额外触发一次重画，旧进程没有这个方法也算成功。只处理当前活动页：切标签会改变浏览器真正的前台页面，而开关不该顺带换页；其它页面的残留指针在它自己下一次被操作时按状态文件消失。空间里没有页面时状态照样生效，脚本本身失败则回滚并返回 503。`GET /api/ego/status` 回报 `pointerVisible`，面板据此渲染开关，不再自己存一份。开关是宿主级的（运行时没有会话级配置），对所有会话生效。
- **地址栏协议与失效页面**：`POST /api/ego/navigation` 接受没写协议的地址（`主机[:端口][/路径]`），由 Host 先探测 https（HEAD 请求，单协议 1.2s 上限，自签证书也算可用），握手失败再退回 http；两个都不通时仍按 https 交给浏览器，由页面显示它自己的错误。判断“这个会话还有没有页面”只看 worker 报告的活动页面：状态文件里可能留着上一个浏览器进程的 target，重启之后它们不能让会话再也打不开页。导航失败按状态区分：409 表示目标页面已经不在了，503 表示浏览器或 worker 暂时不可用，其余才算地址本身有问题——面板据此给出不同的下一步。
- **CSS 选择器范围**：`ego_click`、`ego_hover` 对 CSS 目标先在顶层文档定位；找不到时回退到穿透 open shadow root 与同源 iframe 的查找，再按元素中心发真实鼠标事件。多匹配、无效选择器与不可见目标仍以原错误失败，不会改点别的元素。
- **标签页操作**。模型的 `browser_tabs` 调用底层 `ego_tabs`。列举标签只返回当前任务空间的页面，空会话返回空列表，不会自动打开空白页。`switch` 和 `close` 会先核对目标是否属于当前空间。切换成功后，后续工具在所选页面执行。目标无效时返回当前可用的 id 列表，`open` 失败时返回底层原因。
- **常驻执行器的 CDP 会话**。桌面端常驻运行 `ego-browser --serve`。harness 切换标签时只丢弃旧会话引用，运行时收到新连接的 attach 回包后负责释放同一标签的旧连接。旧连接的解除通知即使晚到，也只清理对应的会话，后续读取和点击可以继续使用新连接。当前连接断开或页面关闭时，通知仍会照常转发。桌面端点按页面与连接上限回收最久未用的会话。
- **响应式与移动端验证**：`emulateViewport`（模型侧 `browser_viewport`）把当前页固定成给定 CSS 视口，或清除覆盖回到窗口尺寸；结果回报页面自己读回的实测宽高与 `devicePixelRatio`，请求值与实测不符时以实测为准。本组装的常驻执行器持有跨调用的 CDP 会话，覆盖因此在后续工具调用之间保持，直到 `reset`、页面关闭或下一次设置。一次性 `ego-browser nodejs` 进程下 CDP 会话随调用结束失效，`ego_cdp` 单独设置 `Emulation.setDeviceMetricsOverride` 对后续调用与截图都不生效，那时只能在同一次 `ego_script`／`ego_js` 调用里设置覆盖再取测量或 `page.screenshot`。`deviceScaleFactor` 只改变渲染精度与 `devicePixelRatio`，截图尺寸仍是 CSS 像素。模型侧的 `browser_viewport` 不启用人工预览的居中缩放。Web/CLI 右侧面板的单帧由另一个 worker 的采集会话设置视口，模型侧的覆盖不会带到那一帧。设置卡的 `viewportWidth`／`viewportHeight` 相反：非 0 时每次工具调用都会在切换标签后重放固定视口，并覆盖 `browser_viewport` 的效果——需要按模型给的尺寸看布局时保持这两个设置为 0。

## Host 生命周期与页面保留

Coding 组装在挂载时把 `keepBrowserRunning` 置为 `true`：Host 运行期间不注册上游的空闲停止定时器，并给每个浏览器子进程注入 `EGO_LINUX_SPACE_IDLE_MIN=0` 与 `EGO_KEEP_SESSION_PAGES=1`。因此「放一会儿页面自己消失」不再发生——页面的存活只取决于用户关闭、会话结束或 Host 退出，不取决于最近一次浏览器工具调用距今多久。上游设置项 `idleTimeoutMin` 仍被接受与解析，但在此组装下不生效，「浏览器」设置卡也不再展示它。

浏览器进程仍会在 Host 卸载时正常停止。之后再次启动时，运行时会发现该会话旧的 target 全部失效，把当时的网址（仅 `http`／`https`／`file`，去掉带凭据的地址，每会话最多 30 条）记入该空间的 `pendingRestore`；面板请求本会话目录时，Host 通过 `ego.restoreTaskSpace` 在会话自己的任务空间与隔离 context 中重建这些页面，然后照常返回目录。触发范围受限：只处理 `coding-ego-<hash>` 具名会话，`user` 持有的空间一律跳过，其它会话的页面不会被这一路径打开，同一会话最多每 30 秒尝试一次。页面内容、表单、登录态与滚动位置都不保存，恢复的是地址。

## 验证

从仓库根运行：

```sh
pnpm exec tsc -b packages/browser/browser-ego-host/tsconfig.json
pnpm exec vitest run packages/browser/browser-ego-host/tests
DSH_EGO_EDGE_SMOKE=1 pnpm exec vitest run packages/browser/browser-ego-host/tests/edge-smoke.spec.ts
```

修改 `third-party/host/worker/` 后，从包目录重建已跟踪的 worker 入口（不编辑 `bin/` 生成代码）：`pnpm exec tsdown third-party/host/worker/ego-cast-worker.ts --no-config --out-dir bin --no-clean --format esm --platform node --target es2024 --no-dts --no-sourcemap`。运行时入口是 `bin/ego-cast-worker.mjs`，源码变更须与其一同交付；它只依赖 Node 22.19+/24 自带的 `WebSocket`，无需运行时安装 `ws`。

仅在 macOS 安装 Edge 时运行第三条验证命令，自动创建独立临时 XDG 数据目录并在结束后停止该次浏览器；其它测试不要求浏览器。来源、原始授权、快照增补见 [许可来源说明](NOTICE.md)。

## Model Experience

### What the model sees

本包不直接向模型注册工具、提示词或上下文。消费方注册 `browser_*` 工具并负责将 `browser_screenshot` 的单张截图或 `browser_record` 的多帧拼图作为图片附件返回给模型。

### Token effect

此包单独挂载不增加模型请求 token；消费方注册有限工具后 schema 和调用结果按正常工具流水线计入 token。

### KV Cache effect

此包不修改模型请求前缀；仅消费方工具集合变化时改变工具 schema 前缀。

## Known Limitations and Deferred Work

- 上游全部 35 个工具均已注册；风险由消费方按会话审批与远程工作区的本机文件边界兜底。上游 Web/TUI 的完整前端与 `src/client` 未移植，右侧面板是本项目自行实现，因此部分上游面板专属控件（动作历史抽屉、视频后端切换、设置页）只部分对齐。
- `recordViewport` 通过 CDP 定时截图，不依赖 FFmpeg。处理每张截图需要时间，无法保证严格等间隔采样。独立的视频采集功能需要 `captureBackend=ffmpeg` 与本机 FFmpeg，默认使用 CDP 画面。上游 FFmpeg 下载服务未接入。
- `stream` 当前每秒采集本会话活动页；选择非活动页时 Client 应按需调用 `/api/ego/frame?sessionId&targetId`。没有该补充查询，非活动页没有流式画面。
- 本地 loopback worker 本身不能作为网络安全边界；Host 入口只信任 `connection` 与同源 loopback。画面 worker 按 `EGO_LINUX_STATE_DIR` 各自保存记录，启动时不会终止别的状态目录中的进程；不同 Host 实例共享同一状态目录或 Profile 时仍需按部署单实例管理，避免页面或状态文件互相抢占。
