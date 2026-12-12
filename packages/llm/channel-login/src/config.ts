/**
 * `channel-login` 设置分节：控制台会话与推理 key 的归属记录按渠道路由保存。
 *
 * 控制台会话按用户要求明文保存，因此落在普通设置字段里而不是凭据服务。推理 key
 * 的密钥本身只写凭据服务（`llm-pi-ai` 通过 `apiKeyEnv` 解析它），本分节只保留
 * 改绑分组所需的记录 id 与当前分组。整节都是用户层数据，缺省为空对象。
 * @module coding-channel-login/config
 */

import z from '@deepseek-ai/schemastery'
import { settingsNamespace } from 'coding-settings'
import type { ChannelConsoleSession } from './types.ts'

/** 本包注册并读写的设置命名空间。 */
export const CHANNEL_LOGIN_SETTINGS_NAMESPACE = settingsNamespace('channel-login')

/** 后台续期的检查间隔（毫秒）；访问令牌自身带到期时间，这里只是轮询频率。 */
const DEFAULT_REFRESH_INTERVAL_MS = 60_000

/** 一条控制台会话记录。 */
const sessionSchema: z<ChannelConsoleSession> = z.object({
  kind: z.union([z.const('new-api'), z.const('sub2api')]),
  baseUrl: z.string().required(),
  accessToken: z.string().required(),
  refreshToken: z.string().required(),
  sessionCookie: z.string(),
  apiVersion: z.union(['v1', 'v2']),
  accessExpiresAt: z.number(),
  userId: z.number().step(1),
  username: z.string(),
})

/** 一条推理 key 的归属记录；密钥本身在凭据服务里。 */
const keyRecordSchema = z.object({
  id: z.string().required(),
  name: z.string().required(),
  group: z.string(),
  /** 该 key 在凭据服务里的引用名，与渠道 profile 的 `apiKeyEnv` 一致。 */
  credentialRef: z.string().required(),
  /**
   * 上次成功列出的分组，作为缓存：控制台一时连不上时选择器仍然可用，
   * 用户点刷新再重新拉一次即可。
   */
  groups: z.array(z.object({
    id: z.string().required(),
    name: z.string().required(),
    description: z.string(),
  })),
})

/** 落盘的一条推理 key 归属记录。 */
export interface ChannelKeyRecord {
  /** 网关侧的 key 记录 id；用于改绑分组。 */
  readonly id: string
  /** key 名称。 */
  readonly name: string
  /** key 当前绑定的分组标识；未绑定时缺省。 */
  readonly group?: string
  /** 该 key 在凭据服务里的引用名。 */
  readonly credentialRef: string
  /** 上次成功列出的分组；控制台连不上时用它维持选择器可用。 */
  groups?: {
    /** 分组标识。 */
    id: string
    /** 分组名称。 */
    name: string
    /** 分组描述；远端未提供时省略。 */
    description?: string
  }[]
}

/** 插件配置与设置分节共用同一 schema。 */
export interface Config {
  /** 按渠道路由保存的控制台会话。 */
  sessions: Record<string, ChannelConsoleSession>
  /** 按渠道路由保存的推理 key 归属记录。 */
  keys: Record<string, ChannelKeyRecord>
  /** 后台续期的检查间隔（毫秒）。 */
  refreshIntervalMs: number
}

/** 设置分节与插件配置共用的 schema。 */
export const Config: z<Config> = z.object({
  sessions: z.dict(sessionSchema).default({}),
  keys: z.dict(keyRecordSchema).default({}),
  refreshIntervalMs: z.number().step(1).min(5_000).max(3_600_000).default(DEFAULT_REFRESH_INTERVAL_MS),
})
