/** 代码工作区入口文案键。 */
export const NS = 'ide'

export type IdeLocaleKey =
  | 'nav' | 'title' | 'headline' | 'description' | 'openFolder'
  | 'recent' | 'empty' | 'loading' | 'error' | 'entryError' | 'workspaceError'
  | 'files' | 'treeEmpty' | 'treeError' | 'treeTruncated' | 'retry'
  | 'openFiles' | 'openEditors' | 'noOpenEditors' | 'previewTabHint' | 'unsaved' | 'closeFile' | 'close' | 'editorLabel' | 'plainText' | 'lineColumn'
  | 'tooLarge' | 'unsupported' | 'loadError' | 'conflictKept' | 'draftKept' | 'reload'
  | 'editor' | 'saving' | 'saved' | 'save' | 'saveShortcut' | 'assistant'
  | 'workspaceHeadline' | 'workspaceDescription'
  | 'discardTitle' | 'discardDescription' | 'discard' | 'reloadTitle' | 'reloadDescription' | 'cancel'
  | 'switchWorkspace' | 'openOtherFolder' | 'split' | 'splitHint' | 'paneLabel' | 'closePane' | 'dropLeft' | 'dropRight' | 'dropTop' | 'dropBottom' | 'dropFile' | 'dropSplit' | 'dropExisting'
  | 'openEntry' | 'expandEntry' | 'collapseEntry' | 'renameEntry' | 'deleteEntry'
  | 'renameTitle' | 'renameDescription' | 'renameLabel' | 'renameConfirm'
  | 'deleteTitle' | 'deleteFileDescription' | 'deleteFolderDescription' | 'deleteConfirm'
  | 'entryBusy' | 'entryFailed' | 'entryConflict' | 'entryNameRequired'
  | 'renamedEntry' | 'movedEntry' | 'deletedEntry'

/** 简体中文文案。 */
export const zh: Record<IdeLocaleKey, string> = {
  nav: '代码工作区', title: '代码工作区', headline: '打开一个项目开始编码',
  description: '选择最近的工作区，或者从本机文件夹打开新项目。',
  openFolder: '打开文件夹', recent: '最近打开', empty: '还没有工作区，先打开一个文件夹。',
  loading: '正在读取工作区…', error: '无法读取工作区，请稍后重试。',
  entryError: '无法打开代码工作区，请重试。', workspaceError: '无法打开工作区，请重试。',
  files: '文件', treeEmpty: '这个目录还没有文件。', treeError: '无法读取目录。', treeTruncated: '目录条目较多，仅显示前面部分。',
  retry: '重试', openFiles: '打开的文件', openEditors: '打开的编辑器', noOpenEditors: '没有打开的编辑器',
  previewTabHint: '双击固定标签页', unsaved: '未保存', closeFile: '关闭 {name}', close: '关闭',
  editorLabel: '{name} 编辑器', plainText: '纯文本', lineColumn: '第 {line} 行，第 {column} 列',
  tooLarge: '文件太大，无法在编辑器中打开。', unsupported: '这种文件暂时只能在外部应用中查看。',
  loadError: '无法读取文件，请重试。', conflictKept: '文件已被其他操作修改，当前草稿已保留。', draftKept: '保存失败，当前草稿已保留。',
  reload: '重新载入', editor: '编辑器', saving: '保存中…', saved: '已保存', save: '保存', saveShortcut: '保存（⌘/Ctrl+S）',
  assistant: 'AI 助手', workspaceHeadline: '从左侧选择文件开始编码', workspaceDescription: '文件会在这里打开；右侧助手与当前工作区会话共用上下文。',
  discardTitle: '放弃未保存的更改？', discardDescription: '关闭 {name} 会丢弃当前草稿。', discard: '放弃并关闭',
  reloadTitle: '重新载入文件？', reloadDescription: '重新载入 {name} 会丢弃当前草稿。', cancel: '取消',
  switchWorkspace: '切换工作区', openOtherFolder: '打开其他文件夹…', split: '向右拆分',
  splitHint: '把当前文件拆到新的编辑器分组（也可直接拖动标签）', paneLabel: '编辑器分组 {index}',
  closePane: '关闭编辑器分组 {index}', dropLeft: '在左侧新建分组', dropRight: '在右侧新建分组',
  dropTop: '在上方新建分组', dropBottom: '在下方新建分组', dropFile: '松开打开文件',
  dropSplit: '松开在新分组打开', dropExisting: '切换到已打开文件',
  openEntry: '打开', expandEntry: '展开', collapseEntry: '收起',
  renameEntry: '重命名…', deleteEntry: '删除',
  renameTitle: '重命名', renameDescription: '给 {name} 起一个新名称，文件内容不受影响。',
  renameLabel: '名称', renameConfirm: '重命名',
  deleteTitle: '删除条目？', deleteFileDescription: '删除 {name}，此操作无法撤销。',
  deleteFolderDescription: '删除 {name} 及其中全部内容，此操作无法撤销。', deleteConfirm: '删除',
  entryBusy: '处理中…', entryFailed: '操作失败，请重试。', entryConflict: '同名条目已存在。',
  entryNameRequired: '名称不能为空。', renamedEntry: '已重命名为 {name}', movedEntry: '已移动到 {name}',
  deletedEntry: '已删除 {name}',
}

/** 英文文案。 */
export const en: Record<IdeLocaleKey, string> = {
  nav: 'Code', title: 'Code workspace', headline: 'Open a project and start coding',
  description: 'Choose a recent workspace or open a new project from a local folder.',
  openFolder: 'Open folder', recent: 'Recent', empty: 'No workspaces yet. Open a folder to get started.',
  loading: 'Loading workspaces…', error: 'Could not load workspaces. Try again later.',
  entryError: 'Could not open the code workspace. Try again.', workspaceError: 'Could not open the workspace. Try again.',
  files: 'Files', treeEmpty: 'This directory is empty.', treeError: 'Could not load this directory.', treeTruncated: 'This directory is large; only the first entries are shown.',
  retry: 'Retry', openFiles: 'Open files', openEditors: 'Open Editors', noOpenEditors: 'No open editors',
  previewTabHint: 'Double-click to pin tab', unsaved: 'Unsaved', closeFile: 'Close {name}', close: 'Close',
  editorLabel: '{name} editor', plainText: 'Plain text', lineColumn: 'Ln {line}, Col {column}',
  tooLarge: 'This file is too large to open in the editor.', unsupported: 'This file type can only be opened in an external app for now.',
  loadError: 'Could not read this file. Try again.', conflictKept: 'This file changed elsewhere. Your draft is preserved.', draftKept: 'Saving failed. Your draft is preserved.',
  reload: 'Reload', editor: 'Editor', saving: 'Saving…', saved: 'Saved', save: 'Save', saveShortcut: 'Save (⌘/Ctrl+S)',
  assistant: 'AI assistant', workspaceHeadline: 'Choose a file to start coding', workspaceDescription: 'Files open here; the assistant on the right shares the current workspace session.',
  discardTitle: 'Discard unsaved changes?', discardDescription: 'Closing {name} will discard your draft.', discard: 'Discard and close',
  reloadTitle: 'Reload this file?', reloadDescription: 'Reloading {name} will discard your draft.', cancel: 'Cancel',
  switchWorkspace: 'Switch workspace', openOtherFolder: 'Open another folder…', split: 'Split right',
  splitHint: 'Move this file into a new editor group (or drag the tab)', paneLabel: 'Editor group {index}',
  closePane: 'Close editor group {index}', dropLeft: 'New group on the left', dropRight: 'New group on the right',
  dropTop: 'New group above', dropBottom: 'New group below',
  dropFile: 'Drop to open file', dropSplit: 'Drop to open in new group', dropExisting: 'Switch to open file',
  openEntry: 'Open', expandEntry: 'Expand', collapseEntry: 'Collapse',
  renameEntry: 'Rename…', deleteEntry: 'Delete',
  renameTitle: 'Rename', renameDescription: 'Give {name} a new name. File content is unchanged.',
  renameLabel: 'Name', renameConfirm: 'Rename',
  deleteTitle: 'Delete entry?', deleteFileDescription: 'Delete {name}. This cannot be undone.',
  deleteFolderDescription: 'Delete {name} and everything inside. This cannot be undone.', deleteConfirm: 'Delete',
  entryBusy: 'Working…', entryFailed: 'The operation failed. Try again.', entryConflict: 'An entry with that name already exists.',
  entryNameRequired: 'Name must not be empty.', renamedEntry: 'Renamed to {name}', movedEntry: 'Moved to {name}',
  deletedEntry: 'Deleted {name}',
}
