# coding-client-ui-primitives

纯 React 原子组件（零 cordis）：StateDot、DisclosureRow、ic_ds_* 图标、Button/Pill/Menu/Modal/Input、FindBar 正文右上角的 VS Code 风格查找浮层、Toast 短时横幅、OnboardingSurface 首次使用接管层（portal 到 body 的遮罩加不透明展示层，在且仅在自身生命周期内保持 `#root` 为 `inert`）、markdown 家族（MessageText/MarkdownText/JsonBlock）、主对话使用的纯展示气泡／助手正文／输入卡片／发送按钮、只读 JsonTree 检查器、`useAnchoredMaxHeight` 钩子（把底部锚定的浮层高度收敛到锚点上方的视口空间，并在 resize、scroll 与调用方提供的依赖变化时重新测量）、`useAnchoredPosition` 钩子（让固定定位的浮动面板跟住锚点：测量、偏移、按视口边距钳制，并在捕获阶段滚动、窗口缩放与面板自身尺寸变化时重新定位）、TerminalBlock、DiffBlock、ReadBlock、SearchBlock，以及 WebBlock。

`ChatUserBubble`、`ChatAssistantBody`、`ChatComposerCard` 和 `ChatComposerAction` 共用主对话的消息与输入几何；调用方各自提供原文／Markdown、草稿、发送状态、无障碍名称和动作。卡片转发 DOM 属性与 ref，供会话输入栏锚定菜单和焦点；发送按钮转发原生按钮属性与 ref，供 Tooltip 锚定。它们不持有 Agent、会话或传输。

[`PathLabel`](src/path-label.ts) 复用 dsh 0.4.0-rc.1 的单行路径组件。`path` 接收展示路径，宽度不足时左端渐隐，优先显示末尾名称。悬停可查看完整路径。文件类型图标由 [`ui-icons`](../ui-icons/README.md) 提供。

`SidebarRoot` 是独立主内容页共用的纯 React 侧栏根：宽度从根布局的 `shell.page` owner 传入，展开时跟随对话侧栏的实际宽度，收起后为 56px 图标轨，统一处理折叠动画、行几何、焦点与主题滚动条；它排在窗口窄导航列右侧，不叠加原生顶部安全区。调用方传入标题、条目、当前折叠状态和实际宽度；条目截断长名称且保留完整提示，可用 `iconTone` 指定不受悬停或选中影响的主题色。目录与分类用紧凑行，最近生成用缩略图行。收起态默认复用展开条目中的文件行；传 `railItems={[]}` 可保留空图标轨而不显示最近文件。

标题与入口固定，只有其下的项目区滚动。摘要行将展开箭头、图标、名称和元数据放在同一条水平线上；文件保留空箭头位，使同层的文件和目录对齐。`header` 在标题行上方放置自有入口（如画图页的子页切换）；`headerAction` 放置与标题同行的紧凑动作（如新建笔记），收起时同一个动作留在图标轨顶部，调用方提供无障碍名称。组件不渲染收放按钮，折叠统一由外层窄导航的开关驱动。

`SidebarCreateButton` 是侧栏首行的新建入口：整行按钮（42px 高、圆角 12、左内边距 22、图标用业务蓝）与对话侧栏的「新建对话」同一套几何，调用方只给图标与文案；侧栏收起时传 `compact` 退化成 36×36 圆形图标按钮，因此不需要第二种折叠形态。

`SidebarRootItem` 的可选 `actions?: ReactNode` 接收行内动作。侧栏展开且鼠标悬停该行或键盘焦点位于行内时才显示；侧栏收起时不显示。行内按钮独立于条目的主按钮，激活时不会触发 `onSelect`；调用方提供各按钮的无障碍名称。需要从侧栏拖出内容时，条目设置 `draggable: true` 并提供 `onDragStart`／`onDragEnd`；展开行与收起图标轨都会转发同一组拖拽事件，载荷与落点仍由调用方负责。

`MarkdownTextarea` 填满分配给它的编辑区，使用主题的代码排版、占位文字和焦点样式，默认不检查拼写。原生文本域属性与 ref 透传；调用方提供无障碍名称，并负责内容、快捷键、视图和保存状态。

`OutboundSelect` 是受控的出站选择器，默认只显示直连、代理池和自定义代理；调用方显式传入 `systemOption={{ label: '跟随系统' }}` 才显示系统选项，并可在 `value.mode` 和 `onChange` 中使用 `system`。系统选项的文案由调用方提供；组件只回传选择，不读取系统代理或保存设置。自定义模式保留调用方提供的地址草稿与校验状态，模式切换和地址编辑分别经 `onChange`、`onCustomUrlChange` 回传。

`Tooltip` 把悬停与键盘聚焦提示固定在视口中，避免被侧栏裁切。点击锚点后，它保留原有的点击处理器，立即撤下提示并取消待显示定时器。即使焦点仍在锚点上，鼠标移出后再次悬停也会重新显示提示。

`writeClipboard` 优先使用异步剪贴板 API；若宿主没有提供该 API，或异步写入被拒绝，会在同一次用户操作中尝试选区复制。仅在宿主确认写入时返回成功，由调用控件负责显示复制反馈；两条路径都失败时不显示成功。

`Menu` 的 `selectedIds` 显示多个选中标记；真正允许同时勾选时传入 `multiSelect`，选项才以 `menuitemcheckbox` 和 `aria-checked` 报告状态。消费方在 `onSelect` 中更新选择并决定何时关闭；其他菜单维持普通 `menuitem` 语义。`MenuItem` 可传 `action: { id, label, icon, disabled? }`，在选项旁显示带无障碍名称的独立图标按钮；激活它只向 `onSelect` 传入 `action.id`，不会选择该行，关闭时机仍由消费方决定。`portal` 菜单固定于锚点并避开祖先滚动裁剪，可用 `matchAnchorWidth` 使宽度对齐触发框；`highlightSelected` 在行尾勾选之外用主题强调底色标记已选项。嵌套模态框传入 `portalContainer` 可把选项保留在对话框的无障碍子树中；`keyboardNavigation` 使打开时焦点进入选项，方向键与 Home/End 导航，包含可用的行尾动作。`maxHeight` 给卡片设上限（px，且不超过视口减 24px 的边距）：超出的行在项目区内部滚动，固定页头与页脚不随之移动，适合条目会持续增长的列表菜单；含子菜单的菜单不要使用它，横向卡片会被滚动裁剪。外置触发器的菜单（`anchor` 为 null、由 owner 单独渲染按钮并传 `getAnchorRect`）还要传 `anchorRef`：该元素上的 pointerdown 视为内部点击，既不触发菜单自身的开关误关闭，也不再需要 owner 用 `stopPropagation` 挡事件——挡事件会让页面上其他已展开菜单收不到这次外部点击。

`nativeDesktopOverlay` 是桌面透明浮层桥：preload 提供完整 `codingDesktop.overlay` 时才返回入口，调用方给出窗口内矩形与 HTML/CSS，桌面壳用独立透明 `WebContentsView` 把菜单、下拉框、Popover 或弹窗画在原生网页之上，并通过 `data-overlay-command` 回传用户选择。`focus: false` 的浮层（例如通知）不抢页面键盘焦点，`dismissOnBlur: false` 让调用方按自己的生命周期关闭；默认两者都会接管并随失焦撤下。没有桌面壳或桥不完整时返回 null，Web、CLI 和普通页面继续使用组件自己的 DOM 浮层。该入口只解析封闭事件，不把 IPC 或原生对象交给页面。`Toast` 可接收该桥：原生页面存在时通知改由不抢焦点的透明层显示，否则仍走 body portal。

`MenuItem.submenu` 非空时，父项显示展开箭头，悬停或点击可打开子菜单，激活父项不会调用 `onSelect`。启用 `keyboardNavigation` 后，上下方向键及 Home/End 只在当前层移动；在父项按右方向键展开并聚焦首个可用子项，在子菜单内按左方向键或 Escape 关闭这一层并把焦点还给父项。启用 `portal` 时，子菜单贴近父项，优先在右侧展开；空间不足时可切到左侧，并按视口边界调整位置。

`Modal` 居中渲染可见 `title`，同名的多行编辑窗口可用 `ariaLabel` 提供包含行号的无障碍名称，同时保留简短可见标题。阻断式嵌套窗口可启用 `trapFocus`，让 Tab 在当前窗口的操作之间循环。

`PopupFade` 为 `Menu` 和锚定浮层提供透明度过渡。保持组件挂载，展开时传入单个 `div`，收起时传入 `false` 或 `null`。定位引用通过 `panelRef` 传入，`portal` 可指定挂载容器或 `"body"`。收起时浮层立即退出焦点、指针和无障碍交互，保留最后的内容与位置到淡出结束。快速重开沿用同一节点。开启减少动态效果或没有可等待的过渡时立即卸载。

## 悬浮卡片

`HoverCard` 通过指针离开宽限期，使采用 portal 渲染的预览在跨过与锚点之间的间隙时仍可触及。消费方还可传入 `copyText`：此时卡片为指针与键盘激活提供按钮语义，其无障碍名称会在 `copyLabel` 前缀后包含该值，通过包内剪贴板辅助函数原样写入该值，并且只有宿主接受写入后，才会临时将内容替换为 `copiedLabel`。与卡片相交的非折叠文本选区会阻止指针点击激活；成功反馈保持卡片原有高度，并随卡片关闭或在一秒后清除。`copyLabel` 和 `copiedLabel` 采用 label prop，是因为这个 zero-cordis 原子组件无法读取应用 locale；省略 `copyText` 时，卡片维持只读且可选择文本的行为。历史依据见已归档的悬浮卡片复制 设计记录。

## Toast

`Toast` 是顶部的短时横幅：滑入后满不透明度停留三秒，再用一秒淡出，随后调用 `onDone` 由持有方卸载。它渲染 `role="alert"`，带可选的前置图标插槽，文案是必填 prop（零 cordis，由持有方本地化）。它经 body portal 渲染且 `pointer-events: none`，距视口顶部 120px，水平中心跟随可选的 `anchor` 元素（窗口尺寸变化时重测）——composer 传入自己的卡片，横幅因此在聊天列而非整个窗口上居中——不传则回退到视口居中。重复展示同一条消息需要重新挂载，持有方用每次展示递增的序号作为 key，让相同文案重新走完停留与淡出，而不是静默复用已淡出的横幅。`prefers-reduced-motion: reduce` 下去掉滑入，只保留延迟淡出。它的层级高于 ui-attachment 的图片灯箱，预览打开时报出的失败仍然可读。

## Markdown 渲染

`MarkdownText` 通过 React 元素渲染来自不受信任 assistant 输出的 GFM 与 `$…$`、`$$…$$`、`\(…\)` 和 `\[…\]` TeX 公式，公式由 KaTeX 排版并禁用受信任命令；块级同一行 `$$…$$` 是显示公式并支持 `\tag{}`。一个小范围的 micromark 扩展允许由星号标记、以标点结尾的粗体在紧邻的 CJK 文本前闭合，以适应 CJK 文本通常省略 CommonMark 所要求空格的写法；单星号强调、紧邻非 CJK 文本的情况、转义、代码与数学公式仍沿用上游解析行为。它会省略原始 HTML，使相对链接及非 HTTP(S)/mailto 链接失效，以安全的外部链接属性打开 HTTP(S) 链接，并在不发送 referrer 的情况下渲染采用绝对 HTTP(S) URL 的图片；相对路径、绝对本地路径、`file:` URL 与不受支持的 scheme 会保留其 alt 文本。可选的 `onOpenUrl(href)` 只拦截这些 HTTP(S) 锚点未经修饰的主键点击（包括 Enter 激活），持有方可据此在内嵌浏览器打开地址；不传时仍按 `_blank` 与 `noopener noreferrer` 导航，`mailto:`、辅助键和修饰键点击不受影响。完整内容为绝对 HTTP(S) URL 的行内代码会保留代码样式，并获得同样安全的外部链接；命令、非完整 URL、其他 scheme 与围栏代码仍不会成为链接。可选的 `fileMentions` 解析器让持有该组件的视图为命名真实文件的行内代码添加可点击入口：token 保留代码样式，并获得一个连接到解析所得 opener 的按钮，按钮带有解析器提供的无障碍标签和以完整路径为值的 `title`。渲染器绝不猜测哪些内容像路径：未解析的 token 保持不可交互；文件提及仅应用于已定稿的渲染（流式缓存不得固化可能过期的 handler）；锚点内的 token 也保持不可交互，因为按钮不能嵌套其中。回复流式输出期间，`MarkdownText` 增量解析：除末尾两个块外全部冻结为缓存的 React 元素，每个分片只重新解析其后的源文本尾部，因此每分片的工作量跟随尾部而非整个回复（机制与 DOM 一致性约定）；冻结链接的点击分派器读取最新的 `onOpenUrl`，不会固化旧会话回调。流式与定稿渲染共用源码偏移作为块身份，定稿不会仅因切换解析模式而重挂载已显示的代码表面。`MessageText` 仍是用户创作内容使用的字面文本原语；`inline` 让它渲染行内 `span`，供被引用 chip 切开的同一段消息使用——块级容器会让每个碎片各占一行，把气泡拆成多段。`extractMarkdownPlainText` 会移除 Markdown 呈现标记以用于紧凑标签，同时将原始 HTML 保留为字面文本。元素间距、响应式图片、表格、链接与行内代码使用与 deepsuite `@deepseek/md` 相同的 `--dsw-alias-markdown-*` / `--dsw-font-markdown-*` token。围栏代码块通过 `CodeBlock` 渲染（语言横幅、复制控件，以及对已注册语法使用 shiki）。

`MarkdownText` 的 `inline` 模式为折叠摘要等紧凑行保留粗体、斜体、删除线与行内代码，继承外层排版。换行转为空格，块级标记和公式按文本保留。链接、图片只显示标签或替代文字，不添加嵌套交互或加载外部资源。

`CodeBlock` 在默认模式下为围栏代码提供语言横幅与复制控件，去掉一个末尾换行以适配围栏展示；传入 `bare` 时只输出语法高亮的源码，不添加横幅或复制控件，保留末尾换行与原始缩进，由所在预览区负责尺寸、背景与滚动。两种模式共用语法加载与主题 token；未知语法在原位置显示纯文本。

## 终端输出

[工作台终端](../ui-open-in-app/README.md)和[独立终端页](../ui-terminal/README.md)共用 `TERMINAL_APPEARANCE` 提供的 xterm 显示选项。`observeTerminalAppearance` 复用 `@deepseek-ai/dsh-client-ui-sidebar-terminal@0.4.0-rc.1` 的 `TerminalTheme` 和 `observeTerminalCursor`，根据光标所在单元格的背景调整对比度。明暗主题切换只更新默认配色。终端程序通过 OSC 设置的调色板条目、前景色、背景色和光标色会保留到对应颜色重置时。

`TerminalBlock` 将一条 shell 命令渲染为终端表层：命令的每一行各占一个提示行（缩短后的 `cwd` 标签只出现在第一行，因为视图只知道一个工作目录，而一个 `cd` 就会让后面的行去到别处，标签之后是该行）、命令输出、非零退出码或终止信号对应的状态胶囊，以及写入原始 `output` prop 的复制控件。一枚运行状态 `StateDot` 为整次调用标记一次，位于第一行，以脱离文档流的方式落在卡片以自身左内边距预留的落区中，因此它位于卡片盒之内、提示文字之左。它用到 `StateDot` 的三种状态——`running` 期间为追逐动画，与渲染状态胶囊相同的退出状态为红色，其余为绿色——因此卡片直接陈述其命令是否仍在运行，而不是让人从有无输出中推断；由于 `StateDot` 是 `aria-hidden`，它携带一处视觉隐藏的文本标签。无论多少行都只有一枚状态点是有意为之：退出状态属于整次调用，因此每行一枚就会声称一个视图并不携带的逐行结果。命令文本使用 `white-space: pre`，因此重复空格、制表符与缩进续行都原样呈现，同时该行仍保持单行并以省略号截断。ANSI 转义序列通过 `anser`（打进本包浏览器产物）解析为 React span；光标移动在剥除无显示意义控制符之前先重放进逐行的列缓冲，因为回车与退格**只移动**光标：单是 `100%` 加回车再加 `OK` 显示为 `OK0%`，而 spinner 随重绘写出的 `\x1bK` 会擦掉尾巴，因此 `100%\r\x1b[KOK` 显示为 `OK`。行内擦除的三种参数形式都被遵循，光标按终端列推进（8 列制表位；emoji 与 CJK 占两列；组合标记不占列），SGR 状态按单元格归一化存储，与终端一致，并跨行延续、在行结束时的状态处收束；基础 16 色前景色映射到 `--dsw-*` token，而 256 色板与真彩色值按字面 rgb 透传。输出保持 `white-space: pre` 并支持横向滚动，因此按列对齐的输出保留其对齐而不会软换行；超过 `maxLines`（默认 16）时折叠为头部切片加尾部切片，由展开按钮控制。原理：[Web 终端卡片笔记。

## Read 渲染

`ReadBlock` 将返回的文件窗口渲染为带行号、语法高亮的代码表层：一个粗体路径（或 presenter 提供的标题）横幅加复制控件，其下是内容行，行号槽里是文件自身的行号（窗口化的 read 保留文件本身的编号，因此偏移之后的 read 从大于 1 处起始）。`totalLines` 超过窗口行数时画出 `showing N of M` 提示；超过 `maxLines`（默认 16，与 TerminalBlock 相同的切分算法）时折叠为头部切片加尾部切片，由展开按钮控制。高亮走与 `CodeBlock` 相同的 shiki 路径。原理：Web read 卡片笔记。

## Diff 渲染

`DiffBlock` 将一次文件改动渲染为内联 diff 表层：每个文件一个粗体路径头、删除行（`- `，error token）在新增行（`+ `，success token）之上、同文件第二个 hunk 前一个 `⋯` gap，以及暗色 `└ +A -R · N file(s)` 页脚。各行使用 `white-space: pre` 并横向滚动，因此源码行保留其缩进而不软换行；超过 `maxLines`（默认 16，与 `TerminalBlock` 相同的切分算法）时折叠为头部切片加尾部切片，由展开按钮控制。新建（`oldText: null`）没有删除侧。复制控件写入带前缀的 diff 文本（路径头、`- `/`+ ` 行、gap），使多文件复制保持可归属，并浮在右上角而非占据自己的 banner 行。几何结构与 `CodeBlock`/`TerminalBlock` 一致。原理：Web diff 卡片笔记。

## 搜索结果

`SearchBlock` 渲染一次已完成的搜索，并通过 `kind` 判别，由一个组件处理两种结果。`matches`（grep）将每个文件显示为粗体路径头及其 `lineNumber: line` 行，各文件组均可折叠；`paths`（glob）显示扁平的路径列表。两者都摊平成一个行列表，由高度上限对其做头尾切片（默认 16，与 `TerminalBlock` 相同的切分算法），且都不软换行：较长的匹配行或路径会横向滚动而非折行。当工具截断结果时，banner 摘要会包含截断前的总数（grep 为 `显示 X / 共 N 处匹配 · K 个文件`，glob 为 `显示 X / 共 N 个路径`），使卡片绝不把截断后的结果呈现为完整结果；无论是否触及上限或哪些组处于折叠状态，复制控件都会写入完整的结构化结果。几何结构与 `CodeBlock`/`TerminalBlock` 一致。原理：Web 搜索卡片笔记。

## Web 检索

`WebBlock` 渲染一次已完成的 web 检索，用一个组件绘制 `web` 渲染意图的两种 kind（由 `kind` 判别）。`search` 在有序引用列表上方显示可选的提供方回答（通过 `MarkdownText`）：每个 source 是一个安全外链，以其标题为标签，或以其主机名为标签，当 URL 无法解析或没有主机名（`file:`/`data:` URL）时回退到原始 URL，因此标签绝不为空；其下渲染 snippet 与发布日期。只有 http(s) URL 会成为锚点（设置 `target`/`rel`）——这是 `MarkdownText` 对不受信任链接所用 allowlist 的 http(s) 子集（该 allowlist 还允许 `mailto:`，此处排除）；任何其他 URL 渲染为纯文本。整份列表渲染在一个定高滚动容器里（`max-height: 320px`、`overflow-y: auto`），因此超出该高度的列表在原地纵向滚动，而不是把卡片撑高；`<li value>` 固定每个 source 的引用编号，从 1 起连续，而不依赖 `<ol>` 的隐式计数。当一次 search 合法地返回无 answer 且无 source 时，卡片显示一个明确的空状态提示，而不是空的 `<ol>`（chat 行不呈现原始 result content）。`fetch` 显示一个紧凑摘要：带链接的最终 URL 及其 HTTP 状态。两者都会标记一次被截断的检索。原理：Web result 卡片笔记与来源滚动笔记。

## 模型体验

无。该包在浏览器中渲染纯 React 原子组件；这里没有任何内容进入模型请求。

#### KV Cache 影响

无；该包既不组装也不发送提供方请求。

## 已知限制与暂缓事项

- **流式期间跨边界引用解析被推迟**：定义落在增量冻结边界另一侧的引用式链接或脚注，在回复流式输出期间渲染为字面文本；定稿时的全量解析会将其解析。内联链接以及在同一次解析内完成解析的引用不受影响。
- **Pill 与 Input 没有设计来源**：两个原子组件均自行定义；与其相似的侧边栏搜索字段和视图标签条由消费方组合，不是这些原子组件。
- **StateDot 没有 `Active` 变体**：支持的状态为 done、warning、ongoing 和 error。
- **面向用户的文案经 label props 本地化，默认值为原中文字面量**：这些原子组件是 zero-cordis 的，拿不到 `ctx.locale`，因此 `HoverCard`（`copyLabel`/`copiedLabel`）、`TerminalBlock`（`labels`）、`JsonTree`（`labels`）、`CodeBlock`（`copyLabel`/`copiedLabel`）、`MarkdownText`（`codeLabels`）、`JsonBlock`（`truncatedLabel`）、`ConnectionBanner`（`label`）、`Modal`（`closeLabel`）、`FindBar`（`labels`：查找、替换、计数模板、大小写／全词／正则开关等）和 `RiskConfirmation`（转发的 `closeLabel`）都把文案作为可选 props 接收。已本地化的插件用自己的 `t` 席位传入字典驱动的 label；什么都不传的消费方得到的就是这些默认值。`WebBlock` 尚未跟进这一模式：它的来源列表截断提示与 fetch 截断提示、以及空搜索提示仍是内联中文，待同样的 label-prop 处理。
- **`TerminalBlock` 不是终端模拟器**：它渲染已结束或仍在运行的命令输出，而不是交互式会话：SGR 颜色与属性会被遵循，进度行所用的行内光标移动同样被遵循——回车、退格、行内擦除、制表位与字符宽度。绝对光标定位、清屏与备用屏幕序列会被剥离。基础 16 色中的洋红与青色没有对应 token，保持字面 rgb。
