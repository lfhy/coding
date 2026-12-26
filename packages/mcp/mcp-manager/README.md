# coding-mcp-manager

Host 侧的用户 MCP 连接管理器。它注册 `mcp` settings namespace，读取连接列表后动态装载 [`coding-mcp-client`](../mcp-client/README.md)，并在设置或凭据变化后重建对应连接。

## 设置结构

```yaml
mcp:
  servers:
    - name: github
      enabled: true
      transport: stdio
      command: npx
      args: ['-y', '@modelcontextprotocol/server-github']
      env:
        GITHUB_TOKEN: MCP_GITHUB_ENV_GITHUB_TOKEN
    - name: docs
      enabled: true
      transport: streamable-http
      url: https://docs.example.test/mcp
      headers:
        Authorization: MCP_DOCS_HEADER_AUTHORIZATION
```

设置页面和 `mcp_configure` 工具通过 `credentials.set` 保存标头和环境变量的值。设置文档仅保留凭据引用，Host 在建立连接时解析引用。凭据更新后，管理器会重新解析引用并重连受影响的服务器。

## JSON 导入

`parseMcpJson` 接受 Claude/Codex 风格的 `{ "mcpServers": { ... } }`，也接受顶层服务器映射。STDIO 的 `command`、`args`、`env` 和 Streamable HTTP 的 `url`、`headers` 会被规范化，环境变量和标头值会拆成凭据写入项。

## 连接状态与测试

`enabled` 控制是否维持连接。管理器根据 [MCP 客户端](../mcp-client/README.md#连接与工具发现)报告的握手和工具发现结果区分连接中、已连接、重连中和失败。`list()` 返回的 `McpConnectionSummary.connected` 也使用这一结论。停用的连接保留配置，状态为已停用。

已配置的凭据引用无法解析时，管理器报告凭据不可用，避免在缺少标头或环境变量时启动连接。凭据更新会触发重新连接。检测使用该连接的 `toolCallTimeoutMs` 超时，默认 60 秒。同一名称的并发检测合并为一次。严格启动失败的实例可由「测试连接」重新启动。

设置页通过 `/mcp-connections` 下的两个 Connection RPC 读取状态和发起测试。两者只接受回环同源请求，响应不回显凭据或原始错误。

- `status` 返回各连接的名称和当前状态，已连接的条目还包含工具原名和说明。连接状态或工具列表变化时，Host 发送不带载荷的 `mcp/connections-updated` 事件，通知页面重新读取。
- `test` 只接受已保存的连接名称。Host 从配置取得命令或 URL 并解析凭据引用。已连接时复用现有客户端请求 `tools/list`，未声明工具能力的服务改用 `ping`。停用时仅为本次测试建立临时连接，完成握手和工具发现后关闭，不修改 `enabled`，也不向模型注册工具。测试不执行工具。

## 模型体验

启用连接后，[MCP 客户端](../mcp-client/README.md#模型体验)按 `mcp__<server>__<tool>` 的命名约定注册工具。关闭 `enabled` 会注销工具并保留配置。

#### KV Cache 影响

查看状态和测试连接不发起模型请求。可用工具集合发生变化时，后续请求的工具定义可能改变。

## 已知限制与暂缓事项

- 服务器资源和提示词暂时不桥接，只同步工具。
- HTTP 地址必须是无凭据、无查询串、无片段的 HTTP(S) 地址。
