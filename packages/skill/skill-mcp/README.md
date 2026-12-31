# coding-skill-mcp

随包提供 `mcp` 技能，指导助手配置、排查和验证 MCP 连接。插件无配置，依赖 `ctx.skills` 和 `ctx.fs`。卸载时撤销技能提供方与资源路径别名。

## 模型体验

### 技能目录和按需加载

#### 模型看到的内容

目录中的 `mcp` 说明来自[技能提供方](src/index.ts)。模型用 `skill` 加载，用户也可输入 `/mcp`。[技能正文](assets/mcp.md)说明如何确认连接状态、按分组或关键词查询工具，并根据当前[工具呈现方式](../../core/agent-tool-presentation/README.md#模型体验)调用。

#### Token 影响

目录只提供一条技能摘要。加载时追加正文，实际查询到的工具参数按[工具搜索的分页规则](../../core/tools/README.md#按需工具)返回。

#### KV Cache 影响

技能正文和搜索结果作为会话历史追加，加载技能不修改系统提示词或工具定义。

## 已知限制与暂缓事项

此技能只提供操作指引。配置连接需要宿主提供 `mcp_configure`，连接状态与凭据处理由 [MCP 连接管理器](../../mcp/mcp-manager/README.md)负责。
