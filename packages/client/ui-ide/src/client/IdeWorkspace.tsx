/** 打开工作区后的 IDE：文件树、可拖拽分屏的编辑器分组与共享页面助手。 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, DragEvent } from 'react'
import {
  Button, IconCheckOutline14, IconCodeOutline16, IconFolderOpenOutline16, IconSparkle16, Input, Menu, Modal, Toast,
  type MenuEntry,
} from 'coding-client-ui-primitives'
import type { PropsLocale } from 'coding-client-ui-slots'
import type { SessionId, WorkspaceId, WorkspaceView } from 'coding-client-runtime/client'
import type { WorkspaceFilesService } from 'coding-client-ui-open-in-app/client'
import { dropSideOf, dropTabSideOf } from './ide-drag.ts'
import { IdeEditor } from './IdeEditor.tsx'
import { IdeFileTree, type IdeEntryTarget } from './IdeFileTree.tsx'
import { IdeLayoutTree } from './IdeLayoutTree.tsx'
import type { IdeOpenEditorRow } from './IdeOpenEditors.tsx'
import { IdeTabs, type IdeTabDocument } from './IdeTabs.tsx'
import { focusedPane } from './ide-store.ts'
import type { IdeActionsBaked, IdeDocument, IdePaneState, IdeSplitSide, IdeWorkspaceView } from './ide-store.ts'
import { NS } from './locales.ts'
import css from './IdeWorkspace.module.css'

type DocumentRef = Pick<IdeDocument, 'path' | 'name' | 'segments'>
type DragState =
  | { kind: 'tab'; paneId: string; path: string }
  | { kind: 'file'; ref: DocumentRef }

/** 拖拽落点来自当前渲染的分组，找不到只可能是外部篡改。 */
function paneById(view: IdeWorkspaceView, paneId: string): IdePaneState {
  const pane = view.panes.find(candidate => candidate.id === paneId)
  /* v8 ignore next -- 分组 id 只由当前渲染提供。 */
  if (pane === undefined) throw new Error('ide workspace: unknown pane')
  return pane
}

interface IdeWorkspaceProps {
  workspace: WorkspaceView
  /** 最近工作区，供页头切换菜单使用。 */
  workspaces: readonly WorkspaceView[]
  /** 文件读写使用的会话：该工作区绑定的会话。 */
  fileSessionId: SessionId
  view: IdeWorkspaceView
  actions: IdeActionsBaked
  workspaceFiles: WorkspaceFilesService
  /** 页内切换到另一个工作区；由页面协调会话与路由。 */
  onSwitchWorkspace: (workspaceId: WorkspaceId) => void
  /** 回到欢迎页重新选择目录。 */
  onOpenFolder: () => void
  sidebarCollapsed: boolean
  sidebarWidth: number
  assistantOpen: boolean
  assistantPanelId: string
  toggleAssistant: () => void
  closePage: () => void
  t: PropsLocale<typeof NS>['t']
}

function segmentsOf(path: string): string[] {
  return path === '' ? [] : path.split('/')
}

/** 分组内的标签按 store 顺序取出文档快照，并附加本组的预览状态。 */
function documentsOf(view: IdeWorkspaceView, pane: IdePaneState): IdeTabDocument[] {
  return pane.paths
    .map(path => view.documents[path])
    .filter((document): document is IdeDocument => document !== undefined)
    .map(document => ({ ...document, preview: pane.previewPath === document.path }))
}

/** 打开编辑器按首次出现顺序去重；任一分组固定同一文件时不再显示为预览。 */
function openEditorsOf(view: IdeWorkspaceView): IdeOpenEditorRow[] {
  const rows: IdeOpenEditorRow[] = []
  const seen = new Set<string>()
  for (const pane of view.panes) {
    for (const document of documentsOf(view, pane)) {
      if (seen.has(document.path)) continue
      seen.add(document.path)
      const instances = view.panes.filter(candidate => candidate.paths.includes(document.path))
      rows.push({
        path: document.path, name: document.name, paneId: pane.id,
        active: pane.id === view.activePaneId && pane.activePath === document.path,
        dirty: document.dirty,
        preview: instances.every(candidate => candidate.previewPath === document.path),
      })
    }
  }
  return rows
}

/** 工作区 IDE 内容；请求生命周期与保存冲突都留在当前页面实例内。 */
export function IdeWorkspace({
  workspace, workspaces, fileSessionId, view, actions, workspaceFiles, onSwitchWorkspace, onOpenFolder,
  sidebarCollapsed, sidebarWidth, assistantOpen, assistantPanelId, toggleAssistant, closePage, t,
}: IdeWorkspaceProps) {
  const workspaceId = workspace.workspaceId
  const activePane = focusedPane(view)
  const active = activePane.activePath === null ? undefined : view.documents[activePane.activePath]
  const openEditors = openEditorsOf(view)
  const [savingPath, setSavingPath] = useState<string | null>(null)
  const [closePending, setClosePending] = useState<string | null>(null)
  const [reloadPending, setReloadPending] = useState<string | null>(null)
  const [renameTarget, setRenameTarget] = useState<IdeEntryTarget | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<IdeEntryTarget | null>(null)
  const [entryName, setEntryName] = useState('')
  const [entryBusy, setEntryBusy] = useState(false)
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [dragging, setDragging] = useState<DragState | null>(null)
  const [dropHint, setDropHint] = useState<{ paneId: string; side: IdeSplitSide } | null>(null)
  const [fileDropHint, setFileDropHint] = useState<{
    paneId: string
    area: 'tabs' | 'body'
    side?: IdeSplitSide
    text: string
  } | null>(null)
  const alive = useRef(true)
  const heading = useRef<HTMLHeadingElement>(null)
  const viewRef = useRef(view)
  viewRef.current = view
  const directoryRequests = useRef(new Map<string, AbortController>())
  const fileRequests = useRef(new Map<string, AbortController>())

  useEffect(() => {
    alive.current = true
    heading.current?.focus({ preventScroll: true })
    return () => { alive.current = false }
  }, [])

  // 原生拖拽可能在 React 源节点卸载后结束；窗口级兜底确保光标、提示和拖动态一起回收。
  useEffect(() => {
    const finish = (): void => {
      setDragging(null)
      setDropHint(null)
      setFileDropHint(null)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') finish()
    }
    window.addEventListener('dragend', finish)
    window.addEventListener('drop', finish)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('dragend', finish)
      window.removeEventListener('drop', finish)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [])

  const loadDirectory = useCallback(async (path: string): Promise<void> => {
    directoryRequests.current.get(path)?.abort()
    const controller = new AbortController()
    directoryRequests.current.set(path, controller)
    actions.setDirectory(workspaceId, path, 'loading')
    try {
      const payload = await workspaceFiles.list(fileSessionId, segmentsOf(path), controller.signal)
      if (controller.signal.aborted) return
      actions.setDirectory(workspaceId, path, 'ready', payload.entries, payload.truncated)
    } catch {
      if (!controller.signal.aborted) actions.setDirectory(workspaceId, path, 'error')
    } finally {
      if (directoryRequests.current.get(path) === controller) directoryRequests.current.delete(path)
    }
  }, [actions, fileSessionId, workspaceId, workspaceFiles])

  const readDocument = useCallback(async (ref: DocumentRef): Promise<void> => {
    fileRequests.current.get(ref.path)?.abort()
    const controller = new AbortController()
    fileRequests.current.set(ref.path, controller)
    try {
      const payload = await workspaceFiles.read(fileSessionId, ref.segments, controller.signal)
      if (controller.signal.aborted) return
      // 编辑器只接受文本：图片、视频与超限／二进制条目都按不可编辑处理。
      if (payload.content.kind === 'image' || payload.content.kind === 'video'
        || payload.content.kind === 'unsupported') {
        const tooLarge = payload.content.kind === 'unsupported' && payload.content.reason === 'too-large'
        actions.failTab(workspaceId, ref.path, tooLarge ? 'too-large' : 'unsupported', 'unsupported')
        return
      }
      actions.readyTab(workspaceId, ref.path, payload.content.text, payload.version)
    } catch {
      if (!controller.signal.aborted) actions.failTab(workspaceId, ref.path, 'load')
    } finally {
      if (fileRequests.current.get(ref.path) === controller) fileRequests.current.delete(ref.path)
    }
  }, [actions, fileSessionId, workspaceId, workspaceFiles])

  // 进入工作区（含切回）时补齐未加载的目录与正文：切换瞬间被中断的读取在这里重来。
  useEffect(() => {
    if (viewRef.current.directories['']?.status !== 'ready') void loadDirectory('')
    for (const document of Object.values(viewRef.current.documents)) {
      if (document.status === 'loading') void readDocument(document)
    }
    const directories = directoryRequests.current
    const files = fileRequests.current
    return () => {
      for (const controller of directories.values()) controller.abort()
      for (const controller of files.values()) controller.abort()
      directories.clear()
      files.clear()
    }
  }, [loadDirectory, readDocument])

  const openFile = (path: string, name: string, segments: readonly string[]): void => {
    const existing = viewRef.current.documents[path]
    actions.openTab(workspaceId, path, name, segments, 'preview')
    if (existing === undefined) void readDocument({ path, name, segments })
  }

  /** 条目所在目录的路径键：目录缓存的键就是父段链拼接结果。 */
  const parentOf = (segments: readonly string[]): string => segments.slice(0, -1).join('/')
  /** 树内路径由父目录路径与名称拼接，与 provider 段链无关。 */
  const childPath = (parentPath: string, name: string): string => parentPath === '' ? name : `${parentPath}/${name}`
  const parentPathOf = (path: string): string => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
  const notify = (text: string): void => {
    setToast(previous => ({ id: (previous?.id ?? 0) + 1, text }))
  }
  const failureCopy = (code: string): string => code === 'file-conflict' ? t('entryConflict') : t('entryFailed')

  /** 重命名：Host 返回新段链后重写本地标签与目录缓存。 */
  const submitRename = async (): Promise<void> => {
    const target = renameTarget
    const name = entryName.trim()
    if (target === null || entryBusy) return
    if (name === '' || name === target.name) {
      setRenameTarget(null)
      return
    }
    setEntryBusy(true)
    try {
      const result = await workspaceFiles.rename(fileSessionId, target.segments, name)
      if (!result.ok) {
        notify(failureCopy(result.error.code))
        return
      }
      actions.renamePath(workspaceId,
        { path: target.path, name: target.name, segments: target.segments },
        { path: childPath(parentPathOf(target.path), result.value.name), name: result.value.name, segments: result.value.segments })
      setRenameTarget(null)
      notify(t('renamedEntry', { name: result.value.name }))
      void loadDirectory(parentOf(target.segments))
    } catch {
      notify(t('entryFailed'))
    } finally {
      if (alive.current) setEntryBusy(false)
    }
  }

  /** 删除：目录连同后代一起删除，确认弹窗已经说明不可撤销。 */
  const submitDelete = async (): Promise<void> => {
    const target = deleteTarget
    if (target === null || entryBusy) return
    setEntryBusy(true)
    try {
      const result = await workspaceFiles.remove(fileSessionId, target.segments, target.type === 'directory')
      if (!result.ok) {
        notify(failureCopy(result.error.code))
        return
      }
      actions.dropPath(workspaceId, target.path)
      setDeleteTarget(null)
      notify(t('deletedEntry', { name: target.name }))
      void loadDirectory(parentOf(target.segments))
    } catch {
      notify(t('entryFailed'))
    } finally {
      if (alive.current) setEntryBusy(false)
    }
  }

  /** 拖到另一个目录：源与目标父目录都要重新读取，标签路径整体跟着搬。 */
  const moveEntry = (target: IdeEntryTarget, directory: IdeEntryTarget): void => {
    void (async () => {
      try {
        const result = await workspaceFiles.move(fileSessionId, target.segments, directory.segments)
        if (!result.ok) {
          notify(failureCopy(result.error.code))
          return
        }
        actions.renamePath(workspaceId,
          { path: target.path, name: target.name, segments: target.segments },
          { path: childPath(directory.path, result.value.name), name: result.value.name, segments: result.value.segments })
        notify(t('movedEntry', { name: result.value.name }))
        void loadDirectory(parentOf(target.segments))
        void loadDirectory(directory.path)
      } catch {
        notify(t('entryFailed'))
      }
    })()
  }

  /** 打开右键菜单的重命名／删除弹窗，并带入当前名称；触发器焦点由菜单关闭逻辑恢复。 */
  const editEntry = (kind: 'rename' | 'delete', target: IdeEntryTarget, _trigger: HTMLButtonElement): void => {
    if (kind === 'rename') {
      setEntryName(target.name)
      setRenameTarget(target)
      return
    }
    setDeleteTarget(target)
  }

  /** 拖拽文件始终固定打开；目标已有标签时新建相邻分组，空分组则直接打开。 */
  const openDraggedFile = (paneId: string, ref: DocumentRef, side: IdeSplitSide = 'right'): void => {
    const current = viewRef.current
    const opened = current.panes.find(pane => pane.paths.includes(ref.path))
    if (opened !== undefined) {
      actions.activateTab(workspaceId, opened.id, ref.path)
      return
    }
    const target = paneById(current, paneId)
    if (target.paths.length === 0) {
      actions.focusPane(workspaceId, paneId)
      actions.openTab(workspaceId, ref.path, ref.name, ref.segments, 'pinned')
    } else {
      actions.openSplitTab(workspaceId, paneId, ref.path, ref.name, ref.segments, side)
    }
    void readDocument(ref)
  }

  /** 只有目标已有标签且文件尚未打开时才需要新建分组。 */
  const fileDropSide = (ref: DocumentRef, paneId: string, side: IdeSplitSide): IdeSplitSide | undefined => {
    const current = viewRef.current
    if (current.panes.some(pane => pane.paths.includes(ref.path))) return undefined
    const target = paneById(current, paneId)
    return target.paths.length === 0 ? undefined : side
  }

  /** 悬停文案按最终落点行为区分，避免用户以为会替换当前预览。 */
  const fileDropCopy = (ref: DocumentRef, paneId: string): string => {
    const current = viewRef.current
    if (current.panes.some(pane => pane.paths.includes(ref.path))) return t('dropExisting')
    const target = paneById(current, paneId)
    return target.paths.length === 0 ? t('dropFile') : t('dropSplit')
  }

  const toggleDirectory = (path: string): void => {
    const opening = !view.expanded.includes(path)
    actions.toggleExpanded(workspaceId, path)
    if (opening && view.directories[path]?.status !== 'ready') void loadDirectory(path)
  }

  const reloadDocument = useCallback((ref: DocumentRef): Promise<void> => {
    actions.reloadTab(workspaceId, ref.path, ref.name, ref.segments)
    return readDocument(ref)
  }, [actions, readDocument, workspaceId])

  const saveDocument = useCallback(async (document: IdeDocument): Promise<boolean> => {
    if (!document.dirty) return true
    /* v8 ignore next -- dirty 只会在成功读取后产生，ready 与 version 是同一状态不变量。 */
    if (document.status !== 'ready' || document.version === '') return true
    if (savingPath !== null) return false
    setSavingPath(document.path)
    const content = document.content
    try {
      const result = await workspaceFiles.save(fileSessionId, document.segments, document.version, content)
      if (result.ok) {
        actions.savedTab(workspaceId, document.path, result.value.version, content)
        return true
      }
      actions.failTab(workspaceId, document.path, result.error.status === 409 ? 'conflict' : 'save', 'ready')
      return false
    } catch {
      actions.failTab(workspaceId, document.path, 'save', 'ready')
      return false
    } finally {
      if (alive.current) setSavingPath(null)
    }
  }, [actions, fileSessionId, savingPath, workspaceId, workspaceFiles])

  const leavePage = useCallback(async (): Promise<void> => {
    if (active !== undefined && !await saveDocument(active)) return
    closePage()
  }, [active, closePage, saveDocument])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]')) return
      if (dragging !== null) return
      if (event.key === 'Escape') void leavePage()
    }
    const onBlur = (): void => { if (active !== undefined) void saveDocument(active) }
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      if (!Object.values(view.documents).some(document => document.dirty)) return
      event.preventDefault()
    }
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('blur', onBlur)
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('beforeunload', onBeforeUnload)
    }
  }, [active, dragging, leavePage, saveDocument, view.documents])

  const requestClose = (path: string): void => {
    if (view.documents[path]?.dirty === true) setClosePending(path)
    else actions.closeTab(workspaceId, path)
  }

  const retryActive = (document: IdeDocument): void => {
    if (document.error === 'save') void saveDocument(document)
    else void reloadDocument(document)
  }

  const dropOnBody = (event: DragEvent<HTMLDivElement>, paneId: string): void => {
    if (dragging === null) return
    event.preventDefault()
    event.stopPropagation()
    if (dragging.kind === 'file') {
      const side = dropSideOf(event.currentTarget.getBoundingClientRect(), event.clientX, event.clientY)
      openDraggedFile(paneId, dragging.ref, side)
      setDragging(null)
      setDropHint(null)
      setFileDropHint(null)
      return
    }
    // 落点以指针位置为准（提示只是预览），因此没有提示时同样能拆分。
    const side = dropSideOf(event.currentTarget.getBoundingClientRect(), event.clientX, event.clientY)
    actions.splitTab(workspaceId, dragging.path, paneId, side)
    setDragging(null)
    setDropHint(null)
    setFileDropHint(null)
  }

  const dropOnTabs = (event: DragEvent<HTMLDivElement>, paneId: string): void => {
    if (dragging === null) return
    event.preventDefault()
    event.stopPropagation()
    if (dragging.kind === 'file') {
      const side = dropTabSideOf(event.currentTarget.getBoundingClientRect(), event.clientX)
      openDraggedFile(paneId, dragging.ref, side)
    } else actions.moveTab(workspaceId, dragging.path, paneId)
    setDragging(null)
    setDropHint(null)
    setFileDropHint(null)
  }

  const closeTab = view.documents[closePending ?? '']
  const reloadTab = view.documents[reloadPending ?? '']
  const saveState = active === undefined ? undefined
    : savingPath === active.path ? t('saving')
      : active.dirty ? t('unsaved') : t('saved')
  const pageStyle = useMemo(() => ({ '--page-sidebar-width': `${sidebarWidth}px` }) as CSSProperties, [sidebarWidth])
  const menuEntries: MenuEntry[] = [
    { type: 'label', id: 'recent', text: t('recent') },
    ...[...workspaces]
      .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
      .slice(0, 8)
      .map(item => ({ id: item.workspaceId, label: item.title })),
    { type: 'separator', id: 'divider' },
    { id: 'folder', label: t('openOtherFolder'), icon: <IconFolderOpenOutline16 size={16} /> },
  ]

  return <main className={css.page} style={pageStyle} aria-label={t('title')}
    data-dragging={dragging?.kind}>
    <IdeFileTree title={workspace.title} collapsed={sidebarCollapsed} width={sidebarWidth}
      directories={view.directories} expanded={view.expanded} activePath={activePane.activePath}
      openEditors={openEditors} onToggle={toggleDirectory} onOpen={openFile}
      onDragFile={(path, name, segments) => {
        setDragging({ kind: 'file', ref: { path, name, segments } })
        setDropHint(null)
        setFileDropHint(null)
      }}
      onDragFileEnd={() => { setDragging(null); setDropHint(null); setFileDropHint(null) }}
      onActivateEditor={(paneId, path) => { actions.activateTab(workspaceId, paneId, path) }}
      onPinEditor={(paneId, path) => { actions.pinTab(workspaceId, paneId, path) }}
      onEditEntry={editEntry} onMoveEntry={moveEntry}
      onRetry={() => { void loadDirectory('') }} t={t} />
    <section className={css.work} aria-label={t('editor')}>
      <header className={css.header}>
        <span className={css.headerIcon} aria-hidden="true"><IconCodeOutline16 size={18} /></span>
        <h1 ref={heading} tabIndex={-1} className={css.title} title={workspace.title}>{workspace.title}</h1>
        <Menu open={menuOpen} portal keyboardNavigation
          anchor={<Button size="sm" variant="outline" aria-haspopup="menu" aria-expanded={menuOpen}
            aria-label={t('switchWorkspace')} title={t('switchWorkspace')}
            onClick={() => { setMenuOpen(true) }}>
            <span className={css.switcherLabel}>{t('switchWorkspace')}</span>
          </Button>}
          items={menuEntries}
          selectedId={workspaceId}
          onSelect={(id) => {
            setMenuOpen(false)
            if (id === 'folder') onOpenFolder()
            else if (id !== workspaceId) onSwitchWorkspace(id as WorkspaceId)
          }}
          onClose={() => { setMenuOpen(false) }} />
        {saveState !== undefined && <span className={css.saveState} data-dirty={active?.dirty === true ? '' : undefined} role="status">
          {active?.dirty !== true && <IconCheckOutline14 size={14} />}{saveState}
        </span>}
        <div className={css.actions}>
          <Button size="sm" variant="outline" disabled={active === undefined}
            aria-label={t('split')} title={t('splitHint')}
            /* v8 ignore next -- 没有活动文件时按钮是 disabled，点击不可达。 */
            onClick={active === undefined ? undefined : () => {
              actions.splitTab(workspaceId, active.path, activePane.id, 'right', 'copy')
            }}>
            {t('split')}
          </Button>
          <Button size="sm" variant="outline" disabled={active?.dirty !== true || savingPath !== null}
            aria-label={t('save')} title={t('saveShortcut')}
            onClick={active === undefined ? undefined : () => { void saveDocument(active) }}>
            {t('save')}
          </Button>
          <Button size="sm" className={css.assistant} icon={<IconSparkle16 />}
            aria-label={t('assistant')} title={t('assistant')} aria-expanded={assistantOpen}
            aria-controls={assistantPanelId} onClick={toggleAssistant}>
            <span className={css.assistantLabel}>{t('assistant')}</span>
          </Button>
        </div>
      </header>
      <div className={css.panes} data-split={view.panes.length > 1 ? '' : undefined}>
        <IdeLayoutTree node={view.layout} renderPane={(paneId) => {
          const index = view.panes.findIndex(candidate => candidate.id === paneId)
          const pane = paneById(view, paneId)
          const tabDocuments = documentsOf(view, pane)
          const document = pane.activePath === null ? undefined : view.documents[pane.activePath]
          return <section key={pane.id} className={css.pane} data-active={pane.id === activePane.id ? '' : undefined}
            aria-label={t('paneLabel', { index: index + 1 })}
            onFocusCapture={() => { actions.focusPane(workspaceId, pane.id) }}
            onPointerDownCapture={() => { actions.focusPane(workspaceId, pane.id) }}>
            <div className={css.paneTabs}
              data-file-drop={fileDropHint?.paneId === pane.id && fileDropHint.area === 'tabs' ? '' : undefined}
              onDragOver={(event) => {
                if (dragging === null) return
                event.preventDefault()
                if (dragging.kind === 'file') {
                  event.dataTransfer.dropEffect = 'copy'
                  setDropHint(null)
                  const pointerSide = dropTabSideOf(event.currentTarget.getBoundingClientRect(), event.clientX)
                  const side = fileDropSide(dragging.ref, pane.id, pointerSide)
                  setFileDropHint(side === undefined
                    ? { paneId: pane.id, area: 'tabs', text: fileDropCopy(dragging.ref, pane.id) }
                    : { paneId: pane.id, area: 'tabs', side, text: fileDropCopy(dragging.ref, pane.id) })
                } else {
                  event.dataTransfer.dropEffect = 'move'
                  setFileDropHint(null)
                }
              }}
              onDragLeave={() => {
                setFileDropHint(current => (current?.paneId === pane.id && current.area === 'tabs' ? null : current))
              }}
              onDrop={(event) => { dropOnTabs(event, pane.id) }}>
              <IdeTabs tabs={tabDocuments} activePath={pane.activePath} paneId={pane.id}
                onActivate={(paneId, path) => { actions.activateTab(workspaceId, paneId, path) }}
                onClose={requestClose}
                onPin={(path) => { actions.pinTab(workspaceId, pane.id, path) }}
                onDragStart={(paneId, path) => {
                  setDragging({ kind: 'tab', paneId, path })
                  setDropHint(null)
                  setFileDropHint(null)
                }}
                onDragEnd={() => { setDragging(null); setDropHint(null); setFileDropHint(null) }} t={t} />
              {view.panes.length > 1 && <button type="button" className={css.closePane}
                aria-label={t('closePane', { index: index + 1 })} title={t('closePane', { index: index + 1 })}
                onClick={() => { actions.closePane(workspaceId, pane.id) }}>×</button>}
              {fileDropHint?.paneId === pane.id && fileDropHint.area === 'tabs'
                && <span className={css.fileDropHint} data-side={fileDropHint.side} role="presentation">
                  {fileDropHint.text}
                </span>}
            </div>
            <div className={css.paneBody} data-pane-body={pane.id}
              data-file-drop={fileDropHint?.paneId === pane.id && fileDropHint.area === 'body' ? '' : undefined}
              onDragOver={(event) => {
                if (dragging === null) return
                event.preventDefault()
                if (dragging.kind === 'file') {
                  event.dataTransfer.dropEffect = 'copy'
                  setDropHint(null)
                  const pointerSide = dropSideOf(event.currentTarget.getBoundingClientRect(), event.clientX, event.clientY)
                  const side = fileDropSide(dragging.ref, pane.id, pointerSide)
                  setFileDropHint(side === undefined
                    ? { paneId: pane.id, area: 'body', text: fileDropCopy(dragging.ref, pane.id) }
                    : { paneId: pane.id, area: 'body', side, text: fileDropCopy(dragging.ref, pane.id) })
                  return
                }
                event.dataTransfer.dropEffect = 'move'
                setFileDropHint(null)
                setDropHint({
                  paneId: pane.id,
                  side: dropSideOf(event.currentTarget.getBoundingClientRect(), event.clientX, event.clientY),
                })
              }}
              onDragLeave={() => {
                setDropHint(current => (current?.paneId === pane.id ? null : current))
                setFileDropHint(current => (current?.paneId === pane.id && current.area === 'body' ? null : current))
              }}
              onDrop={(event) => { dropOnBody(event, pane.id) }}>
              {document === undefined ? <div className={css.empty}>
                <span className={css.emptyIcon} aria-hidden="true"><IconCodeOutline16 size={30} /></span>
                <h2>{t('workspaceHeadline')}</h2>
                <p>{t('workspaceDescription')}</p>
              </div> : <IdeEditor key={`${pane.id}:${document.path}`} document={document} paneId={pane.id} t={t}
                onChange={(content) => { actions.updateTab(workspaceId, document.path, content) }}
                onSave={() => { void saveDocument(document) }}
                onReload={() => { setReloadPending(document.path) }}
                onRetry={() => { retryActive(document) }} />}
              {dragging?.kind === 'tab' && dropHint?.paneId === pane.id && <span className={css.dropHint}
                data-side={dropHint.side} role="presentation">
                {t(({ left: 'dropLeft', right: 'dropRight', top: 'dropTop', bottom: 'dropBottom' } as const)[dropHint.side])}
              </span>}
              {fileDropHint?.paneId === pane.id && fileDropHint.area === 'body'
                && <span className={css.fileDropHint} data-side={fileDropHint.side} role="presentation">
                  {fileDropHint.text}
                </span>}
            </div>
          </section>
        }} />
      </div>
    </section>
    {renameTarget !== null && <Modal open title={t('renameTitle')} closeLabel={t('close')} trapFocus
      description={t('renameDescription', { name: renameTarget.name })}
      onClose={() => { if (!entryBusy) setRenameTarget(null) }}
      footer={<>
        <Button variant="outline" disabled={entryBusy} onClick={() => { setRenameTarget(null) }}>{t('cancel')}</Button>
        <Button disabled={entryBusy || entryName.trim() === ''}
          onClick={() => { void submitRename() }}>{entryBusy ? t('entryBusy') : t('renameConfirm')}</Button>
      </>}>
      <form className={css.entryField} onSubmit={(event) => { event.preventDefault(); void submitRename() }}>
        <label className={css.entryFieldLabel}>
          <span>{t('renameLabel')}</span>
          <Input value={entryName} autoFocus aria-label={t('renameLabel')}
            onChange={(event) => { setEntryName(event.target.value) }} />
        </label>
      </form>
    </Modal>}
    {deleteTarget !== null && <Modal open title={t('deleteTitle')} closeLabel={t('close')} trapFocus
      description={deleteTarget.type === 'directory'
        ? t('deleteFolderDescription', { name: deleteTarget.name })
        : t('deleteFileDescription', { name: deleteTarget.name })}
      onClose={() => { if (!entryBusy) setDeleteTarget(null) }}
      footer={<>
        <Button variant="outline" disabled={entryBusy} onClick={() => { setDeleteTarget(null) }}>{t('cancel')}</Button>
        <Button disabled={entryBusy} onClick={() => { void submitDelete() }}>
          {entryBusy ? t('entryBusy') : t('deleteConfirm')}
        </Button>
      </>} />}
    {toast !== null && <Toast key={toast.id} text={toast.text} onDone={() => { setToast(null) }} />}
    {closeTab !== undefined && <Modal open title={t('discardTitle')} closeLabel={t('close')} trapFocus
      description={t('discardDescription', { name: closeTab.name })} onClose={() => { setClosePending(null) }}
      footer={<>
        <Button variant="outline" onClick={() => { setClosePending(null) }}>{t('cancel')}</Button>
        <Button onClick={() => { actions.closeTab(workspaceId, closeTab.path); setClosePending(null) }}>{t('discard')}</Button>
      </>} />}
    {reloadTab !== undefined && <Modal open title={t('reloadTitle')} closeLabel={t('close')} trapFocus
      description={t('reloadDescription', { name: reloadTab.name })} onClose={() => { setReloadPending(null) }}
      footer={<>
        <Button variant="outline" onClick={() => { setReloadPending(null) }}>{t('cancel')}</Button>
        <Button onClick={() => { void reloadDocument(reloadTab); setReloadPending(null) }}>{t('reload')}</Button>
      </>} />}
  </main>
}
