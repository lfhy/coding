# 内置主题来源说明

`src/themes/data/` 下的主题数据来自两个 MIT 许可的开源项目。本文件记录来源、版本、许可与逐项差异，方便日后同步上游。

## dsh-joi-channel-theme（轴伊）

- 仓库：<https://github.com/tpmoonchefryan/dsh-joi-channel-theme>
- 版本：0.1.14（提交 `5879e04fbc75`，2026-10-11）
- 许可：MIT，版权所有 tpmoonchefryan。角色素材另有 [LICENSE-ASSETS.md](https://github.com/tpmoonchefryan/dsh-joi-channel-theme/blob/main/LICENSE-ASSETS.md)，本仓库未收录任何角色图片。
- 移植内容：`design/baseline-4q.json` 里的 19 级中性色阶、44 条语义别名映射、shiki 语法色、底纹（点阵／方格纸）定义，以及两套界面截图（`src/themes/thumbnails/`，640px 宽 JPEG）。
- 改造：
  - 衣装从「覆盖层」变成「跟随明暗的主题」：注册时给出浅色与深色两套令牌。
  - 底纹成为主题自带的背景层：`background` 简写按 180px 瓦片平铺，主题激活时画布与侧栏底色按比例稀释，纹理透出来。
  - 插件私有的角色变量（`--joi-*`：logo 图、气泡文字色、描边、立绘边缘光等）未移植——它们依赖角色立绘与自定义装饰层。

## dsh-Go（纸墨书卷、竹韵青瓷、极夜终端、落樱手账、琥珀咖啡馆）

- 仓库：<https://github.com/ccch1mneyyy/dsh-Go>
- 许可：MIT，版权所有 dsh-Go contributors
- 来源：`app/lib/themes/theme_pack.dart` 的五套内置 `ThemePack`——种子色、画布渐变两端、正文／次级正文、气泡、代码块与语法高亮色，以及各自的 hero 字形（墨／竹／>_／樱／咖）。
- 改造：
  - dsh-Go 是 Flutter 客户端，主题用「种子色 + 画布渐变 + 少量语义色覆盖 + 材质预设」描述；这里只取配色锚点，在 `src/themes/catalog.ts` 里按中性阶插值推导出项目的 `--dsw-*` 令牌（背景层、描边、标签、品牌、按钮、侧栏、气泡、代码块与 shiki 语法色）。
  - 画布两端与顶部柔光合成主题自带的底纹（`radial-gradient` + `linear-gradient`）。
  - 未移植：排版（阅读／标题字体、行高、字距）、组件形状与气泡切角、毛玻璃与光晕参数、空状态文案与建议卡布局、四种应用图标与三种功能图标风格——这些是上游 Flutter 端专有的呈现能力，本项目的图标由 `ui-icons` 统一持有。
