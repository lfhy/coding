# dsh-agent-tool-presentation

[Agent 预设](../../preset/agent-presets/README.md)用本插件选择工具的呈现方式。`native` 提供原生函数定义，`code` 提供 `run_code` 和生成的 SDK，`both` 同时提供两种形式。

## 为什么是一行插件，而不是把注册表搬下来

工具注册表搬不进 preset。它的消费者全在宿主平面——[`dsh-agent-loop`](../agent-loop/README.md) 读它的调度器，[`dsh-apiproxy`](../../host/apiproxy/README.md) 读它的 presenter 来渲染工具卡，每个工具插件都往里注册——而一个服务只有在**所有**消费者一起下沉时才能下沉。

preset 能拥有的是这份注册表的**呈现方式**。`ctx.tools.presentAs()` 只为正在挂载的那个 agent 声明，于是一个 Code Mode 会话可以和多个 native 会话同进程并存，各自看到各自的清单。[`dsh-tools`](../tools/README.md) 那一行上的 `mode` 仍然是默认值，供未作声明的 agent 使用。

## 它做什么

`native` 立即生效。code 类模式则等待 `ctx.codeRuntime`——这是一个宿主平面服务（[`dsh-code-runtime-worker-thread`](../../code-runtime/code-runtime-worker-thread/README.md)）：若某个 preset 在未组装运行时的部署上选择 Code Mode，本行就停在 pending，`dsh-agent-presets` 会指名此 id 拒绝挂载。另一种做法——先乐观应用——会把失败推迟到该会话的第一次请求，那时操作者对 preset 和组装都已无从下手。

`mode` 是必填而非有默认值：不带这一行的 preset 本来就会拿到部署默认值，省略它等于这一行白组装了。

一个 agent 只声明一次呈现方式。同一份组装里的第二次声明会被拒绝而不是合并：对「模型看到哪种形态」给出两个答案是矛盾，不是覆盖。

## 模型体验

本插件通过[工具注册表](../tools/README.md)间接决定模型看到的工具和调用方式。`mode` 与注册表的 `toolSearch` 独立生效。启用搜索时，请求前缀保留基础工具和固定入口，原生函数列表与生成的 SDK 都省略浏览器和 MCP 等按需工具的逐项定义。

| `mode` | 如何搜索 | 如何调用搜到的工具 |
|---|---|---|
| `both` | 直接调用 `tool_search`，也可在 `run_code` 内查询 | 在 `run_code` 中按返回的准确名称调用，例如 `await tools.browser_navigate({url: "https://example.com/"})` |
| `code` | 在 `run_code` 内调用 `await tools.tool_search({query: "browser_navigate"})` | 同样在 `run_code` 中按名称调用。模型直接调用 `run_code` 以外的工具会得到 `UNKNOWN_TOOL` |
| `native` | 直接调用 `tool_search` | 用 `tool_call` 提交搜到的 `name` 和符合参数定义的 `arguments` 对象 |

#### KV Cache effect

呈现方式在预设挂载时确定。修改 `mode` 会改变请求中的工具列表或 SDK 段。启用搜索时，搜索结果不会改写这两处前缀。

## 已知限制与暂缓事项

- **运行时仍在宿主平面** —— preset 可以选择 Code Mode，却无法自带它所需的 TypeScript 运行时；未组装运行时的部署也就无法组装任何 code 模式的 preset。
