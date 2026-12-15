import { join } from 'node:path'
import { parse } from 'smol-toml'
import { describe, expect, it } from 'vitest'
import { GATEWAY_DISCLOSURE, prepareProfile, profileRoot, spawnEnvironment } from '../src/index.ts'
import type { PreparedProfile, ProfileInput } from '../src/index.ts'

const root = profileRoot(join(process.cwd(), 'packages/acp/acp-profile/.isolated-test-home'))
const apiInput: ProfileInput = {
  agent: 'codex',
  version: '0.177.4',
  root,
  auth: { kind: 'openai-api', baseUrl: 'https://api.example.invalid/v1', apiKeyRef: 'OPENAI_TEST_KEY' },
}

function prepared(input = apiInput): PreparedProfile {
  const result = prepareProfile(input)
  if (result.status !== 'prepared') throw new Error('测试配置未准备')
  return result
}

describe('受管配置', () => {
  it('生成固定版本 Codex Responses API 配置，仅携带凭据引用', () => {
    const profile = prepared()
    expect(profile.agent).toBe('codex')
    expect(profile.version).toBe('0.177.4')
    expect(profile.file.path).toBe(join(root, 'codex/config.toml'))
    expect(profile.file.content).toContain('model_provider = "coding_openai"')
    expect(profile.file.content).toContain('base_url = "https://api.example.invalid/v1"')
    expect(profile.file.content).toContain('wire_api = "responses"')
    expect(profile.file.content).toContain('env_key = "CODING_ACP_OPENAI_API_KEY"')
    expect(parse(profile.file.content)).toEqual({
      cli_auth_credentials_store: 'file',
      model_provider: 'coding_openai',
      model_providers: {
        coding_openai: {
          name: 'Coding OpenAI',
          base_url: 'https://api.example.invalid/v1',
          wire_api: 'responses',
          env_key: 'CODING_ACP_OPENAI_API_KEY',
        },
      },
    })
    expect(profile.secrets).toEqual([{ ref: 'OPENAI_TEST_KEY', env: 'CODING_ACP_OPENAI_API_KEY' }])
    expect(profile.environment).toEqual({
      HOME: join(root, 'home'),
      XDG_CONFIG_HOME: join(root, 'xdg/config'),
      XDG_DATA_HOME: join(root, 'xdg/data'),
      XDG_CACHE_HOME: join(root, 'xdg/cache'),
      XDG_STATE_HOME: join(root, 'xdg/state'),
      CODEX_HOME: join(root, 'codex'),
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    })
  })

  it('ChatGPT 使用上游登录，不继承 API Key 或改写服务地址', () => {
    const profile = prepared({ agent: 'codex', version: '0.177.4', root, auth: { kind: 'chatgpt' } })
    expect(profile.file.content).toContain('model_provider = "openai"')
    expect(profile.file.content).toContain('forced_login_method = "chatgpt"')
    expect(profile.file.content).toContain('cli_auth_credentials_store = "file"')
    expect(profile.file.content).not.toContain('base_url')
    expect(parse(profile.file.content)).toEqual({
      cli_auth_credentials_store: 'file', model_provider: 'openai', forced_login_method: 'chatgpt',
    })
    expect(profile.secrets).toEqual([])
  })

  it('OpenCode 不能证明关闭自动安装时不给出启动配置', () => {
    expect(prepareProfile({ ...apiInput, agent: 'opencode' })).toEqual({
      status: 'blocked', reason: 'opencode-auto-install',
    })
  })

  it('未确认网关转发风险时拒绝，确认后仍禁止缺少模型约束的网关', () => {
    const auth = { kind: 'chatgpt-gateway', baseUrl: 'https://gateway.example.invalid', confirmedTokenAndContentForwarding: false } as const
    expect(() => prepareProfile({ agent: 'codex', version: '0.177.4', root, auth })).toThrow(GATEWAY_DISCLOSURE)
    expect(prepareProfile({
      agent: 'codex', version: '0.177.4', root,
      auth: { ...auth, confirmedTokenAndContentForwarding: true, gatewayKeyRef: 'GATEWAY_KEY' },
    })).toEqual({ status: 'blocked', reason: 'gateway-model-control', disclosure: GATEWAY_DISCLOSURE })
  })

  it('拒绝以额外字段指定第三方模型或覆盖认证头', () => {
    const auth = {
      kind: 'chatgpt-gateway', baseUrl: 'https://gateway.example.invalid',
      confirmedTokenAndContentForwarding: true,
    } as const
    for (const extra of [{ model: 'third-party-model' }, { header: 'Authorization' }]) {
      expect(() => prepareProfile({ agent: 'codex', version: '0.177.4', root, auth: { ...auth, ...extra } })).toThrow('无效字段')
    }
  })

  it.each([
    'http://remote.example.invalid/v1',
    'https://user:password@example.invalid/v1',
    'https://example.invalid/v1?key=secret',
    'https://example.invalid/v1#token',
    'https://example.invalid/%0a',
    'https://example.invalid/v1\nmodel="bad"',
    'not-a-url',
  ])('拒绝不安全服务地址且不回显输入', (url) => {
    const input: ProfileInput = { ...apiInput, auth: { kind: 'openai-api', baseUrl: url, apiKeyRef: 'KEY' } }
    try {
      prepareProfile(input)
      throw new Error('接受了无效地址')
    } catch (error) {
      expect((error as Error).message).not.toContain(url)
      expect(error).toBeInstanceOf(TypeError)
    }
  })

  it('只为数值回环允许明文 HTTP', () => {
    for (const baseUrl of ['http://127.0.0.1:8080/v1', 'http://[::1]:8080/v1']) {
      expect(prepared({ ...apiInput, auth: { kind: 'openai-api', baseUrl, apiKeyRef: 'KEY' } }).file.content)
        .toContain(baseUrl)
    }
    expect(() => prepared({ ...apiInput, auth: { kind: 'openai-api', baseUrl: 'http://localhost/v1', apiKeyRef: 'KEY' } })).toThrow()
  })

  it('拒绝未知字段、凭据原文与非法根目录，错误不回显值', () => {
    expect(() => profileRoot('/')).toThrow()
    expect(() => profileRoot('relative')).toThrow()
    expect(() => profileRoot(`${root}/../bad`)).toThrow()
    const malformed = { ...apiInput, auth: { ...apiInput.auth, apiKey: 'private value' } }
    expect(() => prepareProfile(malformed as ProfileInput)).toThrow('无效字段')
    const badRef: ProfileInput = { ...apiInput, auth: { kind: 'openai-api', baseUrl: 'https://example.invalid', apiKeyRef: 'private value' } }
    expect(() => prepareProfile(badRef)).toThrow('凭据引用名称无效')
  })
})

describe('进程环境覆盖', () => {
  it('删除已提供的本机父环境键及遗留项，再隔离目录并在运行时注入密钥', () => {
    const profile = prepared()
    const parent = {
      HOME: '/outside/home',
      XDG_CONFIG_HOME: '/outside/config',
      CODEX_CONFIG: 'external config',
      DEFAULT_AUTH_REQUEST: 'external auth',
      APP_SERVER_LOGS: 'external logs',
      CODEX_PATH: '/outside/bin',
      HTTP_PROXY: 'http://external.proxy',
      hTtPs_PrOxY: 'http://external.proxy',
      OPENAI_API_KEY: 'ambient secret',
      UNKNOWN_INJECTION: 'untrusted',
      LANG: 'C',
    }
    const syntheticSecret = 'synthetic-value-not-for-snapshots'
    const overrides = spawnEnvironment(profile, Object.keys(parent), [syntheticSecret])
    const child: NodeJS.ProcessEnv = { ...parent, ...overrides }
    expect(child.HOME).toBe(join(root, 'home'))
    expect(child.CODEX_CONFIG).toBeUndefined()
    expect(child.DEFAULT_AUTH_REQUEST).toBeUndefined()
    expect(child.APP_SERVER_LOGS).toBeUndefined()
    expect(child.CODEX_PATH).toBeUndefined()
    expect(child.HTTP_PROXY).toBeUndefined()
    expect(child.hTtPs_PrOxY).toBeUndefined()
    expect(child.OPENAI_API_KEY).toBeUndefined()
    expect(child.UNKNOWN_INJECTION).toBeUndefined()
    expect(child.CODING_ACP_OPENAI_API_KEY).toBe(syntheticSecret)
    expect(JSON.stringify(profile)).not.toContain(syntheticSecret)
    expect(profile.file.content).not.toContain(syntheticSecret)
  })

  it('无效凭据或数量不匹配时不回显密钥', () => {
    const profile = prepared()
    expect(() => spawnEnvironment(profile, [], [])).toThrow('环境输入无效')
    expect(() => spawnEnvironment(profile, [], [''])).toThrow('凭据不可用')
    expect(() => spawnEnvironment(profile, [], ['secret\nleak'])).toThrow('凭据不可用')
    expect(() => spawnEnvironment(profile, ['bad=name'], ['valid'])).toThrow('变量名称无效')
    const chatgpt = prepared({ agent: 'codex', version: '0.177.4', root, auth: { kind: 'chatgpt' } })
    expect(() => spawnEnvironment(chatgpt, [], ['not-allowed'])).toThrow('环境输入无效')
    expect(spawnEnvironment(chatgpt, [], []).OPENAI_API_KEY).toBeUndefined()
  })
})
