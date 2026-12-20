/** 笔记页插件：外侧窄导航入口、独立主内容页与复用对话会话的 AI 助手轨。 */
import type { ClientContext } from 'coding-client-runtime/client'
import type { SessionId } from 'coding-session/types'
import type {} from 'coding-client-locale/client'
import type {} from 'coding-client-ui-layout/client'
import { createNotesConversation, createNotesNavigation } from './navigation.ts'
import { NotesNavigationEntry } from './NavigationEntry.tsx'
import { NotesPage } from './NotesPage.tsx'
import { exportImage, exportMarkdown, exportPdf, exportWord } from './export/index.ts'
import { createNotesUiStore } from './notes-ui-store.ts'
import { en, zh, type NotesLocaleKey } from './locales.ts'

const NS = 'notes'
const PAGE = 'notes'

declare module 'coding-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** 笔记页文案。 */
    'notes': NotesLocaleKey
  }
  interface SlotMap {
    /** 当前 PPTX 的内容区由演示文稿工作台提供，路径相对当前会话目录。 */
    'notes.document.ppt': { kind: 'single'; scope: 'session'; owner: { shown: boolean; path: string } }
    /** 当前思维导图的内容区由编辑器提供，路径相对笔记根目录。 */
    'notes.document.mindmap': { kind: 'single'; scope: 'session'; owner: { shown: boolean; path: string } }
    /** 当前流程图的内容区由流程图编辑器提供，路径相对笔记根目录。 */
    'notes.document.flowchart': { kind: 'single'; scope: 'session'; owner: { shown: boolean; path: string } }
    /** Word 和 Excel 的编辑与导出由办公编辑器提供，路径相对笔记根目录。 */
    'notes.document.office': { kind: 'single'; scope: 'session'; owner: { shown: boolean; path: string; kind: 'word' | 'excel' } }
  }
}

/** 笔记插件的注入声明。 */
export const inject = ['slots', 'locale', 'layout', 'sessions', 'connection']

/**
 * 注册笔记导航入口与主内容页。
 * @param ctx - 浏览器插件 Context。
 * @returns 各注册项由当前插件的生命周期管理。
 */
export function apply(ctx: ClientContext): void {
  // 只在本次运行内记住笔记页显示过哪个对话：切到别的页面再回来要接续它，
  // 重开窗口后的第一次进入则回到带历史列表的欢迎页。
  let pageConversation: SessionId | undefined
  ctx.effect(() => ctx.layout.page.subscribe(() => {
    const page = ctx.layout.page.getSnapshot()
    if (page?.kind === PAGE) pageConversation = page.sessionId
  }), 'ui-notes: remember page conversation')
  const openNotes = createNotesNavigation(ctx, () => pageConversation)
  const startConversation = createNotesConversation(ctx)
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-notes: dictionaries')
  // 助手头部的「新对话」入口由笔记页提供：新会话仍以笔记目录为工作目录。
  ctx.effect(() => ctx.layout.attachPageConversation(startConversation), 'ui-notes: new assistant conversation')
  ctx.slots.inject('shell.navigation.entry', () => ctx.slots.register({
    name: 'shell.navigation.entry', id: 'notes', order: 15, locale: NS,
    inject: () => ({ hooks: { notesPage: ctx.layout.page }, openNotes }),
  }, NotesNavigationEntry))
  ctx.slots.inject('shell.page', () => ctx.slots.register({
    name: 'shell.page', key: PAGE, locale: NS, store: createNotesUiStore,
    inject: () => ({ exporters: { markdown: exportMarkdown, word: exportWord, pdf: exportPdf, image: exportImage } }),
    children: {
      'notes.document.ppt': { kind: 'single', scope: 'session' },
      'notes.document.mindmap': { kind: 'single', scope: 'session' },
      'notes.document.flowchart': { kind: 'single', scope: 'session' },
      'notes.document.office': { kind: 'single', scope: 'session' },
    },
  }, NotesPage))
}
