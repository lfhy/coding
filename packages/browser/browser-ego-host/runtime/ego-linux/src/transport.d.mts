/**
 * `transport.mjs` 的伴随声明：运行时仍由 ego CLI 直接执行，测试通过
 * 这份最小签名获得动态导入的模块边界。
 */
export interface Transport {
  sendRaw(payload: string): void
  bind(runtime: {
    sendCDPMessage(payload: string): void
    onCDPMessage(text: string): void
    onSendCDPMessageError(message: string, code: string): void
  }): void
  close(): void
}

export function connectCdp(wsUrl: string): Promise<Transport>
