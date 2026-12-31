# coding-tool-browser-ego

模型侧的 Ego 浏览器工具消费方。需同时挂载 `coding-browser-ego-host`、`coding-tools`、`coding-attachment` 与 `coding-user-approval`；有效沙箱模式由可选的 `coding-sandbox-policy` 按调用会话解析。宿主返回完整工具定义，本包全部登记并把 `ego_*` 名称映射为 `browser_*`；空间参数的说明改为本会话页面，其余说明替换旧工具名，参数形状和输出 JSON Schema 保持不变。不引入旧浏览器作为回退。本包还注册 `browser_viewport` 和 `browser_record`，分别调用宿主的 `emulateViewport` 调整视口和 `recordViewport` 采集网页动效，沿用浏览器工具的审批、结果上限与错误处理。函数插件没有公开配置；注册项随插件卸载撤销。

本包将全部 `browser_*` 工具登记到 `browser` 分组，包括 `browser_viewport` 和 `browser_record`。启用[工具搜索](../../core/tools/README.md)后，模型用 `tool_search` 按分组或工具名查找参数。`both` 和 `code` 模式通过 `run_code` 调用返回的工具，`native` 模式使用 `tool_call`。搜索只读取工具定义，调用时仍逐项检查权限。

每次调用要求活跃 Agent 和审批服务；浏览器属于执行工具的那台 Host，因此 Remote-SSH 工作区照常可用；上传源文件与本地 `file:///` 导航要在 Host 上读文件，审批前后各查一次工作区 marker，远程会话不能用它们读写 Host 本机文件。远程会话也不能用回环地址打开远端服务：URL 主机是 `127.0.0.1`、`localhost`、`::1` 或 `0.0.0.0` 时，浏览器在 Host 本机只会连到本机，审批前直接拒绝，并引导模型让远端服务监听 `0.0.0.0`、改用服务器 IP；`browser_script`／`browser_cli` 里的地址不经过这项检查。截图与下载只在 Host 上落盘：远程工作区的落点被丢弃，操作本身照常完成（见下）。会话有效沙箱模式为 `danger-full-access` 且审批策略为 `never` 时，常规浏览器操作免于弹窗；其余组合调用 `approval.request`，只接受本次的 `allowed-once`。拒绝、取消、无人应答与权限在等待期间变更均不会调用宿主。审批理由可包含操作、目标 HTTP(S) origin、视口尺寸或录制参数，不显示 URL 路径、查询、表单、文件路径、空间名和脚本。宿主还须按会话隔离浏览器空间并禁止模型选择其它空间；本包不提供跨会话空间能力。

上游脚本、CLI、CDP、HTTP、登录导入、空间管理、上传下载与截图全部登记，参数形状原样交给 Host；模型给出的文件路径改为按会话工作区解析（见下），其余结果上限、远程工作区的本机文件边界和逐次审批保持不变。

模型看不到 Host 进程的当前目录，因此上传、下载与截图这三类文件参数的相对路径以会话工作区为基准，绝对路径也必须留在工作区内：上传只读工作区内已有的常规文件，截图与下载写工作区内尚不存在的新文件（不建目录、不覆盖、不跟随符号链接）。`browser_screenshot` 省略 `path` 时依次尝试 `browser-screenshot.png`、`browser-screenshot-2.png` 等文件名，结果里的 `path` 始终是绝对路径，模型据此直接读取或在后续调用中复用。只读会话不能把浏览器产物写进工作区：带路径的截图与下载在审批前拒绝，省略路径的截图仍可取回 Host 临时文件。远程工作区没有可写的落点：Host 浏览器写不到远端工作区，截图与下载的落点在那里被丢弃并退回提供方的临时文件（截图仍返回模型图片块），而不是让整次调用失败；上传源文件与 `file:///` 没有这种退化形式，仍按远程工作区拒绝。改写发生在审批之前，因此不合规的路径不会先弹一次审批；放行后还会复查一次，审批期间工作区被切到远程时，已经解析成 Host 绝对路径的落点同样被拒绝。

上游脚本工具（`browser_script`、`browser_cli`）里的相对路径属于 Host 进程而不是会话工作区。本包不改写脚本文本，只在工具说明里要求模型写绝对路径并打印 `page.screenshot(...)` 的返回值——那个返回值就是 PNG 的绝对路径。

`browser_screenshot` 读取宿主保存的常规 PNG，指定落点时先核对宿主报告的路径与本次授权的文件一致。单张截图与动效拼图均经 `ctx.attachments.saveImage` 持久化后返回模型图像块。上游规范结果原样保留，超过 64 KiB UTF-8 JSON 的输出明确失败而不截断破坏 schema；截图原始图片大于 100 MiB 或附件准入失败时整个工具调用失败。调用失败不会直接回显宿主的异常路径和敏感 URL；工具结果仍需由调用方识别失败与状态后再继续动作。

## 网页动效采样

`browser_record` 在一次调用中采集同一标签页的可见区域。`tab` 可指定 `browser_tabs` 列出的本会话标签 ID，省略时使用活动页。`durationMs` 指定录制时长（200–10000 毫秒，默认 2000），`frames` 指定包括首尾画面在内的帧数（2–12，默认 6）。两项均取整数。

省略 `trigger` 时只观察页面。要捕捉短暂的交互动画，可在第一帧后执行一次动作。`trigger.action` 取 `hover` 或 `click` 时，用 `trigger.selector` 指定目标。取 `scroll` 时，用非零整数 `trigger.deltaY` 指定垂直滚动量，正值向下，绝对值不超过 10000。一次审批覆盖采样和指定动作。动作可能已生效，调用失败后应先检查页面，避免重复提交。

在 `run_code` 中可按搜索结果调用录制工具。

```js
return await tools.browser_record({durationMs: 600, frames: 6, trigger: {action: "hover", selector: ".card"}})
```

拼图只保存为会话附件，不接受输出路径，不向工作区写入单帧或视频，也不采集音频。只读和远程工作区同样可在会话权限允许时使用。

## Model Experience

### 浏览器工具

#### What the model sees

启用搜索时，模型按需读取[浏览器工具](../../../docs/tool-catalog.md#coding-tool-browser-ego)的描述和参数。关闭搜索时，注册表按呈现模式逐项提供原生定义或 SDK 声明。

工具说明使用 `browser_*` 名称。省略 `space` 即操作本会话，打开或关闭空间时可用 `default` 别名。显式指定其他会话空间会收到省略空间字段的提示。远程工作区以回环地址导航或抓取会在审批前收到诊断，提示使用服务器 IP。上传、下载与截图的路径说明区分工作区文件和 Host 临时文件。`browser_script` 和 `browser_cli` 的说明要求使用绝对路径并打印 `page.screenshot(...)` 的返回值。

`browser_viewport` 先设尺寸，再用 `browser_screenshot` 检查实际布局。宽度为 200–3840 CSS 像素，高度为 200–2160 CSS 像素。可设置 `mobile` 和 `deviceScaleFactor`（0.5–3）。越界与自相矛盾的参数由宿主拒绝。结果回报页面实测的宽高与像素比，视口覆盖保留到 `reset` 或页面关闭。上游工具保留原始规范 JSON，`browser_screenshot` 附带单张截图。结果过大或调用被拒时仅返回错误文本。

`browser_record` 返回一张拼图及其行列数和各帧的实际采样时间。画面从左到右、从上到下按时间排列，帧序号和相对起点的毫秒数标在画面外。

#### Token effect

启用搜索时，浏览器工具的逐项定义不占用请求前缀，模型只需读取相关搜索结果。关闭搜索时，每次请求都要携带可见工具的定义。每次成功调用的规范 JSON 最多 64 KiB。`browser_screenshot` 和 `browser_record` 每次各占一张图片的模型预算。

#### KV Cache effect

启用搜索时，加载浏览器技能、搜索和调用都不会改写原生工具列表或生成的 SDK。关闭搜索时，工具卸载、可见性或定义变化可能影响前缀复用。模型收到的结果追加到会话历史。

## Known Limitations and Deferred Work

- 采样间隔可能有偏差。短促动作可能发生在两帧之间，循环动画也可能每帧都处于同一位置。可缩短采样时长、增加帧数或调整间隔，不能仅凭几帧相同就认定页面静止。

- 脚本、CLI 与 CDP 在 Host 进程里执行，脚本自身的文件读写不受会话工作区与沙箱模式约束；本包只把上传、下载与截图三类文件参数落到工作区，其余入口仍依赖会话审批，建议按会话收紧权限。
- 真实写文件时宿主必须使用禁止符号链接跟随的原子方式；本包的执行前 realpath/lstat 无法单独消除跨进程 TOCTOU 竞争。
- 上游帮助会宣传本产品禁用的脚本与跨会话工具，因此不登记 `browser_help`；页面观测属于页面自身内容，不对其中的文字做命名替换。
- `browser_viewport` 改的是该页的 CDP 设备度量，不是桌面壳原生视图或 Web 面板的容器尺寸：桌面端里页面按新视口渲染在视图左上角、其余区域留白，Web/CLI 的右侧单帧仍按面板宽高采集，模型要看缩窄后的整页布局应以 `browser_screenshot` 的结果为准。上游设置项的 `viewportWidth`／`viewportHeight` 非 0 时会在每次工具调用前重放固定视口并覆盖本工具的效果。
