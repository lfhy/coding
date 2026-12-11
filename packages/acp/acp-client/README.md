# coding-acp-client

本包在调用者提供的受管子进程上建立一个独立 ACP 会话。它处理标准输入输出协议、协商、显式认证、会话、模型配置、权限回调及生命周期；不提供 UI、Agent 驱动、安装或代理，也不执行远端报告的工具。

## 连接与会话

`connectAcpSession(options)` 接受 `spawn(spec)` 和完整的 `SubprocessSpawnSpec`。`cwd` 必须是绝对路径，同一目录用于启动进程与 ACP 会话。客户端强制使用管道 stdin／stdout，将 stderr 限定为最多 16 KiB 的无落盘收集，不读取、输出或记录其内容；其他启动参数交给调用者及其进程提供方。环境变量的清除、实际执行位置和进程树管理由注入的提供方负责。

连接先执行 `initialize` 并检查协议版本，按需认证后创建会话；传入 `sessionId` 时优先使用 `session/load`，否则在远端声明支持时使用 `session/resume`。`load` 的历史更新可在连接返回前通过 `onUpdate` 实时到达；`resume` 不产生客户端伪造的历史。外部 ID 必须非空、不含控制字符且不超过 1024 字节，且仅在当前远端 Agent 命名空间内使用；一个客户端实例独占一个进程和会话。连接失败在进程树清理完成后拒绝。

## 显式认证

默认不调用 `authenticate`。调用者可设置异步 `selectAuthentication(initialize, signal)`，从本次握手返回的 `authMethods` 快照中选择并返回 `{ methodId, _meta? }`；返回 `undefined` 则跳过。方法声明必须格式有效、ID 唯一，校验器丢弃声明字段时拒绝；选择必须匹配远端实际声明的 ID，且无法通过修改回调快照伪造声明。`_meta` 可承载远端协议要求的数据，由调用者负责提供、保密与生命周期；本包不读取本机账号，也不将认证方法或凭据写入日志或错误。只有远端返回符合协议的对象且没有未识别字段时才继续创建或恢复会话；空值和格式错误的响应均拒绝。认证成功只代表远端接受该请求，不保证凭据已验证。

可信调用者可在 `clientCapabilities._meta` 与 `clientCapabilities.auth._meta` 提供布尔扩展声明，不得放入凭据；其他字段及非布尔值会在启动进程前拒绝。本包不声明或实现 ACP 文件、终端、elicitation 等客户端方法。调用者若声明额外的终端认证扩展，必须自行承担其实际交互，本包不会运行方法描述中的命令。

[固定版本](../managed-install/README.md)中，codex-acp 2.13.0 需要 `clientCapabilities.auth._meta.gateway: true` 才声明网关认证；OpenCode 1.19.6 需要 `clientCapabilities._meta['terminal-auth']: true` 才提供终端认证提示。两者的 ACP `authenticate` 成功均返回空对象；OpenCode 接受方法 ID 不等于已完成外部登录。

选择器或认证请求等待期间，`spawnSpec.signal` 中止、远端 EOF 或传输失败会中止选择器信号并执行进程树清理；即使选择器不响应中止，连接也只等待进程树清理，不等待该回调。调用者负责停止回调自身的外部操作。本包不设置认证超时，调用者可通过该信号取消。

## 连接级认证状态

`session.authStatus` 返回 `{ supported, state }` 的独立快照。`state` 仅为 `authenticated`、`unauthenticated`、`not_required` 或 `unknown`；这只是远端连接的最近观察，不证明某次 OAuth 登录完成，也不证明凭据在线有效。只有原始 `initialize` 响应明确声明 `agentCapabilities.auth.status` 为有效对象时，`supported` 才为 true；旧版 SDK 会丢弃此字段，因此不从其解析结果推断能力。本包不自动登录，也不自动发起状态查询。

`refreshAuthStatus(signal?)` 在支持时发送 `auth/status` 并返回最新安全快照；未声明支持时拒绝且不发送。会话创建或恢复完成后调用方才能主动查询；创建前只能通过 `onAuthStatus` 接收远端推送。一个连接同时最多有一个状态查询；调用者可用信号中止，发送前已中止不会关闭连接，发送后中止会关闭连接并等待进程树退出。本包不设置查询超时。`onAuthStatus` 可同步接收能力确认和 `auth/status_update` 的完整替换，包括会话建立前收到的安全状态；能力确认前只保留最近一条投影。回调抛错或返回 Promise 会关闭连接。查询在途时若收到新通知，不用迟到的查询回执覆盖它；关闭或传输失败后快照恢复为 `{ supported: false, state: 'unknown' }`。

状态回执和通知的完整 JSON-RPC 帧各限 16 KiB（不含换行），且不得超过连接的 `maxMessageBytes`。超限通知、未知状态字符串、无效状态字段或无效账户结构投影为 `unknown`；超限或失败的查询拒绝，且不会覆盖在途期间更新的状态。账户列表最多接受 64 条，只校验类型，不向调用者透传、持久化或记录账户、邮箱、`_meta` 和其他未知字段。未知扩展字段被忽略。查询失败、能力缺失和 `unknown` 都不等于已退出登录。

## 会话操作

`info` 返回握手协商、远端会话 ID 和最新 `configOptions` 的独立快照。`setModel(configId, value)` 只发送已公布的模型 select 值，并要求 `session/set_config_option` 的完整回执确认相同模型配置 ID 和当前值；支持分组选项，未标注类别时仅接受 ID 为 `model` 的配置。模式和思考档位不能通过此方法设置。`config_option_update` 同步更新内部配置并向调用者交付独立副本；创建或恢复响应中明确提供的配置会覆盖此前通知，响应未提供配置时保留通知中的状态。

`prompt(blocks, signal?)` 支持文本和 ACP 内联图片；图片仅在远端声明支持时发送。一个连接可顺序处理多轮，同一时刻只允许一个 prompt 或模型配置操作。`onUpdate` 必须同步消费更新；消息、思考、工具调用、计划、回放及其他 SDK 支持的更新均交给调用者，客户端不会执行或持久化它们。回调抛错会关闭连接。调用者负责在更高层保存消息、增量和关联状态。

## 权限与退出

`requestPermission(request, signal)` 可异步交给调用者处理，并返回提供方选项 ID。回调只收到 `allow_once` 和 `reject_once` 选项，返回值必须属于原请求中的这两种选项；未配置回调、跨会话请求、回调出错、取消、未提供选项或返回其他 ID 均得到 `cancelled`，绝不选择 `allow_always` 或 `reject_always`。权限信息若被协议校验器删减则拒绝；同一轮的权限请求 ID 重复时关闭连接并取消待审批项。每个连接最多同时等待 16 个权限请求，每轮最多接受 4096 个不同 ID；请求字符串 ID 最多 256 字节。取消或轮次结束会中止未决回调并回应取消；远端操作是否请求权限仍由远端决定，本包不是沙箱。

`prompt` 的信号取消或 `spawnSpec.signal` 中止会请求 `session/cancel`、以取消回应未决权限、关闭 stdin，然后等待整棵进程树退出。`close()` 幂等并执行相同清理，`closed` 在清理完成时兑现；远端 stdout EOF 或传输错误也触发清理。EOF 宽限期默认 6000 ms，可用正整数 `eofGraceMs` 指定；超时后调用子进程提供方的 `terminate()` 并等待 `waitForExit()`。无法证明进程树退出时清理会拒绝。主动取消会关闭连接；下一轮需要重新连接并恢复会话。

## 消息边界

`maxMessageBytes` 是单条入站或出站 JSON 消息的 UTF-8 字节上限，不含结尾换行，默认 16 MiB，允许范围为 1 至 64 MiB。超长、非法 UTF-8、非 JSON 或未以换行结束的入站消息关闭连接，不记录原文。创建会话返回 ID 前的更新也受到总计 `maxMessageBytes` 的缓存上限约束；其他更新同步交付，不在包内累积。该上限包含 JSON 包装和图片 base64 内容，并非原始图片字节上限。

## 模型体验

### 远端会话请求

#### 模型看到的内容

远端 Agent 收到调用者提供的 ACP 文本和图片，维护自己的历史和工具；本包不注入系统提示词或本地工具，也不执行远端报告的工具。

#### Token 影响

由远端 Agent 的模型、会话历史和请求内容决定，本包不额外添加模型提示词。

#### KV Cache 影响

由远端 Agent 的提供方和会话管理决定；本包不管理模型缓存。

## Known Limitations and Deferred Work

本包不实现认证 UI、OAuth 交互、Agent 安装、代理、MCP 服务、客户端文件／终端能力或历史持久化；需由其他层明确提供。远端未声明恢复能力时不能冷恢复。SDK 的协议类型和运行时校验固定于 `@agentclientprotocol/sdk` 0.25.1；本包使用该版本的生成校验器，升级时应验证其导出路径及容错行为。
