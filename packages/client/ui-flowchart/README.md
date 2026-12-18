# 流程图编辑器

`coding-client-ui-flowchart` 在笔记正文嵌入真实的 draw.io 编辑器，文件本身由[文件库](../../attachment/file-library/README.md)持有。编辑器通过同源 Host 接口读取和保存单页 draw.io XML，Host 负责路径授权、结构校验、字节预算、版本冲突和原子写入；页面不复制一套自绘流程图模型。

## 装配与保存

本包没有配置项。它与[笔记页](../ui-notes/README.md)并排挂载，通过 `ctx.slots.inject` 等待会话范围内的 `notes.document.flowchart` 声明；笔记页提供相对于笔记根目录的 `path` 与当前显隐 `shown`。声明撤销时编辑器贡献随之移除。编辑器加载 `https://embed.diagrams.net` 的嵌入页面，校验消息来源后通过 draw.io 的 `init`、`load` 和 `autosave` 协议与 Host 同步；第三方页面只接收当前流程图 XML，保存仍由 Host 的版本接口决定。

编辑器可见时约每四秒重新读取一次。没有未保存改动就直接接管助手写入的版本；有未保存改动时提示冲突，由用户选择重新加载，重新加载会舍弃本地改动。保存失败保留最近一次 XML，用户可显式重试；文件被删除或移走后不再显示旧画布，也不允许把旧内容写回该路径。

## 验证

运行 `pnpm exec vitest run packages/client/ui-flowchart/tests` 检查 XML wire、iframe 握手、消息来源校验、自动保存、轮询与错误状态。部署和浏览器端验证从实际客户端组合打开笔记页；真实 draw.io 页面依赖网络可用性。

## Model Experience

无直接影响：本包只编辑浏览器中打开的流程图，并不向模型请求添加内容或工具。助手侧的流程图读写由 [`coding-tool-notes-tabs`](../../notes/tool-notes-tabs/README.md) 的 `notes_flowchart` 工具负责，两者共用文件库的同一套文档结构与版本校验。

#### KV Cache effect

无；本包不组装或发送模型请求。

## Known Limitations and Deferred Work

- 画布能力、缩放、页面切换和节点编辑由嵌入的 draw.io 版本提供；本包只负责承载编辑器和同步单页 XML。
- 当前流程图文件只允许单页 XML，助手通过文件库提供的节点和连线投影操作；多页文档与任意自定义 HTML 标签不在助手编辑范围内。
- 编辑器从远端嵌入页面加载，离线或网络策略阻止该页面时只能看到打开失败提示；需要更严格的数据驻留策略时应改为受管的本地 draw.io 页面。
