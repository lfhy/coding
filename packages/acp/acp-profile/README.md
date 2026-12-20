# coding-acp-profile

为运行时传入的 Codex 版本和 OpenCode 1.19.6 生成受管配置计划；本包不写文件、不启动进程、不连接认证服务，也不接管调用方的设置、日志或模型选择。

下文的阻止状态只适用于 `prepareProfile` 生成外部程序配置和凭据注入计划的接口。[ACP 管理服务](../acp-manager/README.md#配置目录与登录)直接使用本机 CLI 和用户选择的配置目录，连接 Codex 或 OpenCode 时不调用本包生成计划。

## 输入与结果

`profileRoot` 只检查绝对路径的词法形式。调用方必须先保证根目录由应用独占、权限私有、未指向符号链接，并在每个互不信任的身份或配置之间隔离；本包的纯函数无法验证所有权、现存文件、并发替换或真实路径。文件写入方必须自行防止符号链接、竞态及非私有权限，不得把其他应用的 HOME 用作根目录。

`prepareProfile` 接收程序、由发行解析器提供的 Codex `version`、根目录和认证方式，拒绝未知字段。服务地址、路径和凭据引用均为**非敏感输入**：调用方不得把密码或密钥放进地址路径、主机名、引用或目录名。地址只允许 HTTPS 或数值回环 HTTP，拒绝用户信息、查询、片段和百分号编码。该检查无法判断某个合法路径是否被错误地用来承载密钥。

- `openai-api`：Codex 使用独立的 OpenAI Responses 兼容提供方，写入 `base_url`、`wire_api = "responses"` 和固定的 `env_key` 名称；`apiKeyRef` 是凭据服务引用。连接目标可由用户指定，调用方须告知用户目标能收到 API Key 和内容。
- `chatgpt`：Codex 使用内置 OpenAI 提供方，要求 ChatGPT 登录并将上游凭据存储模式设为 `file`。本包不完成登录，也不会把凭据写入配置；上游 Codex 自己可能在隔离的 `CODEX_HOME/auth.json` 保存登录令牌，该文件是敏感凭据而非可公开配置，调用方须保护、隔离并按自身策略删除。
- `chatgpt-gateway`：调用方必须先向用户完整展示 `GATEWAY_DISCLOSURE`，获得明确确认后传入 `confirmedTokenAndContentForwarding: true`。网关会收到 ChatGPT 访问令牌和对话内容；当前结果仍为 `blocked`，不会返回配置或环境，原因见下节。可选 `gatewayKeyRef` 只能是引用，不接受密钥原文。
- `opencode`：当前结果为 `blocked`，不会返回配置或环境。

`prepared` 只表示配置文本已生成，**不代表程序已安装、登录或具备安全启动能力**。结果包含 `file`、干净的 HOME/XDG/CODEX_HOME 环境计划和待解析的 `secrets` 引用；本包不产生 argv。仅在确认启动路径符合下述本机隔离前提后，调用方才可在实际启动之前从受信凭据服务解析引用，用 `spawnEnvironment(profile, Object.keys(process.env), values)` 注入；不要打印、序列化、持久化该函数的返回值或凭据原文，也不要将其放在 argv、设置或日志里。上游程序的日志和凭据文件不受本包控制。

`spawnEnvironment` 接受父环境**所有键名而不是值**，对其逐一生成 `undefined` tombstone，并额外清除已知遗留认证、代理和配置变量，再注入本包管理的目录、固定系统 PATH 及必要凭据。该函数只适用于已证明实际在本机 spawn、能够掌握完整继承环境且支持相同 tombstone 合并语义的启动路径。`coding-subprocess-local` 即使没有显式 `remoteTarget`，也可能按工作区 marker 转发到远端，不能仅凭提供方名称或省略 `remoteTarget` 认定为本机。调用方必须在注入密钥前确认实际执行位置，并紧邻同步 spawn 获取完整父环境键名，不能在两者之间更改父环境。远端路径及任何无法证明完整继承环境的提供方必须关闭执行并拒绝注入密钥；本函数不会自行识别或阻止远端。不可把结果当成可直接附加到未经清理的环境的普通部分覆盖。`PATH` 固定为 macOS/POSIX 系统目录，受管可执行程序需以绝对路径启动；不得恢复父环境中的 `CODEX_PATH`，但启动方可在验证后注入自己受管的绝对路径。

## 上游依据

Codex 配置语义以已验收的上游配置源码为依据；其[提供方源码](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/model-provider-info/src/lib.rs)定义 `base_url`、`env_key`、`wire_api` 与 `requires_openai_auth`；其[配置源码](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/config/src/config_toml.rs)定义登录与凭据存储字段。其[配置加载器](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/config/src/loader/mod.rs)会过滤项目配置层中的 `openai_base_url`、`model_provider` 和 `model_providers` 等字段；系统及受管配置层仍参与合并，隔离 HOME 无法屏蔽它们。

系统或受管配置可设置 `openai_base_url`：使用 ChatGPT 内置 OpenAI 路由时，这可能将访问令牌和对话内容发送到未经用户明确确认的网关。

系统或受管配置中的同名 `coding_openai` 提供方可与生成项跨层合并并保留 `model_catalog_url`；模型目录请求可能因此将 API Key 发送到用户指定的 `base_url` 之外。

启动方必须在认证、凭据注入和启动前核实最终生效配置及所有凭据接收地址；尚未核实或存在未经授权的目的地时必须拒绝启动，不得注入密钥。本包只生成配置，不检查最终生效配置，也不保证完整隔离。

OpenCode [配置路径](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/config/paths.ts)支持 `OPENCODE_DISABLE_PROJECT_CONFIG`，但[配置加载](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/config/config.ts)仍会调用后台依赖安装；[安装器](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/core/src/npm.ts)在可写目录缺少或未锁定依赖时会安装。仅设置禁止更新或禁止项目配置不能满足禁止自动安装。

## 模型体验

### 受管配置

#### 模型看到的内容

本包不直接向模型发送内容；实际请求由使用生成配置的外部进程决定。

#### Token 影响

本包不直接增加请求的 token；间接影响取决于外部进程和所选模型。

#### KV Cache 影响

本包不直接构造或改变模型请求前缀；配置变化可能影响外部进程的请求，缓存复用由外部进程和服务决定。

## Known Limitations and Deferred Work

- **OpenCode 外部凭据配置生成关闭**。此接口无法保证任意配置的依赖安装行为和凭据接收地址，调用方不得把阻止结果用于启动。本机渠道由 [ACP 管理服务](../acp-manager/README.md#配置目录与登录)单独处理，使用 CLI 自己的登录库、只读依赖目录和回环监听。
- **ChatGPT 网关关闭**：虽可在已验收的配置结构中设置 `requires_openai_auth` 和独立的 `env_http_headers`，本包无法约束 ACP 后续模型切换或验证网关实际使用 OpenAI 模型，故不生成可启动配置。后续必须在运行时强制官方模型、保证网关凭据只用独立非 `Authorization` 头和环境引用，并完成端到端安全验证；不得把这当作完整 OAuth 支持。
- **运行闭包与其他配置层**：受管 Codex ACP 的安装闭包尚未验证，本包不注册到共享装配。上游还可读取系统、设备管理配置和经字段过滤的项目配置；启动方必须先核验生效配置和其优先级，不能只凭本包的文件声称完全隔离。无此验证时不得启动。
- **无真实登录测试**：未验证真实网络、上游服务、登录、认证令牌流、进程日志或外部程序的数据落盘行为。
