# skill/：skill（技能）能力家族

本家族发现可复用的 agent（智能体）指令，并通过与提供方无关的目录和 loader 将其公开给模型。

| 包 | 职责 | ctx 键 |
|---|---|---|
| [`skill/`](skill/README.md) | 定义 skill 提供方注册和查找 | `ctx.skills` |
| [`skill-badge/`](skill-badge/README.md) | 贡献可选的内置 dsh 徽章 skill | 注册到 `ctx.skills` |
| [`skill-browser-use/`](skill-browser-use/README.md) | 为浏览器工具提供内置操作指引 | 注册到 `ctx.skills` |
| [`skill-filesystem/`](skill-filesystem/README.md) | 从本地文件系统发现 skill | 注册到 `ctx.skills` |
| [`skill-frontend-development/`](skill-frontend-development/README.md) | 为前端实现提供信息架构与视觉层级、技术栈与组件复用、图标、列表滚动与加载、CSS 动效配方、可见文案边界、StyleKit 具名视觉方向流程和浏览器验收指引 | 注册到 `ctx.skills` |
| [`skill-note-export/`](skill-note-export/README.md) | 把笔记导出成 Word、PDF 或图片，产物落到用户主目录，先用 pandoc 再走无头 Chrome | 注册到 `ctx.skills` |
| [`skill-go-backend/`](skill-go-backend/README.md) | 为 Go 服务端实现提供布局、`core/consts` 常量边界、布尔值表示、前端 `web/` 经 `go:embed` 内嵌、HTTP、context 与并发、错误、数据访问和交付验证的默认约定 | 注册到 `ctx.skills` |
| [`skill-project-init/`](skill-project-init/README.md) | 新项目先找现成模板与同类仓库当地基，再建立本地仓库与基线提交，让每一步改动可回滚，并为 Go 项目建立 `core/consts` 与统一布尔表示 | 注册到 `ctx.skills` |
| [`tool-skill/`](tool-skill/README.md) | 发布 skill 目录和面向模型的 loader | 注册到 `ctx.tools` |

该能力位于核心控制主干之外，可以使用本地、嵌入式或远程提供方，而无需更改面向模型的约定。

子系统参考——发现优先级、目录快照、`skill` 加载器——见 [docs/subsystems/skills.md](../../docs/subsystems/skills.md)。
