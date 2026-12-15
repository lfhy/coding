# coding-acp-manager

ACP 程序管理服务运行在 Web Host 上，向同源设置页面提供本机 Codex／OpenCode CLI 版本探测、Codex ACP 适配器握手、受管安装状态与显式安装操作；它不修改用户全局 CLI，也不把版本检测结果当作已完成连接。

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
- 动态 Codex 发行元数据依赖 npm registry 的可用性；解析器只允许官方包名、版本、HTTPS 地址和 SHA-512 摘要，适配器运行闭包仍未验证，因此不解除 `codex-acp` 的阻止状态。
