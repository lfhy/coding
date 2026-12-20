/** 渠道记录必须能在 Host 重启后恢复，握手与文件边界共用相同的字段校验。 */
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AcpSession } from 'coding-acp-client'
import { negotiatedChannel, readChannel } from '../src/channel.ts'

function handshake(options: unknown[]) {
  return {
    info: {
      sessionId: 'remote-secret', initialize: { agentCapabilities: { promptCapabilities: { image: true } } },
      configOptions: [{ type: 'select', category: 'model', id: 'model', options, currentValue: 'a' }],
    },
  } as unknown as AcpSession
}

const choice = { value: 'a', name: 'A', description: '可用模型', _meta: { token: 'secret' } }

describe('Codex ACP 持久渠道', () => {
  it('仅持久化公开目录和来源，重连身份稳定且各来源隔离', () => {
    const session = handshake([{ group: 'g', name: 'G', options: [choice] }])
    const profile = negotiatedChannel(session, 'managed', '1.0.0')
    expect(profile).toEqual({ format: 1, images: true, info: {
      connectionId: 'codex-managed', program: 'codex', source: 'managed', version: '1.0.0',
      models: [{ id: 'a', name: 'A', description: '可用模型' }], currentModel: 'a',
    } })
    expect(negotiatedChannel(session, 'managed', '1.0.1').info.connectionId).toBe(profile.info.connectionId)
    expect(negotiatedChannel(session, 'system', '1.0.0').info.connectionId).not.toBe(profile.info.connectionId)
  })

  it('空目录、重复标识、无效字段和未公布的当前模型不能成为渠道', () => {
    for (const choices of [[], [choice, choice], [{ ...choice, name: 'a\nb' }], [{ ...choice, value: 'b' }]]) {
      expect(() => negotiatedChannel(handshake(choices), 'system', '1.0.0')).toThrow()
    }
  })

  it('重启时拒绝旧格式、替换的程序来源、额外命令与符号链接', async () => {
    const root = await mkdtemp(join(tmpdir(), 'coding-acp-profile-'))
    try {
      const path = join(root, 'channel.json')
      expect(await readChannel(path)).toBeUndefined()
      const saved = negotiatedChannel(handshake([choice]), 'system', '1.0.0')
      await writeFile(path, JSON.stringify(saved), { mode: 0o600 })
      expect(await readChannel(path)).toEqual(saved)
      for (const invalid of [{ ...saved, format: 2 }, { ...saved, info: { ...saved.info, source: 'managed' } },
        { ...saved, command: '/tmp/other' }, { ...saved, info: { ...saved.info, models: [] } }]) {
        await writeFile(path, JSON.stringify(invalid))
        await expect(readChannel(path)).rejects.toThrow('ACP')
      }
      await writeFile(path, JSON.stringify(saved))
      const alias = join(root, 'linked.json')
      await symlink(path, alias)
      await expect(readChannel(alias)).rejects.toThrow('ACP')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
