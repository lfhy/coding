/**
 * Overlay-slot contract surface of the slash plugin. The
 * 'conversation.input.overlay' slot is OWNED by the ui-conversation composer
 * entry (declaring is claiming: anchor, children declaration, lifecycle),
 * but the SlotMap type merge lives here: the owner package depends on this
 * one, so the dependency direction admits no reverse type import, and a
 * type-erased registration is ruled out. The owner's
 * program picks this merge up transitively through its ui-input-trigger imports.
 */
// Type-only edge: the SlotMap augmentation below merges into this package's interface.
import type {} from 'coding-client-ui-slots'
import type { SnapshotStore } from 'coding-client-runtime/client'
import type { MenuState } from '../core/contract.ts'

declare module 'coding-client-ui-slots' {
  interface SlotMap {
    /**
     * The InputBar floating overlay anchor: MenuView (this package) and the
     * popupSelect shell (ui-commands) contribute list entries; each reads its
     * own store and renders null while closed. Declared (children table) by
     * ui-conversation's composer entry; the anchor hides with the input
     * under a takeover.
     */
    'conversation.input.overlay': { kind: 'list'; scope: 'session' }
  }
}

/** 输入菜单与按钮共用启动来源，键入触发的候选列表无需等待过渡。 */
export interface MenuViewInjected {
  hooks: {
    menu: SnapshotStore<MenuState>
    launcher: SnapshotStore<string | null>
  }
  /**
   * 通过服务提交指针选中的候选项。
   * @param source - 候选来源名称。
   * @param index - 组内的候选项索引。
   */
  onPick: (source: string, index: number) => void
  /** 在输入区外按下指针时收起菜单。 */
  onDismiss: () => void
}
