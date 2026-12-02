# coding-tool-remote-host

两个面向模型的跨主机工具：

| 工具 | 作用 |
| --- | --- |
| `remote_host_list` | 列出当前部署可执行命令的主机：本机加 Host 工作区台账里的每个工作区。 |
| `remote_host_exec` | 在指定主机上执行一条命令，返回有界的 stdout、stderr 与退出状态。 |

本机固定使用 id `local`，路径是 Host 用户主目录；其余主机的工作区 id 与本地路径直接来自 `ctx.workspaceRegistry`。远端工作区的路径是本地 marker 占位目录，命令由 `ctx.shell` 的执行器路由到远端，本包不判断连接模式，也不读取任何凭据。

`remote_host_exec` 的 `cwd` 必须留在该主机根目录内（相对路径以根目录为基准解析），越界直接拒绝，避免一次调用落到另一台主机或本机的任意目录。执行计入执行器自己的超时与沙箱策略：本包只传 `timeoutMs` 与调用方的取消信号，不绕过 `ctx.shell` 的默认值。

## 配置

| 键 | 默认值 | 含义 |
|---|---:|---|
| `maxResultBytes` | `262144` | 单次 `remote_host_exec` 结果（stdout、stderr 与状态行）的 UTF-8 上限，最小值 `64`。 |
| `defaultTimeoutMs` | `120000` | 未给出 `timeoutMs` 时的默认超时；仍受执行器自身上限约束。 |

结果超过上限时保留尾部并注明 `[output truncated]`，截断按 UTF-8 字节处理，不会切出半个字符。

## 模型体验

### 工具 schema

#### 模型看到的内容

`remote_host_list` 无参数，结果是主机清单：首行是总台数与「本机／工作区」的数量，其后一行一台主机（`id · kind · title · path`）。`remote_host_exec` 接受 `host`、`command`、可选的 `cwd` 与 `timeoutMs`，结果把 stdout、`stderr:` 段、`timed out`／`aborted` 标记与 `exit <code>`／`signal <name>` 状态行拼成一段文本。

对话工具行与轨迹把主机放进动作标题（`在 <host> 上执行命令`）、把命令首行放进摘要，`cwd` 与超时留在展开详情；`remote_host_list` 只有固定标题「查看可用主机」，结算后把清单首行读成「共 N 台主机：本机 n 台、工作区 m 个」这行回执，展开就是逐台清单。两者都是可静态说明的动作，schema 不注入 `summary`。

#### Token 影响

每次调用最多向历史追加 `maxResultBytes` 字节的文本；工具自身没有常驻提示词段落。

#### KV Cache 影响

无；本包不注册系统提示词章节，注册范围稳定时请求前缀不变。

## 已知限制与延后工作

- 每次调用只执行一条命令，不提供后台任务、交互式 stdin 或持久 shell；这些由 `coding-tool-terminal` 的 `terminal_*` 工具负责。
- 主机清单来自工作区台账，不包含桌面端保存但尚未选择目录的 SSH 档案。
