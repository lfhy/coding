/**
 * 桌面端 SSH 主机档案的只读投影：终端页左栏用的就是这份清单。
 *
 * 档案由桌面 helper 写在 `$DSH_HOME/ssh_config.yaml`，含加密密文；本模块只取
 * 地址、端口、用户、远端根与 marker 路径，绝不读取 `secret`。文件缺失表示当前
 * 部署没有 SSH 主机（Web 与 CLI），按空清单处理。
 * @module coding-tool-remote-host/profiles
 */
import { readFile, stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { dshHomePath } from 'coding-home-paths'
import { isRemoteAbsolutePath } from 'coding-subprocess'
import { parse } from 'yaml'

/** 档案文件名；与桌面 helper 的 `sshprofile.ConfigName` 一致。 */
export const PROFILE_CONFIG_NAME = 'ssh_config.yaml'

const MAX_CONFIG_BYTES = 1 << 20
const MAX_PROFILES = 128
const DOCUMENT_VERSION = 1
const PROFILE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u

/** 一台已保存的 SSH 主机；不含任何凭据材料。 */
export interface SshProfile {
  /** 稳定档案 id，由主机、端口、用户与模式派生。 */
  id: string
  host: string
  port: number
  username: string
  /** 上次选定的远端根目录；还没有选过目录时缺失。 */
  remoteRoot?: string
  /** 远端根对应的本地 marker 目录；还没有选过目录时缺失。 */
  markerPath?: string
  /** 档案最后更新时间，用于与终端页一样按最近使用排序。 */
  updatedAt?: string
}

/** 档案文件不满足契约时抛出：消息点名字段，让用户能直接改文件。 */
function invalid(detail: string): never {
  throw new Error(`ssh_config.yaml is invalid: ${detail}`)
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function text(value: unknown, field: string, maxBytes: number): string {
  if (typeof value !== 'string' || value === '' || value.length > maxBytes || value.includes('\0')) {
    invalid(`${field} must be a non-empty string`)
  }
  return value
}

function optionalText(value: unknown, field: string, maxBytes: number): string | undefined {
  return value === undefined ? undefined : text(value, field, maxBytes)
}

function optionalPath(value: unknown, field: string, absolute: (path: string) => boolean): string | undefined {
  if (value === undefined) return undefined
  const path = text(value, field, 4096)
  if (!absolute(path)) invalid(`${field} must be an absolute path`)
  return path
}

function profileOf(value: unknown, index: number): SshProfile {
  const record = asRecord(value)
  if (record === undefined) invalid(`profiles[${index}] must be a mapping`)
  const id = text(record.id, `profiles[${index}].id`, 128)
  if (!PROFILE_ID.test(id)) invalid(`profiles[${index}].id must be a stable identifier`)
  const port = record.port
  if (!Number.isSafeInteger(port) || (port as number) < 1 || (port as number) > 65535) {
    invalid(`profiles[${index}].port must be a TCP port`)
  }
  const remoteRoot = optionalPath(record.remoteRoot, `profiles[${index}].remoteRoot`, isRemoteAbsolutePath)
  const markerPath = optionalPath(record.markerPath, `profiles[${index}].markerPath`, isAbsolute)
  const updatedAt = optionalText(record.updatedAt, `profiles[${index}].updatedAt`, 64)
  return {
    id,
    host: text(record.host, `profiles[${index}].host`, 255),
    port: port as number,
    username: text(record.username, `profiles[${index}].username`, 255),
    ...remoteRoot === undefined ? {} : { remoteRoot },
    ...markerPath === undefined ? {} : { markerPath },
    ...updatedAt === undefined ? {} : { updatedAt },
  }
}

/** 最近更新的档案排在前面，与终端页左栏一致；缺时间戳的档案排在末尾。 */
function recency(profile: SshProfile): number {
  const parsed = profile.updatedAt === undefined ? Number.NaN : Date.parse(profile.updatedAt)
  return Number.isFinite(parsed) ? parsed : 0
}

/**
 * 读取当前部署保存的 SSH 主机档案。
 * @returns 按档案文件顺序排列的主机；文件缺失时为空数组。
 * @throws 档案存在但读写失败、超过上限或不符合版本化格式时，消息点名具体字段。
 */
export async function readSshProfiles(): Promise<SshProfile[]> {
  const path = dshHomePath(PROFILE_CONFIG_NAME)
  let raw: string
  try {
    const info = await stat(path)
    if (!info.isFile()) return []
    if (info.size > MAX_CONFIG_BYTES) invalid('file is too large')
    raw = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error instanceof Error && error.message.startsWith('ssh_config.yaml')
      ? error
      : new Error(`cannot read ssh_config.yaml: ${error instanceof Error ? error.message : String(error)}`)
  }
  let document: unknown
  try {
    document = parse(raw)
  } catch (error) {
    invalid(`YAML parse failed: ${error instanceof Error ? error.message : String(error)}`)
  }
  const record = asRecord(document)
  if (record === undefined) invalid('document must be a mapping')
  if (record.version !== DOCUMENT_VERSION) invalid(`unsupported version ${String(record.version)}`)
  const entries = record.profiles
  if (entries === undefined) return []
  if (!Array.isArray(entries)) invalid('profiles must be a list')
  if (entries.length > MAX_PROFILES) invalid('too many profiles')
  return entries.map(profileOf).sort((left, right) => recency(right) - recency(left))
}
