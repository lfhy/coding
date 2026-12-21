# coding-acp-manager

ACP 程序管理服务运行在 Web Host 上，分别管理 Codex 和 OpenCode 的本机 CLI、配置与模型目录。两个程序可同时连接，每个程序可启用一个来源和一份配置。新会话沿用原生默认模型，用户可在首次发送前[按需选择 ACP](../../../docs/user/guide/providers.md#连接-acp-程序)。

## Host 配置与接口

以下配置只由可信 Host 注入。

```ts type-equiv
interface Config {
  readonly root: string
  readonly nodePath: string
  readonly installTimeoutMs: number
  readonly connectTimeoutMs: number
  readonly loginTimeoutMs: number
  readonly metadataTimeoutMs: number
}
```

`root` 是当前用户所有、权限不宽于 `0700` 的真实目录，须指定规范绝对路径。Web 组合使用应用主目录下的 `acp/`。`nodePath` 是可信 Node 的规范绝对路径。超时均以整数毫秒计。

| 配置项 | 用途 | 默认值 | 允许范围 |
|---|---|---:|---:|
| `installTimeoutMs` | 下载、解包与安装检查 | 600000（10 分钟） | 1000–1800000 |
| `connectTimeoutMs` | 完成 ACP 握手或查询本机登录状态 | 120000（2 分钟） | 1000–1800000 |
| `loginTimeoutMs` | 在连接弹窗进行交互式登录 | 600000（10 分钟） | 1000–1800000 |
| `metadataTimeoutMs` | 查询状态时读取官方发行元数据，超时仍可查看本机状态 | 10000（10 秒） | 1000–120000 |

管理路由要求回环同源，写入请求只接受最多 16 KiB 的 JSON。程序标识为 `codex` 或 `opencode`，同一程序的安装、配置目录操作、交互式登录和连接变更互斥，冲突返回 `busy`。CLI 路径、固定登录命令和下载地址由 Host 决定。配置、状态和连接回执不包含凭据、文件内容、进程环境或底层异常，交互式登录的输入和输出仅在本次登录连接上传输。

| 接口 | 行为 |
|---|---|
| `GET /api/acp/status` | 分别返回系统 CLI、受管安装与进度、可用版本和连接状态。加 `?refresh=1` 主动刷新两个程序的官方最新版本。设置页用 `?local=1` 只检查本机，`availableVersions` 为空，`canInstall` 只描述本机安装条件。 |
| `GET /api/acp/versions?program=opencode` | 单独查询 `program` 指定程序的官方最新版本。设置页切换程序时独立查询，点**检查更新**时加 `&refresh=1` 跳过缓存。 |
| `POST /api/acp/install` | 接收 `{ program, version, exact? }`。默认校验所选版本与官方最新版本一致，`exact: true` 按指定的三段数字稳定版查询。 |
| `POST /api/acp/profile` | 接收 `{ program, profile? }`。省略 `profile` 或传 `{ kind: "isolated" }` 时创建或查看应用独立配置目录。传 `{ kind: "directory", directory }` 时校验已有目录。不接受 `default`。返回 `{ program, directory }`，OpenCode 还会返回独立数据目录 `dataHome`。 |
| `POST /api/acp/login-status` | 接收与连接相同的 `{ program, source, profile? }`，返回 `{ program, state }`。`state` 为 `configured`、`missing` 或 `unknown`。 |
| `WS /api/acp/login` | 以 `selection`（连接参数的 JSON）、`cols`、`rows` 建立专用登录终端。仅接受 `input`、`resize` 和 `cancel` 帧，返回 `ready`、`output` 和最终 `result`。 |
| `POST /api/acp/connect` | 接收 `{ program, source, profile? }`，握手成功后发布新连接或刷新现有目录。省略 `profile` 时使用用户默认配置。 |
| `POST /api/acp/disconnect` | 接收 `{ program }`，移除该程序的渠道记录并停止关联进程，保留安装、配置、登录数据和另一个程序的连接。 |

### CLI 来源与版本

`system` 在 macOS 或 Linux 从 Host 的 PATH 探测系统 CLI，`managed` 使用应用私有安装。受管安装仅支持 macOS arm64，两个程序都由[安装器](../managed-install/README.md#发行包)从官方 npm 主包解析匹配的平台包，不覆盖系统 CLI。无法取得发行信息时不猜测可用版本，本地已有安装仍可复核。

更新正在使用的托管 CLI 时，Host 先让候选程序使用原配置完成 ACP 握手。失败会保留旧安装指针与渠道。安装成功后发布新模型目录。仅安装托管版本不会把已选系统 CLI 的连接切换到托管来源。

### 配置目录与登录

[配置选择](src/profile.ts)独立于 CLI 来源。管理服务不解析或复制登录凭据，由程序自行读取配置和登录数据。

- `{ kind: "default" }` 使用用户默认配置。Codex 沿用用户的 Codex 配置。OpenCode 使用用户的 `XDG_DATA_HOME`，未设置时使用 `~/.local/share`，从中读取登录和线程数据。
- `{ kind: "directory", directory }` 使用已有本机目录。目录须是非根、规范且不经符号链接的绝对路径，最多 4096 个 UTF-8 字节。目录及选中的常规配置文件须归当前用户所有，组和其他用户不能写入。Codex 目录须有 `config.toml` 或 `auth.json`。OpenCode 从所选目录读取一份配置文件，单独使用 `root/opencode-dir-<目录摘要>/data` 作为 `XDG_DATA_HOME`。
- `{ kind: "isolated" }` 使用 `root/profiles/<program>/`。目录权限为 `0700`，首次创建的配置文件权限为 `0600`。Codex 初始化 `config.toml` 并指定文件凭据存储，OpenCode 初始化 `opencode.json` 并使用该目录的 `data/` 作为 `XDG_DATA_HOME`。再次查看不覆盖已存在的文件。

Codex 使用已有目录或独立配置时，将所选目录传为 `CODEX_HOME`。

OpenCode 默认优先使用指向绝对路径的 `OPENCODE_CONFIG`。未指定时依次查找 `OPENCODE_CONFIG_DIR`、`~/.opencode`、`$XDG_CONFIG_HOME/opencode`（未设置时为 `~/.config/opencode`），跳过非绝对目录。每个目录内按 `opencode.jsonc`、`opencode.json`、`config.json` 顺序取首个匹配文件。非默认配置只查所选目录，找不到支持的文件则拒绝连接。

OpenCode 以 `acp --hostname 127.0.0.1 --port 0 --mdns=false --pure` 启动，使用独立 HOME、配置、缓存和状态目录。Host 通过 `OPENCODE_CONFIG` 传入选定文件，关闭项目配置、自动更新、自动获取模型列表和分享，隔离用户插件目录，限制依赖安装。

[登录网关](src/login.ts)复用连接时的 CLI 来源和配置环境，由 Host 启动 `codex login` 或 `opencode auth login` 的本机交互进程。CLI 自己负责浏览器授权、提供方选择和凭据保存。每条连接独占一个登录进程，关闭弹窗、取消登录、超时或卸载时回收进程。登录进程退出并停稳后才允许同一程序继续连接或安装。用户输入及输出不会写入应用日志、会话或渠道记录。输入帧限 16 KiB，一次登录的终端输出总量限 2 MiB，终端尺寸支持 2–500 列与 1–200 行。

登录状态由本机 CLI 的 `login status` 或 `auth list` 查询，只投影是否发现登录凭据。查询不会初始化独立配置文件。配置尚未准备或回执无法识别时为 `unknown`。登录进程正常退出仅表示流程结束，不保证凭据在线有效。匿名模型和自定义配置仍可直接连接。[用户指南](../../../docs/user/guide/providers.md#使用独立配置登录)说明弹窗操作。

## 渠道与会话生命周期

[连接管理](src/connections.ts)使用随应用分发的 `codex-acp` 适配器和 `CODEX_PATH` 指定的 Codex CLI，OpenCode 则直接启动所选 CLI 的 ACP 模式。连接、刷新目录和切换配置都先建立独立探测会话，握手并取得非空的模型目录后关闭探测进程。发布前失败不会替换原渠道。

`AcpConnectionId` 是程序来源和配置共同决定的持久标识。执行提供方按此标识分发请求和关闭进程，API 网关在它前面添加 `acp:` 作为模型渠道 ID。

[渠道记录](src/channel.ts)按程序分别原子写入 `root/channel.json`（Codex）和 `root/opencode-channel.json`（OpenCode），权限为 `0600`。记录使用 `format: 1`，只保存程序、来源、配置选择（含用户指定的本机目录）、连接标识、版本、图片能力及脱敏的模型目录和当前模型。记录不含密钥、登录凭据、进程命令或远端线程标识。缺少 `profile` 的旧 Codex 记录按 `default` 恢复，沿用原连接标识。重启时逐个复核记录，一个程序的记录无效不影响另一个。

连接标识由程序、来源和配置决定，版本不参与。默认配置沿用 `<program>-<source>`，独立配置追加 `-isolated`，已有目录追加 `-dir-` 和目录路径摘要。[执行提供方](../acp-execution/README.md)通过 `ctx.acpExecution.channels` 公布各自目录，变更时发送 `acp/channels-updated`。相同连接标识下刷新目录或更新版本时，已在处理的请求可完成后再关闭进程。切换到不同标识或断开时立即关闭原渠道的连接。

每个本地持久会话首次发送时按工作目录和选定的渠道、模型启动独立进程。重启或刷新后再次发送时，Host 核对最近一条 `acp/prompt` 的连接和模型标识，用 `remoteSessionId` 恢复原线程。恢复失败会停止发送，不另开线程或重放历史。模型选择与不可用状态见 [API 网关](../../host/apiproxy/README.md#外部执行渠道)。

只有程序提供 `allow_once`、当前 Agent 的 `approval.request` 返回 `allowed-once`、请求未取消且审批期间渠道记录未更换时才放行。没有审批服务或缺少单次允许选项时拒绝执行。

## 真实 OpenCode 免费模型验证

[端到端测试](../../../apps/cli/tests/opencode-acp-free.e2e.ts)使用构建后的 Web Host 和 PATH 中的 `opencode`。先运行 `pnpm run build`，再指定当前匿名目录中带 `-free` 后缀的模型。以下命令使用一个可替换的示例模型。

```sh
DSH_OPENCODE_ACP_FREE_MODEL=opencode/deepseek-v4.1-flash-free pnpm run test:e2e apps/cli/tests/opencode-acp-free.e2e.ts
```

测试只发送随机代号和回忆提示，使用独立临时目录，不继承用户登录。第一次完成后重启 Host，核对模型、远端线程和第二次回复。未设置该变量时跳过，指定了目录中不存在的模型则失败。

## Model Experience

### 外部执行

#### What the model sees

连接渠道只获取目录。选定 ACP 后，本次文本和渠道支持的图片交给对应外部程序。助手正文进入 `acp/message-*` 事件，工具、计划、思考和用量通知不会生成本地工具调用或消息。

#### Token effect

渠道目录不进入原生模型请求。ACP 会话的消耗由外部程序处理的输入、历史和输出决定。

#### KV Cache effect

连接 ACP 不改变原生模型请求前缀，外部模型的缓存由相应程序管理。

## Known Limitations and Deferred Work

- 渠道状态反映最近成功的握手。实际执行仍需程序及登录可用，续聊还依赖原渠道、原模型和可恢复的线程。
- OpenCode 只选取一份用户配置，不承诺合并全部配置层、加载项目插件或复现终端环境。可用登录方式取决于所选 CLI 版本及提供方。
