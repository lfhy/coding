# coding-mcp-config

Host 与 Client 共用的 MCP 连接配置、JSON 导入器和运行状态类型。

## 配置与凭据

`McpSettings.servers` 保存各条 `McpServerConfig`。STDIO 使用启动命令，Streamable HTTP 使用 HTTP(S) 地址。连接名称限定为 1 到 32 个英文字母、数字、连字符或下划线。配置示例见[连接管理器](../mcp-manager/README.md#设置结构)。

`parseMcpJson` 接受 JSON 字符串或已解析的对象，读取 `mcpServers`、`servers` 或顶层服务器映射。调用方应在写入前用 `validateMcpServer` 逐条校验连接。解析或校验失败会抛出 `TypeError`。

导入器用 `credentialRefFor` 按连接名、字段类型和键名生成凭据引用。返回的 `servers` 在 `headers` 和 `env` 中只保留引用。`secrets` 包含对应的明文值，仅供写入凭据服务，不得写入设置文档。

## 连接状态与测试

[运行状态类型](src/runtime.ts)供[连接管理器的回环 RPC](../mcp-manager/README.md#连接状态与测试)和[设置页](../../client/ui-settings-plugins/README.md#mcp-连接)共用。状态与测试结果都不写入配置。

- `status` 返回 `McpServerStatus[]`，按名称关联常驻连接的 `McpConnectionStatus`。仅 `connected` 携带工具列表，`reconnecting` 和 `failed` 携带错误类别。收到无载荷的 `mcp/connections-updated` 事件后可重新读取。
- `test` 返回单次 `McpTestResult`，成功时携带工具列表，失败时携带错误类别。已停用的连接即使测试成功，常驻状态仍为 `disabled`。

`McpToolInfo` 只包含服务器公布的工具原名和说明。诊断使用 `McpConnectionIssue` 中的固定类别，不传底层错误原文。

## 模型体验

本包不向模型提供工具或写入会话。工具的注册和命名由 [MCP 客户端](../mcp-client/README.md#工具命名)负责。

#### KV Cache 影响

本包不组装模型请求，不改变请求前缀。

## 已知限制与暂缓事项

HTTP 地址不得包含凭据、查询串或片段。导入会将名称中连续的非法字符替换为下划线，调用方需检查规范化后的名称是否重复。
