import { describe, expect, it } from 'vitest'
import {
  parseAcpConnectResponse,
  parseAcpInstallResponse,
  parseAcpLoginFrame,
  parseAcpLoginState,
  parseAcpStatusResponse,
  parseAcpProfileResponse,
  parseAcpVersionsResponse,
  type AcpProgramStatus,
} from '../src/client/acp-protocol.ts'

const status = (program: 'codex' | 'opencode'): AcpProgramStatus => ({
  program,
  system: { state: 'installed', version: program === 'codex' ? '0.177.4' : '1.19.6' },
  managed: { state: 'ready', version: program === 'codex' ? '0.177.4' : '1.19.6' },
  availableVersions: ['1.0.0', '2.0.0'],
  canInstall: true,
  canUpgrade: true,
  operation: 'idle',
  progress: null,
  connection: {
    state: 'blocked',
    reason: program === 'codex' ? 'codex-adapter-unverified' : 'cli-unavailable',
  },
})

const response = (programs: readonly unknown[]) => ({ ok: true, value: { programs } })

describe('ACP status protocol', () => {
  it('登录状态和交互帧只接受已知的脱敏回执', () => {
    expect(parseAcpLoginState({ ok: true, value: { program: 'codex', state: 'configured' } }, 'codex')).toBe('configured')
    expect(parseAcpLoginState({ ok: true, value: { program: 'opencode', state: 'configured' } }, 'codex')).toBeUndefined()
    expect(parseAcpLoginState({ ok: true, value: { program: 'codex', state: 'configured', token: 'private' } }, 'codex')).toBeUndefined()
    expect(parseAcpLoginFrame('{"type":"ready"}')).toEqual({ type: 'ready' })
    expect(parseAcpLoginFrame('{"type":"result","state":"cancelled"}')).toEqual({ type: 'result', state: 'cancelled' })
    expect(parseAcpLoginFrame('{"type":"result","state":"configured"}')).toBeUndefined()
    expect(parseAcpLoginFrame('{"type":"output","data":"prompt","command":"other"}')).toBeUndefined()
  })
  it('accepts both programs and returns a stable order', () => {
    expect(parseAcpStatusResponse(response([status('opencode'), status('codex')]))).toEqual([status('codex'), status('opencode')])
  })

  it('keeps distinct system and managed installation states', () => {
    const codex = status('codex')
    const opencode = status('opencode')
    expect(parseAcpStatusResponse(response([
      { ...codex, system: { state: 'not-found' }, managed: { state: 'blocked', reason: 'unverified-runtime-closure' }, canInstall: false },
      { ...opencode, system: { state: 'unsupported' }, managed: { state: 'not-installed' }, availableVersions: [] },
    ]))).toMatchObject([
      { system: { state: 'not-found' }, managed: { state: 'blocked' }, canInstall: false },
      { system: { state: 'unsupported' }, managed: { state: 'not-installed' }, availableVersions: [] },
    ])
  })

  it('accepts bounded installation progress', () => {
    const codex = status('codex')
    const opencode = status('opencode')
    const parsed = parseAcpStatusResponse(response([
      { ...codex, operation: 'installing', progress: { phase: 'downloading', percent: 42, downloadedBytes: 42, totalBytes: 100 } },
      opencode,
    ]))
    expect(parsed?.[0]).toMatchObject({
      operation: 'installing',
      progress: { phase: 'downloading', percent: 42, downloadedBytes: 42, totalBytes: 100 },
    })
  })

  it.each([
    null,
    {},
    { ok: false, value: { programs: [] } },
    response([status('codex')]),
    response([status('codex'), status('codex')]),
    response([{ ...status('codex'), availableVersions: [''] }, status('opencode')]),
    response([{ ...status('codex'), availableVersions: ['1.0.0', '1.0.0'] }, status('opencode')]),
    response([{ ...status('codex'), availableVersions: ['界'.repeat(43)] }, status('opencode')]),
    response([{ ...status('codex'), operation: 'unknown' }, status('opencode')]),
    response([{ ...status('codex'), connection: { state: 'blocked', reason: 'other' } }, status('opencode')]),
    response([{ ...status('codex'), connection: { state: 'blocked', reason: 'opencode-runtime-unverified' } }, status('opencode')]),
    response([{ ...status('codex'), system: { state: 'installed', version: '1\n2' } }, status('opencode')]),
    response([{ ...status('codex'), progress: { phase: 'downloading', percent: 101 } }, status('opencode')]),
    response([{ ...status('codex'), progress: { phase: 'downloading', percent: 10, downloadedBytes: 101, totalBytes: 100 } }, status('opencode')]),
    { ok: true, value: { programs: [status('codex'), status('opencode')], secret: 'unexpected' } },
    { ok: true, value: { programs: new Array(2) } },
  ])('rejects malformed status response %#', (value) => {
    expect(parseAcpStatusResponse(value)).toBeUndefined()
  })
})

describe('ACP install protocol', () => {
  it('accepts matching success and stable errors', () => {
    expect(parseAcpInstallResponse({ ok: true, value: { program: 'codex', managed: { state: 'ready', version: '0.177.4' } } }, 'codex')).toBe('ok')
    for (const error of [
      'invalid-request', 'method-not-allowed', 'unavailable', 'unsupported', 'blocked', 'busy', 'cancelled', 'failed',
    ] as const) {
      expect(parseAcpInstallResponse({ ok: false, error }, 'codex')).toBe(error)
    }
  })

  it.each([
    [{ ok: true, value: { program: 'opencode', managed: { state: 'ready', version: '1.0.0' } } }, 'codex'],
    [{ ok: true, value: { program: 'codex', managed: { state: 'blocked', reason: 'wrong' } } }, 'codex'],
    [{ ok: true, value: { program: 'codex', managed: { state: 'not-installed' }, extra: true } }, 'codex'],
    [{ ok: false, error: 'unknown' }, 'codex'],
    [null, 'codex'],
  ] as const)('rejects malformed install response %#', (value, program) => {
    expect(parseAcpInstallResponse(value, program)).toBeUndefined()
  })
})

describe('ACP connection protocol', () => {
  it('只接受当前程序的官方版本与配置路径，不把可执行文件或外部字段带到页面', () => {
    const info = { program: 'opencode', directory: '/private/config', dataHome: '/private/data' }
    expect(parseAcpProfileResponse({ ok: true, value: info }, 'opencode')).toEqual({
      directory: '/private/config', dataHome: '/private/data',
    })
    for (const value of [{ ...info, directory: 'relative' }, { ...info, executable: 'cli' },
      { ...info, directory: 'https://example.invalid' }, { ...info, dataHome: '/a/../b' }]) {
      expect(parseAcpProfileResponse({ ok: true, value }, 'opencode')).toBeUndefined()
    }
    const latest = { program: 'opencode', availableVersions: ['1.23.4'] }
    expect(parseAcpVersionsResponse({ ok: true, value: latest }, 'codex')).toBeUndefined()
    expect(parseAcpVersionsResponse({ ok: true, value: { ...latest, url: 'other' } }, 'opencode')).toBeUndefined()
  })

  it('拒绝重复模型、空目录、无效连接配置或未声明的当前模型', () => {
    const item = { id: 'provider/model', name: 'Model' }
    const info = { program: 'opencode', connectionId: 'opencode-system', source: 'system', version: '2.0.0', models: [item] }
    for (const value of [{ ...info, models: [item, item] }, { ...info, models: [] }, { ...info, currentModel: 'other' }]) {
      expect(parseAcpConnectResponse({ ok: true, value })).toBeUndefined()
    }
    const connection = { state: 'connected', source: 'system', version: '2.0.0', modelCount: 1,
      profile: { kind: 'directory', directory: 'relative' } }
    expect(parseAcpStatusResponse(response([status('codex'), { ...status('opencode'), connection }]))).toBeUndefined()
  })

  it('accepts a bounded Codex handshake and model directory', () => {
    expect(parseAcpConnectResponse({
      ok: true,
      value: {
        connectionId: 'connection-1',
        program: 'codex',
        source: 'system',
        version: '0.177.4',
        models: [{ id: 'gpt-5', name: 'GPT-5', description: 'coding' }],
        currentModel: 'gpt-5',
      },
    })).toEqual({
      connectionId: 'connection-1',
      program: 'codex',
      source: 'system',
      version: '0.177.4',
      models: [{ id: 'gpt-5', name: 'GPT-5', description: 'coding' }],
      currentModel: 'gpt-5',
    })
  })

  it('rejects an untrusted connection payload', () => {
    expect(parseAcpConnectResponse({
      ok: true,
      value: {
        connectionId: 'connection-1',
        program: 'codex',
        source: 'system',
        version: '0.177.4',
        models: [{ id: 'gpt-5', name: 'GPT-5', path: '/private/secret' }],
      },
    })).toBeUndefined()
  })
})
