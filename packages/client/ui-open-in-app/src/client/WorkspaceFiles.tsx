/** 文件页和预览中的导航器复用官方插件实例。右键动作始终使用 Host 提供的工作区段链。 */
import { useCallback, useState, type ReactNode } from 'react'
import {
  FilesBody, FileNavigator, FileTree, NavigatorToggle, FILL_BELOW, FULLSCREEN_QUERY, type FileTreeInput, type TreeEntry,
} from '@deepseek-ai/dsh-client-ui-sidebar-files/coding'
import { isRemoteWorkspacePath } from 'coding-client-runtime/client'
import { sessionFileAddress } from '@deepseek-ai/dsh-util-workspace-path'
import {
  Button, IconBrowseOutline16, IconEditOutline16, IconFolderOpenOutline16, IconRightUpOutline16, IconTrashOutline16,
  Input, Menu, Modal, Toast, type MenuEntry,
} from 'coding-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime, PropsStore } from 'coding-client-ui-slots'
import type { PaneId } from './dock.ts'
import type { NS } from './locales.ts'
import type { FileSource, FileStore } from './sidebar-files.ts'
import type {
  WorkspaceEntryAction, WorkspaceEntryActionResult, WorkspaceEntryMutationResult, WorkspaceEntryRemovalResult, WorkspaceFileEntry,
} from './wire.ts'
import css from './WorkspaceFiles.module.css'

/** 目录树和预览工具栏由同一分栏控制。 */
export interface WorkspaceFilesOwner {
  mode: 'page' | 'navigator' | 'toggle'
  paneId: PaneId
  tabId: string
  segments: readonly string[]
  onOpen: (entry: WorkspaceFileEntry) => void
  entryAction: (segments: readonly string[], action: WorkspaceEntryAction, signal?: AbortSignal) => Promise<WorkspaceEntryActionResult>
  renameEntry: (segments: readonly string[], name: string, signal?: AbortSignal) => Promise<WorkspaceEntryMutationResult>
  removeEntry: (segments: readonly string[], recursive: boolean, signal?: AbortSignal) => Promise<WorkspaceEntryRemovalResult>
}

type WorkspaceFilesProps = PropsRuntime<'workbench.files'> & PropsStore<FileStore> & InjectFace<FileSource> & PropsLocale<typeof NS>

/**
 * 紧凑显示文件大小。
 * @param size 文件字节数，目录或未获取大小的条目可以省略。
 * @returns 带二进制单位的文本，缺少大小时返回空串。
 */
export function formatBytes(size: number | undefined): string {
  if (size === undefined) return ''
  if (size < 1024) return `${String(size)} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(size < 10 * 1024 ? 1 : 0)} KiB`
  if (size < 1024 * 1024 * 1024) {
    return `${(size / (1024 * 1024)).toFixed(size < 10 * 1024 * 1024 ? 1 : 0)} MiB`
  }
  return `${(size / (1024 * 1024 * 1024)).toFixed(1)} GiB`
}

/** 右键菜单的定位信息；矩形在打开时固定，避免每次渲染都重建定位回调。 */
interface TreeMenuState {
  readonly entry: WorkspaceFileEntry
  readonly rect: DOMRect
  readonly open: () => void
}

/** 目录树条目上的对话框目标；重命名与删除共用同一份选中信息。 */
interface EntryDialogState {
  readonly entry: WorkspaceFileEntry
}

/**
 * 组装同一个官方文件插件的整页、预览旁目录和标题栏开关。
 * @param props 会话文件操作、分栏和官方状态。
 * @returns 当前插槽对应的文件界面。
 */
export function WorkspaceFiles(props: WorkspaceFilesProps): ReactNode {
  const { t, mode, paneId, tabId, onOpen, entryAction, renameEntry, removeEntry, refresh } = props
  const cwd = props.useSessions(list => list.byId[props.sessionId]?.cwd)
  const displayPath = props.useDisplayPath(value => value)
    ?? (cwd && isRemoteWorkspacePath(cwd) ? t('files.label') : cwd)
  const width = props.useRowWidth(paneId)
  const page = mode === 'page'
  const info = {
    cwd,
    panel: { id: paneId },
    tab: {
      ...props.binding(tabId), id: tabId, navigation: {},
      contentId: page ? 'sidebar://files' : sessionFileAddress(props.sessionId, props.segments.join('/')),
    },
  }
  const [menu, setMenu] = useState<TreeMenuState | null>(null)
  const [renameTarget, setRenameTarget] = useState<EntryDialogState | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<EntryDialogState | null>(null)
  const [entryName, setEntryName] = useState('')
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null)
  const notify = (text: string): void => {
    setToast(previous => ({ id: (previous?.id ?? 0) + 1, text }))
  }

  // Menu 的定位副作用以该回调为依赖；每次渲染新建会不断重排，因此按当前菜单缓存。
  const anchorRect = useCallback(() => menu?.rect ?? null, [menu])

  /** 系统动作没有本地状态可改，成功只关闭菜单；拒绝按错误码提示。 */
  const runEntryAction = async (entry: WorkspaceFileEntry, action: WorkspaceEntryAction): Promise<void> => {
    try {
      const result = await entryAction(entry.segments, action)
      if (!result.ok) {
        notify(result.error.code === 'workspace-unavailable' ? t('files.action.remote') : t('files.action.failed'))
      }
    } catch {
      notify(t('files.action.failed'))
    }
  }

  const submitRename = async (): Promise<void> => {
    const target = renameTarget
    const name = entryName.trim()
    if (target === null || busy) return
    if (name === '' || name === target.entry.name) {
      setRenameTarget(null)
      return
    }
    setBusy(true)
    try {
      const result = await renameEntry(target.entry.segments, name)
      if (!result.ok) {
        notify(result.error.code === 'file-conflict' ? t('files.action.conflict') : t('files.action.failed'))
        return
      }
      notify(t('files.action.renamed', { name: result.value.name }))
      setRenameTarget(null)
      refresh(paneId)
    } catch {
      notify(t('files.action.failed'))
    } finally {
      setBusy(false)
    }
  }

  const submitDelete = async (): Promise<void> => {
    const target = deleteTarget
    if (target === null || busy) return
    setBusy(true)
    try {
      const result = await removeEntry(target.entry.segments, target.entry.type === 'directory')
      if (!result.ok) {
        notify(t('files.action.failed'))
        return
      }
      notify(t('files.action.deleted', { name: target.entry.name }))
      setDeleteTarget(null)
      refresh(paneId)
    } catch {
      notify(t('files.action.failed'))
    } finally {
      setBusy(false)
    }
  }

  const menuEntries: MenuEntry[] = menu === null ? [] : [
    { id: 'open', label: t('files.menu.open'), icon: <IconFolderOpenOutline16 size={16} /> },
    { id: 'reveal', label: t('files.menu.reveal'), icon: <IconBrowseOutline16 size={16} /> },
    { id: 'openExternal', label: t('files.menu.openExternal'), icon: <IconRightUpOutline16 size={16} /> },
    { type: 'separator', id: 'edit-divider' },
    { id: 'rename', label: t('files.menu.rename'), icon: <IconEditOutline16 size={16} /> },
    { id: 'delete', label: t('files.menu.delete'), icon: <IconTrashOutline16 size={16} />, danger: true },
  ]

  if (mode === 'toggle') return <NavigatorToggle {...props} info={info} />

  const renderTree = (_name: string, input: FileTreeInput) => {
    const open = (row: TreeEntry) => {
      const entry = props.entry(row.path)
      if (entry?.type === 'file') {
        // 窄栏目录树覆盖正文，选定文件后把预览和键盘焦点一起交还给新标签。
        if ((width !== undefined && width < FILL_BELOW) || (typeof matchMedia === 'function' && matchMedia(FULLSCREEN_QUERY).matches)) props.hide(paneId)
        onOpen(entry)
      } else if (entry?.type === 'directory') {
        input.onToggle(row, !input.expanded.includes(row.path))
      }
    }
    return <FileTree {...input} t={t} onOpen={open}
      retry={() => { refresh(paneId) }}
      rowTriggerProps={(row: TreeEntry) => ({
        onContextMenu: (event: React.MouseEvent) => {
          const entry = props.entry(row.path)
          if (!entry) return
          event.preventDefault()
          setMenu({ entry, open: () => { open(row) }, rect: new DOMRect(event.clientX, event.clientY, 1, 1) })
        },
      })}
      Accessory={({ entry }: { entry: TreeEntry }) => {
        const size = props.entry(entry.path)?.size
        return size === undefined ? null : <span className={css.size}>{formatBytes(size)}</span>
      }} />
  }
  const navigator = <FileNavigator {...props} info={info} page={page} renderFactorySlot={renderTree} />
  return (
    <>
      {page ? <FilesBody {...props} info={info} displayPath={displayPath}>{navigator}</FilesBody> : navigator}
      {menu !== null && <Menu open portal keyboardNavigation compact anchor={null} items={menuEntries}
        onSelect={(id) => {
          const { entry } = menu
          setMenu(null)
          if (id === 'open') {
            menu.open()
            return
          }
          if (id === 'reveal' || id === 'openExternal') {
            void runEntryAction(entry, id === 'reveal' ? 'reveal' : 'open')
            return
          }
          if (id === 'rename') {
            setEntryName(entry.name)
            setRenameTarget({ entry })
            return
          }
          setDeleteTarget({ entry })
        }}
        onClose={() => { setMenu(null) }}
        getAnchorRect={anchorRect} />}
      {renameTarget !== null && <Modal open title={t('files.rename.title')} closeLabel={t('files.close')} trapFocus
        description={t('files.rename.description', { name: renameTarget.entry.name })}
        onClose={() => { if (!busy) setRenameTarget(null) }}
        footer={<>
          <Button variant="outline" disabled={busy}
            onClick={() => { setRenameTarget(null) }}>{t('files.cancel')}</Button>
          <Button disabled={busy || entryName.trim() === ''}
            onClick={() => { void submitRename() }}>
            {busy ? t('files.action.busy') : t('files.rename.confirm')}
          </Button>
        </>}>
        <label className={css.entryField}>
          <span>{t('files.rename.label')}</span>
          <Input value={entryName} autoFocus aria-label={t('files.rename.label')}
            onChange={(event) => { setEntryName(event.target.value) }} />
        </label>
      </Modal>}
      {deleteTarget !== null && <Modal open title={t('files.delete.title')} closeLabel={t('files.close')} trapFocus
        description={deleteTarget.entry.type === 'directory'
          ? t('files.delete.directory', { name: deleteTarget.entry.name })
          : t('files.delete.file', { name: deleteTarget.entry.name })}
        onClose={() => { if (!busy) setDeleteTarget(null) }}
        footer={<>
          <Button variant="outline" disabled={busy}
            onClick={() => { setDeleteTarget(null) }}>{t('files.cancel')}</Button>
          <Button disabled={busy} onClick={() => { void submitDelete() }}>
            {busy ? t('files.action.busy') : t('files.delete.confirm')}
          </Button>
        </>} />}
      {toast !== null && <Toast key={toast.id} text={toast.text} onDone={() => { setToast(null) }} />}
    </>
  )
}
