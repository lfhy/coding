# coding-acp-manager

ACP 程序管理服务运行在 Web Host 上，向同源设置页面提供本机 Codex／OpenCode CLI 版本探测、固定发行包的受管安装状态与显式安装操作；它不启动 ACP 会话、不认证、不修改用户全局 CLI，也不把检测结果当作可连接证明。

## Host 配置与接口

配置只由可信 Host 组合注入：

```ts type-equiv
interface Config {
  readonly root: string
  readonly nodePath: string
  readonly installTimeoutMs: number
}
```

`root` 必须是应用私有的绝对目录，`nodePath` 必须是可信 Host 提供的绝对 Node 路径；浏览器请求不能提交或覆盖任一字段。服务注册 `/api/acp/status` 与 `/api/acp/install`，请求只接受固定程序标识和受信版本标识，响应只包含程序、版本、来源状态、稳定错误码及 ACP 连接是否被安全阻止，不返回可执行路径、命令行、环境变量、凭据或底层异常。

系统 CLI 检测固定执行 `codex --version` 或 `opencode --version`，使用隔离工作目录、清理环境、输出/时间上限和进程组清理。检测到系统 CLI 只表示当前 Host 的 PATH 可发现它；Codex CLI、`codex-acp` 适配器和 OpenCode ACP 启动能力分别计算。

受管安装只使用 `coding-acp-managed-install` 的固定发行清单和摘要校验，写入应用私有目录并原子切换版本，不执行 npm 安装脚本、不覆盖全局程序。当前仅在受支持的 macOS arm64 平台提供固定 Codex CLI 与 OpenCode 发行版；Codex CLI 与 `codex-acp` 适配器分开管理，后者仍因运行闭包未验证而阻止安装或连接。OpenCode 受管版本就绪也不代表 ACP 会话可连接。

当前清单对每个程序只保留一个已验证版本，因此状态通常只会提供首次安装或修复入口，`canUpgrade` 只有在可信清单新增不同版本后才会变为 `true`。升级仍必须从该清单选择版本；浏览器不能提交任意版本、下载地址或替代命令。

## 安全与生命周期

HTTP 路由复用 Host WebServer 与连接的回环、Host、Origin 和 Fetch-Metadata 检查，安装操作按程序串行并响应断开/取消；安装期间 `/api/acp/status` 会投影当前阶段和百分比，页面可用轮询显示下载、解包、校验和完成状态。Host 负责等待下载、解包、探测和清理收敛。连接、认证、权限、模型目录和会话执行目标不属于本包，必须由未来 Host owner 通过可信进程内能力接入。

## Model Experience

### 程序状态与安装

#### 模型看到的内容

无。本包只服务于人类设置界面，不向模型请求追加内容。

#### Token 影响

无。本包不发起模型请求。

#### KV Cache 影响

无。本包不管理模型缓存。

## Known Limitations and Deferred Work

- 当前没有真实 ACP connector、认证 UI、权限处理、模型发现或会话目标切换；连接状态会明确显示阻止原因。
- 固定受管发行清单只覆盖已验证的平台和版本；任意版本或 latest 升级需要新的可信清单、依赖闭包、摘要、回滚和实机验收，不接受浏览器提供的 URL、摘要或命令。
