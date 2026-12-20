# ACP 自动化与外部执行

ACP（Agent Client Protocol）组支持两个方向的接入。自动化客户端可通过 ACP 服务器驱动 Coding。Coding 用户也可[连接本机的 Codex 和 OpenCode](../../docs/user/guide/providers.md#连接-acp-程序)。两个渠道可同时启用，分别提供自己的模型目录。新会话沿用本机原生默认模型，用户可在首次发送前按需选择一个 ACP 渠道和模型。重启后，原会话按已记录的连接标识和模型恢复外部线程。进程外 subagent 提供方见 [`subagent/subagent-acp`](../subagent/subagent-acp/README.md)。

| 包 | 职责 |
|---|---|
| [`acp/`](acp/README.md) | 仅面向自动化的 ACP 服务器。 |
| [`acp-client/`](acp-client/README.md) | 受管进程的独立 ACP 会话通信和权限回调。 |
| [`acp-execution/`](acp-execution/README.md) | 按 Agent 和目标复用连接，发送前核验已持久化的输入，记录外部回复。 |
| [`acp-manager/`](acp-manager/README.md) | 在 Web Host 管理系统与托管 CLI，按程序保存渠道目录，为各会话创建或恢复外部线程并转交审批。 |
| [`managed-install/`](managed-install/README.md) | 解析两个 CLI 的最新或指定稳定版本，校验并解包平台归档，验证候选程序后原子切换版本。 |

服务器约定见 [`acp/README.md`](acp/README.md)。
