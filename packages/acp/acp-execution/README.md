# coding-acp-execution

ACP 执行适配器，将 coding-agent 的 AcpExecution 接入外部 ACP 会话。它只提供 AcpExecutionProvider，不负责设置、UI、程序安装、进程启动、代理、认证或凭据。

## 组合与注入

Provider 注册 `ctx.acpExecution`，配置只接受可信进程内回调：

```ts type-equiv
interface AcpExecutionConfig {
  readonly connector: AcpExecutionConnector
  readonly resolveImage: ResolveAcpImage
  readonly requestPermission?: (
    request: RequestPermissionRequest, signal: AbortSignal, agent: Agent, target: AcpExecutionTarget,
  ) => Promise<string | undefined>
}
```

[ACP 管理服务](../acp-manager/README.md#渠道与会话生命周期)注入 `connector`。`ctx.acpExecution.channels` 读取 `connector.channels()` 返回的渠道列表，未提供该回调时返回空数组。Codex 和 OpenCode 可同时公布各自的连接标识、名称、模型目录和图片能力。`connector.connect({ target, agent, onUpdate, requestPermission, signal })` 按会话创建或恢复远端线程并返回带 `AcpSession` 的连接。进程路径、环境变量和认证材料由 Host 管理，不写入 ACP 会话事件。

提供方按 Agent 对象和完整 ACP 目标（`connectionId`、`modelId`、`reasoningEffort`）隔离连接。只有同一 Agent 对同一目标的顺序调用才能复用连接。更新和权限请求始终交给当前提示词的处理器。Agent 销毁、取消、连接错误、协议错误和不受支持的更新都会移除并关闭连接。

`closeChannel(connectionId, drain)` 只回收指定渠道的连接。断开时传 `false`，立即关闭该渠道的进程。更新程序时传 `true`，空闲连接立即关闭，正在处理提示词的连接在该次请求结束后关闭。方法只等待需要立即回收的连接关闭，其他渠道继续复用各自的进程。

## 持久化与发送顺序

`runPrompt` 只为有持久化后端的非临时会话建立或复用连接。连接成功后，提供方把渠道和模型标识、`remoteSessionId`、完整文本及图片引用追加为 `acp/prompt`。只有 `ctx.sessions.flush(session)` 确认有持久化监听器参与，且 `ctx.get('sessionPersistence').readFrom()` 回读的事件与原记录一致，才调用远端 `prompt`。取消或校验失败时停止发送。

图片在 `acp/prompt` 中只保存已准入的 `ImageAttachmentRef`；发送前必须调用注入的 `resolveImage` 生成 ACP 内联图片。文本和图片以原顺序发送，未知内容块、解析失败和不完整图片都会拒绝，不会被过滤。

远端 `prompt` 成功返回 `end_turn` 或 `max_tokens` 后，Provider 排空同步更新队列：运行中的提示词只接受文本 `agent_message_chunk`，按 ACP `messageId` 变化追加 `acp/message-start`、有序 `acp/message-delta` 和 `acp/message-end`；连接建立阶段的恢复更新由 connector 负责，不写入当前提示词；连接就绪后无当前提示词的文本更新视为协议错误，其他生命周期通知不属于模型输出并被忽略。没有 `messageId` 的连续块会合并为一个本地未知边界消息；遇到新的远端身份后，下一段未知块会开启新的本地消息。每条本地消息使用形如 `acp-local:<turn>:<promptIndex>:<groupIndex>` 的安全身份，保证整段会话中不重复；远端消息标识只用于内存分组，不会直接写入持久事件。最后按 `stopReason` 追加匹配的 `acp/prompt-completed`。远端异常、拒绝、取消和未知停止原因只会结束已有输出为 `interrupted`（若能安全追加），不会写成功完成，也不会自动重试。

权限请求转交 `requestPermission(request, signal, agent, target)`，其中 Agent 与目标都来自当前提示词。未注入处理器、处理器失败或当前没有提示词时，提供方不授予权限。各渠道的单次审批策略由[管理服务](../acp-manager/README.md#渠道与会话生命周期)执行。

## Model Experience

### What the model sees

远端 Agent 看到调用方提供的文本和经 `resolveImage` 解析的 ACP 内联图片，顺序与 `UserMessage.content` 相同。Provider 不添加系统提示词、本地工具或设置内容。

### Token effect

Provider 不添加提示词包装文本。Token 消耗由远端 Agent 的历史、模型和实际文本／图片内容决定。

### KV Cache effect

Provider 不管理远端模型缓存。复用同一 `AcpSession` 保留远端会话历史。重新加载会话时，管理服务按原连接标识、模型和 `acp/prompt` 记录的 `remoteSessionId` 恢复同一线程，不重放已发送的输入。

## Known Limitations and Deferred Work

提供方要求连接包含有效的 `AcpSession.info.sessionId`，只接收文本 `agent_message_chunk` 作为助手输出。连接方应先过滤工具、计划、思考和用量通知。若原渠道无法恢复线程，会话不能转交给另一渠道或同名模型。
