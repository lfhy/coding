/** 内嵌 draw.io 编辑器、保存状态与冲突提示使用独立的文案命名空间。 */
export const NS = 'flowchart'

/** 简体中文文案；键集合同时约束其他语言。 */
export const zh = {
  title: 'draw.io',
  canvas: 'draw.io 流程图编辑器',
  controls: '流程图操作',
  loading: '正在打开 draw.io…',
  editorFailed: '本地 draw.io 编辑器未能加载。',
  retryOpen: '重新打开',
  ready: '已连接',
  saving: '正在保存…',
  saveFailed: '无法保存更改，请重试。',
  retry: '重试保存',
  refresh: '重新读取流程图',
  refreshing: '正在重新读取…',
  missing: '这张流程图已被删除或移走。',
  loadFailed: '无法打开流程图，请刷新后重试。',
  conflict: '这张流程图已在别处更新。重新加载会读取最新内容并舍弃未保存的改动。',
  reload: '重新加载',
}

/** 流程图可本地化的文案键。 */
export type FlowchartLocaleKey = keyof typeof zh

/** 英语文案。 */
export const en: Record<FlowchartLocaleKey, string> = {
  title: 'draw.io',
  canvas: 'draw.io flowchart editor',
  controls: 'Flowchart actions',
  loading: 'Opening draw.io…',
  editorFailed: 'The local draw.io editor could not load.',
  retryOpen: 'Reopen editor',
  ready: 'Connected',
  saving: 'Saving…',
  saveFailed: 'Could not save the changes. Try again.',
  retry: 'Try saving again',
  refresh: 'Reload flowchart',
  refreshing: 'Reloading…',
  missing: 'This flowchart was deleted or moved.',
  loadFailed: 'Could not open the flowchart. Refresh to try again.',
  conflict: 'This flowchart was updated elsewhere. Reloading reads the latest content and discards unsaved changes.',
  reload: 'Reload',
}
