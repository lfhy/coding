# dsh-agent-loop

agent（智能体）的唯一具体实现插件和循环驱动器。其包内部实现满足 `Agent` 接口，并驱动会话、轮次和步骤的生命周期。

[Coding 驱动器](src/agent.ts) 继承 [`@deepseek-ai/dsh-agent-loop` 0.4.0-rc.1](package.json) 的 `ReactLoopAgent`。[发行包补丁](../../../patches/@deepseek-ai__dsh-agent-loop@0.4.0-rc.1.patch) 提供 `./host` 入口和 `bindHost`。官方驱动器负责排队、轮次、步骤、流式响应、重发和工具中断恢复。`CodingHost` 在同一个 Agent 上接入模型选择、提示词、视觉处理、工具调度、权限、ACP 和会话日志。扩展行为通过 Cordis 服务和事件注册。

## 服务：`AgentLoop`（ctx 键：`agentLoop`）

### 公开 API

创建与恢复在同一类可回滚事务中完成。工厂先构造私有会话、驱动器和带作用域的上下文，再等待可选的 setup。随后进入两个注册表，发出 `session/created`，恢复上次中断时已领取但尚未进入步骤的输入，再依次发出 `agent/created` 和 `agent/session-start`。恢复队列本身不会唤醒 Agent。

Setup 是受信任的同进程组合代码，接收完整的带作用域 `Context`，不得驱动尚未发布的 Agent。身份与选项按只读约定借用。种子事件和会话元数据会经过校验和快照。可选的 `AbortSignal` 只取消加载、setup 和发布，在返回的 handle 可见前分离。

调用方 fiber 与 AgentLoop 提供方共同拥有 agent。`AgentFactory.createAgent(ownerCtx, options)` 与 `resume(ownerCtx, options)` 显式接收调用方所有权，而工厂为 `sessions`/`llm`/`tools`/`systemPrompt` 保留自身的依赖上下文；这样，调用方可以只注入 `agents`，而不会缩减新 agent 的服务接口。调用方卸载、handle dispose（资源释放）或提供方卸载都会汇合到同一个记忆化的完全停稳边界。提供方关闭会同时等待资源 teardown，以及已经观测到停用的公开 create/resume 包装层，因此依赖消失后，任何 continuation 都无法继续发布。

每个 agent 与其会话共享一个由调用方选择的 `SessionId`，并假设它在全局唯一；意外的 UUID 冲突不属于受支持模型。两个使用同一 id 的并发操作都可以进行准备，但最终的 `enter()` 调用会裁决发布，所有失败方都会回滚各自的私有资源。每次 detach 都绑定到确切进入的对象，因此陈旧 disposer 无法移除之后出现的同 id 替代项。在同步创建通知期间请求的 detach 会等待该次分发退栈，从而保留 created/disposed 配对。Teardown 按以下顺序执行：停止并排空 → 撤销作用域 → detach agent → detach 会话。私有作用域清理完成后，该 id 即可复用。不具否决能力的普通 `agent/*` 通知通过 `agentEvents(ctx, agent)` 发出；逐步骤组装通过 `assembleContextFor(agent)` 完成。

- `ctx.agentLoop.create(id: SessionId, options?: AgentOptions, meta?: { cwd?: string }): Agent`：在确切共享的 agent／会话 id 下同步创建，不运行 setup，并随调用方 fiber 一同 dispose。声明式配置把 `agents[].id` 视为稳定 label，通常会先生成 `${label}-session-<uuid>`，再调用此边界。应用也可以提供稳定且确切的 `sessionId`：首次使用时创建；重新挂载且持久化内容已存在时，则恢复已经实体化的历史。`resumeSessionId` 要求并加载现有的持久化 id，且与 `sessionId` 互斥。这样，默认情况下每次重启都会创建新会话，从而避免冲突，也无需保留第二个实时路由身份。

`AgentLoop` 还实现 `AgentFactory` 约定，并通过 `ctx.agents.setFactory(this)` 注册自身，因此插件会通过 `ctx.agents` 创建／恢复 agent：

- `ctx.agents.create({ sessionId, meta?, seed?, agentOptions?, setup?, signal?, transient? }): Promise<AgentHandle>`：使用调用方提供的共享 id 以编程方式创建。它会等待尚未发布的 setup 事务，然后才返回；`meta` 携带 cwd／谱系／seed 边界元数据，`seed` 则在会话边界验证并快照持久值后，重建 fork 子级的前缀。`transient: true` 在调用 SessionStore.prepare 时标记会话，不通过持久化后端或投影缓存；子 Agent 沿调用方作用域继承此属性。`signal` 只在此 Promise 结算前生效。返回的 [`AgentHandle`](../agent/README.md) 拥有确切的 teardown 能力。
- `ctx.agents.resume({ resumeSessionId, agentOptions?, setup?, signal? }): Promise<AgentHandle>`：通过 `ctx.sessionPersistence` 加载持久化会话（参见会话持久化），使用同一 id 注册 agent，重建历史，然后针对全新且尚未发布的 agent 作用域等待 setup，再执行受回滚保护的发布。轮次编号和派生历史从已加载日志继续。此操作要求存在会话持久化后端（不会硬注入，因此非持久化 demo 仍能工作；缺少持久化时，`resume` 会以明确错误拒绝）。`signal` 仅用于创建。返回 `AgentHandle`。

配置驱动的 `ctx.agentLoop.create()` 路径让循环 fiber 拥有其 agent（该路径会丢弃 handle）。对于以编程方式创建的 agent，handle 持有者是唯一面向消费方的 teardown 能力；AgentLoop 提供方卸载是一条独立的结构性 teardown 边，而不是向应用代码公开的另一个 handle。

### 内核依赖

安装和部署都使用 pnpm 锁文件中的 dsh 版本。生产部署关闭自动安装 peer 依赖，因此本包显式声明驱动器、会话、工具及其要求的运行时同级依赖。更新内核时同步核对 [Host 接入补丁](../../../patches/@deepseek-ai__dsh-agent-loop@0.4.0-rc.1.patch)、[历史格式补丁](../../../patches/@deepseek-ai__dsh-session-format-v0-to-v1@0.4.0-rc.1.patch)与 [Host 装配测试](tests/hosted-driver.spec.ts)。Coding 版本和插件包版本独立于内核版本。

### Coding 会话兼容

Coding 的 JSONL 与 SQLite 后端均按 v0 读写。[会话恢复逻辑](src/kernel-history.ts) 在创建或恢复 Agent 时，按需为该会话的已有历史构建 v4 内存视图，校验日志并确定下一轮编号。应用启动时无需批量迁移，续聊直接追加到原日志。

请求头中工具的 JSON 参数、Lark 输入语法和原生工具说明会一并保留。恢复时校验语法类型、定义和可选说明，拒绝未知字段。

重跑失败轮次后再打开会话时，Coding 会校验队列与历史消息的 `source.retry` 标记及其引用的原始用户消息。内核视图只保留用户来源和单节点替换关系。原日志与待处理队列仍保留标记，续跑不会重复追加原始提问。

压缩摘要的 `reasoningEffort` 和 `focus` 仅供 Coding 记录辅助请求。恢复时校验这两个字段，向内核传入官方格式支持的摘要字段和完整的消息替换关系。

早期日志可以先提交用户输入和标题，再进入首个本地模型步骤。内核视图按原输入顺序将它们作为首次模型请求的历史，重新计算标题、命令、压缩和消息替换中的序号引用。有用户输入但没有本地步骤的历史（如 ACP 对话）直接构造 v4 记录，不补造模型调用。

Coding 自有的 13 类事件包括 ACP 消息、执行目标、快速模式、图库与画布、PPT、状态和视觉描述。它们以 `plugin:coding/record` 进入内核视图，保留类型、原序号和完整载荷，不生成额外模型消息。图片和工具来源仍能按 Coding 序号查回原记录。恢复时，驱动器按[记录清单](src/kernel-records.ts)逐条核对，拒绝未知必需事件、扩展记录缺失或失序、异常 ACP 消息和损坏的图片请求引用。

### 注入的服务

`agents`、`sessions`、`llm`、`tools`、`systemPrompt`：全部 5 个接口服务。

### 不变量配套入口

可选的 `coding-agent-loop/invariant` 配套入口会向 `ctx.invariants` 注册请求重建。循环会把每个确切的冻结请求记录在 `dsh-llm` 拥有的进程本地身份集合中；随后，配套入口要求存在实时会话，并根据日志独立重建消息边界和折叠后的请求 header。即使调用方冻结直接的一次性调用，或为其附加会话 id，这类调用仍不属于该约定。

### 配置（Schemastery）

```ts
interface Config {
  maxParallelToolCalls?: number // default 10; 1 is serial
  agents: Array<{
    id: string                 // required
    provider?: string
    model?: string
    maxTokens?: number         // positive per-request output-token cap
    resumeSessionId?: string   // load this persisted session instead of creating one
    cwd?: string               // optional workspace cwd for the fresh session
  }>
}
```

通过配置创建的 agent 会自动启动。模型调用同时需要 `provider` 和 `model`；`agent/request` 可以在分发前补齐缺失的这一对值。可选的正数 `maxTokens` 会为每次对话请求提供初始输出上限，并记录在请求 header 中。`maxParallelToolCalls` 限制每个 agent 针对并行安全调用使用的滚动池，默认值为 `10`；它同时也是 `agent-loop` Settings 段的全部内容，因此叠加在该条目之上的用户层无需重启即可限制下一组工具调用，而非正整数的值会在写入时被拒绝，而不是到那一组时才失败。`agents` 刻意不在该段中——它在服务启动时被消费一次，所以存储的改动只会看起来生效。`cwd` 仅应用于全新会话，而 `resumeSessionId` 保留持久化元数据。通过配置创建的 agent 使用部署 persona；编程式 setup 可以按 agent 遮蔽它。该插件为每个 agent 提供 `provider`、`model` 和 `cwd` 提示词变量；harness 身份与部署 persona 属于 `dsh-system-prompt`。

### 包内部具体驱动器

一个准备完成的会话只能由一个驱动器认领。插件通过 `ctx.agents` 创建或恢复 Agent，通过会话事件与 `agent/*` 事件观察执行。本包不公开驱动器、队列的内部实现或 `./src/*` 导出。

`send()` 同时指定目标队列和是否唤醒。三种常用调用中，`followup()` 把消息加入 `next-turn` 队尾并唤醒，`steer()` 加入 `next-step` 并唤醒，`inject()` 加入 `next-step` 但不唤醒。驱动器先记录 `turn/start`，再领取全部 `next-step` 输入及一条 `next-turn` 消息。轮次内后续步骤只领取 `next-step` 输入。

原生模型的 `agent/pre-step` 可以接受、改写或显式拒绝这批输入。拒绝会消耗候选消息。若在记录 `step/start` 前发生异常，或调用方在这段时间内取消并要求保留输入，驱动器按原顺序把尚未处理的消息放回 `next-turn` 队首，跳过已在队列中的标识。已进入步骤的输入不再退回。ACP 会在写入用户消息时确认领取，避免把已交给外部程序的请求自动重发。

进入步骤的消息按来源决定其表层落位：普通输入以 `surfaceOp: 'append'` 追加到模型可见历史尾部；Host 重跑失败轮次时投递的复制消息（来源带 `retry: {turn, replaceSeq}`）改用单节点 `replace` 顶替原节点，内容和位置都与失败那次相同，因此重跑不会让模型或对话记录多出第二条用户消息。

ACP 目标沿用同一 Agent、轮次与队列，但不执行原生提示词组装、`agent/pre-step`、模型调用或本地工具步骤。每批认领的消息先写入会话，刷新并从持久化后端读回确认后，再交给可选的 `acpExecution` 提供方；轮次结束检查、排队的引导消息和取消仍由同一驱动器管理。外部提供方须在发送前持久化真实请求，并在远端响应经校验后记录匹配的完成事件；循环校验日志顺序、预算、请求目标和完成结果，再刷新并读回响应记录后才报告成功。缺失完成记录不代表远端没有副作用，循环不会自动重试。外部进程的沙箱与权限由提供方负责；缺席时明确失败，不回退原生模型。跨渠道历史交接尚未实现，循环在认领输入前拒绝不兼容历史及临时会话。

[队列投影](src/agent.ts) 按 `agent/inbox/spliced` 记录重建插入、编辑、移除、领取与取消。普通删除的记录携带 `outcome: 'canceled'`，并逐条通知 `agent/inbox/discarded`。领取使用不带 outcome 的纯删除，随后逐条发出 `agent/inbox/claimed`。每次插入都会通知 `agent/inbox/inserted`。两个待处理列表共享 `MessageId` 唯一性约束。

### 循环生命周期（`agent.ts`）

驱动器在其整个生命周期内拥有一个 agent，并在 `ctx.agents.withInitiator(agent, ...)` 内运行。包私有的编排入口点会恢复确切的 Agent，一次性派生 `agent.session`，并让操作局部的辅助函数捕获它，而不是通过浅层接口继续传递具体驱动器或每次操作的 `Session`。如果显式 `Session` 正是辅助函数的实际接口，该辅助函数会保留它；创建、持久化加载、未发布 setup、服务、worker、进程、持久化和 wire 协议则继续保留各自的显式身份。[agent 服务](../agent/README.md#initiating-agent-scope)规定传播、teardown 和分离工作规则。

驱动器把每次尝试的流式输出按原协议写为 `assistant/chunk`。最终接受的回复追加一条 `assistant/message`，包括无内容回复和以 `max-tokens` 结束的回复。`sourceEventSeqs` 只引用该次尝试的分片，空流对应 `[]`。用量可用时一并记录。空内容不进入派生历史。

取消打断流式输出时，已送达的非空文本或推理内容会以 `interrupted: true` 写入助手消息，供下一次请求重建。未分派的工具调用会被省略。空流、只包含工具调用的中断流和提供方故障都不会生成可供模型回放的助手消息。

在 `agent/request` 返回提供方／模型调用配置后，循环会调用 `ctx.llm.prepareCall()`，在活跃轮次信号的控制下校验由适配器负责的字段，并填入配置的推理（reasoning）强度和输出 token 默认值。准备完成的调用会在这次异步解析、`request/header` 日志记录和最终分派期间保留同一项确切的适配器注册，因此 HMR（热模块替换）不会把某个适配器的能力解析结果与另一适配器的请求混用。紧接准备后，`agent/request-history` 允许监听器先在会话日志中持久替换表层；所有监听器必须调用 `next()`，否则该次请求失败。循环随后重新调用 `session.deriveMessages()`，使主请求的冻结消息与最新日志投影精确一致。请求 header 会记录生效配置以及哪些字段来自适配器。下一次 waterfall（瀑布式事件）前，循环会从提议中移除这些带标记字段，使当前精确路由重新填入自身默认值；未带标记的显式设置会跨步骤和路由变化保留。没有已注册适配器的路由会保留原定配置，使 `llm/stream` 监听器可以接管并短路该请求；最终分派仍会以 `NO_ADAPTER` 拒绝未得到处理的路由。新循环实例在恢复时会遵循同一套适配器默认值标记规则。

响应结束后，驱动器通过 [`agent/request-finish`](../agent/README.md#实时事件) 决定是否重发。错误或中止响应可继续交给 `agent/request-error`。驱动器先等待可选的 `beforeResend()`，再重新准备调用并发送。重发不会重复写入用户输入或提交被替代的回复。未处理的失败、插件异常和工具调度失败会结束当前轮次，驱动器可在后续唤醒时继续工作。

`cancel(cause)` 默认清空待处理输入并中止当前活动。设置 `keepInbox: true` 会保留待处理输入，等待下一次唤醒。`drainInbox: true` 隐含保留输入，并在中止完成后立即处理队列。界面上的停止按钮使用后者。中止后、回到空闲前收到的唤醒请求会在当前活动结束后生效。`disposed` 不会唤醒新轮次。已开始的轮次用 `turn/end` 记录 `aborted` 及具体取消原因。释放 Agent 时会等待仍在运行的工作结束，再撤销作用域和注册。

在步骤内，独占调用形成屏障。并行安全调用由有界滚动池调度，启动前重新分类。只有分发和执行主体可以并行，策略检查、持久结果和结果上下文保持模型顺序。中止会阻止新的分发并等待已经开始的调用，保留已完成的结果上下文。明确因取消跳过的调用收到 `ABORTED_BEFORE_DISPATCH` 错误。

步骤异常退出时，驱动器在 `step/end` 前按模型请求顺序为仍缺结果的工具请求补记错误。没有启动记录时使用 `TOOL_NOT_STARTED`。已有 `tool/call` 且没有结果时使用 `TOOL_OUTCOME_UNKNOWN`，并引用原调用序号。恢复只补齐对话记录，不重新执行工具。

### 插件负责的内容

超出「调用模型、运行工具、重复」的所有内容，都属于监听事件分类体系的插件：
- 钩子与策略：相关的 `agent/*` 检查点，加上受守卫保护的 `tools/pre-execute` → `tools/execute` → `tools/post-execute` → 定义拥有的 `finalizeContent` → `tools/result` 流水线；确切事件签名与 mode 位于 [core.md](../../../docs/subsystems/core.md#cordis-surface) 与 [tools.md](../../../docs/subsystems/tools.md#cordis-surface) 的生成区块
- 压缩（compaction）：在 `agent/pre-step` 上观测压力；在 `agent/request-history` 上持久替换请求前历史，在 `agent/request-error` 上进行规范的溢出修复
- 模型请求恢复：`dsh-llm-retry` 在 `agent/request-error` 上记录并等待针对确切提供方配置的 normal 或无界退避，发出不进入表层的 `llm/retry` 状态，然后返回重试动作
- 沙箱、权限、计划模式：使用 `tools/pre-execute` 提供可扩展的拒绝／询问，使用 `tools.guard()` 提供单调拥有方策略，使用 `tools/post-execute` 处理结果决定，并使用 `tools/result` 进行最终观测
- subagent：在循环外部实现为 `ctx.subagents` 提供方；进程内提供方使用 `ctx.agents.create()` 创建 agent，并通过其拥有的 `AgentHandle` 执行 teardown，而通用的 [`ctx.jobs`](../../jobs/jobs/) 与 [`dsh-tool-subagent`](../../subagent/tool-subagent/) 负责后台收集。
- 持久化：`session/event` 发生后立即安排延后写入；`session/flush` 是显式观测屏障
- UI：`session/event`（assistant token 流、边界、工具活动）+ `agent/*` 控制事件（`agent/status`、`agent/created`/`agent/disposed`）

## 模型体验

### 完整对话请求

#### 模型看到的内容

原生模型的每个步骤中，循环会发送针对该 agent 呈现的系统提示词、可见工具 schema 和会话派生消息。它提供 `provider`、`model` 与 `cwd` 变量值，并在会话有 cwd 时按 agent 作用域注册 `workspace:paths` 段（顺序 90，位于 persona 之后、工具引导之前）：说明会话工作区绝对路径、shell 与文件工具默认以此为根，以及对话附件是应用数据目录下的临时副本、在工作区之外、不要为了找代码遍历其外目录。已装载附件库时该段给出具体的 `files/uploads` 路径。段文本对同一会话逐字稳定，不写入会话历史，因此不产生额外的上下文消息。

#### Token 影响

每个原生模型步骤都会再次计入系统文本与 schema。逐 agent 作用域决定贡献，而权威组装 waterfall 可以改变最终请求，并使其监听器负责保持协议连贯。

#### KV Cache 影响

只有在同一提供方和模型路由下，且系统文本、schema 与此前历史都保持逐字节一致时，请求 token 序列才保持仅追加。携带 token 的组装改写或组合变更可能从第一个改变的请求 token 起使复用失效。

### ACP 外部轮次

#### 模型看到的内容

循环把已记录的用户与引导消息交给外部执行方，不附加原生系统提示词或工具定义。外部 Agent 的历史、工具和实际模型上下文由其自身维护；执行方负责记录实际发送的内容。

#### Token 影响

由外部 Agent 的请求和历史决定，循环不虚构模型用量。

#### KV Cache 影响

由外部 Agent 和其模型服务管理，循环不保证跨渠道复用。

### 保留的消息历史

#### 模型看到的内容

已接纳的 user 消息、assistant 消息、工具调用与结果、注入上下文和 steering（中途引导）都会记录，并在后续步骤中发送。原始流分片、生命周期边界和其他仅写入日志的事件会被排除。

#### Token 影响

输入会随每条表层消息增长，直到压缩替换遮蔽较旧节点；包含多个步骤的工具轮次会在每个步骤重新发送累积的历史。

#### KV Cache 影响

普通历史增长仅追加，并保留可复用条目。表层替换或压缩会从第一个被遮蔽的历史 token 起使复用失效。

### 取消后未分发的调用

#### 模型看到的内容

因取消明确跳过的调用使用 `ABORTED_BEFORE_DISPATCH`，结果文本为 `Error: tool call aborted before dispatch`。若步骤异常退出，补记的结果会区分未记录启动与执行结果未知。对于可能产生副作用且结果未知的调用，应先核实外部状态，再决定是否重试。

#### Token 影响

每个跳过的调用都会在历史中保留一个固定错误结果，直到压缩将其遮蔽。

#### KV Cache 影响

仅追加；每个合成结果都位于可复用请求前缀之后，不会使现有 KV Cache 条目失效。

## 已知限制与暂缓事项

- **分类是一元的**：安全性取决于比较同级调用或资源的调用必须保持独占（参见设计原理）。
- **配置 label 默认对应新会话**：省略 `sessionId` 时，每次启动都会创建新的 `${id}-session-<uuid>`；如需确切的恢复或创建行为，必须显式提供稳定的 `sessionId`，而 `resumeSessionId` 要求已有持久化历史。
- **配置 agent 没有逐 agent persona 字段或 setup 钩子**：它们使用部署 persona；只有编程式 `ctx.agents.create()` / `resume()` 工厂选项支持带作用域的 persona／工具组合。
- **没有内置轮次预算**：工具调用或 steering 会让当前轮次继续；限制失控轮次的策略必须从既有生命周期扩展点（如 `agent/turn-stopping`）执行取消。
