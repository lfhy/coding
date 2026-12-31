# coding-client-ui-tool

Client 工具展示插件。`ui-conversation` 通过 `conversation.chat.node` 的匹配 key 分发每个已排序的 `tool-call` Conversation Node；本包渲染其中的 root 及其 Code Dispatch 子调用，并把每个原子调用通过 keyed slot `tool.call.toolview` 分发。没有注册的工具名称使用通用卡片。

[按需工具](../../core/tools/README.md#按需工具)的搜索行显示查询和匹配总数，参数定义保留在展开详情中。纯原生的 `tool_call` 显示目标工具名，Code Mode 子调用按实际操作显示。

业务 UI 包只注册 wire 工具名称和原子视图，不配对会话事件、不重建 transcript（文本记录），也不拥有 root/subcall 拓扑。运行时仍对 call/result 配对、生命周期和递归 `subCalls` 投影拥有最终决定权；conversation view 仍对 ChatFlow 位置拥有最终决定权。

## 渲染约定

`ToolCallTree` 接收一个已经包含递归 `subCalls` 的 root `ToolCallBlock`、selection 状态、会话 `cwd`，以及用于打开文件和检查调用的 Host 回调。它递归遍历标准调用块，让 root 与任意深度的 child 经过同一条原子分发路径，不订阅独立的 parent-to-children map。

每个 root 和 child 包装层都保留 `data-chat-anchor-key="call:<id>"` 与 `data-chat-call-id` DOM 约定，供分页和 selection 使用。

本包还通过 `ToolDetails` 填充 `conversation.details.tool`。行 renderer 与详情 renderer 共用同一组面向 `terminal`、`read`、`diff`、`search` 和 `web` render intent 的纯 card model。未知的 intent 标签和格式错误的 wire card 数据都会回退为压平的工具结果文本。

通用行把已知工具名称归类为 search、read、shell、write、edit、delete、code 或 generic 变体；删除用自己的垃圾桶图标与「Delete」标题，不会被画成编辑。运行中、成功、失败和中断状态只来自冻结的 call/result slice。只有用户调用 Host 打开文件回调时，文件路径才相对会话 `cwd` 解析；展示代码不读取会话服务。

仅没有现成友好说明的普通工具可提供可选 `summary`，Chat 的折叠工具行将它作为简短动作摘要；旧记录仍可读取历史 `display_description`。`bash`、`exec_command`、`run_code`、`spawn_agent` 等已有 `description` 的调用优先展示该字段，terminal 呈现器提供的说明则优先于调用参数。浏览器的点击、执行脚本等动作按具体操作显示标题，图片、持久终端、会话查询与代码定位等工具也显示对应动作；跨主机执行把主机放进标题、命令首行进摘要，主机列表结算后把清单首行读成「共 N 台主机：本机 n 台、SSH 主机 m 台」这行回执并展开逐台清单，笔记标签读取是固定标题；等待、列表、截图等固定动作不要求模型补写说明。后台会话按读取、等待、输入和停止区分动作；已加载窗口内能通过会话身份匹配到已完成的启动回执时，控制行同时显示启动命令的友好说明与运行状态，嵌套调用分别按自身身份匹配；窗口缺失、回执无效或启动调用无说明时只显示状态，不猜测任务用途。输出和具体执行结果留在展开详情。给子代理发送当前消息或安排后续任务分别有动作标题，成功回执只显示已接受而不声称已读或完成；失败或不认识的回执仅提示查看详情，不把消息正文或错误内容放到折叠行。`update_file` 与 `edit` 是同一条执行路径的两个工具名：同一行变体、同一「Edit」标题、同一可打开路径，只有 wire 名不同。`apply_patch` 从文件段提取目标：单文件显示目标路径，多文件显示首个路径和文件数，未包含完整目标时只显示动作标题；`delete_file` 同理，从 `file_path` 的字符串或数组取目标，多目标显示首个路径加数量，没有可用目标时只留动作标题。`validate_gen_ui` 显示“校验UI语法”，`ask_user_question` 的专用工具行则按等待、回答及取消状态显示。`structured_output` 把根 `summary` 当作业务参数，MCP 工具使用 Harness 统一的 `summary` 作为友好说明。没有有效说明时只提取可识别的操作对象，不把脚本、补丁正文或完整参数显示在折叠行；参数仍可在展开后的调用详情中查看。字段的校验及执行隔离由[工具注册表](../../core/tools/README.md#模型调用的操作说明)负责。

## 原子工具视图

拥有该视图的业务包将其 wire 工具名称注册进 `tool.call.toolview`：

```ts ignore-check
ctx.slots.inject('tool.call.toolview', () =>
  ctx.slots.register({
    name: 'tool.call.toolview',
    key: '<wire tool name>',
  }, BusinessToolRow))
```

owner 载荷为 `ToolCallOwnerProps`：`callId`、`toolName`、冻结的 `block`、可选 `cwd` 与 `home`，以及普通的 `openFile`、`inspect` 回调。路径摘要先相对会话 cwd 缩短，再把剩余的 POSIX 宿主家目录写成 `~`；`filePath` 与 Host 打开仍使用作者给出的文件系统路径。注册项会收到常规的会话 slot 运行时共享数据，但不会收到 React node、运行时服务或 root/subcall 知识。

本包当前拥有 generic fallback，以及 shell/pwsh、read、write/edit、grep/glob、web、todo、question 和 Code Dispatch 的内置展示。`ui-skill` 展示了业务包自行拥有的 `skill` 注册项。

各类卡片的上限与 fallback 规则仍由对应的 terminal、diff、read、search 和 web 设计记录 负责。

## 模型体验

无，因为本包只渲染已经记录的工具调用和结果，不改变模型请求、工具执行或会话事件。

#### KV Cache 影响

无。本包只负责 Client 展示。

## 已知限制与后续工作

- Host 不把 `run_code` 暴露为 Code Mode 程序 binding，因此生产事件只产生一层分发；递归的运行时/UI 约定支持嵌套。
- 第一方工具视图集中在本包，可以通过 keyed slot 独立迁移到各自所属的业务包。
- 工具文案复用 `ui-conversation` locale namespace。
