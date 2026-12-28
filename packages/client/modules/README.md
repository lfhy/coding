# coding-client-modules

客户端模块系统：Node 内部 ESM loader 的浏览器端对等实现，以惰性 CJS 表实现。web 外壳挂载 vendored cordis Loader 来治理配置项（fiber 生命周期、inject 等待、update/refresh），并通过其 `internal` 约定注入该包的 `ClientModuleLoader`；vendored 一侧唯一的消费点是 `EntryTree.import`，因此替换 `internal` 恰好只会替换「插件代码如何到达」，不会改变其他内容。

插件 bundle 采用惰性 CJS 模型（web2）。执行脚本时只调用 `window.__ModuleLoader__.load({ id, factory })` 注册模块，也可一并传入 `meta`。物化时才调用 `factory(require)`，安装样式并在 `loadCache` 中缓存导出。如果 factory 依赖另一个已注册但尚未物化的模块，系统会递归物化它。图组合会把声明的动态请求提供方放在消费者之前。此类 CJS 无法提供部分导出，循环调用 `require` 会抛出异常。`<id>/client` 与裸 id 指向同一表层（一个插件 bundle 就是其包的客户端侧）。

Host 会在 parser preload 运行前安装 `window.__ModuleLoader__`。其 queue 模式的 `load()` 保存提前到达的 registration；`create()` 使用拒绝 external 的 bootstrap require 物化本包 factory，并调用其 `createClientModuleSystem` 导出。构造过程把同一组导出缓存为 modules row，把同一个 facade 切换到 live registration，再排空余下 queue。Bundle 通过模块闭包保留生成的系统，因此随后 Cordis `apply()` 能把同一实例提供为 `ctx.modules`，无需另一个页面全局变量。

解析分支顺序（`import(specifier)`）：平台种子词 → 外壳实例；记忆化记录 → 导出；模块图记录（`window.__DSH_BOOT__`）→ 登记其 classic-script factory；已登记 factory → 物化；其他情况一律抛出异常。这是构建时 bundle 纯度门禁的运行时镜像。交给 factory 的同步 `require` 采用相同顺序，但不含异步 graph-row 加载分支，并把观察到的边记录到模块记录中。`prefetch` 是第一阶段到达钩子（只加载脚本并登记 factory；并发调用共享一个进行中的任务）；`invalidate` 会丢弃非 bootstrap factory 与物化记录，使下一次 prefetch/import 重新加载脚本；它是 HMR（热模块替换）钩子。

Node 侧会扫描已启用的 Loader 配置项以发现 web `dsh.client` 包，解析每个 `exports["./client"]`，把构建后的 bundle 哈希和包专属 `dsh.client.external` 请求写入启动图，把动态提供方排在消费者之前，并通过 `/plugins` 提供该文件及其 sourcemap。源码启动会把宿主侧导入映射到 TypeScript 源码，但仍消费这一构建后的客户端导出；缺失文件共享一条构建说明，随后以包／路径列表列出各项，而无关的文件系统错误仍是独立故障。

`dsh.client.external` 是统一基座之外的可选精确 specifier 请求列表。统一基座包括外壳播种的 React、Cordis 和静态 UI 库，以及由 HTML parser 预载的 runtime。请求由其命名的动态 package row 或精确静态表键回答。启动图只把末尾 `/client` 归并到 package row，不支持声明提供方别名。纯类型 import 会被擦除，不产生请求。组合阶段会拒绝畸形请求、缺失提供方、自请求和同步请求环。import 与 prefetch 会在消费者物化前递归登记动态提供方。参见[共享模块与模块图](../AGENTS.md#shared-modules-and-the-module-graph)。

加载 dsh 0.4 插件时，仅当同步 `require` 未命中原模块且启动图没有对应记录，[加载器](src/client/system.ts)才会尝试复用 Coding 的现有实例。`@deepseek-ai/dsh-client-store`、`@deepseek-ai/dsh-client-ui-primitives/client` 和 `@deepseek-ai/dsh-client-ui-slots/client` 分别对应 `coding-client-runtime/client`、`coding-client-ui-primitives` 和 `coding-client-ui-slots`。浏览器中，加载器在物化时把 `meta().stylesheets` 写入模块专属的 `<style>` 元素，`invalidate` 时移除这些元素。

## 模型体验

无。模块 loader 属于浏览器侧内核机制；这里没有任何内容进入模型请求。

#### KV Cache 影响

无；该包既不组装也不发送提供方请求。

## 已知限制与暂缓事项

- **客户端 bundle 不拆包**：每个 `dsh.client` 包的浏览器半通过共享 `clientBundle` 产出单个 classic `client.js`，只登记一个 factory；同步 `require` 只解析平台种子与已登记的包模块，不能加载相对文件 chunk，因此插件内部动态 `import` 必须内联。插件单独构建的 IIFE engine 资产可由自身路由懒加载，不属于模块表的拆包。
- **有意采用扁平模块图**：每个 bundle 是一个模块节点，其边只指向表中的叶节点；接口（`loadCache`/`edges`/`invalidate`）已经支持通用模块图，因此可以改变 externalization 粒度而不更改接口。
- HMR 驱动器（`coding-client-hmr`）负责协调 fiber 拆卸与模块失效。加载器在模块记录中登记样式标签 id，另行跟踪由 `meta()` 安装的样式元素。
