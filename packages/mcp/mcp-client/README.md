# coding-mcp-client

本插件连接外部 [Model Context Protocol](https://modelcontextprotocol.io/) 服务器，按服务器名称分组，将工具注册到 `ctx.tools`，供当前会话按需查找和调用。

## 用法

`cordis.yml` 中每个 MCP 服务器使用一个插件实例：

```yaml
- id: mcp-github
  name: 'coding-mcp-client'
  config:
    serverName: github
    transport: stdio
    command: npx
    args: ['-y', '@modelcontextprotocol/server-github']
    env:
      GITHUB_TOKEN: !!js process.env.GITHUB_TOKEN

- id: mcp-web
  name: 'coding-mcp-client'
  config:
    serverName: web
    transport: streamable-http
    url: http://localhost:3000/mcp
    headers:
      Authorization: !!js '`Bearer ${process.env.MCP_TOKEN}`'
```

上述连接可以注册 `mcp__github__create_issue`、`mcp__web__search` 等工具。启用 HMR（热模块替换）后，编辑配置项会断开并重新连接，无需重启进程。服务器名和原始工具名不变时，公开名称也不变。

## 配置

| 字段 | 传输 | 必填 | 描述 |
|---|---|---|---|
| `transport` | 两者 | 是 | `"stdio"` 或 `"streamable-http"` |
| `serverName` | 两者 | 是 | 该服务器面向模型工具名称的 namespace；`[A-Za-z0-9_-]{1,32}`，在存活实例中唯一 |
| `command` | stdio | 是 | 要 spawn 的可执行文件 |
| `args` | stdio | 否 | 传给命令的参数 |
| `env` | stdio | 否 | 合并到已清理环境中的额外环境变量 |
| `cwd` | stdio | 否 | 子进程工作目录 |
| `url` | http | 是 | MCP 服务器 URL |
| `headers` | http | 否 | 额外标头（例如认证 token） |
| `toolCallTimeoutMs` | 两者 | 否 | 每次 `callTool` 调用的超时（默认 60000） |
| `failOnStartupError` | 两者 | 否 | 初始连接或工具同步失败时拒绝插件激活（默认 `false`） |
| `reconnect.enabled` | 两者 | 否 | 连接丢失后自动重新连接（默认 `true`） |
| `reconnect.initialDelayMs` | 两者 | 否 | 首次重连延迟（毫秒）；每次连续失败尝试翻倍（默认 500） |
| `reconnect.maxDelayMs` | 两者 | 否 | 退避上限（毫秒）；同时也是重置尝试预算所需的正常运行时长（默认 30000） |
| `reconnect.maxAttempts` | 两者 | 否 | 每次中断期间连续失败尝试次数上限，超出后彻底放弃（默认 10） |

## 工具命名

每个 MCP 工具都有两个名称：通过 `tools/call` 在协议上传送的原始 MCP 名称，以及公开名称 `mcp__<serverName>__<rawName>`，后者注册到 `ctx.tools`。公开名称会规范化为 DeepSeek 函数名称约定（64 个字符、`[A-Za-z0-9_-]`）；如果替换或截断改变名称，就会追加 `(serverName, rawName)` 的确定性 12 位十六进制 hash，确保不同工具绝不会折叠为同一个名称。名称是 `(serverName, rawName)` 的纯函数：连接顺序、重新同步和其他服务器永远不会重命名工具。

- 发布相同原始名称（例如 `search`）的两个服务器会在各自 namespace 下共存。
- 存活实例中的重复 `serverName` 会使后加载的插件实例失败。
- 服务器在工具列表中两次列出同一工具名称时，该列表会作为无效工具列表被拒绝。
- 服务器工具输入 schema 声明 `display_description` 时，兼容性预检会拒绝该列表；如果业务 schema 声明了 `summary`，模型侧会稳定映射为 `description`、`mcp_summary` 或带后缀的别名，调用 MCP 时再映射回 `summary`，因此不会拒绝工具。
- `tools/list` 返回重复的非空续传游标时会立即拒绝本次同步，包括经过空页的循环；上一组工具保持可用，后续更新仍可成功。
- 外部注册抢占该服务器 namespace 时，会回滚整个世代（绝不保留部分集合），并明确报错。

## 行为

- 连接时：插件激活会等待 `listTools()`，并在组合开始首个轮次前通过 `ctx.tools.register()` 以公开名称注册每个工具。初始连接、发现或注册失败始终会记录日志；`failOnStartupError` 为 true 时拒绝激活，否则插件仍会激活但不注册工具。
- 监听 `notifications/tools/list_changed` → 重新同步；获取阶段失败时保留上一世代的注册，注册冲突则会回滚本次尝试的世代，并且不保留该服务器的任何工具。
- 工具执行：`client.callTool({ name: rawName, arguments }, { signal })`，支持超时 + 中止；公开名称绝不会发给服务器。
- 规范成功值是 `{ content: JsonValue[], structuredContent? }`；完整的 JSON MCP 块会保留给编程调用方。受支持且已声明的 `outputSchema` 会验证 `structuredContent`；不受支持的 schema 词汇会回退为不受约束的 `JsonValue`。
- Native／模型渲染会保留 MCP 块顺序。文本类连续块以换行连接；资源链接以文本保留名称和 URI；只有挂载 `ctx.attachments` 且确切调用模型路由明确声明支持图片输入时，受支持的图片才会成为持久核心图片块。内联图片在 base64 解码前受源字节限额约束，解码后的整批图片由附件服务统一归一化、判断最终限额并在保存任一成员前完成准入。格式错误或被拒绝的图片批次、音频、嵌入资源和不受支持的块会成为明确诊断文本，而不会消失。
- 断开／崩溃时：supervisor 以指数退避（`reconnect.initialDelayMs` 逐次翻倍，上限 `reconnect.maxDelayMs`）重启原始服务器配置，成功后重新执行发现——恢复的世代会替换前一个，因此工具既不会重复也不会泄漏。中断期间最后一个正常世代保持注册；针对它的调用在恢复前会失败。
- 连续重试达到 `reconnect.maxAttempts` 次仍失败时，客户端注销该服务器的工具并停止自动重连。连接稳定运行超过 `maxDelayMs` 后重置重试次数。设置管理的连接可以点「测试连接」手动重试，独立插件可通过 HMR 重载或重启 Host 恢复。
- 重连状态在日志中对用户可见：reconnecting（warn，含尝试次数和延迟）、recovered（info）、最终失败和 disabled-loss（error）。dispose（资源释放）会取消任何待执行的重连。设置 `reconnect.enabled: false` 时，连接丢失后工具保持注册但调用失败，直到重载——即手动恢复行为。

## 连接与工具发现

客户端完成 MCP 握手并确认工具目录后才报告已连接。声明了工具能力的服务需要成功返回 `tools/list`，可以返回空列表。只提供资源或提示词的服务在握手后显示零个工具，手动测试时以 `ping` 确认服务仍能响应。连接建立、重连和失败的状态分别报告给 [MCP 连接管理器](../mcp-manager/README.md#连接状态与测试)，供设置页显示。

测试已连接的服务时，客户端通过当前连接重新读取工具列表。目录未变化时保留原有工具注册。退避中的连接可提前重试，无法确认旧进程已退出时禁止启动第二个实例。临时测试仅建立连接并读取工具名称和说明，结束后关闭连接，不向 `ctx.tools` 注册工具。两种测试都不会发送 `tools/call`。

## 消费的服务

| 服务 | 用途 |
|---|---|
| `ctx.tools` | 注册／注销 MCP 工具 |
| `ctx.attachments` | 可选；在模型投影前校验并持久保存图片结果批次 |
| `ctx.llm` | 可选；证明确切调用路由明确支持图片输入 |

## 模型体验

### 已发现的 MCP 工具

#### 模型看到的内容

客户端将同一服务器的工具登记到 `mcp__<serverName>` 分组（`searchGroup`）。[工具注册表](../../core/tools/README.md)启用 `toolSearch` 时，模型通过 [`tool_search`](../../../docs/tool-catalog.md#coding-tools) 按分组、关键词或公开名称查询当前作用域的工具和参数。执行时按目标工具检查可见性、应用审批规则和超时设置。直接把 `mcp__*` 名称作为原生函数调用会得到 `UNKNOWN_TOOL` 和正确入口提示。关闭搜索时，注册表按呈现模式逐个提供原生定义或 SDK 声明。两种配置下，`ctx.tools.schemas(scope)` 都能列出该作用域可见的全部 MCP 工具。

#### Token 影响

启用搜索时，MCP 工具共用固定的搜索和调用入口，简短的分组提示和模型读取的搜索结果随会话消息追加。关闭搜索时，每次请求都要携带该作用域内全部 MCP 工具的定义，开销随工具数量和 schema 大小增长。

#### KV Cache 影响

启用搜索时，模型搜索或调用工具、客户端重连或更新目录，都不会改写请求前缀中的原生工具列表或 SDK。关闭搜索时，重新同步产生的定义变化可能从首个变化的 token 起影响前缀复用。

### 工具调用历史与结果

#### 模型看到的内容

启用搜索时，`both` 和 `code` 模式在 `run_code` 中用搜到的公开名称调用工具，例如 `await tools["mcp__web__search"](args)`。`native` 模式通过 `tool_call` 的 `name` 和 `arguments` 提交同一名称和参数对象。原生调用按模型提交的名称和 JSON 参数记入会话。注册表剥离可选的展示摘要 `summary`，客户端将[业务字段别名](#工具命名)还原后再发给服务器。对工具名以 `mcp__` 开头的调用，轨迹折叠行隐藏原始 `summary`，以免展示旧记录中的同名业务字段。程序化调用方和 Code Mode 可读取完整的 JSON MCP 块及可选结构化内容。文本按原始顺序保留，已接纳的图片仅在本次请求的模型路由明确支持图片输入时随文本保存。Code Mode 通过外层 `run_code` 转交图文结果，不改变 SDK 返回值。被拒绝的图片、音频、嵌入资源、资源链接和未知块会显示有长度限制的文本诊断。MCP 返回 `isError` 时，客户端在保存图片前拒绝调用。

#### Token 影响

参数、映射后的文本和持久图片引用会保留到压缩（compaction）发生时。内联 MCP base64 只存在于执行局部的规范值中，绝不会复制进会话事件；提供方会从附件存储读取经过校验的字节。音频和嵌入资源载荷仍不会进入模型上下文。

#### KV Cache 影响

工具结果追加在已发送的消息之后，保留已有请求前缀。缓存是否命中由模型服务决定。

## 已知限制与暂缓事项

- **只桥接 MCP 的工具能力**：资源和提示词没有 harness 消费接口，暂缓实现。
- **启动超时继承自 MCP SDK**：DSH 尚未公开连接／发现超时。每次 initialize 请求或分页 `tools/list` 请求都使用 SDK 默认的 60 秒，因此在初始同步完成期间，无响应的 server 或 cursor chain 可能同时延迟激活与 teardown。
- **重连在传输关闭时触发**：崩溃的 stdio 子进程会触发重连；Streamable HTTP 失败通过每次请求以及 SDK 传输自身的 SSE（Server-Sent Events）流恢复机制暴露，因此不可达的 HTTP 服务器会按调用重试，而非由 supervisor 重新 spawn。
- **图片是唯一的持久丰富结果桥接**：PNG、JPEG、WebP 和 GIF 可以在确切能力得到证明后进入 Native 上下文。音频和嵌入资源载荷仍只存在于执行局部，并配有明确诊断；资源链接只以文本保留名称和 URI。
- **不强制执行不受支持的 MCP 输出 schema**：已声明 schema 使用 harness 子集之外的词汇时，`structuredContent` 会回退到 `JsonValue`。
