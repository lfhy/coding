# coding-acp-manager

ACP 程序管理服务运行在 Web Host 上，向同源设置页面提供本机 Codex／OpenCode CLI 版本探测、Codex ACP 适配器握手、固定发行包的受管安装状态与显式安装操作；它不修改用户全局 CLI，也不把版本检测结果当作已完成连接。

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

受管安装只使用 `coding-acp-managed-install` 的固定发行清单和摘要校验，写入应用私有目录并原子切换版本，不执行 npm 安装脚本、不覆盖全局程序。当前仅在受支持的 macOS arm64 平台提供固定 Codex CLI 与 OpenCode 发行版；Codex ACP 适配器作为应用依赖随 Host 分发，连接时通过 `CODEX_PATH` 复用用户选择的系统或受管 Codex CLI。

当前清单对每个程序只保留一个已验证版本，因此状态通常只会提供首次安装或修复入口，`canUpgrade` 只有在可信清单新增不同版本后才会变为 `true`。升级仍必须从该清单选择版本；浏览器不能提交任意版本、下载地址或替代命令。

## 安全与生命周期

HTTP 路由复用 Host WebServer 与连接的回环、Host、Origin 和 Fetch-Metadata 检查，安装操作按程序串行并响应断开/取消；安装期间 `/api/acp/status` 会投影当前阶段和百分比，页面可用轮询显示下载、解包、校验和完成状态。连接路由只接受固定的 Codex 与来源标识，在 Host 内存中持有已完成握手的 ACP 会话，并在断开或 Host 销毁时关闭进程；模型目录只从已校验的 ACP 配置回执投影。

## Model Experience

### 程序状态与安装

#### 模型看到的内容

无。本包只服务于人类设置界面，不向模型请求追加内容。

#### Token 影响

无。本包不发起模型请求。

#### KV Cache 影响

无。本包不管理模型缓存。

## Known Limitations and Deferred Work

- 当前连接入口已支持 Codex ACP 握手和模型目录读取；认证交互、权限回调、会话执行目标切换仍由后续 Host／会话层接入。
- 固定受管发行清单只覆盖已验证的平台和版本；任意版本或 latest 升级需要新的可信清单、依赖闭包、摘要、回滚和实机验收，不接受浏览器提供的 URL、摘要或命令。
