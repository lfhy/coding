/** 持久渠道只保存受支持的 CLI 来源和公开模型目录；每个会话另建自己的协议进程。 */
import { lstat, readFile } from 'node:fs/promises'
import { createAcpConnectionId, type AcpConnectionId } from 'coding-agent'
import type { AcpSession } from 'coding-acp-client'
import { parseProfile, profileSuffix } from './profile.ts'
import type { AcpChannelOptions, AcpConnectionInfo, AcpConnectionModel, AcpManagedProgram, AcpProfile } from './types.ts'

/** 重启后恢复渠道所需的版本化公开信息，具体会话的远端线程身份只保存在会话日志中。 */
export interface SavedChannel {
  readonly format: 1
  readonly profile: AcpProfile
  readonly info: AcpConnectionInfo
  readonly images: boolean
}

const MAX_CHANNEL_BYTES = 4 * 1024 * 1024

/**
 * 系统和应用管理的 CLI 可能使用不同的身份。
 * @param options 程序、可执行文件来源和配置选择。
 * @returns 同一来源重连时保持不变的渠道 ID。
 */
export function channelId({ program, source, profile }: AcpChannelOptions): AcpConnectionId {
  return createAcpConnectionId(program + '-' + source + profileSuffix(profile))
}

function fields(value: unknown, allowed: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !allowed.includes(key))) throw new Error('ACP 渠道记录包含无效字段')
  return value as Record<string, unknown>
}

function label(value: unknown, max = 128): string {
  if (typeof value !== 'string' || !value || !value.isWellFormed() || value.trim() !== value
    || /[\u0000-\u001f\u007f]/u.test(value) || Buffer.byteLength(value) > max) throw new Error('ACP 渠道目录字段无效')
  return value
}

function parseChannel(value: unknown, expected: AcpManagedProgram): SavedChannel {
  const { format, info, images, profile: raw } = fields(value, ['format', 'info', 'images', 'profile'])
  // 既有 Codex 记录使用用户默认目录，保留原有渠道身份。
  const profile = parseProfile(raw === undefined && expected === 'codex' ? { kind: 'default' } : raw)
  const { connectionId, program: recorded, source, version, models, currentModel } = fields(info,
    ['connectionId', 'program', 'source', 'version', 'models', 'currentModel'])
  const program = expected
  if (format !== 1 || typeof images !== 'boolean' || recorded !== expected || !profile || (source !== 'system' && source !== 'managed')
    || connectionId !== channelId({ program, source, profile }) || !Array.isArray(models) || models.length === 0 || models.length > 4096) {
    throw new Error('ACP 渠道来源、格式或模型列表无效')
  }
  const seen = new Set<string>()
  const entries = models.map((item: unknown): AcpConnectionModel => {
    const model = fields(item, ['id', 'name', 'description'])
    const id = label(model.id, 1024)
    if (seen.has(id)) throw new Error('ACP 模型标识重复')
    seen.add(id)
    return { id, name: label(model.name, 1024), ...model.description === undefined
      ? {} : { description: label(model.description, 1024) } }
  })
  if (currentModel !== undefined && !seen.has(label(currentModel, 1024))) throw new Error('ACP 当前模型不在目录中')
  return { format, images, profile, info: { connectionId: channelId({ program, source, profile }), program, source, version: label(version),
    models: entries, ...currentModel === undefined ? {} : { currentModel: label(currentModel, 1024) } } }
}

/**
 * 从已建立的协议会话提取白名单字段。没有可选模型的握手不会创建空渠道。
 * @param session 已完成握手的 ACP 会话。
 * @param options 连接来源与配置。
 * @param version 本次验证的程序版本。
 * @returns 可落盘的渠道信息，不含命令、凭据或远端会话标识。
 */
export function negotiatedChannel(session: AcpSession, options: AcpChannelOptions, version: string): SavedChannel {
  const info = session.info
  const option = info.configOptions.find(item => item.id === 'model')
  if (option?.type !== 'select' || (option.category != null && option.category !== 'model')) {
    throw new Error('ACP 未公布可选模型')
  }
  const choices = option.options.flatMap(item => 'options' in item ? item.options : [item])
  const models = choices.map(({ value, name, description }) => ({
    id: value, name, ...description?.trim() ? { description: description.trim().replace(/\s+/gu, ' ') } : {},
  }))
  const saved = parseChannel({ format: 1, profile: options.profile,
    images: info.initialize.agentCapabilities?.promptCapabilities?.image === true,
    info: { program: options.program, connectionId: channelId(options), source: options.source, version, models,
      ...option.currentValue ? { currentModel: option.currentValue } : {} } }, options.program)
  if (Buffer.byteLength(JSON.stringify(saved)) + 1 > MAX_CHANNEL_BYTES) throw new Error('ACP 模型目录超过存储限制')
  return saved
}

/**
 * 仅从受管私有目录读取固定文件。
 * @param path Host 构造的渠道文件绝对路径。
 * @param program 该记录所属的程序。
 * @returns 已复核的渠道；文件不存在时没有渠道。
 * @throws Error 文件身份、版本或目录格式异常时拒绝加载。
 */
export async function readChannel(path: string, program: AcpManagedProgram): Promise<SavedChannel | undefined> {
  const stat = await lstat(path).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return undefined
  })
  if (!stat) return undefined
  if (!stat.isFile() || stat.size > MAX_CHANNEL_BYTES || (stat.mode & 0o077) !== 0
    || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) {
    throw new Error('ACP 渠道文件权限或大小无效')
  }
  return parseChannel(JSON.parse(await readFile(path, 'utf8')), program)
}
