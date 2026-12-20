# 流程图编辑器

`coding-client-ui-flowchart` 在笔记正文中嵌入随 Web 一起分发的 draw.io 编辑器。每份 `.codingflowchart` 文件保存一页 draw.io XML。[文件库](../../attachment/file-library/README.md#流程图笔记)负责路径授权、结构与大小校验、版本冲突检查和原子写入。

## 装配与保存

本包没有配置项。它与[笔记页](../ui-notes/README.md)并排挂载，通过 `ctx.slots.inject` 等待会话范围内的 `notes.document.flowchart` 声明。笔记页提供相对于笔记根目录的 `path` 与当前显隐状态 `shown`。声明撤销时编辑器贡献随之移除。

编辑器在同源 iframe 中加载 `/drawio/index.html`。Web 产物包含 [draw.io 的本地静态资源](../../../apps/web/third-party/drawio/README.md)，禁用远程集成和插件。加载画布无需访问公网，读写笔记仍需连接 Host。编辑器接收消息时同时核对同源地址和当前 iframe 的窗口。收到 `init` 后，页面向该 iframe 发送当前流程图的 XML，等待文档加载确认。初始化和文档加载各自最多等待 15 秒，超时会显示错误，用户可以重试打开。

收到 `autosave` 或 `save` 消息时，编辑器按读取时的基准版本向 Host 提交整份 XML。保存成功后更新基准版本和保存状态，不重新加载画布。保存失败时保留本地改动，用户可以重试保存。

编辑器可见时约每四秒检查一次文件版本。发现外部更新时，若本地没有未保存改动，就自动加载最新版本。若本地仍有改动，或保存时 Host 返回版本冲突，编辑器保留当前画布并提示冲突。用户选择「重新加载」才会舍弃未保存的改动，读取最新版本。文件被删除或移走后，编辑器不显示旧画布，也不把旧内容写回该路径。

## 验证

运行 `pnpm exec vitest run packages/client/ui-flowchart/tests` 检查文档读写、iframe 握手、消息来源校验、自动保存、轮询和错误恢复。在实际客户端中验证时，在 Host 可用且无需访问公网的环境中打开笔记页，新建流程图。拖入两个图形并连接，确认自动保存后画布保持原位，再次打开时图形和连线仍在。

## Model Experience

### What the model sees

本包不向模型请求添加画布内容或工具。助手通过 [`notes_flowchart`](../../notes/tool-notes-tabs/README.md#流程图操作) 读取节点和连线，按版本提交结构化编辑，与画布共用文件库的校验。

### Token effect

打开和编辑画布本身不增加模型请求 token。

### KV Cache effect

本包不改变模型请求前缀。

## Known Limitations and Deferred Work

- 画布中可选的图形和连线仍须符合[文件库的流程图规则](../../attachment/file-library/README.md#流程图笔记)。例如，连线两端须连接不同的节点，同一方向不能重复连接同一对节点。
- 助手只操作节点和连线的结构化投影，不支持多页文档或任意自定义 HTML 标签。
- 自定义 Web 部署需保留同源的 `/drawio/` 静态资源，否则即使能读取笔记文件，也无法打开画布。
