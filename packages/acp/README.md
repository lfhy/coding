# ACP 自动化与外部执行

ACP（Agent Client Protocol）组支持两个方向的接入。自动化客户端可通过 ACP 服务器驱动 Coding。Coding 用户也可[连接本机 Codex](../../docs/user/guide/providers.md#连接-acp-程序)，在新会话中按需选择 **Codex · ACP** 作为外部执行渠道。连接和选择 ACP 都不改变新会话的默认模型。进程外 subagent 提供方见 [`subagent/subagent-acp`](../subagent/subagent-acp/README.md)。

| 包 | 职责 |
|---|---|
| [`acp/`](acp/README.md) | 仅面向自动化的 ACP 服务器。 |
| [`acp-client/`](acp-client/README.md) | 受管进程的独立 ACP 会话通信和权限回调。 |
| [`acp-execution/`](acp-execution/README.md) | 按 Agent 和目标复用连接，发送前核验已持久化的输入，记录外部回复。 |
| [`acp-manager/`](acp-manager/README.md) | 在 Web Host 管理系统与托管 CLI、保存 Codex 模型目录、启动或恢复各会话的进程并转交审批。 |
| [`managed-install/`](managed-install/README.md) | 发行包的动态元数据校验、下载与安全暂存解包。 |

服务器约定见 [`acp/README.md`](acp/README.md)。
