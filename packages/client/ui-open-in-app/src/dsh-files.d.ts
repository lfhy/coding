/** 文件插件发布的声明引用上游共享模块，绑定到其源码在 Coding 中实际使用的类型。 */
declare module '@deepseek-ai/dsh-client-store' {
  export type { EngineStoreHandle, SnapshotStore } from 'coding-client-runtime/client'
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  export type { HostObservable } from 'coding-client-ui-slots'
}

declare module '@deepseek-ai/dsh-session/types' {
  export type { SessionId } from 'coding-session/types'
}
