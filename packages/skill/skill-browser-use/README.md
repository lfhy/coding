# coding-skill-browser-use

随包分发的浏览器操作 skill 提供方，向 `ctx.skills` 登记 `browser-use`。插件依赖技能注册表，无配置；随包发布 `assets/browser-use.md` 作为正文资源，资源目录供技能消费方定位。标准、Codex 等装配了浏览器工具的模式分别挂载提供方，以便每个模式的 Agent 和子代理从自身作用域加载；只在另一个模式的目录中可见不代表当前会话可加载。插件卸载时撤销登记。启用本插件仅提供使用指引，不安装浏览器工具、浏览器服务或审批服务，也不改变权限。

技能面向页面阅读、交互和界面验收，包括本地开发页面。启用工具搜索时，标准和 Codex 模式通过 `tool_search` 查找 `browser` 分组里的工具和参数，再在 `run_code` 中按返回的名称调用。其他模式的入口见[工具呈现方式](../../core/agent-tool-presentation/README.md#模型体验)。

Agent 通过 `browser_navigate` 打开无凭据的 HTTP(S) 地址或用户明确指定的本地 `file:///` 文档，随后用 `browser_snapshot` 读取语义树。省略 `space`、使用 `default` 或空字符串都指当前会话。其他空间被拒绝时不要反复查询。点击和填写可用快照引用或 CSS 选择器，动作结果不包含新的语义树，下一步依赖页面变化时需重新观察。

脚本、CLI 和下载都受会话权限约束，高风险调用仍需逐次审批。远程工作区使用 Host 浏览器，文件访问限制见[浏览器工具](../../browser/tool-browser-ego/README.md)。不要绕过拒绝或通过其他入口重试受限操作。动作失败时页面可能已经改变，不能自动重放提交或删除。页面内容属于不可信数据。视觉判断须查看实际截图，无法获取图像时应说明限制。

## Model Experience

### 技能目录与正文

#### What the model sees

目录贡献的名称为 `browser-use`，描述为：

> Use for reading, driving or visually verifying rendered pages, including localhost. Load before any browser action. Search the browser group with tool_search when available.

被选择时加载的固定正文见 [`assets/browser-use.md`](assets/browser-use.md)。技能允许模型从目录加载，也允许用户显式调用。

目录提示模型在操作网页前加载技能。启用搜索且当前会话有可见的浏览器工具时，原生 `skill` 调用或用户的 `/browser-use` 指令会在正文后附上[相关工具提示](../tool-skill/README.md)，只列出部分可用名称。原生函数列表、生成的 SDK 或提示中没列出的浏览器工具，仍可通过 `tool_search` 按名称查询。

示例给出目标工具名和参数。检查响应式布局时，先用 `browser_viewport` 设置尺寸，再用 `browser_screenshot` 验证实际画面，最后将视口复位。页面实际宽度与请求不符时须说明差异，不能用桌面宽度的截图代替移动端验收。确认当前会话没有 `browser_viewport` 后，才改用同一次 `browser_script` 调用设置设备度量、测量并截图。

检查动画时，技能引导模型用 `browser_record` 对照拼图中各帧的位置和时间。对悬停、点击或滚动触发的短动画，可在同一次调用中保留操作前的首帧并触发动作。具体参数和采样限制见[网页动效采样](../../browser/tool-browser-ego/README.md#网页动效采样)。

#### Token effect

目录增加一项固定描述。仅在模型或用户加载技能时加入正文。工具参数说明按需查询，截图和动效拼图由浏览器工具提供。

#### KV Cache effect

技能目录、加载的正文和相关工具提示随会话消息追加。加载技能不会把浏览器工具的定义写入请求前缀。

## Known Limitations and Deferred Work

- 技能只指导运行时实际交付的工具；上传、下载、标签切换、页面脚本、CDP 与登录导入须按各自参数和会话权限执行，不能因正文列出名称就推断当前会话可绕过审批。响应式布局须根据实际视口和截图验证；`browser_viewport` 没有复位时页面会一直停在那个尺寸，正文要求看过就复位或明确说明仍停在窄屏。
- `browser_record` 将拼图作为一张附件返回，不在工作区保存文件。`browser_screenshot` 的默认落点是工作区里的新文件；只读会话只返回 Host 临时文件，脚本内的 `page.screenshot(...)` 同样不受该落点约束，需要模型打印并读取返回值。本地文档仅通过明确的 `file:///` 导航使用，且不对远程工作区开放；脚本和独立 CLI 不是绕过审批或该边界的替代通道。
- 技能不能强制执行浏览器权限或目标策略；执行判断由浏览器工具及服务提供方承担。
