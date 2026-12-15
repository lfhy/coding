# acp/：Agent Client Protocol 自动化

ACP（Agent Client Protocol）组提供自动化服务器，以及由调用方持有外部进程的会话通信客户端。它们是互操作传输层，不提供展示或人机交互；进程外 subagent 提供方仍在 [`subagent/subagent-acp`](../subagent/subagent-acp/README.md)。

| 包 | 职责 |
|---|---|
| [`acp/`](acp/README.md) | 仅面向自动化的 ACP 服务器。 |
| [`acp-client/`](acp-client/README.md) | 受管进程的独立 ACP 会话通信和权限回调。 |
| [`acp-execution/`](acp-execution/README.md) | 将核心 ACP 执行契约适配到可复用的外部 ACP 会话连接。 |
| [`acp-manager/`](acp-manager/README.md) | Web Host 上的系统 CLI 探测、动态受管发行包状态与安装路由。 |
| [`managed-install/`](managed-install/README.md) | 发行包的动态元数据校验、下载与安全暂存解包。 |

服务器约定见 [`acp/README.md`](acp/README.md)。
