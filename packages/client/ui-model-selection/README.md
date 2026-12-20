# coding-client-ui-model-selection

模型选择插件（浏览器侧）：**两个入口共用一份会话级目录**，由 `ModelDirectoryResolver`（`ctx.modelDirectories`）持有。对于普通会话，`/model` popupSelect 贡献项（经 `ctx.commandUi` 注册）与 composer 的具名 `conversation.input.model` slot 都通过同一个 `ModelDirectory` 实例，经 `session.models` 加载会话的模型目录，并经 `session.selectModel` 提交。composer 入口收起时回显当前模型名称及已公布的推理等级；展开后底部入口显示「选择强度」，紧凑弹层在视觉上仅显示当前档位、模型名称和滑轨，其表面与未填充轨道随亮色／暗色主题切换。拖动时预览档位名称与颜色，最高档（包括 Ultra／xhigh，或模型公布列表中的最后一档）的星点会以克制的亮度变化闪烁；开启减少动态效果时保持静态。松开或键盘操作结束后提交适配器为确切模型公布的离散等级，右上角可重置为默认值。适配器公布的档位说明保留为滑块的辅助描述。点击模型名称打开并排的渠道与模型选择器：左侧列出 Host 公布的渠道，右侧只展示当前渠道的模型，并可按名称或 ID 搜索。当前模型没有可调等级或不在目录中时，入口直接打开模型选择器。选择器受视口和对话区裁切边界约束。渠道列底部固定一个「模型设置」入口：它先收起菜单，再经设置底座的 `ctx.settingsPanel.open('models')` 把用户带到设置页的模型分区，便于在同一处添加渠道或改默认模型；设置外壳缺席时该入口不渲染，渠道列表本身仍占满整列滚动。`/model` 应用原生模型的默认推理强度。

[连接 Codex](../../../docs/user/guide/providers.md#连接-acp-程序)后，两个入口都列出 **Codex · ACP** 分组。用户可在本地普通持久会话首次发送前选择具体模型，收起的入口显示「模型名 · ACP」。该渠道没有可调推理档位。建立对话历史后，如需在原生和 ACP 之间切换，或更换 ACP 来源或模型，须新建会话。

Host 报告的 `ModelSelection` 是唯一的会话选择事实，其中包含提供方、模型与可选的推理（reasoning）强度；但只有当该提供方／模型对仍在已公布分组中时才会回显。目录行缺席时，可路由的选择保持不变，但模型区域会提示 `Select model`；系统不会合成陈旧行，且在用户选择已公布的模型之前不会提供推理强度选择。目录加载与选择共享一个代次计数器，旧响应不会覆盖新结果；连接重置会丢弃所有常驻目录投影，并在显示前重新拉取 Host 恢复的选择。各提供方的元数据获取失败会内联列出，同时可用分组仍可选择；选择失败会保留先前的选择和目录。

只有 Host 明确返回 `session.models.routable: false` 时，插件才通过 `ctx.conversation.blocks` 禁用输入框并显示提示。首次加载前或加载失败时的 `null` 不阻断发送。原生模型即使缺少目录行也可能有适配器可用。ACP 要求原渠道和模型均可用，断开连接会阻止已选会话发送，重连同一来源并恢复对应模型后自动解除。

目录按会话惰性解析（`ctx.modelDirectories.directoryFor(sessionId)`），随会话作用域一并 dispose（资源释放）。已寻址 subagent 会话不公开任一入口，其目录会拒绝加载、选择与重新连接刷新，因为绑定到 agent（智能体）的普通模型 RPC 会在直接 parent 继续执行路径之外激活持久化 child 历史。

收到 `llm/adapters-updated`、`acp/channels-updated` 或 `settings/document-updated` 时，所有常驻会话目录都会重新加载。模型菜单和 `/model` 的渠道名称取自 Host 返回的分组。

`/client` 导出面为插件本体（`apply`/`inject`）、`ModelDirectoryResolver`、`ModelDirectory` 及其状态形状、slot 注入面类型。

## 模型体验

两个入口都通过 `session.selectModel` 提交选择，菜单操作不增加提示词内容。原生模型选择在下一次请求组装时生效，运行中的步骤保持原选择，实际使用的模型记录在 `request/header`。ACP 选择直接写入本会话的 `agent/execution-target`，首次发送时由 Codex 接管对话和工具执行，不改新会话默认值。

#### KV Cache 影响

切换路由可能减少提供方侧后续请求的缓存复用，或使其失效；提示词前缀本身不受影响。

## 已知限制与暂缓事项

- **无创建期或已寻址 subagent 选择**——两个入口都要求既有普通会话的 agent；没有可纳入会话创建的草稿阶段模型选择，subagent 继续执行也有意不公开独立的模型选择约定。
- **目录名仅供呈现**——选择与持久化使用提供方／模型／推理强度 id；目录查询或确切模型元数据查询失败的提供方以不可选失败行列出，重新加载前保持原样。
- **不能任意输入推理强度**——composer 仅提供确切模型由适配器公布的离散等级；适配器没有推理元数据时不提供等级选择。重置提交不含 `reasoningEffort` 的选择，由 Host 解析模型或提供方默认行为。
