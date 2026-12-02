# coding-tool-remote-host

两个面向模型的跨主机工具：

| 工具 | 作用 |
| --- | --- |
| `remote_host_list` | 列出可执行命令的主机：本机加桌面端保存的 SSH 主机，与终端页左栏是同一份清单。 |
| `remote_host_exec` | 在指定主机上执行一条命令，返回有界的 stdout、stderr 与退出状态。 |

本机固定使用 id `local`，路径是 Host 用户主目录。SSH 主机的 id 就是终端页显示的主机地址 `user@host[:port]`，清单直接来自桌面 helper 保存的 `$DSH_HOME/ssh_config.yaml`：本包只读地址、端口、用户、远端根与 marker 路径，绝不读取 `secret`。文件缺失（Web 与 CLI 没有 SSH 能力）时清单只剩本机，不回退到工作区台账。同一地址存在多条档案（例如 basic 与 agent 两种模式）时使用最近更新的那条。

`remote_host_exec` 在 SSH 主机上把命令交给该档案的 marker 占位目录，由 `ctx.shell` 的执行器路由到远端；`cwd` 是远端路径（相对值以远端根为基准），先在远端解析再映射回 marker，越出远端根直接拒绝。还没有选过远端目录的档案列在清单里但路径写成 `-`，执行时报错要求先从终端页连接一次。本机命令的 `cwd` 必须留在用户主目录内。

执行必须转交调用方会话解析出的沙箱策略：受限执行器不允许把远端 marker 目录当成可限制的本机目录，远端 SSH 因此只有 `danger-full-access` 能执行，其余档位在派发前就被执行器拒绝。挂载受限执行器却缺少 `ctx.sandboxPolicy` 的部署在加载本包时直接失败，不静默按默认档执行。执行计入执行器自己的超时与沙箱策略：本包只传 `timeoutMs`、会话策略与调用方的取消信号，不绕过 `ctx.shell` 的默认值。

## 配置

| 键 | 默认值 | 含义 |
|---|---:|---|
| `maxResultBytes` | `262144` | 单次 `remote_host_exec` 结果（stdout、stderr 与状态行）的 UTF-8 上限，最小值 `64`。 |
| `defaultTimeoutMs` | `120000` | 未给出 `timeoutMs` 时的默认超时；仍受执行器自身上限约束。 |

结果超过上限时保留尾部并注明 `[output truncated]`，截断按 UTF-8 字节处理，不会切出半个字符。

## 模型体验

### 工具 schema

#### 模型看到的内容

`remote_host_list` 无参数，结果是主机清单：首行是总台数与「本机／SSH」的数量，其后一行一台主机（`id · kind · path`，`id` 即终端页显示的主机地址，未选目录的 SSH 主机路径是 `-`）。`remote_host_exec` 接受 `host`、`command`、可选的 `cwd` 与 `timeoutMs`，结果把 stdout、`stderr:` 段、`timed out`／`aborted` 标记与 `exit <code>`／`signal <name>` 状态行拼成一段文本。

对话工具行与轨迹把主机放进动作标题（`在 <host> 上执行命令`）、把命令首行放进摘要，`cwd` 与超时留在展开详情；`remote_host_list` 只有固定标题「查看可用主机」，结算后把清单首行读成「共 N 台主机：本机 n 台、SSH 主机 m 台」这行回执，展开就是逐台清单。两者都是可静态说明的动作，schema 不注入 `summary`。

#### Token 影响

每次调用最多向历史追加 `maxResultBytes` 字节的文本；工具自身没有常驻提示词段落。

#### KV Cache 影响

无；本包不注册系统提示词章节，注册范围稳定时请求前缀不变。

## 已知限制与延后工作

- 每次调用只执行一条命令，不提供后台任务、交互式 stdin 或持久 shell；这些由 `coding-tool-terminal` 的 `terminal_*` 工具负责。
- 主机清单只覆盖本机与桌面端保存的 SSH 档案；工作区不是主机，按工作区执行请用会话工作目录与 shell 工具。
- 档案文件由桌面 helper 写入，本包只读；桌面端改变该文件格式时必须同步本包与 `docs/tool-catalog.md`。
