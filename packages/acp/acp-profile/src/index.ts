/**
 * 生成固定版本 ACP 程序的非敏感配置与隔离环境。
 * 本包不读写文件、不启动进程、不保存或解析凭据。
 * @module coding-acp-profile
 */
import { isAbsolute, join, normalize, parse } from 'node:path'
import type {
  PreparedProfile,
  ProfileAuth,
  ProfileCredentialRef,
  ProfileInput,
  ProfileResult,
  ProfileRoot,
} from './types.ts'

export type {
  BlockedProfile,
  GatewayAuth,
  PreparedProfile,
  ProfileAuth,
  ProfileCredentialRef,
  ProfileInput,
  ProfileResult,
  ProfileRoot,
  SecretBinding,
} from './types.ts'

/** 在用户确认网关前必须完整展示的风险说明。 */
export const GATEWAY_DISCLOSURE = '使用此网关会将 ChatGPT 访问令牌和对话内容转发给网关运营方。'

const REF = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u
const EMPTY_INHERITED = [
  'CODEX_CONFIG', 'DEFAULT_AUTH_REQUEST', 'APP_SERVER_LOGS', 'CODEX_PATH',
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
  'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy',
  'OPENAI_API_KEY', 'CODEX_API_KEY', 'OPENCODE_CONFIG', 'OPENCODE_CONFIG_CONTENT',
  'OPENCODE_CONFIG_DIR', 'LANG', 'LC_ALL', 'LC_CTYPE',
] as const

/** 所有外部对象仅接受声明的字段，避免把意外传入的密钥拼进输出。 */
function exact(value: unknown, allowed: readonly string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !allowed.includes(key))) {
    throw new TypeError('受管配置输入包含无效字段')
  }
}

/**
 * 校验根目录的词法形式；私有所有权、空目录和无符号链接由调用方验证。
 * @param value - 应用独占、预先隔离的绝对目录。
 * @returns 可传入生成器的目录标识。
 * @throws 路径不是规范的非根绝对路径。
 */
export function profileRoot(value: string): ProfileRoot {
  if (typeof value !== 'string' || !isAbsolute(value) || value !== normalize(value)
    || value === parse(value).root || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new TypeError('受管配置根目录必须是规范的非根绝对路径')
  }
  return value as ProfileRoot
}

/** 凭据服务的引用名称；错误中不能回显外部输入。 */
function credentialRef(value: unknown): ProfileCredentialRef {
  if (typeof value !== 'string' || !REF.test(value)) throw new TypeError('凭据引用名称无效')
  return value as ProfileCredentialRef
}

/** 只允许 HTTPS 或数值回环 HTTP；URL 各组成部分均须是非敏感信息。 */
function endpoint(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2048 || /[?#%\s\\]/u.test(value)) {
    throw new TypeError('服务地址无效')
  }
  let url: URL
  try { url = new URL(value) } catch { throw new TypeError('服务地址无效') }
  if (url.username || url.password || !/^[A-Za-z0-9/._~-]*$/u.test(url.pathname)
    || (url.protocol !== 'https:' && !(url.protocol === 'http:'
      && (url.hostname === '127.0.0.1' || url.hostname === '[::1]')))) {
    throw new TypeError('服务地址必须使用 HTTPS 或数值回环 HTTP，且不含凭据、查询或片段')
  }
  return url.toString().replace(/\/$/u, '')
}

function profileVersion(value: unknown): string {
  if (typeof value !== 'string' || !VERSION.test(value)) throw new TypeError('受管程序版本无效')
  return value
}

/** 校验所有分支，即使调用者绕过了 TypeScript 类型。 */
function validateAuth(value: unknown): ProfileAuth {
  exact(value, ['kind', 'baseUrl', 'apiKeyRef', 'confirmedTokenAndContentForwarding', 'gatewayKeyRef'])
  switch (value.kind) {
    case 'chatgpt':
      exact(value, ['kind'])
      return { kind: 'chatgpt' }
    case 'openai-api':
      exact(value, ['kind', 'baseUrl', 'apiKeyRef'])
      return { kind: 'openai-api', baseUrl: endpoint(value.baseUrl), apiKeyRef: credentialRef(value.apiKeyRef) }
    case 'chatgpt-gateway': {
      exact(value, ['kind', 'baseUrl', 'confirmedTokenAndContentForwarding', 'gatewayKeyRef'])
      const baseUrl = endpoint(value.baseUrl)
      if (value.confirmedTokenAndContentForwarding !== true) throw new TypeError(GATEWAY_DISCLOSURE)
      const gatewayKeyRef = value.gatewayKeyRef === undefined ? undefined : credentialRef(value.gatewayKeyRef)
      return {
        kind: 'chatgpt-gateway',
        baseUrl,
        confirmedTokenAndContentForwarding: true,
        ...(gatewayKeyRef === undefined ? {} : { gatewayKeyRef }),
      }
    }
    default:
      throw new TypeError('不支持的认证方式')
  }
}

/** 校验跨进程边界传入的程序标识。 */
function validateAgent(value: unknown): 'codex' | 'opencode' {
  if (value !== 'codex' && value !== 'opencode') throw new TypeError('不支持的 ACP 程序')
  return value
}

/**
 * 生成非敏感配置；不满足安全能力时返回 blocked，绝不提供可启动配置。
 * @param input - 程序、私有根目录与只含引用的认证参数。
 * @returns 配置及环境计划，或带原因的阻止状态。
 * @throws 输入不合法或网关风险未确认。
 */
export function prepareProfile(input: ProfileInput): ProfileResult {
  exact(input, ['agent', 'version', 'root', 'auth'])
  const root = profileRoot(input.root)
  const version = profileVersion(input.version)
  const auth = validateAuth(input.auth)
  if (validateAgent(input.agent) === 'opencode') return { status: 'blocked', reason: 'opencode-auto-install' }
  if (auth.kind === 'chatgpt-gateway') {
    return { status: 'blocked', reason: 'gateway-model-control', disclosure: GATEWAY_DISCLOSURE }
  }

  const home = join(root, 'home')
  const codexHome = join(root, 'codex')
  const common = [
    'cli_auth_credentials_store = "file"',
  ]
  const content = auth.kind === 'openai-api'
    ? [
      ...common,
      'model_provider = "coding_openai"',
      '',
      '[model_providers.coding_openai]',
      'name = "Coding OpenAI"',
      `base_url = ${JSON.stringify(auth.baseUrl)}`,
      'wire_api = "responses"',
      'env_key = "CODING_ACP_OPENAI_API_KEY"',
      '',
    ].join('\n')
    : [...common, 'model_provider = "openai"', 'forced_login_method = "chatgpt"', ''].join('\n')

  return {
    status: 'prepared',
    agent: 'codex',
    version,
    file: { path: join(codexHome, 'config.toml'), content },
    environment: {
      HOME: home,
      XDG_CONFIG_HOME: join(root, 'xdg', 'config'),
      XDG_DATA_HOME: join(root, 'xdg', 'data'),
      XDG_CACHE_HOME: join(root, 'xdg', 'cache'),
      XDG_STATE_HOME: join(root, 'xdg', 'state'),
      CODEX_HOME: codexHome,
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    },
    secrets: auth.kind === 'openai-api'
      ? [{ ref: credentialRef(auth.apiKeyRef), env: 'CODING_ACP_OPENAI_API_KEY' }]
      : [],
  }
}

function isArray(value: unknown): boolean {
  return Array.isArray(value)
}

/**
 * 以父环境变量名构造覆盖，运行前注入凭据；不得记录或持久化返回对象。
 * 仅供已证明实际在本机 spawn 且掌握完整继承环境的路径使用；本函数不会识别远端。
 * 调用方遇到远端或无法证明完整继承环境时必须拒绝执行，不得注入密钥。
 * @param profile - 本包生成的已准备配置。
 * @param parentNames - 紧邻本机 spawn 时父环境的全部键名，不含值。
 * @param secrets - 按 profile.secrets 顺序解析的密钥，仅在本次调用中使用。
 * @returns 可用于支持 undefined tombstone 的子进程环境覆盖。
 * @throws 环境键名或密钥数量、内容无效；错误不回显输入。
 */
export function spawnEnvironment(
  profile: PreparedProfile,
  parentNames: readonly string[],
  secrets: readonly string[],
): NodeJS.ProcessEnv {
  if (!isArray(parentNames) || !isArray(secrets) || secrets.length !== profile.secrets.length) {
    throw new TypeError('子进程环境输入无效')
  }
  const names = [...EMPTY_INHERITED, ...parentNames]
  if (names.some(name => typeof name !== 'string' || !name || /[=\u0000]/u.test(name))) {
    throw new TypeError('子进程环境变量名称无效')
  }
  if (secrets.some(value => typeof value !== 'string' || !value.trim() || /[\u0000\r\n]/u.test(value))) {
    throw new TypeError('子进程凭据不可用')
  }
  const env: NodeJS.ProcessEnv = Object.fromEntries(names.map(name => [name, undefined]))
  Object.assign(env, profile.environment)
  for (let index = 0; index < secrets.length; index++) {
    const binding = profile.secrets[index]
    if (binding) env[binding.env] = secrets[index]
  }
  return env
}
