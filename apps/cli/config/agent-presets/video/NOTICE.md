# 视频模式：资料来源与许可

## claude-remotion-skill

- 上游：https://github.com/haidrrrry/claude-remotion-skill （MIT，Copyright (c) 2025 haidrrrry）。本项目固定采用 commit `f76b998b8835f4f5a89e2485b531497dffc0c407` 的 `remotion-motion-graphics` 技能目录。
- 随视频模式分发的 `skills/remotion-motion-graphics/` 保留上游技能目录结构：`SKILL.md`、`references/design-rules.md`、`references/motion-patterns.md` 与 `assets/theme.ts`。技能内容按需加载，不把 Remotion 或其依赖安装进 Coding 客户端。
- 上游仓库的示例工程、演示视频、构建脚本和 `.skill` 打包文件未随项目分发；视频工程由用户指定目录并用自身依赖安装，默认生成在 `~/.coding/files/videos/` 下，不进入工作区 Git 提交。

## 与本仓其它部分的关系

- `agent.cordis.yml` 只在视频会话的 agent 作用域注册 `customSkillDirs`，其它模式和宿主组合不会发现该技能目录。
- 视频模式复用标准模式的文件、Shell、浏览器、计划、协作和 Code Mode 工具；“视频模式”只是会话提示词和随包技能的额外约束，不提供独立的剪辑入口或 Remotion 运行时服务。

## MIT License

上游许可证文本保存在 `skills/remotion-motion-graphics/LICENSE`，并可从上游固定 commit 的 [LICENSE](https://github.com/haidrrrry/claude-remotion-skill/blob/f76b998b8835f4f5a89e2485b531497dffc0c407/LICENSE) 核对。
