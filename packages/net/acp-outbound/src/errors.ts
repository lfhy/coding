/** ACP 出站解析的脱敏错误。 */
import type { AcpOutboundErrorCode } from './types.ts'

/** 错误只提供固定诊断，不保留可能含凭据的输入或原始异常。 */
export class AcpOutboundError extends Error {
  /** 稳定机器码。 */
  readonly code: AcpOutboundErrorCode

  /**
   * @param code - 便于调用方区分故障来源的机器码。
   * @param message - 不含外部输入的固定诊断。
   */
  constructor(code: AcpOutboundErrorCode, message: string) {
    super(message)
    this.name = 'AcpOutboundError'
    this.code = code
  }
}
