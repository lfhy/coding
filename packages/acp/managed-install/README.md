# coding-acp-managed-install

本包提供受管 ACP 程序发行包清单、下载校验、隔离解包与 Host 安装接口；它不注册服务，也不接入设置、会话或组合配置。

## 发行包

[发行解析器](src/releases.ts)分别从官方 npm registry 读取 Codex 和 OpenCode 的主包元数据，再按主包版本确定 macOS arm64 平台包。主包与平台包都要核对包名、版本、官方 HTTPS 归档地址和 SHA-512 摘要格式。元数据响应最多 512 KiB，禁止重定向。安装器只下载平台归档，按平台包的摘要校验实际字节。

| 程序 | 主包 | 版本为 `V` 时的平台包 | 解包后的可执行文件 |
|---|---|---|---|
| `codex` | `@openai/codex` | `@openai/codex` 的 `V-darwin-arm64` 版本 | `vendor/aarch64-apple-darwin/bin/codex` |
| `opencode` | `opencode-ai` | `opencode-darwin-arm64` 的 `V` 版本，主包的 `optionalDependencies` 必须声明完全相同的版本 | `bin/opencode` |

`createReleaseResolver(fetch?)` 返回的解析器按程序合并并发的 `latest` 查询，成功结果缓存 5 分钟。显式查询 `version(program, requested, signal?)` 不改动最新版本缓存。安装器的 `availableVersions(program, signal?, refresh?)` 只列出 `latest` 所指的版本。手动刷新时将第三个参数设为 `true` 跳过该程序的缓存，仍可复用在途查询。

## Host 安装接口

`createManagedInstaller({ root, nodePath, fetch?, releaseResolver? })` 要求 `root` 是已存在、权限不宽于 `0700` 且归当前用户所有的规范绝对真实目录，路径及祖先不得通过符号链接。`nodePath` 是调用方提供的受管 Node 绝对路径。Host 可注入 `fetch` 或共享的 `releaseResolver`。受管安装器不搜索系统 PATH，不调用 npm、npx 或安装脚本。

`install(program, signal?, onProgress?, options?)` 在 macOS arm64 上支持 `codex` 和 `opencode`。默认安装 `latest`。只传 `options.version` 时，该版本必须与解析出的最新版本一致，否则要求刷新。用户要安装指定稳定版时，Host 同时传入 `exact: true` 和 `version`。版本号限 64 个字符，必须是三段十进制数字（如 `1.2.3`），每段除 `0` 外不能有前导零。不接受标签、版本范围、预发布或平台后缀。

安装进度依次为 `preparing`、`downloading`、`extracting`、`checking` 和 `finalizing`，`onProgress` 接收整数百分比及可用的字节进度。安装器以指定的 Node 启动监督进程，在临时 HOME、空 PATH 且不继承凭据的环境中运行候选程序的 `--version`，限制时间和输出大小。Codex 的输出须为 `codex-cli V`，OpenCode 须为 `V`。

版本探测成功且进程组停稳后，安装器调用可信 Host 提供的可选 `options.verify({ executable, version })`。Host 可在此使用候选程序执行 ACP 握手。握手失败或复核时可执行文件摘要发生变化，都不会替换原来的活动版本。

`status(program, signal?)` 根据已发布的 `current.json` 定位版本，复核私有目录、回执、可执行文件摘要和隔离版本探测。两个程序都能离线复核。`ready` 附带版本和绝对可执行路径，其余状态包括 `not-installed`、`invalid` 和 `unsupported`。状态查询不执行 ACP 握手，不从系统 CLI 推断受管状态。

`codex-acp` 适配器由 [ACP 管理服务](../acp-manager/README.md)随应用分发。单独安装 `codex-acp` 所需的运行依赖尚未验证，因此在受支持平台上 `status('codex-acp')` 返回 `{ program: 'codex-acp', state: 'blocked', reason: 'unverified-runtime-closure' }`，`install('codex-acp')` 在下载前拒绝。此限制只针对适配器的独立安装，不影响 Host 使用随应用分发的适配器连接系统或受管 Codex CLI。

解析发行信息后，安装器分别使用 `<root>/locks/opencode` 和 `<root>/locks/codex-cli` 独占锁。候选目录和回执位于各自的 `apps/opencode/releases/` 或 `apps/codex-cli/releases/` 下。发布时在同一文件系统中同步重命名，原子替换对应程序的 `current.json`。提交前失败或取消会清理本次候选并保留旧指针。提交开始后不可取消，替换成功即生效。若释放锁失败，调用方须通过 `status()` 核对结果。旧版本保留供已启动的进程使用，安装器不清理调用方的认证和配置。

进程异常退出可能留下锁或未引用候选，状态查询仍只读取已发布指针；与发布并发时，它可能返回读取指针时的旧版本快照。监督进程保持进程组标识，探测结束、取消或超时时先终止同组进程；若无法确认进程组退出，返回 `ProbeStillRunningError` 并保留探测目录，安装时还保留候选和锁。遗留锁不会自动抢占；仅在确认相关进程均已退出后，由调用方人工清理空锁和孤儿目录。已脱离进程组的后代不受此机制监督。此约定覆盖进程中断和单文件原子替换，不承诺断电持久性，也不自动清理孤儿候选。

## 暂存契约

`downloadVerifiedArchive(source, options)` 只接受 HTTPS 地址，禁止自动重定向，以 `accept-encoding: identity` 请求数据，并对响应长度和实际流量执行调用方提供的压缩字节上限及 SHA-512 校验。`options.onProgress` 可接收已写入和可用的总压缩字节数；它不改变校验、取消或清理语义。压缩字节上限不可超过 512 MiB。`options.fetch` 可注入网络或代理，必须遵循 Fetch 和取消信号约定；测试用伪响应替代真实网络。源清单及注入实现是可信调用方的责任。

调用方须提供自己拥有的绝对暂存根目录，且保障该目录不被其他进程修改。下载在该目录下创建权限为 `0700` 的临时目录和权限为 `0600` 的文件；失败与取消会清理本次创建的临时目录。成功返回的归档由调用方持有，使用完毕必须调用 `dispose()`；同一归档解包期间拒绝并发解包和释放。

`extractVerifiedArchive(archive, options)` 在另一个私有临时目录解包，限制解压后完整 tar 流字节数和条目数，结束前重新校验压缩文件。`options.onProgress` 可接收已经读入 tar 流的解压字节数；由于归档不承诺解压后总大小，该值不换算为百分比。调用方指定的上限至多为 1 GiB 和 20,000 条。只接受 USTAR 普通文件和目录：路径必须处于 `package/` 之下，不接受绝对路径、`..`、反斜杠、链接、重复文件或扩展头；不跟随末级符号链接。文件权限归一化为 `0600` 或 `0700`，目录为 `0700`。失败或取消会清理此次暂存；成功后调用方负责释放返回的目录，或在受控的事务中发布它。该解包原语本身不会执行解包文件。

归档与解包目录的 `dispose()` 可并发调用；并发调用共享同一次清理，失败后再次调用只重试未成功的步骤。归档开始释放后即不可再用于解包，即使清理失败也不会恢复使用权。

操作失败且清理也失败时，以 `ArchiveCleanupError` 拒绝：`cause` 保留原始操作错误，`cleanupErrors` 保存各清理错误，`retryCleanup()` 可并发地重试未完成的本地清理。仅操作失败时原样抛出原错误。调用方必须处理清理失败，否则暂存目录或句柄可能残留。

下载失败时会请求取消响应流，最多等待 1 秒后释放读取锁并继续本地清理。取消失败或超时作为清理错误返回；超时不代表底层网络已停稳，`retryCleanup()` 只重试本地清理，不重新取消或等待该网络操作。

## Model Experience

### 发行包下载与解包

#### What the model sees

模型不会直接看到本包的输入、结果或状态，本包不构造模型上下文。

#### Token effect

无；本包不发起模型请求。

#### KV Cache effect

本包不改变模型请求或其缓存前缀。

## Known Limitations and Deferred Work

- **发行包与启动验收范围**：Codex macOS arm64 的验收样本已用本解包器完整解包，并在隔离环境通过 `codex --version` 与 `codex app-server --help`；运行时 registry 解析到的其他版本仍需各自通过同一摘要、解包和启动探测流程，OpenCode 归档仍只在测试替身和受控发行包路径上验收。解包器拒绝 PAX/GNU 扩展头。
- `ready` 说明受管 CLI 已通过本地复核。会话仍需通过目标程序的 ACP 握手、认证和权限检查。
- 受管安装只支持 macOS arm64。平台不受支持时，`status()` 对所有程序都返回 `unsupported`，包括单独查询的 `codex-acp`。
- 无可用发行元数据时，安装器不会猜测版本或发起归档下载。已发布版本仍可通过 `status()` 复核。
- **未实现卸载与自动回收**：保留旧版本和崩溃留下的孤儿候选；调用方不得把认证或配置放入版本目录并期待卸载保护。
- **信任边界**：受管根与注入的网络实现由调用方保护；不防御能同时修改本进程私有目录的同用户进程。
