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

标头和环境变量字段保存的是 `credentials` 引用，明文只在 `credentials.set` 时出现。设置页面和 `mcp_configure` 工具会自动创建引用。连接工具仍遵循 `mcp__<server>__<tool>` 命名约定。

## JSON 导入

`parseMcpJson` 接受 Claude/Codex 风格的 `{ "mcpServers": { ... } }`，也接受顶层服务器映射。STDIO 的 `command`、`args`、`env` 和 Streamable HTTP 的 `url`、`headers` 会被规范化，环境变量和标头值会拆成凭据写入项。

## 生命周期与限制

- 关闭 `enabled` 会注销工具并保留配置。
- 凭据更新会重新解析引用并重连受影响的服务器。
- 服务器资源和提示词暂时不桥接，只同步工具。
- HTTP 地址必须是无凭据、无查询串、无片段的 HTTP(S) 地址。
