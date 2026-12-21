/** 本机 CLI 的配置选择与启动环境。应用不解析或复制任何 CLI 登录凭据。 */
import { createHash, randomBytes } from 'node:crypto'
import { lstat, mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { ensureInstallRoot, pathIsSafe, privateDirectory } from './storage.ts'
import type { AcpChannelOptions, AcpManagedProgram, AcpProfile } from './types.ts'

/**
 * 校验管理请求和持久文件中的配置选择。独立配置的路径只由 Host 产生。
 * @param value 跨边界的配置对象。
 * @returns 合法的配置选择，不合规时为空。
 */
export function parseProfile(value: unknown): AcpProfile | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const { kind, directory } = value as Record<string, unknown>
  const size = Object.keys(value).length
  if (kind === 'default' || kind === 'isolated') return size === 1 ? { kind } : undefined
  if (size !== 2 || kind !== 'directory' || typeof directory !== 'string' || !directory.isWellFormed()
    || directory.trim() !== directory || Buffer.byteLength(directory) > 4096 || !pathIsSafe(directory)
    || /[\u0000-\u001f\u007f]/u.test(directory)) return undefined
  return { kind, directory }
}

/**
 * 校验连接、登录及登录状态查询共用的程序和配置选择。
 * @param value 浏览器提交的未知 JSON。
 * @returns 合法的选择，省略配置时沿用用户默认配置。
 */
export function parseChannelOptions(value: unknown): AcpChannelOptions | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const body = value as Record<string, unknown>
  if (Object.keys(body).some(key => !['program', 'source', 'profile'].includes(key))
    || (body.program !== 'codex' && body.program !== 'opencode')
    || (body.source !== 'system' && body.source !== 'managed')) return undefined
  const profile = parseProfile(body.profile === undefined ? { kind: 'default' } : body.profile)
  return profile ? { program: body.program, source: body.source, profile } : undefined
}

/**
 * 配置切换不复用旧线程，同一目录再次连接可恢复原来的会话。
 * @param profile 已校验的配置选择。
 * @returns 不含路径的稳定后缀。默认配置沿用已有渠道标识。
 */
export function profileSuffix(profile: AcpProfile): string {
  if (profile.kind === 'default') return ''
  if (profile.kind === 'isolated') return '-isolated'
  return '-dir-' + createHash('sha256').update(profile.directory).digest('hex').slice(0, 32)
}

async function fileExists(path: string, owned: boolean): Promise<boolean> {
  try {
    const stat = await lstat(path)
    if (!owned && stat.isSymbolicLink()) return true
    if (!stat.isFile() || (owned && ((stat.mode & 0o022) !== 0
      || (typeof process.getuid === 'function' && stat.uid !== process.getuid())))) {
      throw new Error('ACP 配置文件无效')
    }
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

/**
 * 按程序建立独立配置，可在未登录、未连接时先创建。再次打开绝不覆盖用户的编辑。
 * @param root 已校验的应用私有根。
 * @param program 目标程序。
 * @returns 用户可打开或用 CLI 登录的独立配置目录。
 */
export async function prepareIsolatedProfile(root: string, program: AcpManagedProgram): Promise<string> {
  const profiles = join(root, 'profiles')
  const directory = join(profiles, program)
  await ensureInstallRoot(profiles)
  await ensureInstallRoot(directory)
  const file = join(directory, program === 'codex' ? 'config.toml' : 'opencode.json')
  const text = program === 'codex'
    ? 'cli_auth_credentials_store = "file"\n'
    : '{\n  "$schema": "https://opencode.ai/config.json"\n}\n'
  try { await writeFile(file, text, { flag: 'wx', mode: 0o600 }) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !await fileExists(file, true)) throw error
  }
  return directory
}

async function selectedDirectory(root: string, options: Pick<AcpChannelOptions, 'program' | 'profile'>,
  prepare = true): Promise<string | undefined> {
  const { program, profile } = options
  if (profile.kind === 'default') return undefined
  if (profile.kind === 'isolated') {
    if (prepare) return prepareIsolatedProfile(root, program)
    const directory = join(root, 'profiles', program)
    await privateDirectory(directory)
    if (!await fileExists(join(directory, program === 'codex' ? 'config.toml' : 'opencode.json'), true)) {
      throw new Error('ACP 独立配置尚未准备')
    }
    return directory
  }
  await privateDirectory(profile.directory, true)
  if (program === 'codex') {
    const config = await fileExists(join(profile.directory, 'config.toml'), true)
    const login = await fileExists(join(profile.directory, 'auth.json'), true)
    if (!config && !login) throw new Error('所选目录缺少 Codex 配置或登录文件')
  }
  return profile.directory
}

async function openCodeConfig(directory?: string): Promise<string | undefined> {
  const env = process.env
  if (!directory && env.OPENCODE_CONFIG && isAbsolute(env.OPENCODE_CONFIG)) return env.OPENCODE_CONFIG
  const config = env.XDG_CONFIG_HOME || join(homedir(), '.config')
  const candidates = directory ? [directory] : [
    env.OPENCODE_CONFIG_DIR, join(homedir(), '.opencode'), join(config, 'opencode'),
  ]
  for (const dir of candidates) {
    if (!dir || !isAbsolute(dir)) continue
    for (const name of ['opencode.jsonc', 'opencode.json', 'config.json']) {
      const path = join(dir, name)
      if (await fileExists(path, directory !== undefined)) return path
    }
  }
  if (directory) throw new Error('所选目录缺少 OpenCode 配置文件')
  return undefined
}

function openCodeData(root: string, profile: AcpProfile, directory: string): string {
  return profile.kind === 'isolated' ? join(directory, 'data') : join(root, 'opencode' + profileSuffix(profile), 'data')
}

/**
 * 创建应用独立配置或验证已有目录。只向本机设置页提供定位配置和登录所需的路径。
 * @param root 受管根目录。
 * @param program 当前选择的程序。
 * @param profile 要准备的配置，不接受默认用户目录。
 * @returns 用户可查看的配置目录及可选的 OpenCode 登录数据根。
 */
export async function profilePaths(root: string, program: AcpManagedProgram, profile: AcpProfile) {
  const directory = await selectedDirectory(root, { program, profile })
  if (!directory) throw new Error('默认配置由本机程序自行管理')
  if (program === 'codex') return { program, directory }
  await openCodeConfig(directory)
  const dataHome = openCodeData(root, profile, directory)
  if (profile.kind === 'directory') await ensureInstallRoot(join(root, 'opencode' + profileSuffix(profile)))
  await ensureInstallRoot(dataHome)
  return { program, directory, dataHome }
}

/**
 * 为协议进程准备环境覆盖。OpenCode 通过指定配置文件读取用户设置，依赖安装目录单独设为只读。
 * @param root 应用私有根。
 * @param options 目标程序与已确认的配置。
 * @param prepare 是否允许创建独立配置文件，登录状态查询传 false。
 * @returns 仅交给本机进程的覆盖项，禁止记录或返回浏览器。
 */
export async function profileEnvironment(root: string, options: AcpChannelOptions, prepare = true): Promise<NodeJS.ProcessEnv> {
  await privateDirectory(root)
  const directory = await selectedDirectory(root, options, prepare)
  const env: NodeJS.ProcessEnv = { NO_BROWSER: '1' }
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('OPENCODE_') || (key.startsWith('CODEX_') && (directory || options.program !== 'codex'))) {
      env[key] = undefined
    }
  }
  if (options.program === 'codex') {
    if (directory) env.CODEX_HOME = directory
    return env
  }

  const file = await openCodeConfig(directory)
  const runtime = join(root, 'opencode' + profileSuffix(options.profile))
  const home = join(runtime, 'home')
  const config = join(runtime, 'config')
  const readOnly = join(config, 'opencode')
  for (const path of [runtime, home, config]) await ensureInstallRoot(path)
  try { await mkdir(readOnly, { mode: 0o500 }) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  await privateDirectory(readOnly)
  if (((await lstat(readOnly)).mode & 0o222) !== 0) throw new Error('OpenCode 的依赖目录必须只读')
  // 私有 HOME 避开 ~/.opencode 的插件和后台安装。仅默认配置使用用户本人的登录与远端线程库。
  const userData = process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share')
  const data = directory ? openCodeData(root, options.profile, directory) : userData
  if (directory) await ensureInstallRoot(data)
  return {
    ...env,
    HOME: home,
    XDG_CONFIG_HOME: config,
    XDG_DATA_HOME: data,
    XDG_STATE_HOME: join(runtime, 'state'),
    XDG_CACHE_HOME: join(runtime, 'cache'),
    OPENCODE_CONFIG: file,
    OPENCODE_CONFIG_CONTENT: '{"share":"disabled","autoupdate":false}',
    OPENCODE_DISABLE_AUTOUPDATE: '1',
    OPENCODE_DISABLE_PROJECT_CONFIG: '1',
    OPENCODE_DISABLE_MODELS_FETCH: '1',
    OPENCODE_PERMISSION: '{"*":"ask"}',
    OPENCODE_SERVER_PASSWORD: randomBytes(32).toString('hex'),
    npm_config_offline: 'true',
    npm_config_ignore_scripts: 'true',
  }
}
