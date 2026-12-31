# coding-compaction-basic

**基础压缩（compaction）后端**：`BasicCompactionEngine` 实现 `coding-compaction` Service Definition，使用可复用的 `ctx.tokenMeter` 压力、token 预算保留与摘要。摘要是直接的一次性 `ctx.llm.stream()` 调用，它会回放会话前缀以复用提供方的 KV Cache（可在 `llm/stream` 处拦截）。

本包承担压缩能力的 Service Provider 角色；其约定见 [Service Definition 包](../compaction/README.md)，设计见 能力 seam 设计记录。

## 拥有的职责

该后端拥有压缩策略：

- **测量**：单例 `ctx.tokenMeter` 会在同一个已消费日志 revision 上，计量最新一份规范化已记录 envelope 与当前表层的 token 用量。因此，步骤边界的压力计量会包含实际系统提示词、工具、路由、assistant 完成、工具结果、缓冲上下文与 steering（中途引导）。
- **路由策略**：主动压力从拥有最新持久提供方／模型路由的适配器解析容量，再将默认策略与可选的精确目标覆盖缩放为具体 token 预算。模型发现仍仅供参考，不参与此处的策略解析。
- **不依赖模型的剪枝**：在压力或规范溢出符合条件后，可选的 [`ctx.toolResultPruner`](../compaction-tool-result-pruner/README.md) 服务会在选择范围之前改写超大工具结果。Compact-basic 通过 `ctx.tokenMeter` 重新测量；如果压力已回到安全范围，就跳过摘要，否则对已剪枝的表层进行摘要。低于压力的步骤检查绝不剪枝。
- **保留**：压缩最旧的完整表层单元，同时保留近期尾部，并通过 [`dsh-compaction` 边界 helper](../compaction/README.md#tool-pairing-boundaries) 将切分点调整到工具调用／结果配对平衡的位置。轮次边界不会保护失控轮次内的旧步骤。尚未闭合且不可分的尾部会在闭合前拒绝压缩。当闭合的超大工具单元以文本型结果为可移除主体时，可选 pruner 可以修复它；不可分的非工具单元与不可剪枝的工具剩余部分不在范围内。
- **摘要请求预算**：默认摘要器在压缩锁内查询实际摘要模型的当前窗口。自动压缩、溢出恢复、`/compact` 和 `context_compact` 都会为系统提示、工具、摘要指令（含 `focus`）、输出和已有用量高于估算的差额留出空间。候选历史超出预算时，从末尾退到最近的工具配对边界，未发给摘要器的部分逐字保留。最早的完整单元也放不下时，记录窗口不足并保留原文。没有窗口元数据时沿用原选区。调用方通过 `compactRegion` 指定的范围不会被自动缩短。
- **自动压缩**只用完整且更短的摘要替换对应历史。成功后若仍未降到压力阈值以下，可继续压缩。若请求仍在窗口内，且唯一可压缩的旧检查点即使完全移除也无法让用量降到阈值以下，则等到有更多历史再合并。其他情况下用完重试仍未降到阈值以下会抛出异常。
- **截断重试**仅用于步骤开始前的自动压力检查。摘要达到输出上限时，从上次实际送入摘要模型的历史中选取更短的完整前缀重试。前缀的估算 token 数不超过这段历史的一半，工具调用与对应结果始终成组。未送入本次摘要请求的尾部保留原文。截断重试与成功后继续压缩共用 `compactionRetries`，默认合计可额外尝试一次。
- **无法安全缩短或用尽次数仍截断时**，`agent/pre-step` 以 `COMPACTION_TRUNCATED` 结束本轮，驱动器将尚未写入历史的输入退回队首。本轮不会把过长历史发给主模型，也不会在后续工具步骤反复压缩。下次正常输入会重新检查压力，已闭合的失败记录不会锁住会话。
- **摘要**：`llm/stream` 优先调用压缩策略中指定的提供方和模型。未指定时，先使用最近记录的请求目标，再回退到智能体的目标。摘要请求单独设置输出上限，不继承主对话的 `maxTokens`，也不运行 `agent/request` 扩展点。该调用会逐字回放会话自身的系统提示词、工具与已遮蔽区域消息（包括图片引用），并将压缩指令作为最后一条 user 消息追加，从而复用提供方的热前缀 cache，而非使它失效。所选适配器必须解析或明确拒绝这些图片。它将 `GenerateOptions.purpose` 设为 `compaction`，适配器可将其作为请求归因转发（DeepSeek 适配器发送 `x-deepseek-harness-compact: 1`），但不会触碰模型可见的请求体。只有返回的文本会进入检查点；推理（reasoning）和工具调用都会被排除，以免泄露私有推理或产生遗留调用；图片输出会以 `UNSUPPORTED_CONTENT` 失败，而不是消失。
- **框定**：替换 user 消息使用 `<compacted-summary>` 标签标记已建立的检查点上下文。原始摘要保留在 `compaction/summary` 事件上，后续自动周期会合并之前的检查点。
- **生命周期**：所有入口点共享一个先记录标记的区域事务。它会验证范围与活动锁，同步追加 `compaction/start`，准备并等待摘要，重新验证，再追加 `compaction/summary` 和替换，最后恰好进行一次闭合尝试。自动调用和显式范围调用要求数字标识的开放轮次归属，并要求整个表层保持稳定；串行 `agent/pre-step` listener 会在派生请求之前检查压力，而规范提供方溢出则经由 `agent/request-error` 进入，并且只在表层取得持久进展后才允许重试。`compactNow()` 会预留空闲接纳，使用 `turn: null`，允许所选 span 之外追加仅追加上下文，flush 每次已闭合尝试，并在 `finally` 中释放接纳预留。`compactContext()` 面向模型在轮内发起的请求：它归属打开的轮次，只要求所选 span 稳定，因此摘要期间落地的其他节点会保留；它和 `compactNow()` 一样至少保留最新的完整配对单元，把请求的 `focus` 送入摘要指令并记入 `compaction/summary.focus`。
- **溢出恢复**：提供方已确认的溢出不需容量元数据。它会绕过常规压力与保留，执行剪枝，再尝试压缩摘要窗口内能容纳的最长历史前缀，并留下最新不可分单元。只要 `surface.replaceGeneration` 前进，就允许重试，包括剪枝在后续摘要工作抛出异常前已落地的情况。如果没有替换、目标特定上限已耗尽、已取消，或遇到未知／非规范错误，则保留原始提供方失败。
- **失败处理**保留每次尝试的记录。活动的未匹配 `compaction/start` 是持久锁。较新 `session/end-seed` 之前的未匹配标记来自先前生命周期，不会阻塞。该边界之后的未匹配标记会报告 `busy`。摘要失败或选区发生变化时，本次尝试以错误闭合，不替换原文。闭合失败会留下阻塞性的未匹配标记。除上述截断外，压力检查中的运行故障会发出警告并继续。只有此前没有替换推进表层时，溢出恢复失败才保留原始提供方错误。完成清理与持久化后，取消仍具有最终决定权。

受保护的 `summarize()` 方法是唯一的子类钩子。基于模板或远程摘要器的子类可以覆盖该方法，同时压力、保留、被引用的源事件、缩减验证与已遮蔽 token 计量仍由 `ctx.tokenMeter` 负责。自定义摘要器可以调用 `input.fitHistory`，传入扣除指令后的容量和可选的显式生成上限。调用后必须使用返回的消息和可选上限，事务只替换这些消息对应的历史。钩子返回安全摘要、调用参数和可选的完整提供方输出与用量（`{ summary, rawOutput?, llmStreamCall?, provider, model, reasoningEffort?, maxTokens?, usage? }`）。`llmStreamCall: true` 表示生成该结果时恰好通过此上下文的 `ctx.llm.stream()` 发起了一次调用，且必须提供完整的 `rawOutput`。未带标记的 `rawOutput` 不能判定调用路径。事务会在 `compaction/summary` 上保留这些字段。

## 配置（`BasicCompactionConfig`）

所有设置都可选。顶层策略字段是每个已路由模型的默认值；`modelPolicies` 对精确提供方／模型对应用部分覆盖。出现压力时，compaction-basic 会请求所属 LLM（大语言模型）适配器提供该路由的上下文容量，并解析绝对预算。无法识别的配置键、重复目标、互斥保留形式，以及合并后的 `retainRatio` 不低于 `thresholdRatio`，都会使插件加载失败。不低于缩放后阈值的绝对 `retainTokens` 预算会在首次解析出目标时导致失败，因为该比较需要模型容量。

| Key | 必填 | 含义 |
|---|---|---|
| `thresholdRatio` | 否（默认 `0.8`） | 在 `floor(routedContextWindow × ratio)` 处压缩。 |
| `retainRatio` | 否（默认 `0.16`） | 以已路由上下文窗口的一部分表示逐字保留的近期表层预算；与 `retainTokens` 互斥。 |
| `retainTokens` | 否 | 逐字保留的近期表层绝对预算；与 `retainRatio` 互斥，并且必须低于已解析阈值。 |
| `summarizationProvider` | 否（默认 `''`） | 与 `summarizationModel` 一起设置；空对会解析为最新已记录请求目标，再回退到 `AgentOptions` 对。 |
| `summarizationModel` | 否（默认 `''`） | 与 `summarizationProvider` 一起设置；空对会解析为最新已记录请求目标，再回退到 `AgentOptions` 对。 |
| `maxTokens` | 否 | 仅在压缩策略中显式配置时限制摘要输出，含推理 token。按窗口选择历史时，预留量最多占扣除固定开销后剩余空间的一半。显式上限按此预算收紧，实际发送的值记入 `compaction/summary.maxTokens`。 |
| `compactionRetries` | 否（默认 `1`） | 每次自动压力检查在首次摘要后的额外尝试总数。因截断缩短前缀和因压力仍高继续压缩共用此限额。 |
| `maxOverflowRetries` | 否（默认 `1`） | 规范上下文窗口溢出后的最大重试次数；`0` 只禁用恢复。 |
| `modelPolicies` | 否（默认 `[]`） | 精确的 `{ provider, model, ...partialPolicy }` 覆盖；匹配使用两个字段，不依赖 `listModels()`。 |
| `auto` | 否（默认 `true`） | 注册步骤边界压力与溢出恢复 listener。设为 `false` 则仅手动执行。 |

每个 `modelPolicies` 配置项都接受上述策略字段，但不接受 `auto` 和 `modelPolicies` 自身。如果配置项提供任意一个保留字段，就替换默认策略的保留选择；否则继承保留设置。摘要提供方／模型在每个配置项内仍然成对。

适配器可能无法为有效动态路由返回容量，已解析容量也可能暴露无效的绝对保留预算。此时手动压力检查会抛出目标特定配置错误；自动 listener 会对该精确目标警告一次，并携带完整历史继续。不相关的操作性失败仍会独立可见。规范提供方溢出仍会尝试恢复，因为提供方已确立压缩的必要性。

## 用法

`BasicCompactionEngine` 需要 `ctx.llm`、`ctx.tokenMeter` 和 `ctx.sessions`。以下组合从其宿主接收 `ctx.llm`，并安装另外两项服务：

```ts
import type { Context } from '@deepseek-ai/cordis'
import { BasicCompactionEngine } from 'coding-compaction-basic'
import SessionStore from 'coding-session'
import TokenMeter from 'coding-token-meter'

export const name = 'compaction-basic'
export const inject = ['llm']

export function apply(ctx: Context): void {
  ctx.plugin(SessionStore)
  ctx.plugin(TokenMeter)
  ctx.plugin(BasicCompactionEngine)
}
```

加载插件会注册 `ctx.compaction`。在该插件之前添加同级 [`dsh-compaction-tool-result-pruner`](../compaction-tool-result-pruner/README.md) 以启用可选的不依赖模型的处理阶段。当 `auto: true`（默认）时，它会在 token 压力下自动压缩。同级 [`dsh-command-compact`](../command-compact/README.md) 调用 `ctx.compaction.compactNow(...)`，面向模型的 [`dsh-tool-context-compact`](../tool-context-compact/README.md) 调用 `ctx.compaction.compactContext(...)`；编程调用方也可以直接使用任一 seam 操作。

例如，同一个压缩插件可以安全服务于容量不同的模型，并应用一项目标特定策略：

```yaml
- name: 'coding-compaction-basic'
  config:
    thresholdRatio: 0.8
    retainRatio: 0.16
    modelPolicies:
      - provider: local
        model: small-context
        thresholdRatio: 0.7
        retainTokens: 2048
```

## 模型体验

### 会话历史

#### 模型看到的内容

成功步骤越过阈值后，如果已加载可选 pruner，超大工具结果会先被改写。如果仍需摘要，下一个请求会收到下方检查点前导、一个空行、`<compacted-summary>`、根据数据生成的摘要以及 `</compacted-summary>`。溢出恢复会根据使表层前进的任何替换重建立即重试。检查点会替换已选较早范围，后面跟随已保留的近期单元。

##### 会话检查点前导

```markdown
This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context. Treat the captured context as established background and build on it without restating it. Continue the task directly from the messages that follow, without acknowledging this checkpoint.
```

#### Token 影响

不依赖模型的剪枝可以完全避免辅助调用；否则它会在摘要替换较早范围之前缩减该调用的 transcript（文本记录）。替换会缩减未来输入历史，而非追加第二份副本。摘要会保留到后续压缩将其替换，但不可分的非工具单元仍可能超出预算。

#### KV Cache 影响

它是替换，而非仅追加。每个检查点都会使从第一个已替换历史 token 起的复用失效；该范围之前未更改的请求前缀仍可复用。

### 辅助摘要器请求

#### 模型看到的内容

摘要请求逐字回放上次已路由请求的系统提示词、工具 schema 和被选中的历史消息，最后追加下方压缩指令作为 user 消息。只有摘要文本进入主对话的检查点，主对话模型看不到辅助请求及其推理。

默认摘要器选用实际摘要模型声明的首个推理档位。内置适配器按从低到高的顺序列出档位，支持 `off` 时选用 `off`。如果模型未声明档位，请求省略 `reasoningEffort`，沿用摘要模型的默认值。即使主对话使用 Max，摘要请求也独立选档，主对话的档位保持不变。

##### 压缩指令（最终 user 消息）

```markdown
You are now acting as a compaction engine for this AI coding assistant. Condense the conversation ABOVE into a structured checkpoint that lets another model resume the work with no loss of essential context.

Output EXACTLY the Markdown structure below: keep every section, in order. Use terse bullets, not prose paragraphs. Write "(none)" for an empty section — never drop a section.

## Primary Request and Intent
- [the user's original and evolving goals; quote verbatim where the exact wording matters]

## Key Technical Concepts
- [technologies, frameworks, patterns, and conventions in play]

## Files and Code
- [exact path: why it matters, key changes or snippets]

## Errors and Fixes
- [error: how it was resolved, plus any related user feedback]

## Pending Jobs
- [explicitly requested work not yet completed]

## Current Work
- [precisely what was in progress at this checkpoint]

## Next Step
- [the single next action, directly in line with the most recent request, or "(none)"]

## Critical Context
- [decisions and their rationale, constraints, user preferences, open questions, data needed to continue]

The work continuing after this checkpoint is:
[focus supplied by the requesting model — this block appears only when one was stated]

Keep what that work needs at full precision, condense or drop what it has outgrown, and still emit every section above.

Rules:
- Keep each section to a few short bullets. Group repeated tool calls by outcome and omit raw logs, long code listings, and superseded investigation steps.
- Write concise English engineering prose. Preserve exact file paths, commands, error strings, identifiers, numeric values, function signatures, and syntax fragments.
- Capture user feedback and explicit instructions faithfully, especially corrections.
- Do NOT mention this summarization request or that the context was compacted.
- Output only the checkpoint text: do not call any tool or take any other action.
- If the conversation already contains a <compacted-summary> block, it is a PRIOR checkpoint. Do not copy it forward verbatim: preserve still-true facts, drop stale ones, and merge newer information into a single consolidated summary under the same structure.
```

#### Token 影响

每次摘要都独立调用模型，输入包含回放的会话前缀和压缩指令。未配置 `maxTokens` 时，`8192` 仅用于估算为摘要预留的 token 数。摘要器发起的调用和 `compaction/summary` 事件都省略 `maxTokens`，实际输出受提供方和协议约束。缩短前缀重试或继续压缩都会产生额外用量。

#### KV Cache 影响

已回放系统提示词、工具与已遮蔽区域消息与会话最后一个已路由请求逐字匹配，因此提供方的热前缀 cache 可复用至尾随指令之前；只有该指令与摘要输出未缓存。将摘要器路由到不同提供方／模型，或压缩非头部范围，都会放弃该复用。

## 已知限制与暂缓事项

- **计量准确度取决于固定启发式规则**：可复用提供方用量缺失时，会回退到字符数加结构开销，而非精确的 token 化。
- **溢出分类由适配器维护**：提供方措辞可能改变；两个 DeepSeek 适配器将当前可识别的上下文限制失败规范化为 `CONTEXT_WINDOW_EXCEEDED`。
- **部分不可分单元与仅 envelope 溢出仍不在表层压缩范围内**：恢复无法缩减系统／工具／前缀、拆分不可分的非工具节点，或修复不可剪枝剩余部分仍超出窗口的工具单元。可选 pruner 可以缩减原本不可分工具对内的文本型工具结果主体。
- **`compactContext` 不保护完整轮次**：正在执行的工具步骤会保留，同一轮内较早的步骤（包括本轮用户消息）也可能被摘要替换。需要指定确切范围时使用 `compactRegion`。
- **`compactRegion` 要求存在未结束的轮次**：在完全关闭的会话上手动调用会抛出异常（「no open turn」），而不是执行压缩。
- **截断的摘要不会替换原文**。此前已完成的剪枝和摘要替换仍然有效。手动 `/compact`、模型主动调用的 `context_compact`、显式指定范围的 `compactRegion` 和提供方确认溢出后的每次恢复最多各尝试一次摘要，不因截断缩短前缀重试。
