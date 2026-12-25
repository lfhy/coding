# MCP — 模型上下文协议

将 harness 与 MCP 生态系统桥接的包。

| 包 | 职责 |
|---|---|
| [`mcp-client/`](mcp-client/README.md) | MCP 客户端桥接，将外部服务器工具注册到 `ctx.tools` |
| [`mcp-config/`](mcp-config/package.json) | Host 与 Client 共用的 MCP 配置类型和 `mcpServers` JSON 导入器 |
| [`mcp-manager/`](mcp-manager/README.md) | 设置驱动的动态连接管理、凭据引用和生命周期 |
| [`tool-mcp-config/`](tool-mcp-config/package.json) | 基础工具 `mcp_configure`，供模型创建、导入、查看和删除连接 |

浏览器设置在 [`ui-settings-plugins`](../client/ui-settings-plugins/README.md) 的 MCP 标签页中提供 STDIO、Streamable HTTP、自定义标头和 JSON 导入。
