# coding-fs-observation-policy

**fs-observation-policy 插件**：它记录观测到的存在或缺失状态，并在 `ctx.fs` 提供方约定（[`coding-fs`](../fs)）之上增加编辑前读取和带防护的写入/编辑；它通过 `fs/*` 事件门禁参与，**不是**通过方法服务。该插件**不**注册 `ctx.fsPolicy` 服务，也没有公开的 `read`/`write`/`edit`/`resolve` 方法。它是文件系统栈的政策层：不是可替换 seam，而是不应位于 `FileSystem` 提供方基类上的政策。

“读过”有两个来源：工具在 `fs/observed` 上声明的观测，以及成功执行后把文件内容打印给模型的 shell 读命令（`cat`、`head`、`tail`）。

```ts
import type { Context } from '@deepseek-ai/cordis'
import * as FsPolicy from 'coding-fs-observation-policy'

declare const ctx: Context

// 不注入必需服务：只注册 fs/* 监听器；部署里同时有 ctx.tools 与 ctx.fs 时，
// 再多监听一个 tools/result 来识别 shell 读命令。
// 与某个 ctx.fs 提供方（例如 coding-fs-local）和 coding-tool-fs 一起加载；
// 工具会分派本插件裁决的 fs/* 事件。顺序不影响解析（无注入），但策略监听器
// 应当是 fs/*-intent slot 里的第一个决策者。
await ctx.plugin(FsPolicy)
```

## 四层拆分

| 层 | 包 | 角色 |
|---|---|---|
| 工具/执行器 | `coding-tool-fs` | 面向模型的 schema、读取窗口和文本渲染；通过 `ctx.fs` 读取/写入/编辑/删除，并分派 `fs/*` 事件 |
| 策略 | `coding-fs-observation-policy`（本包） | 通过 `fs/*` 事件门禁提供已观察状态、编辑前读取和版本防护的写入/编辑（无服务） |
| 提供方约定 | `coding-fs` | `ctx.fs`：文本 I/O 与原子变更原语（可选版本防护）；拥有 `fs/*` 事件词汇 |
| 提供方 | `coding-fs-local` | `ctx.fs` 的本地实现 |

## 门禁的参与方式

三个 `fs/*` 事件（由 `coding-fs` 声明，`coding-tool-fs` 分派）：

| 事件 | 本插件的监听器 |
|---|---|
| `fs/write-intent` | 未见或已观测为缺失 → `{ kind: 'createIfAbsent' }`；已观测为存在 → `{ kind: 'replaceIfVersion', version: vObserved }`。单 slot 决策；不调用 `next()`。 |
| `fs/edit-intent` | 未见 → 无条件编辑（返回 `undefined`）；已观测为缺失 → `FS_NOT_FOUND`；已观测为存在 → 返回 `{ version: vObserved }` 作为 CAS 基础。单 slot 决策；不调用 `next()`。 |
| `fs/observed` | 为该所有者与目标记录 `{ kind: 'present', version }` 或 `{ kind: 'absent' }`。同步、只有副作用的 `WeakMap.set`。 |

`fs/*` 之外还有第二个来源 `tools/result`（由 `coding-tools` 声明）：命令成功、且整条命令就是 `cat`/`head`/`tail` 中的一条时，插件按会话工作区（或显式 `workdir`）解析命令里的每个路径，用一次 `stat` 取得版本并发出 `fs/observed`。`bash` 与 Codex 预设里的 `exec_command` 都识别；后台执行、交互式终端与执行失败的结果不记录，因为内容不在那次工具结果里。

## shell 读命令的识别边界

只认「整条命令是一条读命令」的形式：`cat a.md`、`cat -n a.md b.md`、`head -n 20 a.md`、`head -20 a.md`、`tail -n +3 a.md`、`cat "带 空格.md"`。出现管道、重定向、命令连接符、命令替换、变量、通配符、`~`、注释或未知选项时放弃识别，`sed`/`bat`/`less` 等其它命令也不识别。零计数（`head -n 0`）与不带文件参数（`cat`、`cat -`）同样不记录。这些命令仍然照常执行，只是不产生观测；模型随后写入时会被要求先 `read`。误判的代价是让没真正看过的内容被当成看过，所以边界一律偏向漏判。

## 已观察状态是先前观察记录；新鲜度由提供方 CAS 保证

观测状态是一张以所有者为弱键、记录各目标的映射表，具有三种逻辑状态：未见、确认缺失、存在于某个版本。成功读取文件、变更，或一条被识别的 shell 读命令都会记录存在；`read` 的元数据未命中，或 `str_replace_editor` 的 `view`、`str_replace`、`insert` 命令发生元数据未命中时，都会在返回 `FS_NOT_FOUND` 前记录缺失。插件把该状态转换为提供方防护；除 shell 读命令来源会做 `resolve` 与 `stat` 之外，决策路径不访问文件系统。存在状态提供观测到的版本；缺失状态只允许 `createIfAbsent` 写入继续，edit 因没有版本基准而返回 `FS_NOT_FOUND`。窗口读取会观察整个文件的版本，因此只有文件保持不变时才允许后续的定向编辑。插件 dispose（资源释放）时会丢弃状态，并且不会跨会话持久化。

## 单 slot、先到者胜

`fs/write-intent`/`fs/edit-intent` slot 只容纳一个决策器；本插件会完整决策，不调用 `next()`。slot 按注册顺序先到者胜；由本插件拥有 slot 只是默认部署约定，不是事件强制的不变式（更早注册或通过 `prepend` 注册的决策器会胜出）。这不是可组合的授权链；分层权限/审计/沙箱拦截属于 `tools/execute`。

## 不与方法耦合

由于插件只通过事件影响外部世界，移除它不会在服务注入边界破坏 `coding-tool-fs`：工具会直接落到裸 `ctx.fs` 提供方（无条件写入/编辑，无已观察状态）。重新加载插件后，策略会重新生效。相比必需的方法服务，这种可平稳增删的性质正是事件门禁的全部目的。

## 模型体验

### 文件系统工具结果

#### 模型看到的内容

该插件不添加提示词或 schema。`cat`/`head`/`tail` 打印过的文件不再需要在写入前补一次 `read`，因此默认部署里这类 `FS_NOT_OBSERVED` 拒绝显著减少；无法识别的命令仍然得到「先读」的拒绝与恢复指令。编辑不再要求先读：没有先前观测时它不返回版本基准，编辑按字面量匹配执行（匹配不上由提供方以 `FS_EDIT_NOT_FOUND` 失败，工具层在那里提示先读文件）；编辑刚被观测为缺失的目标会返回 `FS_NOT_FOUND`。正向观测陈旧时，带防护的变更会传播由提供方拥有的 `FS_STALE_VERSION` 错误。[`dsh-tool-fs`](../tool-fs/README.md) 拥有面向模型的错误包装，会为 `FS_STALE_VERSION` 消息追加恢复指令（`— re-read the file, then retry`）、为 `FS_NOT_OBSERVED` 消息追加恢复指令（`— read the file, then retry`），同时保留错误码。外部删除目标后，遵循陈旧恢复指令会记录缺失：下一次带防护的写入可以通过 `createIfAbsent` 重新创建该目标，而提供方会以原子方式保留任何并发创建者写入的文件。

#### Token 影响

允许的操作除了普通工具结果外不增加 token。拒绝会添加少量保留的错误结果，并避免产生成功 payload。

#### KV Cache 影响

仅追加；新增可见内容位于可复用请求前缀之后，不会使现有 KV Cache 条目失效。

## 已知限制与暂缓事项

- **已观察状态无法在会话恢复后保留**：`WeakMap` 记录的持久化工作延期处理，因此恢复的会话必须重新读取文件，才能执行防护写入/编辑。
- **没有 agent（智能体）会话的参与者没有观测归属**：它们的编辑不带版本基准（无条件按字面量执行），写入总会解析为 `createIfAbsent`，因此非 agent 调用方无法通过门禁覆盖现有文件。
- **直接 `ctx.fs` 读取不会发出 `fs/observed`**：在 `read` 工具之外读取的文件仍未观察；后续编辑因此没有 CAS 基准（无条件执行），直到工具读取该文件后才获得版本守卫。
- **只识别 `bash` 与 `exec_command` 两种工具名**：把 shell 工具换成别的模型可见名字、或改用 pwsh 的部署，这条来源不会生效，写入仍要求先 `read`。`tool-bash-persistent` 等把输出留给后续读取的工具同样不识别。
- **观测在工具结果之后异步补齐**：`tools/result` 是发后即忘的通知，紧接在同一批里的写入可能先于观测到达而以 `FS_NOT_OBSERVED` 失败，改从下一轮重试即通过。
- **窗口读取与全文件覆盖的等价性同样适用于 shell**：`head -n 3` 之后的全文件 `write` 也被授权，因为授权依据是版本新鲜度而非视图完整性。
- **授权依据是版本新鲜度，而非视图完整性**：任何窗口读取都会授权对未变文件执行全文件覆盖，这有意弱于完整视图规则（见 seam 拆分 设计记录）。
