/** 视频模式的组装契约与随包 Remotion 技能隔离。 */

import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { discoverPresets, readPresetMetadata } from 'coding-agent-presets'
import { loadCordisYaml } from '../../../scripts/cordis-yaml.ts'

const ROOT = fileURLToPath(new URL('../../..', import.meta.url))
const PRESET_ROOT = join(ROOT, 'apps/cli/config/agent-presets')
const VIDEO_DIR = join(PRESET_ROOT, 'video')
const COMPOSITION = join(VIDEO_DIR, 'agent.cordis.yml')
const SKILL_DIR = join(VIDEO_DIR, 'skills', 'remotion-motion-graphics')

interface Entry { id?: unknown; name?: unknown; config?: unknown }

async function entries(path: string): Promise<Entry[]> {
  const document = loadCordisYaml(await readFile(path, 'utf8'))
  if (!Array.isArray(document)) throw new TypeError(`${path} is not a Loader entry array`)
  return document as Entry[]
}

function configOf(entry: Entry): Record<string, unknown> { return (entry.config ?? {}) as Record<string, unknown> }

describe('video preset discovery', () => {
  it('is supplied by the shipped root and publishes unique metadata', async () => {
    const presets = await discoverPresets([{ path: PRESET_ROOT, trust: 'system' }])
    const video = presets.find(preset => preset.id === 'video')
    expect(video).toMatchObject({ id: 'video', trust: 'system' })
    expect(video?.broken).toBeUndefined()
    const metadata = await readPresetMetadata(VIDEO_DIR)
    expect(metadata.name).toBe('视频模式')
    expect(metadata.description).toContain('素材')
    expect(metadata.description).toContain('Git 提交')
    expect(metadata.order).toBe(13)
  })
})

describe('video preset skill boundary', () => {
  it('discovers one local skill root and keeps the Remotion skill complete', async () => {
    const rows = await entries(COMPOSITION)
    const filesystem = rows.find(row => row.name === 'coding-skill-filesystem')
    const dirs = configOf(filesystem!).customSkillDirs as { __jsExpr?: string }[]
    expect(dirs).toHaveLength(1)
    expect(dirs[0]?.__jsExpr).toContain('new URL(\'skills/\', baseUrl)')

    const skill = await readFile(join(SKILL_DIR, 'SKILL.md'), 'utf8')
    expect(skill).toContain('name: remotion-motion-graphics')
    expect(skill).toContain('Render, extract frames, LOOK at them')
    expect(await readFile(join(SKILL_DIR, 'references', 'motion-patterns.md'), 'utf8')).toContain('Background mesh')
    expect(await readFile(join(SKILL_DIR, 'references', 'design-rules.md'), 'utf8')).toContain('PRE-DELIVERY CHECKLIST')
    expect(await readFile(join(SKILL_DIR, 'assets', 'theme.ts'), 'utf8')).toContain('export const theme')
  })

  it('does not expose the local skill directory to other presets or host bundles', async () => {
    const dirs = await readdir(PRESET_ROOT, { withFileTypes: true })
    for (const preset of dirs.filter(entry => entry.isDirectory() && entry.name !== 'video')) {
      const source = await readFile(join(PRESET_ROOT, preset.name, 'agent.cordis.yml'), 'utf8')
      expect(source, preset.name).not.toContain('agent-presets/video')
    }
    for (const bundle of ['base', 'web-app']) {
      const source = await readFile(join(ROOT, 'packages/bundle', bundle, 'cordis.patch.yml'), 'utf8')
      expect(source, bundle).not.toContain('agent-presets/video')
    }
  })
})

describe('video persona', () => {
  it('requires the render and frame inspection loop', async () => {
    const persona = (await entries(COMPOSITION)).find(row => row.id === 'persona')
    const text = String(configOf(persona!).text)
    expect(text).toContain('`remotion-motion-graphics`')
    expect(text).toContain('实际 render')
    expect(text).toContain('read_image')
    expect(text).toContain('不要把视频项目依赖安装到 Coding 本身')
  })

  it('binds inputs to workspace or managed files and keeps generated output out of commits', async () => {
    const persona = (await entries(COMPOSITION)).find(row => row.id === 'persona')
    const text = String(configOf(persona!).text)
    expect(text).toContain('~/.coding/files')
    expect(text).toContain('当前工作区')
    expect(text).toContain('不参与当前工作区 Git 仓库的 commit')
    expect(text).toContain('~/.coding/files/videos/')

    const skill = await readFile(join(SKILL_DIR, 'SKILL.md'), 'utf8')
    expect(skill).toContain('~/.coding/files/videos/<name>/')
    expect(skill).toContain('Generated project files,\ncaches, rendered frames and the final video never enter workspace commits')
  })
})
