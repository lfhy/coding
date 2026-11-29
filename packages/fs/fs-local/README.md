# coding-fs-local

`ctx.fs` 提供方约定（[`coding-fs`](../fs)）的**本地文件系统实现**：`LocalFileSystemBackend` 是纯实现（`FsProvider`，`id: local`），`LocalFileSystem` 是把它注册为 `ctx.fs` 的单后端服务入口；多后端装配直接注册 backend。它使用宿主文件系统支持十三个 `FileSystem` 原语；将其作为插件加载会填充 `ctx.fs`。在桌面端组合中，它识别无凭据的 Remote-SSH Workspace marker，并经已认证的本地 bridge 将文件系统原语路由到所选远程根目录。`basic` 模式经 SFTP 读写内容，列目录与单路径元数据在 POSIX 远端经常驻 Shell 控制面、否则经 SFTP，`agent` 模式经远端 agent 读写；普通本地路径仍保留宿主文件系统行为。模式与能力定义见 [`dsh-subprocess`](../../subprocess/subprocess/README.md)。

```ts ignore-check
import { LocalFileSystem } from 'coding-fs-local'

await ctx.plugin(LocalFileSystem, { cwd: process.cwd() })
// ctx.fs uses the local backend; load coding-fs-observation-policy for the
// freshness policy gate and coding-tool-fs to expose read/write/edit/delete_file.
```

## 行为

- **虚拟路径前缀**：`LocalFileSystem`（单后端服务入口）会展开通过 `registerPathAlias` 注册的前缀，让内置技能资源的 `${INTERNAL_SKILL_DIR}/<发行包名>/…` 落到真实目录，同时保留前缀形式的 `displayPath`；后端 `LocalFileSystemBackend` 只处理真实路径，因此多后端装配由 `FsRegistry` 负责展开。
- **`resolve(path, opts?)`**：相对 `path` 在调用方提供 `opts.cwd` 时以该值为基准解析（面向模型的工具会传入调用 agent（智能体）的会话 cwd；见每会话 cwd 设计记录），否则以 `config.cwd` 为基准（默认 `process.cwd()`）；绝对 `path` 会忽略两者。`opts.signal` 会在解析前后检查。对于本地目标，`targetKey` 是文件的 `realpath`，因此经符号链接到达同一文件的两个输入路径会共享一个身份，写入／编辑落在链接目标上，同时保留链接；尚不存在的路径在父目录存在时使用 realpath 后的父目录加 basename，只有父目录无法解析时才回退到绝对路径。Remote-SSH marker 则生成 `coding-remote-target:v1:` 身份，包含连接模式，并把规范远程路径作为 `displayPath`；后续每次 I/O 都会针对 marker 当前连接和模式重新验证该身份。marker 缺失或失效的远端目标不会回退到本地路径。
- **执行世界坐标**：对于本地目标，`processPath` 公开规范化宿主路径，`fileUrl` 通过 Node 的平台感知 URL 转换对其编码。对于 Remote-SSH 目标，`processPath` 返回规范远程路径，`fileUrl` 使用目标平台的 `file:` 语法；已验证的 marker target 会把这些坐标携带给远程子进程 Provider，绝不会交给本地 Node 进程。`contains` 仍可比较同一当前 marker／连接内的远程目标，Consumer 无需解析 `targetKey`。
- **`stat` / `lstat` / `statMetadata`**：返回目标元数据；目标不存在时返回 `undefined`。`statMetadata` 是只读探测：本地后端与 `stat` 等价，Remote-SSH 后端让桥接器跳过内容版本（`noVersion`），因此不需要为版本读取整份文件；它给出的版本只能用于展示与变更判断，条件写的 `replaceIfVersion` 仍要求来自读取的内容版本。`stat` 为已解析目标报告 `FsInfo`（`type` 为 `file`/`directory`/`other`，另有不透明 `version` 与字节 `size`）；路径形态的 `lstat` 不跟随最后一个符号链接，报告 `FsPathInfo`，因此可以返回 `symlink`。本地版本由 bigint `dev:ino:size:mtimeNs:ctimeNs` 派生；Remote-SSH 版本和元数据来自有界 agent 响应。两者都会在异步元数据探测前后检查取消，因此异步探测进行期间发生的中止会报告 `FS_ABORTED`，而非陈旧的不存在结果。
- **`readText` / `streamText`**：只支持 UTF-8。对于本地目标，`readText` 读取整个文件，`streamText` 按分片解码，因此超大文件无需整体保存在内存中；两者都会拒绝无效 UTF-8、包含 NUL 字节的二进制样本（`FS_NOT_TEXT`）以及非普通文件目标。Remote-SSH 通过已认证 bridge 接收完整且有大小限制的文本，并将其作为单个 `streamText` 分片公开。`read` 工具（`coding-tool-fs`）拥有行窗口逻辑。
- **`remove`**：删除已解析目标，在同一个每目标锁内执行，因此不会与同目标的写入/编辑交错。普通文件直接删除；目录只有 `recursive` 为 true 时才连同后代删除，否则以 `FS_IS_DIRECTORY` 拒绝。目标按 realpath 身份处理，与写入/编辑一致——在符号链接路径上删除的是链接指向的条目，链接本身保留为悬空链接；Remote-SSH 目标经 bridge 的 `/v1/remove_file` 删除，目录的递归语义由远端执行世界完成。
- **`move`**：改名或换目录，在源条目的每目标锁内执行。目标目录必须是已存在的真实目录，目标名称必须是单段；目标已有同名条目时以 `FS_IO_ERROR` 拒绝（POSIX `rename` 会静默替换同名文件，预检查是唯一的防覆盖环节），目录移入自身或后代同样拒绝。Remote-SSH 目标经 bridge 的 `/v1/move_file` 完成，目标目录必须属于同一远端工作区，远端执行世界自行保证原子性。
- **`readBytes`**：按原始字节读取整个文件，不做解码或二进制拒绝（`read_image` 工具通过附件服务校验内容）。对于本地目标，必填的字节上限在任何内容 I/O 之前先按 stat 大小短路，随后的流最多多读一个字节。Remote-SSH 会针对请求上限与固定的 16 MiB 上限校验规范 base64 bridge 响应。
- **`listDir`**：按稳定的 `name.localeCompare()` 顺序列出一层目录。每个条目携带子项 basename、类型、解析后的子目标和低成本 stat 元数据（`version`，普通文件另有 `size`）。本地子项的 `targetKey` 使用 realpath 身份；Remote-SSH 子项使用 marker 范围内的远程身份和 agent 提供的元数据。它绝不会打开或解码文件内容。缺失目标报告 `FS_NOT_FOUND`，文件／特殊文件目标报告 `FS_NOT_DIRECTORY`，已中止调用报告 `FS_ABORTED`，权限失败报告 `FS_PERMISSION_DENIED`，其他列出或子项元数据 I/O 失败报告 `FS_IO_ERROR`。在本地目标中，损坏／消失的子项以无元数据的 `other` 返回，但解析子项时出现权限／I/O 失败会让整个列表以结构化 `FsError` 失败。
- **`writeText`**：对于本地目标，原子发布会向目标旁随机命名的私有暂存目录（`0o700`）中排他打开的临时文件（`wx`、`0o600`）写入，随后执行 fsync 并发布。现有文件的 mode 会保留，新文件默认为 `0o600`；Windows 上的新文件继承目标目录的 DACL，而替换会在写入前把目标 DACL 复制到空临时文件，并通过 `ReplaceFileW` 发布，使原访问策略得以保留（见 Windows DACL 保留 设计记录）。`expected` 防护是可选的：省略时无条件创建或覆盖；`createIfAbsent` 通过硬链接把暂存文件发布到目标位置，以实现原子且不替换的发布，因此初始探测后创建的普通文件会被保留，并以 `FS_NOT_OBSERVED` 拒绝本次写入；非普通路径条目也会被保留，并以 `FS_NOT_REGULAR_FILE` 拒绝；`replaceIfVersion` 只在观察到的版本上替换（目标缺失或版本不匹配均为 `FS_STALE_VERSION`）。仅当打开后的旧文件和 UTF-8 替换内容都严格低于 `config.diffBasisMaxBytes`（默认 10 MiB）时，本地覆写才返回旧文本作为上下文 diff 基础；否则返回 `before: null`。Remote-SSH 把相同意图及规范化 before／after 结果委托给 bridge，并在发出请求后等待其确定确认；`basic` 使用 SFTP 执行，不会写入本地文件。
- **`editText`**：执行字面量读取、修改和写入，并通过变更锁按目标串行化；本地目标使用与 `writeText` 相同的发布原语，Remote-SSH 则把变更及规范化 before／after 结果委托给 bridge，并在发出请求后等待其确定确认。`basic` 使用 SFTP 执行，不会修改本地文件。`expected` 防护是可选的：提供时，会在字面量匹配之前校验版本（陈旧编辑报告 `FS_STALE_VERSION`，绝不会针对较新内容报告 `FS_EDIT_NOT_FOUND`/`FS_AMBIGUOUS_EDIT`）；省略时，无条件编辑当前内容。无论哪种情况，目标缺失都报告 `FS_STALE_VERSION`。两条路径都会在匹配时规范化为 LF，并拒绝空 `oldString`／零匹配（`FS_EDIT_NOT_FOUND`）或未设置 `replace_all` 的多个匹配（`FS_AMBIGUOUS_EDIT`）；本地存储还会恢复文件主要的 CRLF/LF 风格。

包根 SDK 接口包含默认/具名 `LocalFileSystem` 类和 `Config`。原始 I/O 位于 `src/fsio.ts`（不依赖 Cordis，单独进行单元测试）；`src/index.ts` 是轻量服务接线。

## 模型体验

通过 [`dsh-tool-fs`](../tool-fs/README.md) 间接产生影响；该消费方把本提供方带行窗口的 UTF-8 内容、变更确认和提供方消息原文渲染为有保留上限的结果，而版本、原子写入机制和目录元数据仍属内部细节。

#### KV Cache 影响

不会直接使缓存失效；具名消费方负责请求前缀的任何变化。

## 已知限制与延期工作

- **`config.cwd` 不是沙箱**：它是解析默认值，而非约束；绝对路径和 `..` 可以逃逸。请使用更严格的 `ctx.fs` 后端或 `tools/execute` waterfall（瀑布式事件）上的权限插件实施约束（见能力 seam 设计记录）。
- **版本 token 依赖文件系统元数据**：它们组合设备、inode、大小、纳秒级 mtime 和纳秒级 ctime；如果存储层在重写时无法更新其中任何一项事实，仍可能绕过陈旧防护。
- **`editText` 会把整个文件及编辑后的副本保存在内存中**：只有读取路径支持流式处理。
- **低于上限的覆写仍会缓冲上下文基础**：`writeText` 除调用方持有的替换内容外，最多还会保留略低于 `config.diffBasisMaxBytes` 的旧文本；该上限不限制返回的 `after` 值，也不限制展示层的整文件回退。
- **二进制检测不对称**：读取只对前 8192 字节执行 NUL 采样，编辑则扫描整个 buffer，因此 NUL 出现在后部的文件可以读取，但编辑会被拒绝。
- **每目标变更锁仅限进程内**：即使跨进程，带防护的创建仍采用原子且不替换的发布方式；但只有当可选版本防护观察到元数据变化时，系统才能发现其他进程中的替换写入方，且绝不会将其串行化。
- **带防护的创建要求支持硬链接**：拒绝硬链接发布的文件系统或挂载点无法支持 `createIfAbsent`；提供方会使目标保持缺失状态并报告 `FS_IO_ERROR`。
- **提交后清理采用尽力而为语义**：如果移除仅所有者可访问的暂存目录失败，成功发布仍视为成功，并留下私有残留供运维人员后续清理。
远端路由（marker 识别、占位目录映射、bridge 请求、响应校验与错误分类）集中在 `src/remote.ts` 的 `RemoteWorkspaceRouter`，它完整实现 `FsProvider`（`id: remote-workspace`、`matches` 异步识别 marker 目录、`owns` 按 target key 前缀判定）。`LocalFileSystem` 只保留本地原语，`resolve`／`lstat` 先尝试远端映射，其余原语按 `owns(targetKey)` 委托；写入与编辑仍在 per-target 锁内委托，保持串行语义。
- **Remote-SSH 以连接为作用域**：每个远程文件系统操作都会重新验证 marker，并使用有大小限制的 bridge 响应；桌面端重启、SSH 丢失或 marker 重新绑定会使陈旧操作失败，用户需要重新连接。所选根目录是执行坐标，不是文件系统沙箱：根外的绝对远端路径照常解析，相对路径按远端根解析（`../x` 指向远端父目录），最终由 SSH 账户权限裁决。写入仍受会话访问模式约束，`workspace-write` 只允许工作区根内的变更。
- **基础模式的 SFTP 写入依赖服务端扩展**：`createIfAbsent` 需要 hardlink，覆写和编辑需要 posix-rename；不支持时 bridge 返回 501，本提供方以 `FS_IO_ERROR` 指明所缺扩展，不会改走本地文件系统。16 MiB 内普通文件的读取和默认 `stat` 使用内容摘要版本，普通 `stat` 因此会额外读取文件（只想探测存在与大小的调用方用 `statMetadata`，它走 `noVersion` 不读内容）；`resolve`、目录列表和较大文件只给不可用于条件写入的元数据版本，写入前须先读取可支持的文件。`replaceIfVersion` 在提交前重新检查内容版本，但 SFTP 不提供原子的版本比较交换；并发修改可能发生在复核和发布之间。
