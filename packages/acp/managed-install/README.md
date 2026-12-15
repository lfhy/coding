# coding-acp-managed-install

本包提供受管 ACP 程序发行包清单、下载校验、隔离解包与 Host 安装接口；它不注册服务，也不接入设置、会话或组合配置。

## 发行包

`RELEASES` 固定 OpenCode 1.19.6 的 macOS arm64 官方 npm 地址与 SHA-512 摘要。Codex CLI 不再使用源码内的版本清单：`resolveLatestCodexRelease` 在 Host 运行时读取 `@openai/codex` 的 npm `latest` 标签和同版本 `darwin-arm64` 平台包，并校验包名、版本、官方 HTTPS 地址及 SHA-512 摘要；`createReleaseResolver` 为同一 Host 生命周期缓存解析结果并合并并发请求。调用方不得把浏览器输入或未经校验的 registry 响应当作摘要信任根；平台包不经 npm 的 `optionalDependencies` 和安装脚本发现。

## Host 安装接口

`createManagedInstaller({ root, nodePath, fetch?, releaseResolver? })` 要求 `root` 是已存在、权限不宽于 `0700` 且归当前用户所有的规范绝对真实目录，路径及祖先不得通过符号链接；`nodePath` 是调用方提供的受管 Node 绝对路径。`fetch` 可在 registry 元数据和下载前注入网络或代理；`releaseResolver` 可由 Host 注入共享的动态 Codex 解析器。安装器不查找系统 PATH，不使用 npm、npx 或安装脚本，也不读取或转发宿主凭据。

`install('opencode', signal?, onProgress?)` 仅支持 macOS arm64：校验固定 SHA-512 后安全解包官方 `package/bin/opencode`，使用调用方指定的受管 `nodePath` 启动监督进程，以私有临时 HOME、空 PATH 和不继承凭据的环境运行原生程序的 `--version`，确认版本为 `1.19.6` 且同组进程停稳后发布。第三个参数按 `preparing`、`downloading`、`extracting`、`checking`、`finalizing` 阶段报告整数百分比和可选字节数；它只用于观察，不改变安装事务。探测限制运行时间和输出大小，不把进程输出、密钥或原始异常写入日志。`status('opencode', signal?)` 重新读取活动记录，复核固定发行摘要、可执行文件摘要与版本探测，返回 `ready` 和绝对可执行路径，或返回 `not-installed`、`invalid`、`unsupported`；不从系统程序推断状态。

`install('codex', signal?, onProgress?)` 仅支持 macOS arm64：先从 Host 生命周期内的 registry 解析器取得当前 Codex 版本，再校验 `@openai/codex` 平台包的 SHA-512，安全解包 `vendor/aarch64-apple-darwin/bin/codex` 及其配套载荷到应用私有的 `apps/codex-cli`，并在隔离 HOME、清理环境和受管 Node 下执行对应版本的 `--version` 探测。只有输出严格匹配解析出的 CLI 版本、文件摘要复核通过且进程组停稳时才原子发布；`status('codex', signal?)` 从已发布回执读取并复核当前受管 CLI 版本，因此 registry 暂时不可用时仍可复核既有安装。`availableVersions('codex', signal?)` 返回当前 registry `latest` 版本，失败时拒绝新的安装或升级。该 CLI 与 `codex-acp` 适配器分开管理，CLI 就绪不代表 ACP 连接、认证或会话执行可用。

Codex ACP 适配器是 `coding-acp-manager` 的应用依赖，不由本包动态下载；它的运行闭包仍需单独验证。Codex 平台包的主包入口和 macOS arm64 原生程序路径由运行时发行元数据绑定，静态核验及 `CODEX_PATH` 的模拟分支不等于真实运行验收；主包设置的 `CODEX_MANAGED_PACKAGE_ROOT` 和 `CODEX_MANAGED_BY_*` 语义尚未确认。在受支持平台上 `status('codex-acp')` 报 `blocked: unverified-runtime-closure`，安装在下载前拒绝，不回退到系统 Codex 或 ACP 程序。

每次安装先取得对应程序的独占目录锁（`<root>/locks/opencode` 或 `<root>/locks/codex-cli`），将候选版本及记录写入相应的 `apps/<program>/releases/`，然后以同一文件系统内的同步重命名替换 `current.json`。同步提交开始前的失败或取消会清理本次候选并保留旧指针；提交一经开始即不可取消，替换后新版本已提交，即使释放锁失败也须通过 `status()` 复核。旧版本保留，以免破坏仍在使用它的进程；本包不清理调用方的认证和配置。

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

#### 模型看到的内容

模型不会直接看到本包的输入、结果或状态，本包不构造模型上下文。

#### Token 影响

无；本包不发起模型请求。

#### KV Cache 影响

本包不改变模型请求或其缓存前缀。

## Known Limitations and Deferred Work

- **发行包与启动验收范围**：Codex macOS arm64 的验收样本已用本解包器完整解包，并在隔离环境通过 `codex --version` 与 `codex app-server --help`；运行时 registry 解析到的其他版本仍需各自通过同一摘要、解包和启动探测流程，OpenCode 归档仍只在测试替身和受控发行包路径上验收。解包器拒绝 PAX/GNU 扩展头。
- **Codex CLI 与 ACP 适配器分离**：`codex` 的受管版本探测和文件完整性只能证明 CLI 载荷可执行，不解除 `codex-acp` 的运行闭包阻止，也不会替代 ACP 握手、认证或权限验证。
- **Codex ACP 运行闭包未验证**：在固定依赖闭包和受管 Node／Codex 协同执行得到验证前，该渠道始终不可安装或报告可运行。
- **动态版本来源**：Codex 安装和升级从 npm `latest` 解析版本，并在同一 Host 生命周期内短期缓存；registry 不可用时不伪造版本、不开始新的下载，已发布安装仍按本地回执和可执行文件摘要复核。
- **未实现卸载与自动回收**：保留旧版本和崩溃留下的孤儿候选；调用方不得把认证或配置放入版本目录并期待卸载保护。
- **信任边界**：受管根与注入的网络实现由调用方保护；不防御能同时修改本进程私有目录的同用户进程。
