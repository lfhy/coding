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

const managed = { program: 'codex', source: 'managed', profile: { kind: 'default' } } as const
const system = { ...managed, source: 'system' } as const

describe('ACP 持久渠道', () => {
  it('仅持久化公开目录和来源，重连身份稳定且各来源隔离', () => {
    const session = handshake([{ group: 'g', name: 'G', options: [choice] }])
    const profile = negotiatedChannel(session, managed, '1.0.0')
    expect(profile).toEqual({ format: 1, profile: { kind: 'default' }, images: true, info: {
      connectionId: 'codex-managed', program: 'codex', source: 'managed', version: '1.0.0',
      models: [{ id: 'a', name: 'A', description: '可用模型' }], currentModel: 'a',
    } })
    expect(negotiatedChannel(session, managed, '1.0.1').info.connectionId).toBe(profile.info.connectionId)
    expect(negotiatedChannel(session, system, '1.0.0').info.connectionId).not.toBe(profile.info.connectionId)
  })

  it('OpenCode 支持多供应商的长目录，相同程序的不同配置不会复用彼此的线程', () => {
    const options = { ...system, program: 'opencode' } as const
    const session = handshake([choice, ...Array.from({ length: 160 }, (_, index) =>
      ({ value: 'provider/org/model-' + String(index), name: 'Model ' + String(index) }))])
    const saved = negotiatedChannel(session, options, '1.20.0')
    expect(saved.info.connectionId).toBe('opencode-system')
    expect(saved.info.models).toHaveLength(161)
    const directoryId = (directory: string) => negotiatedChannel(session, {
      ...options, profile: { kind: 'directory', directory },
    }, '1.20.1').info.connectionId
    expect(directoryId('/private/profile-one')).not.toContain('profile-one')
    expect(directoryId('/private/profile-one')).not.toBe(directoryId('/private/profile-two'))
    expect(directoryId('/private/profile-one')).toBe(directoryId('/private/profile-one'))
    const own = negotiatedChannel(session, { ...options, profile: { kind: 'isolated' } }, '1.20.1')
    expect(own.info.connectionId).toBe('opencode-system-isolated')
  })

  it('空目录、重复标识、无效字段和未公布的当前模型不能成为渠道', () => {
    for (const choices of [[], [choice, choice], [{ ...choice, name: 'a\nb' }], [{ ...choice, value: 'b' }]]) {
      expect(() => negotiatedChannel(handshake(choices), system, '1.0.0')).toThrow()
    }
  })

  it('重启时拒绝旧格式、替换的程序来源、额外命令与符号链接', async () => {
    const root = await mkdtemp(join(tmpdir(), 'coding-acp-profile-'))
    try {
      const path = join(root, 'channel.json')
      expect(await readChannel(path, 'codex')).toBeUndefined()
      const saved = negotiatedChannel(handshake([choice]), system, '1.0.0')
      await writeFile(path, JSON.stringify(saved), { mode: 0o600 })
      expect(await readChannel(path, 'codex')).toEqual(saved)
      await expect(readChannel(path, 'opencode')).rejects.toThrow('ACP')
      await writeFile(path, JSON.stringify({ format: 1, info: saved.info, images: saved.images }))
      expect(await readChannel(path, 'codex')).toEqual(saved)
      for (const invalid of [{ ...saved, format: 2 }, { ...saved, info: { ...saved.info, source: 'managed' } },
        { ...saved, command: '/tmp/other' }, { ...saved, info: { ...saved.info, models: [] } }]) {
        await writeFile(path, JSON.stringify(invalid))
        await expect(readChannel(path, 'codex')).rejects.toThrow('ACP')
      }
      await writeFile(path, JSON.stringify(saved))
      const alias = join(root, 'linked.json')
      await symlink(path, alias)
      await expect(readChannel(alias, 'codex')).rejects.toThrow('ACP')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
