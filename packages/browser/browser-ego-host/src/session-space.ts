/** 会话到 ego-lite 任务空间的唯一映射；不接受模型传来的空间名或数字 ID。 */
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { SessionId } from 'coding-session/types'

const ID_PATTERN = /^[a-zA-Z0-9._~-]{1,128}$/u

/**
 * 设置页「登录渠道」专用的浏览器身份：不属于任何会话，也不进入会话列表。
 * 它只用于让设置页驱动内置浏览器完成渠道控制台登录，页面与登录态都留在
 * 这一个空间里，Agent 的会话浏览器看不到它。
 */
export const SETTINGS_BROWSER_SESSION = SessionId('settings-channel-login')

/** 省略空间与旧版的默认别名都归当前会话；显式指定别的空间仍拒绝。 */
export function sessionSpaceArgs(value: unknown, sessionId: SessionId, name: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${name}: invalid browser arguments`)
  const args = value as Record<string, unknown>
  const own = spaceNameForSession(sessionId)
  if (name === 'ego_space_open' || name === 'ego_space_close') {
    if (args.name !== own && args.name !== 'default') throw new Error(`${name}: another task space is not available`)
    return { ...args, name: own }
  }
  if (name === 'ego_cli' || name === 'ego_script') {
    if (typeof args.script !== 'string') throw new Error(`${name}: invalid browser script`)
    return { ...args, script: `await taskSpaces.useOrCreate(${JSON.stringify(own)})\n${args.script}` }
  }
  if ('space' in args || name === 'ego_captcha' || name === 'ego_wait_for_human') {
    if (args.space !== undefined && args.space !== '' && args.space !== 'default' && args.space !== own) {
      throw new Error(`${name}: another task space is not available`)
    }
    return { ...args, space: own }
  }
  return args
}

/** 校验跨 HTTP／工具边界的会话与页面标识。 */
export function validId(value: unknown): value is string {
  return typeof value === 'string' && ID_PATTERN.test(value)
}

/**
 * 使用完整 sessionId 的哈希而不是上游的前八字符，避免同前缀会话共用页面。
 * @param sessionId - 已在 sessions 服务中确认存在的会话。
 * @returns 仅属于该会话的稳定空间名。
 */
export function spaceNameForSession(sessionId: SessionId): string {
  return `coding-ego-${createHash('sha256').update(sessionId).digest('hex')}`
}

/** 上游运行时在不同平台写入 task-spaces.json 的位置。 */
export function egoStateDirectory(env: NodeJS.ProcessEnv = process.env): string {
  if (env.EGO_LINUX_STATE_DIR) return env.EGO_LINUX_STATE_DIR
  const home = homedir()
  return process.platform === 'win32'
    ? join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'ego-lite-linux')
    : join(env.XDG_STATE_HOME || join(home, '.local', 'state'), 'ego-lite-linux')
}

/** 从上游 readTaskSpaceGroups() 的只读元数据结构导出任务空间关系，不调用修复或状态突变。 */
export async function readTaskSpaceGroups(): Promise<readonly { name: string; targetIds: readonly string[] }[]> {
  try {
    const raw: unknown = JSON.parse(await readFile(join(egoStateDirectory(), 'task-spaces.json'), 'utf8'))
    if (!raw || typeof raw !== 'object' || !('spaces' in raw) || !Array.isArray(raw.spaces)) return []
    return raw.spaces.flatMap((entry: unknown) => {
      if (!entry || typeof entry !== 'object' || !('name' in entry) || typeof entry.name !== 'string'
        || !('targetIds' in entry) || !Array.isArray(entry.targetIds)) return []
      return [{ name: entry.name, targetIds: entry.targetIds.filter(validId) }]
    })
  } catch {
    return []
  }
}

/** 同名空间可以重复出现时只信任唯一的登记，避免误认被篡改的归属。 */
export async function targetIdsForSession(sessionId: SessionId): Promise<ReadonlySet<string>> {
  const matched = (await readTaskSpaceGroups()).filter(group => group.name === spaceNameForSession(sessionId))
  return matched.length === 1 ? new Set(matched[0]?.targetIds) : new Set()
}

/**
 * 浏览器重启后该会话是否还有等待恢复的页面；由运行时在旧目标全部失效时标记。
 * @param sessionId - 已在 sessions 服务中确认存在的会话。
 * @returns 存在待恢复网址时为 true，读取失败或没有登记时为 false。
 */
export async function pendingRestoreForSession(sessionId: SessionId): Promise<boolean> {
  const name = spaceNameForSession(sessionId)
  try {
    const raw: unknown = JSON.parse(await readFile(join(egoStateDirectory(), 'task-spaces.json'), 'utf8'))
    if (!raw || typeof raw !== 'object' || !('spaces' in raw) || !Array.isArray(raw.spaces)) return false
    return raw.spaces.some((entry: unknown) => {
      if (!entry || typeof entry !== 'object') return false
      const space = entry as Record<string, unknown>
      return space.name === name && Array.isArray(space.pendingRestore) && space.pendingRestore.length > 0
    })
  } catch { return false }
}
