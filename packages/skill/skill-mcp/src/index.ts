/** 随包提供的 MCP 配置技能，仅登记一份可按需加载的 Markdown 正文。 */

import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type {} from 'coding-fs'
import {
  BUNDLED_SKILL_RANK, internalSkillPath, internalSkillResourceBase,
  type SkillCandidate, type SkillDefinition, type SkillProvider,
} from 'coding-skill'

const PROVIDER = 'mcp'
const PACKAGE = 'coding-skill-mcp'
const ASSETS = fileURLToPath(new URL('../assets/', import.meta.url))
const RESOURCE = internalSkillResourceBase(PACKAGE)
const PATH = internalSkillPath(PACKAGE)
const BODY = new URL('../assets/mcp.md', import.meta.url)
const CANDIDATE: SkillCandidate = {
  name: 'mcp',
  description: '配置和排查 MCP 连接时使用：选择 STDIO 或 Streamable HTTP，导入 mcpServers JSON，安全保存标头和环境变量，并确认工具已注册。',
  invocation: { modelInvocable: true, userInvocable: true },
  provider: PROVIDER,
  source: 'bundled',
  resourceBase: RESOURCE,
  rank: BUNDLED_SKILL_RANK,
  locator: BODY,
}
const provider: SkillProvider = {
  name: PROVIDER,
  list: () => Promise.resolve([CANDIDATE]),
  async get(): Promise<SkillDefinition> {
    return { ...CANDIDATE, content: await readFile(BODY, 'utf8') }
  },
}

export const name = 'skill-mcp'
export const inject = ['skills', 'fs']

/** 注册 MCP 技能和资源路径别名。 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.fs.registerPathAlias(PATH, ASSETS))
  ctx.skills.registerProvider(() => provider)
}
