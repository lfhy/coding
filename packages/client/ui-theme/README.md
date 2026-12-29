# coding-client-ui-theme

主题插件：基于 `--dsw-*` token 的基础样式表（静态尺度 + 别名语义层）、ThemeRuntime，以及设置里的「主题外观」页面。该服务拥有实时的外观选择（`light`／`dark`／`system` 或任一内置主题 id），把 `system` 与声明 `auto` 的主题通过 `prefers-color-scheme` 解析成具体明暗，并发布不可变的 `ThemeSnapshot`，通过 `theme/change` 事件通知变化；它绝不接触 DOM：ui-layout 的呈现器会应用解析后的快照（`html { color-scheme }`、`body[data-ds-dark-theme]`，以及主题的别名 token 内联变量）。

七套内置主题随包提供，全部声明 `auto`：浅色与深色各一套令牌，跟随系统配色；选择只写进 `ui-theme` 设置分节的 `preference`，重启后仍是同一套。远程浏览器没有特权设置通道，它的切换只留在进程内。

## 内置主题目录

`src/themes/data/` 是两个 MIT 来源的移植层，随包内置，不需要再装插件：

| 来源 | 套数 | 说明 |
| --- | --- | --- |
| [dsh-joi-channel-theme](https://github.com/tpmoonchefryan/dsh-joi-channel-theme)「轴伊」 | 2 | 双衣装配色，各自提供浅色/深色两套令牌、点阵／方格纸底纹与界面截图。 |
| [dsh-Go](https://github.com/ccch1mneyyy/dsh-Go)「纸墨书卷／竹韵青瓷／极夜终端／落樱手账／琥珀咖啡馆」 | 5 | 上游只给锚点色（画布渐变两端、正文、品牌、气泡、代码底），`catalog.ts` 按 19 级中性阶插值推导出本项目令牌；每套带自己的标识字形。 |

来源、移植范围与逐项差异见 [NOTICE.md](NOTICE.md)。

`src/themes/catalog.ts` 在模块加载时构建一次目录：轴伊直接用上游令牌，dsh-Go 由 `themes/mix.ts` 的混色插值推导；`themes/thumbnails.generated.ts` 把 `themes/thumbnails/` 的截图内联成 data URL（客户端插件只对外提供 `client.js`，同目录图片取不到），换图后运行 `pnpm --filter coding-client-ui-theme gen:thumbnails`，不要手改生成物。`client/theme-entries.ts` 把目录与缩略图合并成页面条目——宿主首屏引导只读目录，不背图片。

## 主题外观页面

页面注册进 `settings.section`（id `appearance`），由主题特征自己拥有：

- **基础外观**：跟随系统、浅色、深色三块选择，只切换明暗偏好，不改主题——亮暗是独立于主题的功能；外壳窄导航底部的太阳／月亮按钮走同一套三档切换。
- **主题列表**：默认主题（不覆盖任何令牌）排在最前，其后按来源分组列出 7 套内置主题。有截图的（轴伊）显示界面截图，其余显示底色 + 强调色 + 标识字形；点一行立即切换，当前主题标「使用中」。
- **底纹**：主题声明 `backdrop` 时，画布令牌被稀释到 88%，呈现器把 `--dsh-theme-backdrop`／`-size`／`-canvas` 写到根元素，`src/styles/backdrop.css` 把纹理铺在 body、外壳、内层框架与会话列上——只在最外层画会被逐层不透明底色盖住。侧栏填充、卡片与菜单保持不透明，侧栏文字不会压在纹理上。工具行图标用的是 `--dsw-alias-state-business-primary`，随主题品牌色一起变。

## 引导与首帧

当主机组合包含 HTTP 服务器时，主机侧紧接 `<body>` 起始标签注入同步引导代码。每份 index 响应会嵌入当前持久化的选择；内置偏好照旧解析，主题 id 按它声明的明暗把两套画布底色都交给脚本，由脚本在系统配色解析后先铺一层，避免插件加载前闪一帧错的配色。不含 HTTP 服务器的组合不受影响，插件树激活后 ThemeRuntime 与 ui-layout 仍分别是客户端状态和后续 DOM 更新的权威来源。

## 窄导航入口

外层窄导航底部的主题入口按钮由 [ui-layout](../ui-layout/README.md) 渲染（图标跟随生效明暗），点击调用 `ctx.settingsPanel.open('appearance')` 直达本页；本包不声明导航座位，避免与布局包形成引用环。

## 样式表

`src/styles/` 下有六张样式表，由 ui-theme 的动态客户端 entry 依次导入：`base.css`、`design-platform.css`、`scrollbar.css`、`gradient-shadow-text.css`、`shiki.css` 与 `xterm.css`。[`xterm.css`](src/styles/xterm.css) 统一提供底栏、右侧工作台和独立终端页的辅助元素、测量元素、视口与选区布局。光标使用[终端显示设置](../ui-primitives/README.md#终端输出)根据所在单元格计算的颜色。系统启用「减少动态效果」时，光标停止闪烁。该样式表还定义了宽 4px 的终端滚动条。滑块平时透明，指针落在终端上或悬停滑块时才用 `--dsh-scrollbar-*` 上色，并且只走 `::-webkit-scrollbar` 伪元素路径（同时声明标准属性会让 Chromium 丢弃这些规则）；它用 `--dsw-*` token 决定背景与文字色，随主题切换自动生效。客户端 bundle 将其编译并注入为插件持有的全局样式，因此卸载与 HMR 会随 ui-theme 一同移除这些样式，而不会把主题 CSS 留在静态 Web 外壳中。`scrollbar.css` 是 `--dsw-alias-scrollbar-*` token 的唯一消费方，必须排在声明这些 token 的 `design-platform.css` 之后。

输入栏推理强度控件所需的明暗表面、轨道、滑块、逐档文字与填充颜色、蓝紫渐变和星点由本包的 `--dsw-specific-reasoning-*` 与 `--dsw-linear-reasoning-*` token 持有；模型选择面板继续使用普通菜单 token。

菜单和锚定面板共用 [基础样式](src/styles/base.css) 的标准时长 `--ds-transition-duration` 和缓出曲线 `--ds-ease-out`。是否启用过渡由 [`PopupFade`](../ui-primitives/README.md) 根据系统动态效果偏好决定。

滚动条重新绑定约定：`scrollbar.css` 在 `body` 上把 `--dsh-scrollbar-thumb` 与 `--dsh-scrollbar-thumb-hover` 绑定到 l1（基础表面）token，两条渲染路径都读取这一组变量。高层级表面（菜单、浮层、对话框）在自己的容器上设置 `--dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2)` 与 `--dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2)`；一次重新绑定即可为引擎实际走的那条路径换色。这组变量的另一个合法目标是 `transparent`，即完全不绘制滑块——[ui-sidebar](../ui-sidebar/README.md) 在指针不在栏内时就这样重新绑定自己的列。绑回 l1 那组不算重新绑定，它只是重述基础表面的默认值。`--dsh-scrollbar-width` 镜像 WebKit 滚动条的布局宽度，供需要与占布局宽度的滚动条对齐的表面使用——[ui-conversation](../ui-conversation/README.md) 用它作为覆盖 composer 座位 `right` 偏移——scrollbar-styles 规格把它与镜像规则及消费者配对检查。

两条路径在构造上互斥。`scrollbar-width`／`scrollbar-color` 写在 `@supports not selector(::-webkit-scrollbar)` 之内，因为这两个属性中的任一个只要取非 `auto` 值，Chromium 与 Safari 就会丢弃该元素上的全部 `::-webkit-scrollbar*` 规则，`::-webkit-scrollbar-thumb:hover` 也在其中——若无条件地同时声明，`--dsh-scrollbar-thumb-hover` 在任何引擎上都不会被渲染。因此 Firefox 走标准属性，WebKit 系引擎走伪元素，hover token 只经由伪元素路径渲染。相关原理与实测计算值见滚动条 设计记录。

## 模型体验

无。主题服务管理浏览器外观；这里没有任何内容进入模型请求。

#### KV Cache 影响

无；该包既不组装也不发送提供方请求。

## 已知限制与暂缓事项

- **主题是表层，不是产品**：注册主题意味着覆盖同名别名变量；目前不会验证一组覆盖是否完整——内置主题的配色靠人工核对，没有自动对比度断言。
- **token 样式表是颜色值的唯一权威来源**：会有意不补入 cssdesign 中缺失的值（例如设计中的 #4176E6 标签页蓝色）；一律采用最接近的语义 token。设计负责人批准的新增值是例外：须在同一变更中以一个静态尺度层级与一个语义别名的形式进入（`--dsw-static-blue-900` / `--dsw-alias-label-primary-bluish`）。
- **上游能力有取舍**：dsh-dream-skin 的必应每日壁纸、本地文件夹轮换（需要宿主侧读盘）与轴伊的角色立绘装饰层未移植；OpenCode 调色板的 4 套 desktop-2.0 主题使用另一套 schema，也未收录。壁纸、强调色与玻璃材质这一层已随重写移除。
- **远程浏览器不持久化**：设置 RPC 只对回环地址开放，远程会话里的主题切换只在进程内有效。
