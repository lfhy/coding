# coding-host-apiproxy

所有客户端共用的 API 网关由三部分组成：TypeScript API 约定（`src/api/`，不依赖 Node，可从浏览器导入）、fetch 载体对（`src/fetch/`：宿主侧的 `toFetchHandler`，以及客户端侧的 `AbstractApiClient` 与平台子类）和宿主侧实现（`src/api-proxy.ts`：`createApiProxy` 加上默认导出的 `ApiProxyService` 网关插件，其配置为 `{nativeOpen?, sessionExportCompressionLevel?, coldBlankProbeMaxBytes?}`，提供 `ctx.apiProxy`）。该包不注册任何路由；HTTP 等载体自行包装 `ctx.apiProxy`。随发行版交付的 Web 组合位于 [`packages/bundle/web-app/cordis.patch.yml`](../../bundle/web-app/cordis.patch.yml)，其默认 Agent（智能体）模型选择属于 base 组合包中的 [`coding-agent-default-model`](../../core/agent-default-model/README.md)。

## 会话元数据修复

`session.rebuildMetadata` 只接受空载荷，枚举持久会话并从日志完整重建投影缓存，不恢复 Agent、不改写或删除日志。每个会话执行前检查实时附着状态并跳过实时会话；单个日志或缓存写入失败不会阻断其余会话。结果包含 `total`、`rebuilt`、`skippedLive` 与逐会话 `failures`（会话 id 和固定说明，不含路径、日志内容或原始错误）。缺少持久化／投影缓存服务或无法列举会话时返回 `internal`；调用方取消时停止后续重建并返回 `cancelled`。完整扫描不受普通 unary 的 30 秒时限限制，仍接受调用方／连接取消。浏览器载体只允许回环同源调用。

## 临时（transient）会话

`ctx.agents.create({transient:true})` 建立的会话只存在于内存：持久化协调器、投影缓存、全文索引和遥测都不复制其内容，也不会创建日志工件；`session.list`、`session.search` 与共享帧流不显示这些会话，`ordinaryAgentFor`、`readSessionState`、`historySourceFor`、`ensureSession` 等普通入口以 `session-not-found` 拒绝按该标识读取、恢复或驱动 Agent，其待审批与提问同样不进入 mux、不回放给订阅者。创建这类会话的插件自行持有 `AgentHandle`，并在结束时 dispose 以丢弃记录。

子 Agent 沿创建方作用域继承 transient 标志，不能恢复持久会话；可继续子 Agent 的创建在父会话为 transient 时直接拒绝，并说明可改用一次性委派。临时性只约束会话记录：Agent 工具仍按原权限体系使用外部文件、网络或后台任务，可能产生不受该标志约束的副作用。

## 共享 Agent 默认值（`agent-default-model` Settings 分节）

`ApiProxyService` 消费 `ctx.agentDefaultModel`；它不持有提供方／模型配置或 Settings 分节。共享服务在 `agent-default-model` 下注册 `{provider, model, reasoningEffort?}`：base 组合包的组合条目是底层，`settings.yaml` 把用户选择叠加其上。

原生会话优先使用本进程内为该会话选定的模型，其次读取会话日志中最新的 `request/header`，最后读取当前默认值。复用空白会话时也会读取创建后保存的默认值。

在首个模型请求前，若原生渠道已移除或已选模型从本地目录消失，网关会重新解析默认值。仅当 [`ctx.llm.isModelListed`](../../llm/llm/README.md#公开-api) 确认已存选择缺失且部署默认模型存在时，网关才使用 `ApiProxyDefaults.fallbackModelSelection`（发行版为 Free → Auto）。回退只采用部署的渠道与模型，保留用户设置中的原选择和推理强度。目录状态未知、已有请求头或选用 ACP 时均不回退。

回退时，`llm.models` 的可选字段 `fallback` 向首次引导提供新会话的有效选择。`host.describe`、新会话预设、`session.models` 的 `current` 和首条请求使用相同的默认值解析规则。模型请求失败不会触发这项回退。

`session.selectModel` 仅在选择原生模型时尝试保存用户默认值。它存储已解析的 `ModelSelection`，包括适配器实体化的默认推理（reasoning）强度。完整分节写入会在所选模型没有推理强度时清除已存值。存储失败只记日志，不会撤销会话选择。没有设置提供方的部署保留组合条目，切换只对当前会话生效。

Settings 分节中的 `reasoningEffort` 在 agent-default-model 插件配置中刻意没有对应字段：seam 按字段把用户层合并到组合条目之上，因此缺席的键无法覆盖已有键，组合层中的推理强度会在以后选择没有推理强度的模型时继续存在。推理强度的部署默认值属于按模型解析的适配器 profile。

`session.models` 和 `llm.models` 共用原生模型与外部执行渠道的目录。每个原生模型可携带适配器按精确路由解析的 `inputModalities`（`text`／`image`）及推理强度；字段缺席表示能力未知，显式只有 `text` 表示不接受图片。`llm.discoverModels` 返回的端点候选不提供这些能力，也不会自动进入目录；用户保存配置后，由已注册适配器重新解析。

对明确不支持图片的原生模型，`session.prompt` 在保存附件前、`session.selectModel` 在切换选择前检查本次图片以及当前模型历史和待处理 inbox 中的图片。只有可选的 `ctx.visionUnderstanding.status().configured` 报告显式视觉路由已配置时才放行；未配置时分别返回 `attachment-error` 或 `model-unavailable`，其稳定 `details.reason` 均为 `MODEL_DOES_NOT_SUPPORT_IMAGES`，提示在设置中配置视觉理解模型。放行仅表示允许把原图保存在 Session 中，不代表图片已成功描述；请求前的[视觉理解插件](../../llm/llm-vision-fallback/README.md)负责真实描述、持久替换及失败时阻止文本模型收到图片。模型输入能力未知或本身支持图片时，不触发这项拒绝；附件大小、类型及数量仍由宿主验证，客户端不能绕过该检查直接提交图片字节。

图片准入后，网关先把它复制到可选的文件库，再在同一个 `user/message` 的图片块之前写入一条 `<path>`／`<type>`／`<content>` 说明，内容与本机路径、媒体类型、像素尺寸和字节数，使模型在后续步骤里能按路径回看原件，而不是只拿到无法定位的图片。这条说明和图片块一起进入会话日志，因此重放、压缩与视觉降级都保留它。组合没有挂载文件库时不复制也不写说明，图片照常进入会话；已挂载却复制失败时整条 `session.prompt` 以 `attachment-error`／`FILE_LIBRARY_SAVE_FAILED` 拒绝且不入队，客户端保留草稿重试。

## 外部执行渠道

`session.models` 和 `llm.models` 将 `ctx.acpExecution.channels` 中的每个连接分别列为 `kind: "acp"` 的分组，分组 ID 为 `acp:` 加 `connectionId`，例如 `acp:codex-system` 和 `acp:codex-managed` 分别表示系统与受管 Codex。Codex 和 OpenCode 可同时出现。网关按完整分组 ID 获取该连接的图片能力，在其模型目录中校验选择和可用性。同名模型不能跨渠道替换。原生分组省略 `kind`。ACP 不向 `ctx.llm` 注册适配器，也不进入 `llm.providers` 的可配置提供方列表。

`session.selectModel` 接收分组 ID 作为 `provider`，要求匹配当前渠道和已公布的模型，拒绝 `reasoningEffort`。仅本地普通持久会话可以选择 ACP。[执行目标校验](../../core/agent/src/execution-target.ts)要求会话空闲、没有排队消息且历史归属兼容。已有历史时不能在原生与 ACP 之间交接，也不能改用其他 ACP 来源或模型。切换时，网关将 `agent/execution-target` 追加到会话日志并等待持久化，不把 ACP 选择写入 `agent-default-model`。新会话沿用原生默认模型。

重启后，`current` 从执行目标事件还原，[ACP 管理服务](../../acp/acp-manager/README.md#渠道与会话生命周期)按会话日志中的远端标识恢复原线程。断开一个渠道不影响其他渠道。原渠道或模型缺席时仍保留当前选择，`routable` 为 `false`，`session.prompt` 返回 `model-unavailable`，不会改用其他渠道或原生模型。ACP 图片能力来自握手结果，未声明支持图片时，发送图片会返回 `attachment-error` 和 `MODEL_DOES_NOT_SUPPORT_IMAGES`，不走原生视觉理解插件。

## 约定层（`/api`）

协议消息组成一个四象限可辨识联合：发起方 × 请求／响应，与物理通道解耦。四种消息分别是 `ClientRequest`（POST `/api/<method>` 的请求体）、`ServerResponse`（该 POST 的响应体）、`ServerRequest`（SSE（Server-Sent Events）帧）和 `ClientResponse`（POST `/api/respond` 的请求体）。响应始终回显对应请求的 `rpcId`，绝不签发新值。方法的参数与返回值结构只存在于领域接口签名（`SessionsApi`、`HostApi`、`EventsApi`）中；`RpcMethodMap` 注册方法，其他所有位置均通过 `RequestPayload<K>`／`ResponseValue<K>` 派生。Zod schema 以 `satisfies z.ZodType<Wire<T>>` 锚定类型，并分两层解析：先解析信封，再解析业务载荷，随后按方法分发。业务错误由 `RpcResult` 的错误分支承载（`RpcErrorDetailsMap` 封闭错误码集合）；HTTP 状态只表达载体层结果。每个 `/api` POST 都必须声明 `application/json` 媒体类型——否则在分发前即以 415 拒绝，因此跨站「简单请求」（浏览器不经 CORS 预检就会发出）永远无法盲目执行有副作用的方法。

分层与协议决策记录在 GUI 分层与 RPC 协议 RFC 中；浏览器侧消费架构记录在 Web 客户端架构 RFC 中。

首个回答认领待处理请求之前，系统会对照该请求校验问题响应。多选题的回答项可以同时携带 `selected` 中的请求选项标签与非空 `custom` 文本；单选题的回答项必须二选一。标签重复、标签未知、id 不匹配、批次不完整以及自定义文本为空都会以 `bad-response` 拒绝。

`session.history` 会读取已附加 Session 的内存状态，或通过持久化检查冷日志，而不会恢复或发布 agent，然后按追加来源的消息边界分页：`maxMessages` 统计以追加方式进入 surface 的 `user/message` 和 `assistant/message` 事件，因此仅供模型使用的替换副本不占用配额。每一页仍是一段连续的原始事件区间，从而让压缩（compaction）的仅日志 `compaction/summary` 记录与引用它的替换留在同一页。

`session.history` 的尾页（不带 `beforeSeq`）额外携带一个可选的 `projections` 块——`ctx.sessionProjections`（`coding-session-projection`）上每个已注册单元的水位线快照，`asOfSeq` = 这些值共同反映到的最后一个事件 seq（空日志为 `-1`）。网关还订阅注册表的变更流，为每个状态发生变化的单元生成一个 `session/projection` mux 帧（`{sessionId, key, value, seq}`——实时推送状态，绝不入日志；客户端按 seq 高者胜维护一个按会话的通用值仓）。载体不持有其他领域的知识（每个值在注册表内部已过其单元自己的 schema；协议 schema 对 `values`/`value` 保持宽松）；loadOlder 页永不携带该块，未装注册表的组合则两个面都不提供。网关拥有两个单元：`sessionListMetadata` 缓存用于 `session.list` 的单调 blank→nonblank 转换与最新真人 prompt 时间；`imageLimits` 则把 prompt 准入时执行的 attachments 配置作为每次启动恒定的值发布（`apply` 保持状态引用不变，因此只靠基线携带、绝不产生变更帧），供客户端在提交前拒绝超限的加入并给上传入口标注上限，后者仅在注册表与 attachments 服务同时组合时激活。

会话日志导出是宿主侧的下载面，不是 RPC：`GET /api/session.export?sessionId=…&includeDescendants=true` 流式返回一个 ZIP，其中每个文件都是会话存储工件的逐字原文（持久化后端的 `readRaw`——按物理编码解码的确切持久化字节，绝非从解析后事件重建），根会话放在其原始基础文件名下，每个子代理后代放在 `subagents/<id>/` 下，每个被任何包含的日志引用的图片放在 `media/<attachmentId>.<ext>` 下（从附件存储读取并校验；共享图片只出现一次）。`HEAD` 会执行相同的根工件准备，并在没有响应 body 的情况下返回状态与响应头，使浏览器 Client 可以在把 GET 交给原生下载管理器前发现流式传输前的失败。每个实时根会话或后代都会在读取原始工件前立即通过权威的 `SessionStore.flush` 持久性屏障；冷会话没有需要 flush 的内存工作。压缩在宿主侧使用 fflate 流式 Zip API 和已验证的 `sessionExportCompressionLevel` 0–9（默认 6），使部署可以在 CPU／延迟与归档大小之间取舍；响应边生成边分块写出，宿主从不把整个归档放进单个缓冲区。响应队列达到 64 KiB 字节高水位后，生产会等待 Consumer pull 恢复正容量；fflate 的同步回调最多只会让该界限多出一次有界输入 push 的输出。请求中止或响应 body 取消会停止血缘与工件工作、终止活跃压缩器，并继续按取消传播，而不会变成 HTTP 500。它要求同时挂载持久化、session-query 与附件服务：任一缺失应答 500，持久化后端不提供每会话原始工件时应答 501，根会话缺失时应答 404，后代缺少存储工件或引用的图片无法读取则整个流失败（fail-loud，绝不静默少导出）。端点由传输层挂载，`ApiProxy.downloads.sessionLog` 实现它。

会话标题与其他所有领域一样搭乘这对通用投影机制——历史尾页的 `projections` 块外加 `title` 键下的 `session/projection` 帧。标题不会加入 `session.list`；冷会话在其中仍只有元数据，直到打开或恢复操作附加其日志。`session.rename` 接受用户显式标题（冷会话先恢复），委托给 `ctx.sessionTitle.rename`——被接受的 `session/title` 事件将标题钉住、不再被自动生成覆盖——并返回规范化后的标题及其事件 seq，让 client 在推送帧到达前就结算自己的 `title` 投影格；规范化后为空的标题返回 `title-invalid`。

`session.fork` 将可选事件锚点映射到该锚点处或其后的首个 `turn/end`，使消息操作可包含该消息所在的完整轮次。锚点省略或超过末尾时，选择最后一个已完成轮次；若锚点已在日志中，而其所在轮次仍开放，则返回 `fork-unavailable`，不会向较早位置裁剪。发布后的子会话会先继承源会话的种子历史、cwd、日志中最新的 `ModelSelection` 及谱系，再加入源 Workspace。如果附加到 Workspace 失败，`workspace-attach-failed` 会携带已发布的子会话 id，供客户端对账。SessionStore fork 决策记录了为何锚点要映射到该 `turn/end`。

`session.models` 分开返回当前选择 `current`、可用性 `routable`、模型分组和各提供方的目录查询失败记录。当前选择即使缺席也不会补成目录行。原生模型的 `session.selectModel` 由适配器校验模型和可选推理强度，可接受目录以外的模型。不可用的提供方或不支持的推理强度会返回 `model-unavailable`。[外部执行渠道](#外部执行渠道)另按已连接的目录校验。`session.prompt` 在开启轮次前复核可用性，不可用时返回 `model-unavailable`。

`session.prompt` 和 `subagent.prompt` 接受可选的请求本地 `clientTimeZone` 来源信息。若提供该值，Host 会在进入 Agent 前校验 `UTC` 或 IANA Area/Location 并将其规范化；无效输入以 `invalid-time-zone` 拒绝，规范值则与 `rpcId` 一起记录在这条确切的 `user-rpc` 消息上。该值不属于 Session、连接、create、resume 或 fork 状态；非浏览器调用方可以省略它。

`session/queue` 在变更时以及重连时发布已接纳但未写入对话历史的输入：`queued` 等待下一轮，`steering` 等待插入当前轮，`context` 是注入项，`preparing` 是 Agent 已领取、尚待写入的用户消息。同一次空闲提交的入队和同步领取合为一帧。`asOfSeq` 标明快照覆盖的最后一条会话事件，供客户端与正式消息交接。首步处理移除或替换的项在本步开始后撤下；没有开始步骤的项随轮次结束撤下。准备状态不写入历史，也不会在 Host 重启后恢复成待发消息。

`session.retryTurn` 重跑一次以错误结束的轮次：它要求目标轮次正是最后结束的失败轮次、Agent 空闲且队列为空，并找到一个模型可见的人类输入节点，随后投递一条内容与来源都相同的复制消息（来源带 `retry: {turn, replaceSeq}` 标记）。Agent 循环按标记把这条消息以单节点 surface replacement 落库，顶替原节点而不追加，因此模型看到的请求与失败那次一致，会话日志与对话记录都不会多出第二条用户消息——等价于自动重试继续走同一个请求。最后一轮不是错误结束、轮次编号不符或模型可见历史没有人类输入时返回 `retry-unavailable`，Agent 仍在运行或队列非空时返回 `agent-busy`。

`session.updateQueue` 通过 `MessageId` 操作仍在等待的 `queued` 项；领取后返回 `queue-item-not-found`。`session.cancel` 仅中止活动轮次并保留其余待处理输入，随后立即按 FIFO 在下一轮领取它们（用户点停止时已排队的消息会接着发出），而不是停在那里等下一次发送。队列操作不恢复冷会话，浏览器不重发或提前提升队列项。

后台任务沿用同一种实时推送姿态。当组合中有 `ctx.jobs` 时，网关订阅它的变更订阅，并在注册表每一次改变某个会话可见内容的提交后——注册、转入 stopping、结算，以及 owner 销毁时的移除——广播一份完整的 `session/jobs` 快照，另外为每个已经有任务的会话发送订阅 baseline（没有 baseline 即表示空集；把集合清空的那次变更仍然发送 `[]`）。带 owner 的变更通过那个确切的 `Agent` 读取，因此推送在其 scope 拆除期间依然正确；baseline 读 `ctx.agents.get(sessionId)`，对没有活体 Agent 的会话只得到无主任务，且绝不恢复冷会话。无主变更向每一个已订阅会话扇出，因为无主任务对所有调用方可见。线路上的 `JobView` 丢弃 `ownerSession`、`reported` 和 `outputLimitBytes`：第一个由帧自身的 `sessionId` 携带，另外两个分别是内部通知位和模型呈现策略。没有该注册表的组合不发出这类帧。

`workspace.gitStatus`、`workspace.gitBranches`、`workspace.gitCheckout`、`workspace.gitPush` 和 `workspace.gitPull` 只接收 `sessionId` 来定位会话目录（checkout 另接收分支名），从该会话的实时或持久化头取得 cwd；没有 Git 仓库时状态及分支列表为 `null`，前端不应显示 Git 控件。分支列表只包含本地 `refs/heads`，携带当前分支（游离 HEAD 为 `null`）；checkout 仅接受已存在的本地分支，未知分支返回 `git-branch-not-found`，未提交改动返回 `git-conflict`，不自动提交、丢弃改动或创建远端跟踪分支；切换时还禁止 Git 默认的忽略文件覆盖，成功后返回最新 `GitStatus`。状态携带分支、相对上游的 ahead/behind、变更文件及各自增删行数（未跟踪的可读文本也计入）；无上游时差距为零。显式 push 在确认当前分支有上游后，先对 push URL 做只读认证预检；认证不足时不会暂存或创建提交。预检通过后暂存该仓库全部未忽略的工作树改动，若有 staged 差异则按变更类型（新增、删除、重命名或修改）、文件名或文件数量与增删行数生成简短提交摘要，再推送；这不是只提交界面显示文件的操作。pull 仅允许快进，不尝试三方合并，也不会留下待解决的合并冲突文件；分叉或工作树阻挡时返回 `git-conflict`，调用方应提示用户处理分叉或本地改动后重试，其他无仓库、无上游或远端 marker 等失败返回 `git-unavailable`，取消返回 `cancelled`。仅不含 URL 内嵌用户信息的 HTTPS 远端需要用户名／密码时，push/pull 按固定顺序解析凭据：先宿主配置的 Git 凭据助手，再本机凭据存储，最后才是调用方显式提供的凭据；三者都给不出可用凭据时返回 `git-auth-required`（`details: {sessionId, remote}`），调用方可用同一方法重试一次 `{sessionId, credentials: {username, password, remember?}}`，拒绝凭据返回 `git-auth-failed`。已保存的凭据被远端拒绝时同样返回 `git-auth-required`，并在 `details.credentialRef` 给出该凭据的引用名，界面据此提示并清除它。明文 HTTP、SSH 与 URL 内嵌用户信息既不咨询凭据助手也不读写凭据存储，且不接受交互凭据重试，返回 `git-unavailable`。`remote` 只显示 HTTPS 的 scheme 与 authority，不包含 URL 用户信息或路径。本机凭据存储由 `ctx.credentials` 承担，引用名由远端主机派生（`GIT_CREDENTIAL_<HOST>`，主机名大写且非字母数字归一为 `_`），值是连主机名一起保存的 JSON，读取时复核主机名，所以归一化冲突不会把一组凭据交给另一个主机；未挂载凭据提供方时这一级整体不参与。`remember` 只在远端操作成功之后写入：存储缺失或被只读来源遮蔽时，请求在暂存、提交或推送之前以 `git-unavailable`（`reason: GIT_CREDENTIALS_UNAVAILABLE`）失败，不会出现远端已改变却没有保存。已存凭据读不出、解析不了或写回失败只记录 Host 日志，不改变远端操作结果。显式凭据仅在该次请求的一次性 Git askpass 子进程中使用，不存储、不回显、不写命令参数或日志；终端与 SSH 交互提示始终禁用，Git 凭据助手只在 HTTPS 远端且本次没有显式凭据的第一轮尝试中参与，Git 子进程固定 `LC_ALL=C` 使失败分类不随宿主语言改变。调用方取消输入时不发送重试请求。不会把 Remote-SSH marker 对应的远端工作区当作本机 Git 目录执行，这些 Git RPC 限定回环同源，客户端不得选取任意 cwd。

`workspace.gitHistory({sessionId, count?, from?})` 与状态/分支 RPC 共用会话头 cwd 授权及回环同源限制；非 Git 目录为 `null`，远端 marker 或无法读取的仓库返回 `git-unavailable`，取消返回 `cancelled`。无提交的仓库返回 `{commits: [], truncated: false, current, branches}`；游离 HEAD 的 `current` 为 `null`。默认读取 60 条，`count` 只能取 1–300，`from` 若提供只能是完整的 40 位小写提交哈希（含该提交及其祖先），其它 revision/选项在 RPC 解析及 Git 调用处均被拒绝。省略 `from` 从本地分支、远端跟踪分支、标签及 HEAD 读取可达历史，按拓扑顺序返回，每条 `GitCommit` 带完整 `id`、按 Git 父顺序的 `parents`、`subject`、`author`、带原时区的 ISO-8601 `authoredAt` 及指向该提交的 `refs`（本地/远端跟踪分支短名，标签为 `tag: <name>`）；顶层 `branches` 是全部本地分支短名。`truncated` 只在超过本次 `count` 条时为真，客户端可增加 `count` 重拉，最多展示 300 条。输出按 Git 子进程总字节数限制日志为 2 MiB、refs 为 256 KiB，格式错误或超限均以 `git-unavailable` 失败，不返回部分历史；查询不 fetch、不修改仓库。

`workspace.gitClone({url, path, ref?, depth?, proxy?, identity?, credentials?})` 把远端仓库克隆到本机目标目录，成功后由调用方把该目录注册为工作区；它不读会话头，因此不接收 `sessionId`。`path` 允许以 `~` 开头，Host 展开成账户主目录，非绝对路径以 `git-clone-failed`（`reason: GIT_INVALID_PATH`）拒绝；目标已存在且非空以 `GIT_TARGET_EXISTS` 拒绝。凭据解析与 push/pull 同一套顺序，缺少可用凭据时返回 `git-clone-auth-required`（`details: {url, credentialRef?}`），带 `credentials` 重试一次即可；其余失败统一为 `git-clone-failed`（`details: {url, path, reason}`），本地已创建的半成品目录会被删除。响应额外携带 `mechanism`（`cli` 或 `js`），说明本次是本机 `git` 还是未安装时的内置实现——内置实现只支持 http(s) 且不接受代理。

Workspace 列表与 Session 列表是相互独立的重连基线。`workspace.create({ path, title? })` 会接纳已有的规范目录；新记录默认以路径 basename 命名，也可使用非空的 `title`（例如远程目录名，而 `path` 是本地 marker）。重复采用只返回现有记录，不覆盖包括用户改名在内的标题；不同路径可共用标题。`workspace.insertBefore({ workspaceId, beforeWorkspaceId? })` 提交一次注册表顺序移动并应答完整顺序；单纯重排序会通过 `host/workspace-order-changed` 推送同一份完整顺序，而未知来源或锚点返回 `workspace-not-found`。`workspace.delete` 只移除 Workspace 注册记录，`session.create` 接受可选的预分配 Session id，`host/workspace-changed`、`host/workspace-removed` 与 `host/session-added` 则以任意到达顺序携带已提交的增量。`workspace.archiveSession` 向注册表级全局归档集合添加一个会话，并应答完整的更新后集合；`workspace.list` 携带该集合作为重连基线，`host/archived-sessions-changed` 在每次持久变更后推送完整快照。归档只把会话从各分组视图中隐藏，不触碰其日志和 workspace 记账；既非活动会话也未持久化的会话以 `session-not-found` 失败。删除注册记录会保留目录和会话日志；相关 Session 仍留在 `session.list` 中，并进入 Ungrouped。`SessionSummary.blank` 与 `host/session-added` 帧携带是否已开始过轮次：客户端隐藏空白会话并按 workspace 复用它们，在首个 `host/session-status(running:true)` 时翻转 blank，并以 `session.list` 作为重连权威。已附加摘要折叠实时日志。冷摘要信任缓存的 `blank: false`，但把缓存的 `true` 与 cache miss 都视为未经验证；当 `locate()` 报告的工件不大于 `coldBlankProbeMaxBytes` 资格阈值（默认 1 KiB）时，网关通过 `readFrom()` 读取该 Session，同时折叠空白状态与最新真人 prompt。更大、无位置、已消失或不可读的工件保持可见。异步冷读取结束后，期间已附加的 Session 会改用实时日志生成摘要。`updatedAt` 依次采用实时折叠、小工件精确折叠或 projection cache，缺失时回退到 `createdAt`；拾起边界及其他写入都不会提升 Session 排序。

`session.search` 是以 `session.list` 所列会话为范围的有界内容搜索投影。网关向可选的 `ctx.sessionQuery` 服务请求全局排序后的当前内容视图中的 user、assistant 和 steering 匹配项，并持续消费该结果流，直到获得至多 20 个可见会话／snippet 对及一个前瞻项；返回前仍会依据从列表推导的授权集合重新校验每个命中。提供方分页初始请求 20 个命中；如果第一页请求因这一上限被拒绝，网关会依次探测 10、5、2、1，并在续传和陈旧世代重启中沿用探测所得的页面大小。返回的 snippet 最多包含 240 个 Unicode 码点，响应 schema 则会在每个客户端边界独立强制执行该上限。将授权集合保留在宿主内存中，可在不削弱可见性或排序的前提下避开有效大型语料库的 SQLite 变量上限。

陈旧的续传会丢弃该提供方尝试中的所有部分结果、去重条目和游标，然后依据最初从列表推导的可见性快照从第一页重新开始，但不会丢弃探测所得的提供方页面大小。上限探测与陈旧重试共用最多 100 次提供方调用的限制（因此最多检查 2,000 个命中）；如果某页命中数超过其请求的上限、续传游标重复，或用尽该调用预算后结果流仍未耗尽，都会直接返回 `internal` 业务错误，不返回部分结果。载体请求信号可取消持久化列表枚举、冷会话摘要收集和每一次搜索调用；即使同时收到上限拒绝或陈旧拒绝，也以取消为准。部署若未挂载该服务，或索引／查询故障无法恢复，也会返回 `internal` 业务错误，以便客户端保留仅基于元数据的匹配项。

目录选择委托给组合的 `ctx.directoryPicker` 后端（[目录选择 seam](../directory-picker/README.md)）；调用组合能力 kind 之外的方法会以 `directory-picker-unavailable` 失败（客户端不需要广播——组合的选择器包自己的 client half 渲染匹配的交互）。在 `native` 下，`host.pickDirectory` 打开一个原生选择器并返回选中路径（取消为 `null`）；该方法需等待用户完成操作，不使用默认的 30 秒一元调用超时，而调用方与连接的中止仍会传播至原生进程。在 `browse` 下，`host.listDirectory` 返回一个按名称排序的目录层级——`entries` 是可挑选的子目录、`files` 是同层直接子文件（只读展示），`truncated` 表示两者合计被后端上限截断——并携带面包屑祖先链、`home` 锚点与宿主判定的 `hidden` 标志（不带路径即家目录）；`host.createDirectory` 创建一个经校验的子段，`host.renameDirectoryEntry` 在同一父目录下改名（目录与文件都支持）并返回新路径，`host.deleteDirectoryEntry` 删除文件或连同内容删除目录。后端的类型化失败 1:1 映射为 `directory-unreadable`／`directory-exists`／`directory-create-failed`／`directory-rename-failed`／`directory-delete-failed` 错误码；改名与删除会写本机文件系统，因此在浏览器载体里与 `host.pickDirectory`、`host.openPath` 一样限定回环同源。浏览器载体的前缀级信任栅栏（dsh-client-connection）像覆盖其他所有 `/api` 请求一样覆盖上述全部方法。

`host.openPath` 会用操作系统的默认应用打开一个文件系统路径（macOS 为 `open`，Windows 为 `Invoke-Item`，桌面 Linux 为 `xdg-open`）。对于 `.html`、`.htm`、`.xhtml` 与 `.svg`，macOS 和桌面 Linux 会优先使用能够确定的默认浏览器；无法确定时回退到上述应用交接。WSL 会通过 `wslpath -w` 转换每个 Linux 路径，并将所得 Windows/UNC 路径交给 Windows `Invoke-Item`，浏览器可渲染的文档也不例外，而非假定存在 Linux 桌面文件关联。`host.describe.home` 是宿主账户的家目录。Web 客户端用它把 POSIX 家目录路径显示为 `~`；Windows 值仍会上报，但不会缩写。`host.describe.canOpenPath` 会宣告这次交接能否抵达用户可见的桌面：网关显式配置的 `nativeOpen` 优先，注入的 opener 按定义可用，否则平台检测接受 macOS、Windows、WSL 或带 display 的 Linux，并拒绝 headless／容器 Linux。受管 `--coding-host` 还会返回 `host.describe.managedHostToken`，它是每进程的记录所有权证明。原生启动器只有在它与 `host.json.token` 完全一致时才将公告 PID 视为可替换；它不是认证凭据，普通 Host 会省略该字段。浏览器载体对其施加与 `host.pickDirectory` 相同的回环、同源限制；客户端会组合这两个事实后再呈现原生操作。

`agentPreset.list` 领域向浏览器暴露部署的 preset 名单，使其在开启会话时能够提供选择；每一行携带它的 `trust`（`user` preset 的权限恰好等于它所引用的插件）、它是否为当前默认值，以及——当该 preset 无法组装会话时——一条 `broken` 原因：损坏的目录仍占着它的 id，界面必须能展示并删除它，而不是把它端出来然后在会话启动时失败。随包画图模式仅在图像服务启用且地址、模型、凭据齐备时列出；若它是已保存的默认模式但不可用，列表和新会话一致改用健康的 `standard`，没有则选第一个健康的非画图模式，均没有则新建失败。未组装任何 preset 的部署返回空名单而非错误，因为共用宿主组装本身就是一种有效部署。

`session.create` 未指定 `agentPreset` 时，按新会话选定的提供方与模型读取 [`agent-presets` 的模型默认值](../../preset/agent-presets/README.md#默认-preset-是一项用户设置)；未配置模型条目则继承当下全局默认模式。显式指定的 preset 优先。此规则只在新建时选择组装；恢复、fork 与已有空白会话保留自身记录或已选组装，`session.selectModel` 不改其模式。

`agentPreset.select` 用另一个 preset 重组某个会话的 agent，且仅在会话空白时允许：一旦跑过任何轮次，那段历史就是在该 preset 的工具下产生的，替换会留下无法执行的已记录的工具调用，此时返回 `agent-preset-locked`。未启用的随包画图模式不能直接选用或用于新建，但已有画图会话依自己的持久记录恢复。agent 与会话都不销毁——只替换组装，且替换失败会恢复原来的组装。

`agentPreset.read`、`copy`、`openDocument` 与 `remove` 负责管理组装本身。`read` 返回文本连同它的 `trust`，供只读查看器使用。创作只有复制一种写入：`copy` 接收 `{ from, agentPreset, name? }`——两个由 Host 对照自身根目录解析的 id 加一个可选显示名——并整目录复制来源，因此组装文本不经过传输层，副本与其来源同等可加载；不可约束或已被占用的 id 回答 `agent-preset-invalid`，`remove` 对随附 preset 回答 `agent-preset-read-only`。`openDocument` 把一个本地创作 preset 的**目录**交给平台打开器——请求只携带 id、绝不携带路径，因此没有任何浏览器载荷能选中任意文件系统目标；部署没有原生打开器时回答 `{ opened: false, path }` 供界面以文本展示，随附 preset 与 `remove` 一样被拒绝，而网关的 `nativeOpen` 配置可在平台探测（`canOpenNativePath`）失真处钉死该能力。这四个方法在 [`dsh-client-connection`](../../client/connection/README.md) 中被固定在环回地址：组装指明了一个会话所运行的插件，因此读取它是侦察，而 copy/remove/openDocument 管理名单并驱动宿主桌面。`list` 与 `select` 保持为普通方法——名单只携带 id 与信任级别，每个 preset 选择器都需要它；而选择一个 preset 并不比 `session.create` 自带的 `agentPreset` 多给任何能力，何况默认 preset 本就带着 bash。`list` 报告两个不含路径的能力标志：`authorable`，即部署是否配置了可供复制新 preset 的根目录；`hasDocument`，即 `openDocument` 会原生打开、还是回答一个路径。

`command.*` 与 `skill.*` 领域向客户端暴露宿主命令注册表和 skill（技能）目录。每个方法都通过 `sessionId` 寻址一个会话的 Agent（被服务的会话必有 Agent；`command.*` 经由与 `session.*` 相同的路径恢复冷会话，而 `skill.list` 从会话头解析项目根目录，不触碰 Agent 注册表）。`skill.list` 服务于 composer 的菜单：它返回每一个用户可调用的 skill 及其 `modelInvocable` 标志，让菜单能够标出仅限用户（`disable-model-invocation`）的条目——斜杠手势是这类条目唯一的调用路径。列表是 skill 领域唯一的 RPC——调用本身就是一次普通的 `session.prompt`，`dsh-tool-skill` 会在 pre-step 边界识别其中以空白为界的 `/name` token，并以注入的 `<skill_content>` 上下文作答，因此所有入口（Web、TUI 与 ACP（Agent Client Protocol））共享同一条确定性路径，手动键入的文本也走该路径，且没有专设的调用协议。`command.execute` 在宿主侧运行一条斜杠命令行，语义为纯准入：响应报告该行是否解析到处理器，并在解析到时回带铸造的生命周期 `commandId`（将本次确认与流节点关联）；结局经由持久落账并在 mux 流广播的 `command/run`/`command/done` 生命周期事件对承载。命令处理器运行超过 30 秒的传输健康时限仍属正常，因此 `command.execute` 仅携带调用方／连接取消信号；该信号可取消正在运行的处理器。`commands/change` 搭乘转发事件帧作为注册表级目录失效信号：客户端重新拉取 `command.list` 而不是做差分。转发的 `agent-preset/selected` 是它按会话粒度的对应物，由落账的选择提交点发出：重组空会话的 agent 只是重新挂接其 scope，不产生任何注册，因此该会话组成所决定的两份目录（`command.list`、`skill.list`）都会失效，却没有任何注册表变化来宣告它。

`settings.*`、`credentials.*` 与 `llm.*` 领域是配置页协议。settings 领域服务于每一个已注册 namespace：在本仓库之外分发的插件只要注册自己的分节即可变得可从浏览器配置，无需改动这里；本代理也不再自设边界——没有任何注册应答的名字会折叠为 seam 自己的 `settings-rejected`。由哪个界面渲染某个 namespace 是浏览器的决定（插件配置页按 namespace 为其卡片编键），从不由本代理决定。`settings.describe` 为每个 namespace 提供其序列化 schemastery schema、脱敏后的分层值（resolved/`base`/`user`——字段出现在 `user` 中即标记其被用户覆盖）、`secrets` 槽位列表、该分节的 `revision`，以及布尔型 `hasDocument` 能力标志。浏览器不会收到 Host 路径：无路径参数的 `settings.openDocument` 会请求提供方准备文档，再把由 Host 解析出的结果交给原生打开器，因此任何浏览器载荷都无法选择任意文件系统目标。`settings.update`/`settings.replace` 写入用户层；`settings.mutate` 则在已存分节上施加路径 op（`set`/`unset`），这是持有脱敏视图的客户端的删除路径——据此重建分节再整体替换，会删掉协议从未回传过的那些机密。任何写入都可携带 `expectedRevision`；陈旧的期望值会以 `settings-conflict` 连同两个 revision 作答，而不是覆盖先落地的那个写方，其余每种 seam 拒绝则折叠为 `settings-rejected`。secret 角色的值绝不在任何一层搭乘任何响应；secret 只沿一个方向跨越协议——在 `update`/`mutate` 载荷或 `credentials.set` 之内。`credentials.describe` 返回不含值的视图（`configured`/`source`/`writable`），`credentials.set`/`credentials.unset` 则把被遮蔽引用的拒绝映射为 `credential-rejected`。`llm.providers` 把可配置提供方目录与存活路由合并（休眠条目携带 `active: false`；未声明的存活路由追加在后，不带 settings 地址），`llm.models` 则是与会话无关的目录。`llm.discoverModels` 询问页面尚在起草的提供方端点：`settingsNs` 选出懂得读取该列表的适配器家族，端点、协议与密钥则来自表单而非存储。它什么都不写——回复是候选，只有随后的 `settings.mutate` 才决定路由服务什么——因此其 `apiKey` 是 secret 可以搭乘的第三个载荷（另两个是 `settings.update`/`mutate` 与 `credentials.set`），且绝不被存储或回显。host 从不存储或回传它；与另两者一样，它确实会搭乘客户端的出站信封，`subscribeEnvelopes()` 的观察者能看到——为该 tap 做脱敏是整个配置面的改动，而非本方法一家的事。每一种拒绝（无人服务的 namespace、没有可读列表的协议、不可达端点、被拒凭据）都折叠为 `model-discovery-failed`，其消息是适配器自己的文本，details 点名被询问的端点，绝不点名所提供的凭据。失效通知让每个面无需轮询即保持收敛。`settings/document-updated` 与 `credentials/updated` 搭乘原样转发事件帧（见下），因此解析值未变的原始设置变更同样能到达客户端，凭据失效通知也仍然只带引用名、绝不带值。模型消费方订阅 `llm/adapters-updated`、`acp/channels-updated` 和 `settings/document-updated`，分别跟踪适配器、外部执行渠道和设置变动。浏览器载体把整个配置面（含读取与原生操作：`settings.describe`/`openDocument`/`update`/`replace`/`mutate` 与 `credentials.describe`/`set`/`unset`）限制为仅接受来自回环地址的同源请求——即 `host.pickDirectory` 所在的特权集合。未装 settings 或凭据提供方的组合会以指名缺失插件、包含解决建议的 `internal` 错误应答这些领域。

## 载体层（`/client` + 根路径）

`browser.control` 是本地用户操作地址栏、标签页与截图的独立 RPC：`{ sessionId, command }` 接受幂等建立首个标签页的 `ensure-tab`、显式添加标签页的 `new-tab`、新建并选中标签页后导航的 `open-url`、`select-tab`、`close-tab`、导航当前标签页的 `navigate`、`back`、`forward`、`reload` 及截图坐标操作，标签页 id 为 UUID。`open-url` 供 Assistant 正文 HTTP(S) 链接的人类激活使用；它在同一提供方队列中完成建页、选择与导航，不复用当前标签页。导航只允许不含凭据且不超过 2048 字符的绝对 HTTP(S) 或本地 `file:///` URL；`file://hostname`（含 `localhost`）、四斜杠、反斜杠与编码斜杠等非本地或歧义形式拒绝。响应标签与观测地址是 Provider 的最终页面 URL，不按人工命令输入规则筛选，且不携带页面内容；人工 RPC 不提供文件读取方法。它只使用实时已附着的本地会话，未知或未附着会话返回 `session-not-found`，Remote-SSH marker 返回 `browser-failed`／`BROWSER_DENIED`，不从持久化恢复会话以回退到本地浏览器。成功响应是操作后的 `BrowserSessionState`，关闭最后一个标签页时为 `null`；提供方拒绝返回 `browser-failed`／提供方原因，取消返回 `cancelled`，错误不回显导航 URL。该人类入口不生成模型工具调用、不借用 Agent 权限或模型审批，也不改变[十项浏览器工具的会话权限与审批规则](../../browser/tool-browser/README.md)；网络载体只让回环同源请求触达此方法，Host/Origin/Fetch-Metadata 防线仍生效。这是单用户本地 Host 的信任模型，不是独立身份认证。

截图人工操作 `click`、`scroll`、`type` 也属于 `browser.control`：带 `target: { browserGeneration, stateRevision, tabId, generation, revision, viewport }` 和视口内整数 `x/y`；滚动方向为 `up/down`、距离 1–2000 像素，输入是最多 2000 字符的插入文本。Provider 拒绝旧截图 `BROWSER_STALE_REF`，模型操作从审批前到执行后占用浏览器时人工入口返回 `browser-failed`／`BROWSER_BUSY`；只读状态的 `operationActive` 供 UI 禁用控件，首次模型导航等待审批时状态仅为 `{operationActive:true}`。全部命令仍沿既有本地会话与环回同源限制。

Host 在准入时及提供方会话队列真正执行前复核同一 Session 仍附着、调用方未取消且 Remote-SSH marker 未出现；队列等待期间脱离的会话返回 `session-not-found`，切为远程返回 `browser-failed`／`BROWSER_DENIED`，均不执行人工命令。

`set-viewport` 使用整数 `width` 200–1920 和 `height` 240–1400，且面积不超过 1,800,000 像素；多余字段和超界值在 RPC 边界被拒绝。成功状态中的 `viewport` 是提供方当前使用的同一尺寸；会话尚无浏览器资源时提供方可返回空态 `null`，界面先通过 `ensure-tab` 建立首标签页。

`AbstractApiClient` 持有全部协议不变量：签发 rpcId、包装／解包信封、Zod 解析、SSE 帧解码、一元请求超时，以及按微任务批处理的信封观测（`subscribeEnvelopes`）；平台子类只提供 `doFetch` 传输环节。`InProcessApiClient` 以 `toFetchHandler(api)` 为基础，仍是同构接点：它运行完整的协议序列化与校验路径而不经过网络，供需要该路径的调用方和载体测试使用。产品的 `dsh --profile headless` 是直连 core 的入口，不挂载本包。

## 模型体验

该包定义客户端与宿主间的 wire 约定和载体，自己不组装提示词、工具 schema 或提供方请求。唯一进入模型请求的内容是 `session.prompt` 的图片路径说明：图片准入后，网关在图片块之前追加一个文本块，形如 `<path>…</path>`、`<type>image</type>`、`<content>` 中写明媒体类型、像素尺寸与字节数，与 `read_image` 的结果同形。它随 `user/message` 持久化，因此后续步骤、重放和视觉理解替换都保留路径，模型不必再猜图片存在哪里。组合没有挂载文件库时这条说明缺席，图片块本身不变。

#### KV Cache 影响

说明只出现在新追加的消息上，不改写既有历史前缀，因此不额外失效缓存；每张图增加数十个 token 的固定文本。

## 已知限制与暂缓事项

- **转发的 Remote 事件寄居在这套 legacy 帧联合里**：`host/remote-event` 住在 `HostFrame` 中，是为了让投递路径复用现有宿主流、不必新开第三条下行通道，因此读起来像是本包拥有 Remote 事件契约。并非如此：名单归 `dsh-api-remotes`，消费端动词是 `ctx.remote.$on`。将来宿主流整体搬离本包时，该帧随之搬走，消费端契约不受影响（原委）。
- **待处理交互状态位于宿主侧**：wire 使用 POST `/api/respond` 加 `RpcReceipt`；`src/api-proxy.ts` 中的表只处理问题，不包含审批条目。
- **图片路径说明指向运行 Host 的机器**：文件库属于 Host 本机，所以说明里的路径不能当作 Remote-SSH marker 会话的远端工作区路径；远程会话里模型应改用会话附件或请用户把文件放进工作区。历史消息不会因为后来挂载文件库而补上路径说明。
- **预留 seam 不进入 `RpcMethodMap`**：`prompt.mode: 'inject'`、`job.list` 和描述字段 `hostInstanceId` 都是已记录的预留项；模型发现使用 `llm.models`。未知方法会在信封解析时直接失败，而不会返回「尚未实现」错误码。
- **没有协议版本字段**：客户端与宿主一同发布；只有出现独立发布的客户端后，`host.describe` 才会增加版本协商字段。
- **搜索失败会包含提供方诊断信息**：网关是单用户本地服务。将其暴露给多名用户的载体必须用可安全公开的诊断信息替代内部搜索细节。
- **Linux 原生选择器依赖桌面工具**：在 `native` 能力下，Zenity 和 KDialog 均未安装时，`host.pickDirectory` 会给出包含解决建议的错误提示；组合层面的回退是 browse 后端（见 [native 后端 README](../directory-picker-native/README.md)）。
- **冷列表提示只向“保持可见、排序偏旧”降级**：projection cache miss 或陈旧的 `lastPromptAt` 会回退到 `createdAt`，除非符合资格的小工件提供精确折叠，因此最近工作过的大 Session 可能在下一个 checkpoint 前排得偏低。大于 `coldBlankProbeMaxBytes` 的空白工件，或来自不提供 `locate()` 的后端的空白工件会保持可见。该阈值在 `readFrom()` 前检查，而非由 persistence 强制，因此工件并发增长可能增加一次探测的读取成本，但不会改变空白状态的安全方向。有界空白验证决策规定了这个安全方向；权威且精确的最近时间索引仍属于最后活动索引提案的范围。
