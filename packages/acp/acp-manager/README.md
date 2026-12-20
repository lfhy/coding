# coding-acp-manager

ACP 程序管理服务运行在 Web Host 上，向同源设置页面提供本机 Codex／OpenCode CLI 版本探测、Codex ACP 适配器握手、受管安装和渠道管理。它按会话启动 Codex 并转交权限请求，不修改用户全局 CLI。

## Host 配置与接口

配置只由可信 Host 组合注入：

```ts type-equiv
interface Config {
  readonly root: string
  readonly nodePath: string
  readonly installTimeoutMs: number
}
```

`root` 必须是应用私有的绝对目录，`nodePath` 必须是可信 Host 提供的绝对 Node 路径；浏览器请求不能提交或覆盖任一字段。服务注册 `/api/acp/status`、`/api/acp/install`、`/api/acp/connect` 与 `/api/acp/disconnect`；响应只包含程序、版本、来源状态、脱敏模型目录、稳定错误码及 ACP 连接状态，不返回可执行路径、命令行、环境变量、凭据或底层异常。

系统 CLI 检测固定执行 `codex --version` 或 `opencode --version`，使用隔离工作目录、清理环境、输出/时间上限和进程组清理。检测到系统 CLI 只表示当前 Host 的 PATH 可发现它；Codex 连接还会通过应用随附的 `codex-acp` 适配器完成 `initialize`、认证能力协商和会话创建，OpenCode ACP 启动能力仍单独计算。

受管安装使用 `coding-acp-managed-install`：OpenCode 仍由已验证的应用归档清单提供，Codex CLI 则在 Host 运行时从 npm `latest` 元数据解析同一版本的 macOS arm64 平台包，校验官方 HTTPS 地址和 SHA-512 摘要后写入应用私有目录并原子切换版本；整个流程不执行 npm 安装脚本、不覆盖全局程序。当前只在受支持的 macOS arm64 平台提供这两类安装。Codex ACP 适配器作为应用依赖随 Host 分发，连接时通过 `CODEX_PATH` 复用用户选择的系统或受管 Codex CLI。

状态中的 `availableVersions` 来自 Host 的动态解析器；registry 暂时不可用时不暴露猜测版本，也不接受浏览器提交任意版本、下载地址或替代命令。已安装的受管 Codex 仍可通过本地回执和文件摘要复核；只有拿到当前 registry 版本后才允许新的安装或升级。

## 渠道与会话生命周期

HTTP 路由复用 Host WebServer 与连接的回环、Host、Origin 和 Fetch-Metadata 检查。安装操作按程序串行并响应断开和取消，`/api/acp/status` 返回当前阶段和百分比。

`POST /api/acp/connect` 只接受 `program: "codex"` 和 `source: "system"` 或 `"managed"`。Host 用所选 CLI 建立用于握手的独立会话，取得非空的模型目录后关闭探测进程。一次只保留一个 Codex 来源，切换来源前须先断开。`system` 与 `managed` 的连接标识分别为 `codex-system` 和 `codex-managed`，同一来源重连沿用原标识。

渠道记录按 `format: 1` 原子写入 `root` 下的 `channel.json`，默认位置为应用主目录的 `acp/channel.json`，文件权限为 `0600`。记录只含程序、来源、连接标识、版本、图片能力、脱敏模型目录及可选的当前模型，不含登录凭据、命令、可执行路径或远端会话 ID。重启时校验文件身份、权限、大小和内容后恢复目录。损坏的记录不会启用渠道，需重新连接。字段与限制见[渠道记录解析](src/channel.ts)。

连接或恢复后，Host 挂载 [ACP 执行提供方](../acp-execution/README.md)，由 `ctx.acpExecution.channel` 公布 **Codex · ACP**。连接状态变化通过 `acp/channels-updated` 通知模型设置和会话目录。目录可用表示已保存握手结果，实际执行仍需所选 CLI 和登录状态有效。模型选择及历史限制由 [API 网关](../../host/apiproxy/README.md#外部执行渠道)和[会话目标校验](../../core/agent/src/execution-history-guard.ts)负责。

每个会话首次发送时按本地工作目录、所选 CLI 来源和模型启动独立进程。同一会话再次建立连接时，Host 从最近一条 `acp/prompt` 取出 `remoteSessionId`，核对渠道与模型后恢复原线程。恢复失败则停止本次发送，不另开线程或重发历史输入。

Codex 请求权限时，只有选项包含 `allow_once` 且当前 Agent 的 `approval.request` 返回 `allowed-once` 才放行。没有审批服务、选项不匹配、用户拒绝或取消时均不放行。`POST /api/acp/disconnect` 删除渠道记录并卸载执行提供方，关闭关联进程。Host 正常退出会关闭进程并保留记录。

## Model Experience

### Codex 外部执行

#### What the model sees

仅连接渠道不会发送对话。用户选择 ACP 后，执行提供方将本次文本和渠道支持的图片交给 Codex。只有助手正文进入 `acp/message-*` 事件，外部工具、计划、思考和用量通知不会生成本地工具调用或消息。

#### Token effect

渠道目录不进入原生模型请求。ACP 会话的消耗由 Codex 处理的输入、历史和输出决定。

#### KV Cache effect

连接 ACP 不改变原生模型请求前缀，远端缓存由 Codex 管理。

## Known Limitations and Deferred Work

- 只有 Codex 可用作外部执行渠道。OpenCode 仍报告 `opencode-runtime-unverified`。本包不提供交互式登录。
- 重启恢复的是上一次握手的目录。如需刷新模型列表，请断开后重新连接。历史会话依赖同一来源、模型和可恢复的远端线程。
