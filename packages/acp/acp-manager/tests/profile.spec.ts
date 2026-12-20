/** 用临时配置验证 CLI 进程的目录选择、登录隔离与后台写入边界。 */
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseProfile, profileEnvironment, profilePaths } from '../src/profile.ts'
import type { AcpChannelOptions } from '../src/types.ts'

let root: string
const codex = { program: 'codex', profile: { kind: 'isolated' }, source: 'system' } as const
const opencode = { program: 'opencode', profile: { kind: 'isolated' }, source: 'managed' } as const

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'coding-acp-config-')))
  vi.stubEnv('HOME', root)
  vi.stubEnv('XDG_DATA_HOME', join(root, 'local-data'))
  vi.stubEnv('XDG_CONFIG_HOME', join(root, 'local-config'))
  vi.stubEnv('OPENCODE_CONFIG', undefined)
  vi.stubEnv('OPENCODE_CONFIG_DIR', undefined)
  vi.stubEnv('OPENCODE_DB', '/parent/db')
  vi.stubEnv('OPENCODE_CONFIG_CONTENT', 'parent-config')
  vi.stubEnv('CODEX_HOME', '/parent/codex')
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

describe('ACP 本机配置目录', () => {
  it('拒绝携带命令、额外环境、相对路径或伪造独立目录的请求', () => {
    for (const input of [null, {}, { kind: 'default', argv: ['bad'] }, { kind: 'isolated', directory: '/override' },
      { kind: 'directory', directory: '/local', env: {} }, ...['', '.', '/', '/x/../a', '/x\nb', 'relative']
        .map(directory => ({ kind: 'directory', directory }))]) {
      expect(parseProfile(input)).toBeUndefined()
    }
  })

  it('创建两个私有目录，重复准备、切换程序来源和加载登录信息都不会覆盖已有配置', async () => {
    const first = await profilePaths(root, 'codex', codex.profile)
    const second = await profilePaths(root, 'opencode', opencode.profile)
    const file = join(first.directory, 'config.toml')
    expect(first.directory).not.toEqual(second.directory)
    expect((await lstat(first.directory)).mode & 0o777).toBe(0o700)
    expect((await lstat(file)).mode & 0o777).toBe(0o600)
    expect(await readFile(file, 'utf8')).toContain('cli_auth_credentials_store = "file"')
    await writeFile(file, 'model = "local"\n')
    await writeFile(join(first.directory, 'auth.json'), 'private-credentials')
    expect((await profileEnvironment(root, { ...codex, source: 'managed' })).CODEX_HOME).toBe(first.directory)
    expect((await profileEnvironment(root, codex)).CODEX_HOME).toBe(first.directory)
    expect(await readFile(file, 'utf8')).toBe('model = "local"\n')
    expect(await readFile(join(first.directory, 'auth.json'), 'utf8')).toBe('private-credentials')
    const env = await profileEnvironment(root, opencode)
    expect(env.OPENCODE_CONFIG).toBe(join(second.directory, 'opencode.json'))
    expect(env.XDG_DATA_HOME).toBe(second.dataHome)
    expect(env.XDG_DATA_HOME).not.toBe(process.env.XDG_DATA_HOME)
    expect(JSON.stringify(env)).not.toContain('private-credentials')
  })

  it('用户配置使用本机登录库，OpenCode 不在项目或用户插件目录中安装依赖', async () => {
    const profile = { kind: 'default' } as const
    const dir = join(root, 'local-config', 'opencode')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'opencode.jsonc'), '{}')
    await writeFile(join(dir, 'opencode.json'), '{}')
    const env = await profileEnvironment(root, { ...opencode, profile })
    expect(env.XDG_DATA_HOME).toBe(join(root, 'local-data'))
    expect(env.OPENCODE_CONFIG).toBe(join(dir, 'opencode.jsonc'))
    expect(env.OPENCODE_DISABLE_PROJECT_CONFIG).toBe('1')
    expect(env.OPENCODE_DISABLE_AUTOUPDATE).toBe('1')
    expect(env.OPENCODE_DB).toBeUndefined()
    expect(env.CODEX_HOME).toBeUndefined()
    expect(env.OPENCODE_CONFIG_CONTENT).not.toContain('parent-config')
    expect(env.OPENCODE_SERVER_PASSWORD).toHaveLength(64)
    expect(env.OPENCODE_SERVER_PASSWORD).not.toBe((await profileEnvironment(root, opencode)).OPENCODE_SERVER_PASSWORD)
    const readOnly = join(env.XDG_CONFIG_HOME!, 'opencode')
    expect((await lstat(readOnly)).mode & 0o222).toBe(0)
    await chmod(readOnly, 0o700)
    await expect(profileEnvironment(root, { ...opencode, profile })).rejects.toThrow('只读')
    const user = await profileEnvironment(root, { ...codex, profile })
    expect(Object.hasOwn(user, 'CODEX_HOME')).toBe(false)
  })

  it('已有目录按路径隔离 OpenCode 数据，且拒绝组可写、符号链接和缺失配置的目录', async () => {
    const directory = join(root, 'custom')
    await mkdir(directory, { mode: 0o700 })
    const options: AcpChannelOptions = { ...opencode, profile: { kind: 'directory', directory } }
    await expect(profileEnvironment(root, options)).rejects.toThrow('缺少')
    await expect(profileEnvironment(root, { ...codex, profile: options.profile })).rejects.toThrow('缺少')
    const config = join(directory, 'opencode.json')
    await writeFile(config, '{}')
    const env = await profileEnvironment(root, options)
    const paths = await profilePaths(root, 'opencode', options.profile)
    expect(env.OPENCODE_CONFIG).toEqual(config)
    expect(env.XDG_DATA_HOME).toEqual(paths.dataHome)
    expect(env.XDG_DATA_HOME).not.toBe(process.env.XDG_DATA_HOME)
    expect(env.XDG_DATA_HOME).not.toBe((await profileEnvironment(root, opencode)).XDG_DATA_HOME)
    await chmod(config, 0o666)
    await expect(profileEnvironment(root, options)).rejects.toThrow('配置文件无效')
    await chmod(config, 0o600)
    const alias = join(root, 'alias')
    await symlink(directory, alias)
    await expect(profileEnvironment(root, { ...opencode, profile: { kind: 'directory', directory: alias } })).rejects.toThrow()
    await chmod(directory, 0o777)
    await expect(profileEnvironment(root, options)).rejects.toThrow()
  })
})
