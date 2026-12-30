# coding-client-ui-icons

本包是浏览器客户端图标的独立组件边界。`Icon` 按产品语义名称选取图形，调用方只提供 `name`、可选的 `size`（默认 16px）与 `className`，一般图标颜色继承 `currentColor`，按钮的可访问名称仍由按钮自身提供。`sidebar` 映射到 Semi 的侧边栏图形，`files-panel` 使用该图形的右侧变体，`bottom-panel` 映射到终端图形。具体的 Semi 组件、旋转和尺寸适配仅在本包；业务组件不直接引用 `@douyinfe/semi-icons`。

原有具名的 `ic_ds_*` 图形完整迁入本包并保持各自默认尺寸；`ui-primitives` 继续转发这些导出，使旧组件无需一次性迁移。新图标先扩展 `IconName` 的语义映射，再让调用方使用统一的 `<Icon name="…" />`。`terminal-menu` 映射到本包导出的 `IconTerminalOutline16`，用于旧的工作台入口；模型能力开关分别使用 `model-vision` 的图片图形与 `model-reasoning` 的推理图形，图标本身不承载按钮名称；底栏开关的 `bottom-panel` 仍使用原有语义图形。`open-window` 用于把内容交给独立窗口的操作。

[工作台图标](src/workbench.tsx)复用 dsh 0.4.0-rc.1 的图形。右栏的新标签页使用 `workbench-compass`，关闭单个标签使用 `workbench-tab-close`。分栏使用 `workbench-split`，收起右栏和将浮窗停靠回右栏共用 `workbench-dock`。最大化和还原分别使用 `workbench-fullscreen` 和 `workbench-exit-fullscreen`。

引导页的文件、终端和浏览器入口使用 `GuideArtworkFiles`、`PluginArtworkTerminal` 和 `GuideArtworkBrowser`。插件也可通过共享组件包读取工作台所用的具名 Regular 图标。

工作台文件树和预览标签共用 dsh 0.4.0-rc.1 的 [`FileTypeIcon`](src/file-type.ts)。传入 `kind="folder"` 显示文件夹，传入 `path` 则按文件名识别类型。`<Icon name="info" />` 用于搜索没有匹配项时的说明按钮。

[浏览器工具栏](../ui-browser-ego/README.md#浏览器工具栏)通过[包入口](src/index.ts)使用 dsh 的 Regular 线性图标。导航使用 `browser-back`、`browser-forward`、`browser-reload`、`browser-go` 和 `browser-external`。页面指针可见时使用 `browser-pointer`，隐藏时使用 `browser-pointer-hidden`，按钮名称提示点击后的操作。下载、页面尺寸和窄栏更多操作分别使用 `browser-download`、`browser-viewport` 和 `browser-more`。响应式预览中交换宽高使用 `browser-rotate`。

`model-fast` 和 `model-fast-active` 分别使用 Semi 的 `IconLightningStroked` 和 `IconBolt`，以描边和实心闪电表示快速模式关闭和开启。`model-infinity` 用无穷符号标示推理滑轨最右端的持续模式档位，颜色继承自所在控件。
`model-reset` 将现有的 `IconRefreshOutline16` 水平镜像，用逆时针箭头表示「重置为默认」。
`favorite` 使用统一的线性心形图形，选中状态由业务按钮的颜色和 `aria-pressed` 表达。
`file` 使用 Semi 的文档图形，供目录浏览这类需要把文件行与目录行区分开的列表使用；它只做类型区分，不承载按钮名称。
`file-slides` 使用 Semi 的展示框图形，供文件列表把演示文稿与普通文档分开；它同样只做类型区分。
`file-mindmap` 使用 Semi 的分支图形，供笔记目录、标签和新建／导入菜单区分思维导图；图标不承载按钮名称。
`file-flowchart` 使用 Semi 的流程图图形，供笔记目录、标签和新建菜单区分流程图；图标不承载按钮名称。
`file-word` 与 `file-excel` 分别使用 Semi 的 Word 与 Excel 文件图形，供笔记目录、标签和新建／导入菜单区分两种文档；图标不承载按钮名称。
`files` 与 `file-other` 分别使用文件夹与收件箱图形，用于文件分类里的「全部」和「其他」；三者都不承载按钮名称。
`notes` 使用 Semi 的线性文字文档图形，供笔记页的外层导航入口与侧栏笔记行使用，与 `file` 的普通文档图形区分开；同样不承载按钮名称。
`remote-host` 映射到本包导出的 `IconCloudOutline16`，供终端页左栏把已保存的 SSH 主机与本地终端区分开；它与 `terminal-menu` 一样只做类型区分，按钮名称仍来自主机名。
`format-bold`、`format-italic`、`format-heading`、`format-list`、`format-quote`、`format-insert-image` 与 `format-table` 对应编辑器的粗体、斜体、标题、列表、引用、插入图片与插入表格操作；图标继承主题颜色，按钮名称由编辑器提供。
`format-underline`、`format-strike`、`format-align-left`／`format-align-center`／`format-align-right`／`format-align-justify`、`format-font-size`、`format-text-color`、`format-fill-color` 与 `format-merge` 供 Word 与 Excel 编辑器的格式工具栏使用，分别表示下划线、删除线、四种段落对齐、字号、文字颜色、单元格填充与合并单元格；同样继承主题颜色，按钮名称由编辑器提供。
`undo` 与 `redo` 分别使用 Semi 的左右回转箭头，继承 `currentColor`，尺寸与布局类名通过统一的 `Icon` 属性传入。
`find-case`、`find-whole-word`、`find-regex`、`find-replace` 与 `find-replace-all` 供正文查找替换条使用，分别表示区分大小写、全词匹配、正则表达式、替换当前一处与全部替换；它们与其他语义图标一样继承主题颜色，按钮名称由调用方提供。

`drag-handle` 使用 Semi 的六点抓手，用于标示悬浮面板等区域的拖拽位置；图标只负责呈现，拖拽交互由调用方实现。
`home` 使用 Semi 的线性房屋图形，供外层导航的「回到对话」入口使用；它继承文字颜色，不使用品牌 Logo。
`conversation` 与 `recent` 分别使用线性对话气泡和时钟，供侧栏浏览范围切换使用，颜色继承当前主题。
`ppt-workbench` 使用上游 PPT 品牌标的 36×36 画布、橙色后片、蓝色前片和白色横线。它保留品牌固定颜色与渐变，不继承 `currentColor`；多个实例各有独立渐变 id。来源、改动与完整 MIT 许可见包内 [NOTICE](NOTICE) 和 [LICENSE.PptMark](LICENSE.PptMark)。

## 模型体验

无。图标只参与客户端呈现，不进入会话日志或模型请求。

#### KV 缓存影响

无；本包不发送提供方请求。

## 已知限制与延后工作

- 旧具名图标保留原来的默认尺寸；语义图标默认 16px，调用处可覆盖，不承诺与某个第三方图标名称一一对应。
- `ui-conversation` 的闪光图标是重新绘制的近似版本；本地设计数据尚不能导出对应的字体字形。
