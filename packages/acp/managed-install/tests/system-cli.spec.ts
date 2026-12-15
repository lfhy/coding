import { describe, expect, it, vi } from 'vitest'
import { createSystemCliDetector, resolveSystemCliExecutable } from '../src/system-cli.ts'

type Dependencies = Parameters<typeof createSystemCliDetector>[0]
type ProbeResult = Awaited<ReturnType<Dependencies['probeVersion']>>

function setup(overrides: Partial<Dependencies> = {}) {
  const resolveExecutable = vi.fn<Dependencies['resolveExecutable']>(async program => `/private/bin/${program}`)
  const probeVersion = vi.fn<Dependencies['probeVersion']>(async executable => ({
    kind: 'ok',
    stdout: executable.endsWith('/codex') ? 'codex-cli 0.177.4\n' : '1.19.6\n',
  }))
  const detect = createSystemCliDetector({
    platform: 'darwin',
    path: '/private/bin:/opt/bin',
    resolveExecutable,
    probeVersion,
    ...overrides,
  })
  return { detect, resolveExecutable, probeVersion }
}

describe('本机 ACP CLI 检测', () => {
  it('PATH 为空时不返回可执行文件路径', async () => {
    vi.stubEnv('PATH', '')
    await expect(resolveSystemCliExecutable('codex')).resolves.toBeUndefined()
    vi.unstubAllEnvs()
  })

  it('识别固定程序的版本，只返回状态和版本', async () => {
    const { detect, resolveExecutable, probeVersion } = setup()

    const codex = await detect('codex')
    const opencode = await detect('opencode')

    expect(codex).toEqual({ program: 'codex', state: 'installed', version: '0.177.4' })
    expect(opencode).toEqual({ program: 'opencode', state: 'installed', version: '1.19.6' })
    expect(resolveExecutable).toHaveBeenNthCalledWith(1, 'codex', ['/private/bin', '/opt/bin'], expect.any(AbortSignal))
    expect(resolveExecutable).toHaveBeenNthCalledWith(2, 'opencode', ['/private/bin', '/opt/bin'], expect.any(AbortSignal))
    expect(probeVersion).toHaveBeenCalledTimes(2)
    expect(JSON.stringify([codex, opencode])).not.toContain('/private')
    expect(JSON.stringify([codex, opencode])).not.toContain('codex-cli')
  })

  it('只搜索 PATH 中有序、去重的绝对目录', async () => {
    const { detect, resolveExecutable, probeVersion } = setup({
      path: ':/first/bin:relative:.:/second/bin:/first/bin::/second/bin',
    })

    await detect('codex')

    expect(resolveExecutable).toHaveBeenCalledWith('codex', ['/first/bin', '/second/bin'], expect.any(AbortSignal))
    expect(probeVersion).toHaveBeenCalledWith('/private/bin/codex', ['/first/bin', '/second/bin'], expect.any(AbortSignal))
  })

  it('未找到程序时不启动版本探测', async () => {
    const { detect, probeVersion } = setup({ resolveExecutable: async () => undefined })

    await expect(detect('codex')).resolves.toEqual({ program: 'codex', state: 'not-found' })
    expect(probeVersion).not.toHaveBeenCalled()
  })

  it.each(['win32', 'freebsd'] as const)('不支持的平台 %s 不查找或启动程序', async (platform) => {
    const { detect, resolveExecutable, probeVersion } = setup({ platform })

    await expect(detect('opencode')).resolves.toEqual({ program: 'opencode', state: 'unsupported' })
    expect(resolveExecutable).not.toHaveBeenCalled()
    expect(probeVersion).not.toHaveBeenCalled()
  })

  it('拒绝未知程序和解析器返回的相对路径', async () => {
    const invalid = setup()
    await expect(invalid.detect('__proto__' as never)).rejects.toThrow()
    expect(invalid.resolveExecutable).not.toHaveBeenCalled()
    expect(invalid.probeVersion).not.toHaveBeenCalled()

    const relative = setup({ resolveExecutable: async () => 'relative/codex' })
    await expect(relative.detect('codex')).resolves.toEqual({ program: 'codex', state: 'probe-failed' })
    expect(relative.probeVersion).not.toHaveBeenCalled()
  })

  it.each([
    ['codex', 'codex-cli 0.177.4-alpha.1+build.5', '0.177.4-alpha.1+build.5'],
    ['opencode', '1.19.6-dev.1\r\n', '1.19.6-dev.1'],
  ] as const)('接受 %s 的合法预发布版本', async (program, stdout, version) => {
    const { detect } = setup({ probeVersion: async () => ({ kind: 'ok', stdout }) })

    await expect(detect(program)).resolves.toEqual({ program, state: 'installed', version })
  })

  it.each([
    ['codex', '0.177.4'],
    ['codex', 'codex-cli 00.177.4'],
    ['codex', 'codex-cli 0.177.4-01'],
    ['codex', 'codex-cli 0.177.4\nsecret'],
    ['codex', '\u001b[32mcodex-cli 0.177.4\u001b[0m'],
    ['opencode', 'opencode 1.19.6'],
    ['opencode', '1.19.6 extra'],
    ['opencode', '1.19.6\n1.19.7'],
    ['opencode', '1.19.6-'],
    ['opencode', '1.19.6+'.concat('x'.repeat(256))],
  ] as const)('拒绝 %s 的无效版本输出', async (program, stdout) => {
    const { detect } = setup({ probeVersion: async () => ({ kind: 'ok', stdout }) })

    await expect(detect(program)).resolves.toEqual({ program, state: 'probe-failed' })
  })

  it('查找或探测失败只返回脱敏状态', async () => {
    const lookup = setup({ resolveExecutable: async () => { throw new Error('/private/path secret') } })
    const failedProbe = setup({ probeVersion: async () => ({ kind: 'failed' }) })

    const lookupResult = await lookup.detect('codex')
    const probeResult = await failedProbe.detect('opencode')
    expect(lookupResult).toEqual({ program: 'codex', state: 'probe-failed' })
    expect(probeResult).toEqual({ program: 'opencode', state: 'probe-failed' })
    expect(JSON.stringify([lookupResult, probeResult])).not.toMatch(/private|secret/u)
  })

  it('预先取消不会查找程序，也不回显取消原因', async () => {
    const { detect, resolveExecutable, probeVersion } = setup()
    const controller = new AbortController()
    controller.abort(new Error('/private/path secret'))

    const failure: unknown = await detect('codex', controller.signal).catch((error: unknown) => error)
    expect(failure).toMatchObject({ name: 'AbortError' })
    expect(String(failure)).not.toMatch(/private|secret/u)
    expect(resolveExecutable).not.toHaveBeenCalled()
    expect(probeVersion).not.toHaveBeenCalled()
  })

  it('查找期间取消后不启动探测', async () => {
    const gate = Promise.withResolvers<string | undefined>()
    const entered = Promise.withResolvers<undefined>()
    const { detect, probeVersion } = setup({
      resolveExecutable: async () => { entered.resolve(undefined); return gate.promise },
    })
    const controller = new AbortController()
    const operation = detect('codex', controller.signal)
    await entered.promise
    controller.abort(new Error('secret'))
    gate.resolve('/private/bin/codex')

    const failure: unknown = await operation.catch((error: unknown) => error)
    expect(failure).toMatchObject({ name: 'AbortError' })
    expect(String(failure)).not.toContain('secret')
    expect(probeVersion).not.toHaveBeenCalled()
  })

  it('探测期间取消后不报告安装成功', async () => {
    const gate = Promise.withResolvers<ProbeResult>()
    const entered = Promise.withResolvers<undefined>()
    const { detect } = setup({
      probeVersion: async () => { entered.resolve(undefined); return gate.promise },
    })
    const controller = new AbortController()
    const operation = detect('codex', controller.signal)
    await entered.promise
    controller.abort(new Error('secret'))
    gate.resolve({ kind: 'ok', stdout: 'codex-cli 0.177.4' })

    const failure: unknown = await operation.catch((error: unknown) => error)
    expect(failure).toMatchObject({ name: 'AbortError' })
    expect(String(failure)).not.toContain('secret')
  })

  it('清理无法确认时优先报告失败，不回显路径或取消原因', async () => {
    const controller = new AbortController()
    const { detect } = setup({ probeVersion: async () => {
      controller.abort(new Error('/private/path secret'))
      return { kind: 'cleanup-failed' }
    } })

    const failure: unknown = await detect('codex', controller.signal).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(Error)
    expect(failure).not.toMatchObject({ name: 'AbortError' })
    expect(String(failure)).not.toMatch(/private|secret/u)
  })
})
