# coding-acp-execution

ACP 执行适配器，将 coding-agent 的 AcpExecution 接入外部 ACP 会话。它只提供 AcpExecutionProvider，不负责设置、UI、程序安装、进程启动、代理、认证或凭据。

## 组合与注入

Provider 注册 `ctx.acpExecution`，配置只接受可信进程内回调：

```ts type-equiv
interface AcpExecutionConfig {
  readonly connector: AcpExecutionConnector
  readonly resolveImage: ResolveAcpImage
  readonly requestPermission?: AcpPermissionHandler
}
```

`connector.connect({ target, agent, onUpdate, requestPermission, signal })` 由未来 Host owner 实现。它负责创建或恢复一个远端 ACP 会话，并返回带 `AcpSession` 的连接。程序路径、工作目录、环境变量、认证材料和其他敏感数据都不进入 Provider 配置或会话事件。

Provider 以 Agent 对象和完整 ACP 目标（`connectionId`、`modelId`、`reasoningEffort`）隔离连接。同一 Agent 和目标会顺序复用连接，不同 Agent 或目标不会共享连接。connector 收到的更新和权限回调是稳定转发器；Provider 通过可变当前 handler 路由当前提示词，因此不会复用旧 prompt 的闭包。Agent 销毁、取消、连接错误、协议错误和不受支持的更新都会移除并关闭连接。

## 持久化与发送顺序

`runPrompt` 先验证会话不是临时会话且存在真实持久化后端，再建立或复用连接；连接成功后把完整的文本和图片引用追加为 `acp/prompt`，要求 `ctx.sessions.flush(session)` 至少有一个真实持久化监听器参与，并通过 `ctx.get('sessionPersistence').readFrom()` 回读逐事件核对。临时会话、缺少持久化服务、连接前取消、flush 未参与、回读为空或回读不一致都会 fail closed，远端 `prompt` 不会被调用。

图片在 `acp/prompt` 中只保存已准入的 `ImageAttachmentRef`；发送前必须调用注入的 `resolveImage` 生成 ACP 内联图片。文本和图片以原顺序发送，未知内容块、解析失败和不完整图片都会拒绝，不会被过滤。

远端 `prompt` 成功返回 `end_turn` 或 `max_tokens` 后，Provider 排空同步更新队列：运行中的提示词只接受文本 `agent_message_chunk`，按 ACP `messageId` 变化追加 `acp/message-start`、有序 `acp/message-delta` 和 `acp/message-end`；连接建立阶段的恢复更新由 connector 负责，不写入当前提示词；连接就绪后无当前提示词的文本更新视为协议错误，其他生命周期通知不属于模型输出并被忽略。没有 `messageId` 的连续块会合并为一个本地未知边界消息；遇到新的远端身份后，下一段未知块会开启新的本地消息。每条本地消息使用形如 `acp-local:<turn>:<promptIndex>:<groupIndex>` 的安全身份，保证整段会话中不重复；远端身份只用于内存分组，不会直接写入持久事件。最后按 `stopReason` 追加匹配的 `acp/prompt-completed`。远端异常、拒绝、取消和未知停止原因只会结束已有输出为 `interrupted`（若能安全追加），不会写成功完成，也不会自动重试。

权限请求只通过 connector 提供的回调转发；Provider 不推断允许、不选择 ACP 选项，也不把底层错误写入会话或返回给模型。

## 模型体验

### 模型看到的内容

远端 Agent 看到调用方提供的文本和经 `resolveImage` 解析的 ACP 内联图片，顺序与 `UserMessage.content` 相同。Provider 不添加系统提示词、本地工具或设置内容。

### Token 影响

Provider 不添加提示词包装文本。Token 消耗由远端 Agent 的历史、模型和实际文本／图片内容决定。

### KV Cache 影响

Provider 不管理远端模型缓存。复用同一 `AcpSession` 保留远端会话历史，连接关闭后由 connector 决定是否支持恢复。

## Known Limitations and Deferred Work

本包不提供真实 connector、程序安装、进程启动、认证 UI、凭据管理、图片存储、权限 UI、Host RPC 或设置接线；这些责任必须由未来 Host owner 明确实现。当前 Provider 要求 connector 返回已经建立并带 `AcpSession.info.sessionId` 的连接，且只支持文本 `agent_message_chunk`。没有远端消息身份时，连续块会合并为一个本地未知边界；下一次出现新的远端消息身份时开启新组。
