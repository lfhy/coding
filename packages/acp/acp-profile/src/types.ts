/** 受管配置生成使用的非敏感类型。 @module coding-acp-profile/types */
import type { Branded } from 'coding-brand'

/** 调用方拥有并验证过的私有配置根目录；类型本身不证明文件所有权。 */
export type ProfileRoot = Branded<'AcpProfileRoot'>
/** 凭据引用是名称，不是凭据值。 */
export type ProfileCredentialRef = Branded<'AcpProfileCredentialRef'>

/** 用户确认转发风险后才可选择网关；当前版本仍会拒绝准备启动配置。 */
export interface GatewayAuth {
  kind: 'chatgpt-gateway'
  baseUrl: string
  confirmedTokenAndContentForwarding: boolean
  gatewayKeyRef?: string
}

/** 生成器接受的认证方式；密钥原文不属于此输入。 */
export type ProfileAuth =
  | { kind: 'openai-api'; baseUrl: string; apiKeyRef: string }
  | { kind: 'chatgpt' }
  | GatewayAuth

/** 必须针对单一程序和由应用拥有的私有根目录生成配置。 */
export interface ProfileInput {
  agent: 'codex' | 'opencode'
  /** 由受管发行解析器在运行时提供的实际 Codex 版本。 */
  version: string
  root: ProfileRoot
  auth: ProfileAuth
}

/** 运行时需要从凭据服务解析的引用与目标子进程变量。 */
export interface SecretBinding {
  ref: ProfileCredentialRef
  env: 'CODING_ACP_OPENAI_API_KEY'
}

/** 非敏感的生成结果，不包含密钥值。 */
export interface PreparedProfile {
  status: 'prepared'
  agent: 'codex'
  version: string
  file: { path: string; content: string }
  environment: Readonly<Record<string, string>>
  secrets: readonly SecretBinding[]
}

/** 不满足安全前提时不返回任何启动配置或环境。 */
export interface BlockedProfile {
  status: 'blocked'
  reason: 'opencode-auto-install' | 'gateway-model-control'
  disclosure?: string
}

/** 准备成功不代表已登录、安装或完成端到端验证。 */
export type ProfileResult = PreparedProfile | BlockedProfile
