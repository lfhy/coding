/**
 * `project-init` 技能包的注册、加载与卸载契约。
 *
 * 固定正文按关键动作断言：目录描述可以改写，但「新项目先找现成地基、再建可回滚基线、
 * 然后才动业务代码」这条操作顺序是技能存在的理由，正文丢了它，加载到的就只是泛泛的项目建议。
 * 因此模板搜索的条件与优先级、模板落地方式、后端按分层技能搭，都按稳定短语钉住。
 */

import { readFile } from 'node:fs/promises'
import { Context } from '@deepseek-ai/cordis'
import { FsRegistry } from 'coding-fs'
import { describe, expect, it } from 'vitest'
import SkillRegistry, { renderSkillContent } from 'coding-skill'
import * as SkillProjectInit from 'coding-skill-project-init'

const bodyUrl = new URL('../assets/project-init.md', import.meta.url)
const resourcePrefix = '${INTERNAL_SKILL_DIR}/coding-skill-project-init'
const description = '在新建项目（含 AI 对话／Agent 页面）、空目录或需要让改动可回滚时使用：已在 Git 工作区就不重复初始化；新项目且有联网时先在 GitHub 按优先级找 template 或同类开源仓库（如 vben、shadcn-admin、assistant-ui、Cherry Studio）当地基，对话页面直接接成熟实现不重写；前端进 Go 工程的 web 目录并由 go:embed 提供、后端按分层技能自己搭，Go 项目的业务常量集中到 core/consts 并统一布尔表示；未初始化就 git init、写 .gitignore、逐条确认后建基线提交，新项目还要编写 README、AGENTS.md、启停脚本和 Makefile。之后每一步改动都小步验证并本地提交。'

describe('bundled project-init skill', () => {
  it('registers, loads, and unregisters its published instructions', async () => {
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    // 内置技能的展示路径是虚拟前缀，插件挂载时把它注册到文件系统。
    await ctx.plugin(FsRegistry)
    const fiber = await ctx.plugin(SkillProjectInit)
    try {
      // 插件挂载时把虚拟前缀登记到文件系统，模型之后才能按前缀读到资产。
      expect(ctx.fs.pathAliasPrefixes).toEqual([resourcePrefix])
      expect(await ctx.skills.list()).toEqual([{
        name: 'project-init',
        description,
        invocation: { modelInvocable: true, userInvocable: true },
        provider: 'project-init',
        source: 'bundled',
        resourceBase: { kind: 'alias', path: resourcePrefix },
        // 目录顺序：新项目先定地基，所以这条技能排在默认 0 的随包技能之前。
        order: -20,
      }])
      const loaded = await ctx.skills.get('project-init')
      if (loaded === undefined) throw new Error('bundled project-init skill is unavailable')
      expect(loaded.content).toBe(await readFile(bodyUrl, 'utf8'))
      expect(renderSkillContent(loaded)).toContain('<skill_instructions>')
      // 先判断现状、再初始化、最后建基线提交——这是技能的核心顺序。
      expect(loaded.content).toContain('git rev-parse --show-toplevel')
      expect(loaded.content).toContain('git init -b main')
      expect(loaded.content).toContain('git add <path>')
      expect(loaded.content).toContain('不要 `git add .`')
      expect(loaded.content).toContain('git config --get user.name')
      expect(loaded.content).toContain('git config --get user.email')
      expect(loaded.content).toContain('git var GIT_AUTHOR_IDENT')
      expect(loaded.content).toContain('git var GIT_COMMITTER_IDENT')
      expect(loaded.content).toContain('未经授权不得覆盖已有身份配置')
      expect(loaded.content).toContain('先向用户询问真实姓名、邮箱及配置范围（当前仓库或全局）')
      expect(loaded.content).toContain('取得明确答复后帮用户补齐或按授权修正配置')
      expect(loaded.content).toContain('等待答复时保留待提交改动')
      expect(loaded.content).toContain('按「建立基线」第 4 步核对当前生效身份')
      // 新项目在有联网且未要求从零开发时先找现成地基：模板优先，其次是同类项目参考。
      expect(loaded.content).toContain('web_search')
      expect(loaded.content).toContain('完全从 0 开发')
      expect(loaded.content).toContain('template 仓库优先')
      expect(loaded.content).toContain('vue-vben-admin')
      expect(loaded.content).toContain('shadcn-admin')
      // 对话／Agent 页面按成熟实现走：模板、同类项目与「不重写基础件」的规则都要在正文里。
      expect(loaded.content).toContain('vercel/ai-chatbot')
      expect(loaded.content).toContain('heroui-inc/heroui')
      expect(loaded.content).toContain('assistant-ui/assistant-ui')
      expect(loaded.content).toContain('deepseek-ai/deepseek-harness')
      expect(loaded.content).toContain('不要自己再写一遍')
      expect(loaded.content).toContain('AGPL-3.0')
      // 模板不是照布局重写：在落地的那份真实代码上改，否则会丢掉模板已处理的边界与时序。
      expect(loaded.content).toContain('就在这份真实代码上改')
      expect(loaded.content).toContain('另建一套「差不多」的实现')
      // 直连 GitHub 不通时走镜像前缀；degit 不认镜像，来源仍写 github.com。
      expect(loaded.content).toContain('https://gh-proxy.com/https://github.com/')
      expect(loaded.content).toContain('UNSUPPORTED_HOST')
      expect(loaded.content).toContain('不写镜像地址')
      // 配置走 TOML + lfhy/flag 统一解析；环境变量不作主入口，有页面就必须有系统设置页。
      expect(loaded.content).toContain('0 配置启动')
      expect(loaded.content).toContain('github.com/lfhy/flag')
      expect(loaded.content).toContain('fs.Var(&flag.FlagVar{...})')
      expect(loaded.content).toContain('[go-cli-config](../../../../.agents/skills/go-cli-config/SKILL.md)，不要每次重新调研')
      expect(loaded.content).toContain('不先对根调用 `Parse`')
      expect(loaded.content).toContain('命令行 > 环境变量 > 配置文件 > 默认值')
      expect(loaded.content).toContain('系统设置页面')
      expect(loaded.content).toContain('不要让他手动编辑文件')
      // 陌生领域迁入项目级 skill；分层 AGENTS.md 与代码地图机制必须保留。
      expect(loaded.content).toContain('.agents/skills/<kebab-name>/SKILL.md')
      expect(loaded.content).toContain('每个服务层／子系统目录有自己的 `AGENTS.md`')
      // 单独检查要交给下一次会话的根文件片段，避免只在初始化过程里要求逐步提交。
      const guide = loaded.content.split('## 分层的 AGENTS.md 与代码地图')[1]?.split('## 建立基线')[0]
      const snippet = guide?.split('```markdown\n')[1]?.split('\n```')[0]
      expect(snippet, '根 AGENTS.md 应有可直接写入的提交约定').toBeDefined()
      expect(snippet).toContain('一步一 commit')
      expect(snippet).toContain('验证通过后立即创建一个本地提交')
      expect(snippet).toContain('只暂存本步相关改动')
      expect(snippet).toContain('用户明确要求不提交')
      const acceptance = loaded.content.split('## 验收')[1]
      expect(acceptance).toContain('根 `AGENTS.md` 中的「一步一 commit」')
      // 文件必须列入初始化交付清单，对应的 make 命令也要进入实际验收。
      const files = loaded.content.split('## 新项目的最小文件')[1]?.split('## 不要做的')[0]
      expect(files).toContain('`Makefile`')
      for (const action of ['start', 'status', 'restart', 'stop']) {
        expect(files).toContain(`\`${action}.sh\``)
        expect(acceptance).toContain(`\`make ${action}\``)
      }
      expect(loaded.content).toContain('`.PHONY`')
      expect(loaded.content).toContain('不能仅凭 PID、端口或进程名终止进程')
      expect(loaded.content).toContain('docs/codemap/README.md')
      expect(loaded.content).toContain('npx degit')
      // 前端进 Go 工程的 web/ 并由 go:embed 提供；后端不用模板定型，按分层技能搭。
      expect(loaded.content).toContain('go-backend')
      expect(loaded.content).toContain('`core/<domain>/`')
      expect(loaded.content).toContain('新项目不建 `internal/`')
      expect(loaded.content).toContain('`web/dist`')
      expect(loaded.content).toContain('go:embed')
      expect(loaded.content).toContain('npm --prefix web run build')
      expect(loaded.content).toContain('core/consts/')
      expect(loaded.content).toContain('0`／`1` 与 `true`／`false`')
      expect(loaded.content).toContain('领域模型和内部接口仍保持 `bool`')
      // 回滚的目的与代价必须写在正文里，否则模型只会把它当成一次性的项目初始化清单。
      expect(loaded.content).toContain('回退的锚点')
      expect(loaded.content).toContain('不在工作目录之外初始化仓库')
      expect(loaded.content).toContain('任何改动都无法回滚')
    } finally {
      await fiber.dispose()
    }
    expect(await ctx.skills.list()).toEqual([])
  })
})
