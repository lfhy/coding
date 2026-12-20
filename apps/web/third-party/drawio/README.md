# draw.io 离线编辑器资源

[`editor.zip`](editor.zip) 收录 [jgraph/drawio v33.0.3](https://github.com/jgraph/drawio/tree/a8eacfb7a481caaafceef5ab7dd7453d12bb1c50/src/main/webapp) 的原始浏览器端文件。[导入脚本](import.mjs)列出编辑器、形状库、样式、图片、数学公式和中英文语言文件的路径。包内保留上游的 `LICENSE.txt`、`UPSTREAM.txt` 和各图形库的许可文件，构建时一并交付。代码采用 Apache-2.0，图标、模具库等另有[上游使用条款](https://github.com/jgraph/drawio/blob/v33.0.3/README.md#license)。

[Vite 构建](../../vite.config.ts)校验压缩包的 SHA-256 后将资源写入 `dist/drawio/`。页面使用项目自己的[同源入口](../../public/drawio/index.html)，仅在打开[流程图笔记](../../../../packages/client/ui-flowchart/README.md)时加载。构建和编辑都不需要连接 draw.io 服务器。资源不包括上游服务器、云盘集成、开发模式和在线模板服务。

升级时在仓库外解压上游标签对应的源码，核对版本、资源路径和许可，更新导入脚本中的版本。从仓库根目录运行 `node apps/web/third-party/drawio/import.mjs <源码根目录>`，将打印的摘要同步到 Vite 配置。运行 `pnpm run build:web`，并验证流程图打开、保存和重新加载。
