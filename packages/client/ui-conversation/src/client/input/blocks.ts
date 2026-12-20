/** 按会话记录当前输入阻塞原因，Host 仍会在实际发送时独立校验路由。 */
import { createSnapshotStore } from 'coding-client-runtime/client'
import type { SessionId, SnapshotStore } from 'coding-client-runtime/client'
import type { ComposerBlock, ComposerBlocks } from '../contract/input.ts'

/** 每个插件实例各自持有一份会话阻塞表。 */
export class ComposerBlockRegistry implements ComposerBlocks {
  private readonly stores = new Map<SessionId, SnapshotStore<ComposerBlock | undefined>>()

  /** @inheritdoc */
  set(sessionId: SessionId, block: ComposerBlock | undefined): void {
    const store = this.storeFor(sessionId)
    const current = store.getSnapshot()
    if (current?.reason === block?.reason) return
    store.set(block)
  }

  /** @inheritdoc */
  storeFor(sessionId: SessionId): SnapshotStore<ComposerBlock | undefined> {
    const existing = this.stores.get(sessionId)
    if (existing !== undefined) return existing
    const created = createSnapshotStore<ComposerBlock | undefined>(undefined)
    this.stores.set(sessionId, created)
    return created
  }

  /** @inheritdoc */
  forget(sessionId: SessionId): void {
    this.stores.delete(sessionId)
  }
}
