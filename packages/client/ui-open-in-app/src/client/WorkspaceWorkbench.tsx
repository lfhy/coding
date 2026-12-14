import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type Ref,
  type ReactNode,
} from 'react'
import clsx from 'clsx'
import {
  Button,
  IconBrowseOutline16,
  IconChevronRightOutline14,
  IconChevronLeftOutline14,
  IconCloseOutline16,
  IconEditOutline16,
  IconFolderClose16,
  IconFolderOpen16,
  IconFolderOpenOutline16,
  IconGlobeOutline14,
  IconCordisPluginOutline14,
  IconBranchOutline16,
  IconFullscreenOutline16,
  Icon,
  IconRefreshOutline16,
  IconPlusOutline16,
  IconRightUpOutline16,
  IconSearchOutline16,
  IconTrashOutline16,
  CodeBlock,
  Input,
  MarkdownText,
  Menu,
  Modal,
  Toast,
  Tooltip,
} from 'coding-client-ui-primitives'
import type { MenuEntry } from 'coding-client-ui-primitives'
import type {
  InjectFace,
  HostObservable,
  PropsLocale,
  PropsRuntime,
  PropsRenderSlots,
  PropsStore,
} from 'coding-client-ui-slots'
import type { SessionId } from 'coding-session/types'
import type { GitHistory } from 'coding-host-apiproxy/api'
import type { BoundActions } from 'coding-client-ui-slots'
import type {
  createWorkbenchStore, createRetainedWorkbenchStore, WorkbenchExternalTab, WorkbenchFileTab, WorkbenchState,
} from './store.ts'
import type { SidebarRightTabDefinition } from './sidebar-tab-registry.ts'
import type { SidebarRightTabOwnerProps } from './index.ts'
import { TerminalPanel } from './TerminalPanel.tsx'
import { GitHistoryPanel } from './GitHistoryPanel.tsx'
import { tabIdForSegments } from './store.ts'
import { NS } from './locales.ts'
import type {
  WorkspaceEntryAction,
  WorkspaceEntryActionResult,
  WorkspaceEntryMutationResult,
  WorkspaceEntryRemovalResult,
  WorkspaceFileEntry,
  WorkspaceFilePayload,
  WorkspaceFilesPayload,
} from './wire.ts'
import css from './WorkspaceWorkbench.module.css'

/** 根级工作台按所属 Session 调用 Host 和布局动作。 */
export interface WorkspaceWorkbenchInjected {
  hooks: { sidebarRightTabs: HostObservable<readonly SidebarRightTabDefinition[]> }
  listFiles: (sessionId: SessionId, segments: readonly string[], signal?: AbortSignal) => Promise<WorkspaceFilesPayload>
  readFile: (sessionId: SessionId, segments: readonly string[], signal?: AbortSignal) => Promise<WorkspaceFilePayload>
  /** 读取视频原始字节；`<video>` 用它的对象 URL 播放。 */
  readMedia: (sessionId: SessionId, segments: readonly string[], signal?: AbortSignal) => Promise<Blob>
  /** 用系统默认应用打开条目，或在系统文件管理器中定位它。 */
  entryAction: (sessionId: SessionId, segments: readonly string[], action: WorkspaceEntryAction,
    signal?: AbortSignal) => Promise<WorkspaceEntryActionResult>
  renameEntry: (sessionId: SessionId, segments: readonly string[], name: string,
    signal?: AbortSignal) => Promise<WorkspaceEntryMutationResult>
  removeEntry: (sessionId: SessionId, segments: readonly string[], recursive: boolean,
    signal?: AbortSignal) => Promise<WorkspaceEntryRemovalResult>
  gitHistory: (sessionId: SessionId, query: { count: number }, signal: AbortSignal) => Promise<GitHistory | null>
  terminalUrl: (sessionId: SessionId, cols: number, rows: number) => string
  closeWorkbench: (sessionId: SessionId) => void
  openWorkbench: (sessionId: SessionId) => void
  toggleWorkbenchFullscreen: (sessionId: SessionId) => void
  toggleBottom: (sessionId: SessionId) => void
  openSidebarTab: (sessionId: SessionId, kind: string) => void
  openCreatedSidebarTab: (sessionId: SessionId, kind: string, address: string, launcherId: string,
    params?: WorkbenchExternalTab['params']) => void
}

/** 工作台 slot、根级 viewing store、Host 能力和词典组成的 props。 */
export type WorkspaceWorkbenchProps =
  & PropsRuntime<'workbench'>
  & PropsRenderSlots<'sidebar.right.pane.tab' | 'sidebar.right.pane.tab.title'>
  & PropsStore<ReturnType<typeof createRetainedWorkbenchStore>>
  & PropsLocale<typeof NS>
  & InjectFace<WorkspaceWorkbenchInjected>

/** 工作台视图可调用的标签动作；直接切视图而不经过标签由 store 内部持有。 */
type WorkbenchActions = Omit<BoundActions<ReturnType<typeof createWorkbenchStore>>,
  'activateFile' | 'closeFile' | 'setView'>
type WorkbenchViewProps = Pick<WorkspaceWorkbenchProps, 'shown' | 'fullscreen' | 'bottomOpen' | 't' | 'renderSlot'> & {
  sessionId: SessionId
  narrow: boolean
  state: WorkbenchState
  tabDefinitions: readonly SidebarRightTabDefinition[]
  actions: WorkbenchActions
  completedFocusTabId: string | null
  panelPrefix: string
  selectTab: (id: string, focus: boolean) => void
  closeWorkbench: () => void
  toggleWorkbenchFullscreen: () => void
  toggleBottom: () => void
  openSidebarTab: (kind: string) => void
  openCreatedSidebarTab: (kind: string, address: string, launcherId: string,
    params?: WorkbenchExternalTab['params']) => void
  listFiles: (segments: readonly string[], signal?: AbortSignal) => Promise<WorkspaceFilesPayload>
  readFile: (segments: readonly string[], signal?: AbortSignal) => Promise<WorkspaceFilePayload>
  readMedia: (segments: readonly string[], signal?: AbortSignal) => Promise<Blob>
  entryAction: (segments: readonly string[], action: WorkspaceEntryAction,
    signal?: AbortSignal) => Promise<WorkspaceEntryActionResult>
  renameEntry: (segments: readonly string[], name: string, signal?: AbortSignal) => Promise<WorkspaceEntryMutationResult>
  removeEntry: (segments: readonly string[], recursive: boolean,
    signal?: AbortSignal) => Promise<WorkspaceEntryRemovalResult>
  gitHistory: (query: { count: number }, signal: AbortSignal) => Promise<GitHistory | null>
}

interface LevelState {
  readonly phase: 'loading' | 'ready' | 'error'
  readonly segments: readonly string[]
  readonly listing: WorkspaceFilesPayload | undefined
}

type Levels = Readonly<Record<string, LevelState | undefined>>

const nameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

/** 目录优先，同类型按用户 locale 对文件名排序。 */
export function sortTreeEntries(entries: readonly WorkspaceFileEntry[]): readonly WorkspaceFileEntry[] {
  return entries.toSorted((left, right) => {
    if (left.type === 'directory' && right.type !== 'directory') return -1
    if (left.type !== 'directory' && right.type === 'directory') return 1
    return nameCollator.compare(left.name, right.name)
  })
}

/** 紧凑显示文件大小。 */
export function formatBytes(size: number | undefined): string {
  if (size === undefined) return ''
  if (size < 1024) return `${String(size)} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(size < 10 * 1024 ? 1 : 0)} KiB`
  if (size < 1024 * 1024 * 1024) {
    return `${(size / (1024 * 1024)).toFixed(size < 10 * 1024 * 1024 ? 1 : 0)} MiB`
  }
  return `${(size / (1024 * 1024 * 1024)).toFixed(1)} GiB`
}

function ToolbarButton({ label, pressed, onClick, icon, buttonRef }: {
  label: string
  pressed?: boolean
  onClick: () => void
  icon: ReactNode
  buttonRef?: Ref<HTMLButtonElement>
}): React.JSX.Element {
  return (
    <Tooltip label={label} side="bottom">
      <button
        type="button"
        ref={buttonRef}
        className={css.toolButton}
        title={label}
        aria-label={label}
        {...pressed === undefined ? {} : { 'aria-pressed': pressed }}
        onClick={onClick}
      >
        {icon}
      </button>
    </Tooltip>
  )
}

function tabDomId(prefix: string, sessionId: string, tabId: string, kind: 'tab' | 'panel'): string {
  return `${prefix}-${kind}-${encodeURIComponent(sessionId)}-${encodeURIComponent(tabId)}`
}

function externalTabOwner(
  tab: WorkbenchExternalTab,
  shown: boolean,
  prefix: string,
  sessionId: SessionId,
  selectTab: () => void,
  closeTab: () => void,
): SidebarRightTabOwnerProps {
  return {
    tab, shown,
    tabDomId: tabDomId(prefix, sessionId, tab.id, 'tab'),
    panelDomId: tabDomId(prefix, sessionId, tab.id, 'panel'),
    selectTab, closeTab,
  }
}

function guideAvailable(definition: SidebarRightTabDefinition): boolean {
  try {
    return definition.canOpen?.(`sidebar://${encodeURIComponent(definition.kind)}`) !== false
  } catch {
    return false
  }
}

function FileGlyph(): React.JSX.Element {
  return <span className={css.fileGlyph} aria-hidden />
}

/** 右键菜单的定位信息；矩形在打开时固定，避免每次渲染都重建定位回调。 */
interface TreeMenuState {
  readonly entry: WorkspaceFileEntry
  readonly rect: DOMRect
}

/** 目录树条目上的对话框目标；重命名与删除共用同一份选中信息。 */
interface EntryDialogState {
  readonly entry: WorkspaceFileEntry
}

function TreeLevel({
  pathSegments,
  levels,
  expanded,
  query,
  onToggle,
  onOpen,
  onRetry,
  onContextMenu,
  t,
}: {
  pathSegments: readonly string[]
  levels: Levels
  expanded: ReadonlySet<string>
  query: string
  onToggle: (entry: WorkspaceFileEntry) => void
  onOpen: (entry: WorkspaceFileEntry) => void
  onRetry: (segments: readonly string[]) => void
  onContextMenu: (entry: WorkspaceFileEntry, event: MouseEvent) => void
  t: WorkspaceWorkbenchProps['t']
}): React.JSX.Element {
  const key = tabIdForSegments(pathSegments)
  const state = levels[key]
  if (state === undefined) {
    return <li className={css.treeMessage} role="status">{t('files.loading')}</li>
  }
  if (state.phase === 'error') {
    return (
      <li className={css.treeMessage} role="alert">
        <span>{t('files.error')}</span>
        <button type="button" className={css.inlineAction} onClick={() => { onRetry(pathSegments) }}>
          {t('files.retry')}
        </button>
      </li>
    )
  }
  if (state.listing === undefined) {
    return <li className={css.treeMessage} role="status">{t('files.loading')}</li>
  }
  const entries = sortTreeEntries(state.listing.entries).filter(entry =>
    query === '' || entry.name.toLocaleLowerCase().includes(query))
  return (
    <>
      {entries.map((entry) => {
        const entryKey = tabIdForSegments(entry.segments)
        const directory = entry.type === 'directory'
        const open = directory && expanded.has(entryKey)
        return (
          <li className={css.treeItem} role="treeitem" key={entryKey} aria-expanded={directory ? open : undefined}>
            {entry.type === 'other' ? (
              <div className={css.treeRow} title={t('files.type.other')}
                onContextMenu={(event) => { onContextMenu(entry, event.nativeEvent) }}>
                <span className={css.chevronSpace} />
                <FileGlyph />
                <span className={css.treeName}>{entry.name}</span>
              </div>
            ) : (
              <button
                type="button"
                className={css.treeRow}
                title={entry.name}
                onClick={() => {
                  if (directory) onToggle(entry)
                  else onOpen(entry)
                }}
                onContextMenu={(event) => { onContextMenu(entry, event.nativeEvent) }}
              >
                {directory ? (
                  <IconChevronRightOutline14 className={clsx(css.chevron, open && css.chevronOpen)} />
                ) : <span className={css.chevronSpace} />}
                {directory
                  ? open ? <IconFolderOpen16 className={css.entryIcon} /> : <IconFolderClose16 className={css.entryIcon} />
                  : <FileGlyph />}
                <span className={css.treeName}>{entry.name}</span>
                {entry.type === 'file' && <span className={css.treeSize}>{formatBytes(entry.size)}</span>}
              </button>
            )}
            {open && (
              <ul className={css.treeGroup} role="group">
                <TreeLevel
                  pathSegments={entry.segments}
                  levels={levels}
                  expanded={expanded}
                  query={query}
                  onToggle={onToggle}
                  onOpen={onOpen}
                  onRetry={onRetry}
                  onContextMenu={onContextMenu}
                  t={t}
                />
              </ul>
            )}
          </li>
        )
      })}
      {entries.length === 0 && <li className={css.treeMessage}>{t('files.empty')}</li>}
      {state.listing.truncated && (
        <li className={css.treeNotice} role="status">{t('files.truncated')}</li>
      )}
      {state.phase === 'loading' && (
        <li className={css.treeNotice} role="status">{t('files.loading')}</li>
      )}
    </>
  )
}

function FileTree({
  shown, onOpen, query, expanded, levels, setQuery, toggle, load,
  entryAction, renameEntry, removeEntry, t,
}: {
  shown: boolean
  onOpen: (entry: WorkspaceFileEntry) => void
  query: string
  expanded: ReadonlySet<string>
  levels: Levels
  setQuery: (query: string) => void
  toggle: (entry: WorkspaceFileEntry) => void
  load: (segments: readonly string[]) => void
  entryAction: WorkbenchViewProps['entryAction']
  renameEntry: WorkbenchViewProps['renameEntry']
  removeEntry: WorkbenchViewProps['removeEntry']
  t: WorkspaceWorkbenchProps['t']
}): React.JSX.Element {
  const root = levels[tabIdForSegments([])]?.listing
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const [menu, setMenu] = useState<TreeMenuState | null>(null)
  const [renameTarget, setRenameTarget] = useState<EntryDialogState | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<EntryDialogState | null>(null)
  const [entryName, setEntryName] = useState('')
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null)
  const notify = (text: string): void => {
    setToast(previous => ({ id: (previous?.id ?? 0) + 1, text }))
  }

  const openMenu = useCallback((entry: WorkspaceFileEntry, event: MouseEvent): void => {
    event.preventDefault()
    event.stopPropagation()
    setMenu({ entry, rect: new DOMRect(event.clientX, event.clientY, 1, 1) })
  }, [])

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
      // 目录缓存按段链作键，改名后父目录必须重读才能看到新名称。
      load(target.entry.segments.slice(0, -1))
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
      load(target.entry.segments.slice(0, -1))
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

  return (
    <aside className={css.filesPanel} hidden={!shown} aria-label={t('files.label')}>
      <div className={css.filesHeader}>
        <div className={css.filesPath} title={root?.path}>{root?.path ?? t('files.label')}</div>
        <ToolbarButton label={t('preview.refresh')} onClick={() => { load([]) }} icon={<IconRefreshOutline16 />} />
      </div>
      <label className={css.search}>
        <IconSearchOutline16 className={css.searchIcon} />
        <span className={css.visuallyHidden}>{t('files.filter')}</span>
        <input
          type="search"
          value={query}
          placeholder={t('files.filter')}
          onChange={(event) => { setQuery(event.currentTarget.value) }}
        />
      </label>
      <ul className={css.tree} role="tree" aria-label={t('files.label')}>
        <TreeLevel
          pathSegments={[]}
          levels={levels}
          expanded={expanded}
          query={normalizedQuery}
          onToggle={toggle}
          onOpen={onOpen}
          onRetry={load}
          onContextMenu={openMenu}
          t={t}
        />
      </ul>
      {menu !== null && <Menu open portal keyboardNavigation compact anchor={null} items={menuEntries}
        onSelect={(id) => {
          const { entry } = menu
          setMenu(null)
          if (id === 'open') {
            if (entry.type === 'directory') toggle(entry)
            else onOpen(entry)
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
    </aside>
  )
}

interface PreviewState {
  readonly phase: 'loading' | 'ready' | 'error'
  readonly payload?: WorkspaceFilePayload
}

type PreviewView = 'rendered' | 'source'

/** 文本文件使用同一组胶囊按钮切换渲染结果与不加工的原文。 */
function PreviewSegmented({ value, onChange, t }: {
  value: PreviewView
  onChange: (next: PreviewView) => void
  t: WorkspaceWorkbenchProps['t']
}): React.JSX.Element {
  return (
    <div className={css.previewModes} role="group" aria-label={t('preview.view.mode')}>
      {(['rendered', 'source'] as const).map(mode => (
        <button
          key={mode}
          type="button"
          className={css.previewMode}
          aria-pressed={value === mode}
          onClick={() => { onChange(mode) }}
        >
          {t(mode === 'rendered' ? 'preview.view.rendered' : 'preview.view.source')}
        </button>
      ))}
    </div>
  )
}

function base64FromText(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index] as number)
  return btoa(binary)
}

/** HTML 文件只在无脚本、无同源权限的沙箱里展示，避免把工作区内容并入应用 DOM。 */
function isolatedHtml(text: string): string {
  const policy = '<meta http-equiv="Content-Security-Policy" '
    + 'content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data: blob:; '
    + 'font-src data:; media-src data: blob:;">'
  const head = /<head(?:\s[^>]*)?>/iu
  return head.test(text) ? text.replace(head, match => `${match}${policy}`) : `${policy}${text}`
}

function PreviewContent({ payload, name, t, view }: {
  payload: WorkspaceFilePayload
  name: string
  t: WorkspaceWorkbenchProps['t']
  view: PreviewView
}): React.JSX.Element {
  const content = payload.content
  if (content.kind === 'markdown' && view === 'rendered') {
    return <div className={css.markdown}><MarkdownText text={content.text} /></div>
  }
  if (content.kind === 'html' && view === 'rendered') {
    return <iframe className={css.htmlFrame} title={name} sandbox="" referrerPolicy="no-referrer" srcDoc={isolatedHtml(content.text)} />
  }
  if (content.kind === 'svg' && view === 'rendered') {
    return <div className={css.imageStage}>
      <img src={`data:image/svg+xml;base64,${base64FromText(content.text)}`} alt={name} />
    </div>
  }
  if (content.kind === 'code') {
    return view === 'rendered'
      ? <CodeBlock bare className={css.source} code={content.text} lang={content.language} />
      : <pre className={css.source}>{content.text}</pre>
  }
  if (content.kind === 'markdown' || content.kind === 'html' || content.kind === 'svg') {
    return <pre className={css.source}>{content.text}</pre>
  }
  if (content.kind === 'text') return <pre className={css.source}>{content.text}</pre>
  if (content.kind === 'image') {
    return (
      <div className={css.imageStage}>
        <img src={`data:${content.mimeType};base64,${content.data}`} alt={name} />
      </div>
    )
  }
  return (
    <div className={css.previewMessage} role="status">
      {content.mimeType === undefined
        ? t('preview.unsupported')
        : t('preview.unsupported.mime', { mime: content.mimeType })}
    </div>
  )
}

/**
 * 视频预览：字节由独立媒体路由发送，这里转成对象 URL 交给原生播放器；
 * 卸载或重新读取时释放该 URL，避免把已解码的媒体留在页面里。
 */
function VideoPreview({ name, mimeType, segments, revision, readMedia, t }: {
  name: string
  mimeType: string
  segments: readonly string[]
  revision: number
  readMedia: WorkbenchViewProps['readMedia']
  t: WorkspaceWorkbenchProps['t']
}): React.JSX.Element {
  const [url, setUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const request = new AbortController()
    let objectUrl: string | null = null
    setUrl(null)
    setFailed(false)
    void readMedia(segments, request.signal).then(
      (blob) => {
        if (request.signal.aborted) return
        objectUrl = URL.createObjectURL(blob)
        setUrl(objectUrl)
      },
      () => { if (!request.signal.aborted) setFailed(true) },
    )
    return () => {
      request.abort()
      if (objectUrl !== null) URL.revokeObjectURL(objectUrl)
    }
  }, [readMedia, revision, segments])

  if (failed) return <div className={css.previewMessage} role="status">{t('preview.unsupported.mime', { mime: mimeType })}</div>
  if (url === null) return <div className={css.previewMessage} role="status">{t('preview.loading')}</div>
  return (
    <div className={css.mediaStage}>
      <video className={css.video} src={url} controls preload="metadata" aria-label={name} />
    </div>
  )
}

function FilePreview({ tab, visible, readFile, readMedia, t }: {
  tab: WorkbenchFileTab
  visible: boolean
  readFile: WorkbenchViewProps['readFile']
  readMedia: WorkbenchViewProps['readMedia']
  t: WorkspaceWorkbenchProps['t']
}): React.JSX.Element {
  const [revision, setRevision] = useState(0)
  const [state, setState] = useState<PreviewState>({ phase: 'loading' })
  const [view, setView] = useState<PreviewView>('rendered')

  useEffect(() => {
    const request = new AbortController()
    setState({ phase: 'loading' })
    setView('rendered')
    void readFile(tab.segments, request.signal).then(
      (payload) => { if (!request.signal.aborted) setState({ phase: 'ready', payload }) },
      () => { if (!request.signal.aborted) setState({ phase: 'error' }) },
    )
    return () => { request.abort() }
  }, [readFile, revision, tab.segments])

  return (
    <article className={css.preview} hidden={!visible} aria-label={tab.name}>
      <header className={css.previewHeader}>
        <span className={css.previewPath} title={state.payload?.path}>{state.payload?.path ?? tab.name}</span>
        {state.phase === 'ready' && state.payload !== undefined && state.payload.content.kind !== 'image'
          && state.payload.content.kind !== 'video'
          && state.payload.content.kind !== 'unsupported' && (
          <PreviewSegmented value={view} onChange={setView} t={t} />
        )}
        <ToolbarButton
          label={t('preview.refresh')}
          onClick={() => { setRevision(value => value + 1) }}
          icon={<IconRefreshOutline16 />}
        />
      </header>
      <div className={css.previewBody}>
        {state.phase === 'loading' && <div className={css.previewMessage} role="status">{t('preview.loading')}</div>}
        {state.phase === 'error' && (
          <div className={css.previewMessage} role="alert">
            <span>{t('preview.error')}</span>
            <button type="button" className={css.inlineAction} onClick={() => { setRevision(value => value + 1) }}>
              {t('preview.retry')}
            </button>
          </div>
        )}
        {state.phase === 'ready' && state.payload !== undefined && (
          state.payload.content.kind === 'video'
            ? <VideoPreview name={tab.name} mimeType={state.payload.content.mimeType}
              segments={tab.segments} revision={revision} readMedia={readMedia} t={t} />
            : <PreviewContent payload={state.payload} name={tab.name} t={t} view={view} />
        )}
      </div>
    </article>
  )
}

/**
 * 根级工作台保留每个 Session 的终端；会话切换只替换文件与外部标签的展示树。
 * @param props - 布局状态、根级 tab store、Host 能力和本地化文案。
 * @returns 按类型渲染内容并保留已激活 PTY 的工作台。
 */
export function WorkspaceWorkbench(props: WorkspaceWorkbenchProps): React.JSX.Element {
  const sessionId = props.useSessions(state => state.current)
  const sessionIds = props.useSessions(state => state.ids)
  const sessions = props.useStore(state => state.sessions)
  const panelPrefix = useId()
  const rootRef = useRef<HTMLElement>(null)
  const [narrow, setNarrow] = useState(false)
  const [focusRequest, setFocusRequest] = useState<number | null>(0)
  const [completedFocus, setCompletedFocus] = useState<{ sessionId: SessionId; tabId: string } | null>(null)
  const state = sessionId === undefined ? undefined : sessions[sessionId]
  useEffect(() => { setFocusRequest(0) }, [props.shown, sessionId])
  useEffect(() => {
    const root = rootRef.current
    if (root === null || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      if (entry !== undefined && entry.contentRect.width > 0) setNarrow(entry.contentRect.width <= 640)
    })
    observer.observe(root)
    return () => { observer.disconnect() }
  }, [])
  useEffect(() => {
    props.actions.retainSessions(sessionIds)
    if (sessionId !== undefined && sessionIds.includes(sessionId)) props.actions.initSession(sessionId)
  }, [props.actions, sessionId, sessionIds])
  const viewProps = useMemo(() => {
    if (sessionId === undefined) return undefined
    const actions: WorkbenchActions = {
      openFile: (file) => { props.actions.openFile(sessionId, file) },
      openFileManager: () => { props.actions.openFileManager(sessionId) },
      openHistory: () => { props.actions.openHistory(sessionId) },
      openTerminal: () => {
        setFocusRequest(previous => (previous ?? 0) + 1)
        props.actions.openTerminal(sessionId)
      },
      openLauncher: () => { props.actions.openLauncher(sessionId) },
      ensureLauncher: () => { props.actions.ensureLauncher(sessionId) },
      openExternalTab: (input) => { props.actions.openExternalTab(sessionId, input) },
      syncExternalTabs: (input) => { props.actions.syncExternalTabs(sessionId, input) },
      updateExternalTab: (tabId, update) => { props.actions.updateExternalTab(sessionId, tabId, update) },
      closeExternalTab: (tabId) => { props.actions.closeExternalTab(sessionId, tabId) },
      activateTab: (id) => { props.actions.activateTab(sessionId, id) },
      closeTab: (id) => {
        setFocusRequest(null)
        props.actions.closeTab(sessionId, id)
      },
      setFilesQuery: (query) => { props.actions.setFilesQuery(sessionId, query) },
      toggleFilesExpanded: (key) => { props.actions.toggleFilesExpanded(sessionId, key) },
      setFilesLevel: (segments, phase) => { props.actions.setFilesLevel(sessionId, segments, phase) },
      setFilesListing: (segments, listing) => { props.actions.setFilesListing(sessionId, segments, listing) },
      renameFile: (from, to, name) => { props.actions.renameFile(sessionId, from, to, name) },
      dropFile: (segments) => { props.actions.dropFile(sessionId, segments) },
    }
    return {
      actions,
      selectTab: (id: string, focus: boolean) => {
        setFocusRequest(previous => focus ? (previous ?? 0) + 1 : null)
        actions.activateTab(id)
      },
      listFiles: (segments: readonly string[], signal?: AbortSignal) => props.listFiles(sessionId, segments, signal),
      readFile: (segments: readonly string[], signal?: AbortSignal) => props.readFile(sessionId, segments, signal),
      readMedia: (segments: readonly string[], signal?: AbortSignal) => props.readMedia(sessionId, segments, signal),
      entryAction: (segments: readonly string[], action: WorkspaceEntryAction, signal?: AbortSignal) =>
        props.entryAction(sessionId, segments, action, signal),
      renameEntry: (segments: readonly string[], name: string, signal?: AbortSignal) =>
        props.renameEntry(sessionId, segments, name, signal),
      removeEntry: (segments: readonly string[], recursive: boolean, signal?: AbortSignal) =>
        props.removeEntry(sessionId, segments, recursive, signal),
      gitHistory: (query: { count: number }, signal: AbortSignal) => props.gitHistory(sessionId, query, signal),
      closeWorkbench: () => { props.closeWorkbench(sessionId) },
      toggleWorkbenchFullscreen: () => { props.toggleWorkbenchFullscreen(sessionId) },
      toggleBottom: () => { props.toggleBottom(sessionId) },
      openSidebarTab: (kind: string) => { props.openSidebarTab(sessionId, kind) },
      openCreatedSidebarTab: (kind: string, address: string, launcherId: string,
        params?: WorkbenchExternalTab['params']) => {
        props.openCreatedSidebarTab(sessionId, kind, address, launcherId, params)
      },
    }
  }, [props.actions, props.listFiles, props.readFile, props.readMedia, props.entryAction, props.renameEntry,
    props.removeEntry, props.gitHistory, props.closeWorkbench, props.toggleWorkbenchFullscreen, props.toggleBottom,
    props.openSidebarTab, props.openCreatedSidebarTab, sessionId])
  const terminalShown = props.shown && state?.view === 'terminal'
  const tabDefinitions = props.useSidebarRightTabs(definitions => definitions)
  return <section ref={rootRef} className={css.root} hidden={!props.shown || state === undefined}
    aria-label={props.t('workbench.label')} data-fullscreen={props.fullscreen || undefined}
    data-narrow={narrow || undefined}>
    {state !== undefined && viewProps !== undefined && <WorkbenchView key={sessionId}
      {...props} {...viewProps} sessionId={sessionId as SessionId} state={state} panelPrefix={panelPrefix}
      narrow={narrow} tabDefinitions={tabDefinitions}
      completedFocusTabId={completedFocus !== null && completedFocus.sessionId === sessionId
        ? completedFocus.tabId : null} />}
    <div className={css.terminalStack} hidden={!terminalShown} {...!terminalShown ? { inert: '' } : {}}>
      {Object.entries(sessions).flatMap(([id, session]) => session.tabs.filter(tab => tab.type === 'terminal').map(tab => (
        <TerminalPanel key={`${id}:${tab.id}`} terminalUrl={(cols, rows) => props.terminalUrl(id as SessionId, cols, rows)} t={props.t}
          shown={terminalShown && id === sessionId && tab.id === state.activeId} focusRequest={focusRequest}
          panelId={tabDomId(panelPrefix, id, tab.id, 'panel')} tabId={tabDomId(panelPrefix, id, tab.id, 'tab')}
          onCompleted={() => {
            const wasActive = props.shown && id === sessionId && state?.activeId === tab.id
            if (wasActive) setFocusRequest(null)
            props.actions.closeTab(id as SessionId, tab.id)
            if (wasActive) setCompletedFocus({ sessionId: id as SessionId, tabId: tab.id })
          }} />
      )))}
    </div>
  </section>
}

function WorkbenchView(props: WorkbenchViewProps): React.JSX.Element {
  const {
    shown, fullscreen, bottomOpen, narrow, actions, readFile, readMedia, listFiles, gitHistory, completedFocusTabId,
    closeWorkbench, toggleWorkbenchFullscreen, toggleBottom, openSidebarTab, openCreatedSidebarTab, t, renderSlot,
    panelPrefix, selectTab, tabDefinitions, entryAction, renameEntry, removeEntry,
  } = props
  const { view, tabs, activeId, filesQuery, filesExpanded, filesLevels } = props.state
  const guideEntries = tabDefinitions.flatMap(definition => (definition.guide ?? []).map(entry => ({
    definition, entry,
  }))).sort((left, right) => left.entry.order - right.entry.order)
  const [guideError, setGuideError] = useState<string | null>(null)
  const [creating, setCreating] = useState<string | null>(null)
  const pendingCreate = useRef<string | null>(null)
  const pendingCreateSession = useRef<SessionId | null>(null)
  const active = useMemo(() => tabs.find(tab => tab.id === activeId), [activeId, tabs])
  const narrowPreview = narrow && view === 'files' && active?.type === 'file'
  const treeVisible = view === 'files' && !narrowPreview
  // 窄屏目录树承接文件管理器标签的面板关联，宽屏仍与预览区并列。
  const narrowFileManager = narrow ? tabs.find(tab => tab.type === 'file-manager') : undefined
  const returnButton = useRef<HTMLButtonElement>(null)
  const menuTerminalButton = useRef<HTMLButtonElement>(null)
  const tablist = useRef<HTMLDivElement>(null)
  const focusAfterClose = useRef(false)
  const lastCompletedFocus = useRef(completedFocusTabId)
  const pendingFocus = useRef<'menu' | 'return' | null>(null)
  const previousView = useRef(view)
  /**
   * 右侧边栏只在有标签页时可见，功能菜单页本身也是一个“新标签页”标签。
   * 当前 Session 的标签从有到无时收起右侧边栏——用户的关闭动作、外部页面目录同步移除和定义卸载
   * 共用同一条规则，本次清空因此不再补新标签页；反过来，显示中的工作台没有标签页却停在功能菜单时
   * 补一个新标签页，覆盖首次打开、重新打开和切换到这个尚无标签的 Session。
   * 组件按 Session 重挂载，所以 `tabCountSeen` 只比较本 Session 的标签数。
   */
  const tabCountSeen = useRef(tabs.length)
  const collapsedEmpty = useRef(false)
  useEffect(() => {
    const previousCount = tabCountSeen.current
    tabCountSeen.current = tabs.length
    if (!shown) {
      collapsedEmpty.current = false
      return
    }
    if (previousCount > 0 && tabs.length === 0) {
      collapsedEmpty.current = true
      closeWorkbench()
      return
    }
    if (tabs.length > 0 || collapsedEmpty.current || view !== 'menu') return
    actions.ensureLauncher()
  }, [actions, closeWorkbench, shown, tabs.length, view])
  const showFiles = useCallback((): void => {
    pendingFocus.current = 'return'
    actions.openFileManager()
  }, [actions])
  /** 返回功能菜单落到新标签页：已有“新标签页”就切回去，否则补一个空闲入口。 */
  const showMenu = useCallback((): void => {
    pendingFocus.current = 'menu'
    setGuideError(null)
    actions.ensureLauncher()
  }, [actions])
  useEffect(() => () => { pendingCreate.current = null; pendingCreateSession.current = null }, [])
  const showLauncher = useCallback((): void => {
    pendingFocus.current = 'menu'
    setGuideError(null)
    actions.openLauncher()
  }, [actions])
  useEffect(() => {
    if (view === 'menu' && previousView.current !== 'menu') menuTerminalButton.current?.focus()
    previousView.current = view
    if (pendingFocus.current === view) {
      menuTerminalButton.current?.focus()
      pendingFocus.current = null
    } else if (pendingFocus.current === 'return' && view !== 'menu') {
      returnButton.current?.focus()
      pendingFocus.current = null
    }
  }, [view, activeId])
  useLayoutEffect(() => {
    if (!shown) return
    const selected = tablist.current?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')
    const item = selected?.parentElement
    if (item !== undefined && item !== null && typeof item.scrollIntoView === 'function') {
      item.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
    }
  }, [activeId, view, shown])
  useLayoutEffect(() => {
    if (!focusAfterClose.current) return
    focusAfterClose.current = false
    if (view === 'menu') menuTerminalButton.current?.focus()
    else tablist.current?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus()
  }, [tabs, view])
  useLayoutEffect(() => {
    if (completedFocusTabId === null || lastCompletedFocus.current === completedFocusTabId
      || tabs.some(tab => tab.id === completedFocusTabId)) return
    lastCompletedFocus.current = completedFocusTabId
    if (view === 'menu') menuTerminalButton.current?.focus()
    else tablist.current?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus()
  }, [completedFocusTabId, tabs, view])
  const expanded = useMemo(() => new Set(filesExpanded), [filesExpanded])
  const requests = useRef(new Map<string, AbortController>())
  const rootKey = tabIdForSegments([])
  const rootRequested = useRef(filesLevels[rootKey] !== undefined && filesLevels[rootKey].phase !== 'loading')
  const interruptedLevels = useRef(Object.values(filesLevels)
    .filter((level): level is LevelState => level?.phase === 'loading' && tabIdForSegments(level.segments) !== rootKey))
  const load = useCallback((pathSegments: readonly string[]): void => {
    const key = tabIdForSegments(pathSegments)
    requests.current.get(key)?.abort()
    const request = new AbortController()
    requests.current.set(key, request)
    actions.setFilesLevel(pathSegments, 'loading')
    void listFiles(pathSegments, request.signal).then((listing) => {
      if (request.signal.aborted) return
      actions.setFilesListing(pathSegments, listing)
    }, () => {
      if (request.signal.aborted) return
      actions.setFilesLevel(pathSegments, 'error')
    }).finally(() => {
      if (requests.current.get(key) === request) requests.current.delete(key)
    })
  }, [actions, listFiles])

  useEffect(() => {
    if (shown && view === 'files' && !rootRequested.current
      && (filesLevels[rootKey] === undefined || filesLevels[rootKey].phase === 'loading')) {
      rootRequested.current = true
      load([])
    }
  }, [filesLevels, load, rootKey, shown, view])

  useEffect(() => {
    if (!shown || view !== 'files') return
    // Session 展示树重挂载时，继续被上一棵树取消的目录读取。
    for (const level of interruptedLevels.current) load(level.segments)
    interruptedLevels.current = []
  }, [load, shown, view])

  useEffect(() => {
    return () => {
      for (const request of requests.current.values()) request.abort()
      requests.current.clear()
    }
  }, [])

  const toggle = useCallback((entry: WorkspaceFileEntry): void => {
    const key = tabIdForSegments(entry.segments)
    const opening = !expanded.has(key)
    actions.toggleFilesExpanded(key)
    if (opening && filesLevels[key]?.phase !== 'ready') load(entry.segments)
  }, [actions, expanded, filesLevels, load])

  // 改名与删除在 Host 成功后同步改写本地标签与目录缓存键，否则再点标签会读到旧路径。
  const applyRename = useCallback(async (
    segments: readonly string[],
    name: string,
  ): Promise<WorkspaceEntryMutationResult> => {
    const result = await renameEntry(segments, name)
    if (result.ok) actions.renameFile(segments, result.value.segments, result.value.name)
    return result
  }, [actions, renameEntry])
  const applyRemove = useCallback(async (
    segments: readonly string[],
    recursive: boolean,
  ): Promise<WorkspaceEntryRemovalResult> => {
    const result = await removeEntry(segments, recursive)
    if (result.ok) actions.dropFile(segments)
    return result
  }, [actions, removeEntry])

  /** 关闭顶栏标签；标签清空后是否收起右侧边栏由标签数量变化统一判断。 */
  const closeTab = useCallback((id: string, close: (id: string) => void): void => {
    if (!tabs.some(tab => tab.id === id)) return
    close(id)
  }, [tabs])
  return (
    <>
      <header className={css.topbar} data-window-drag-region="">
        <div ref={tablist} className={css.tabs} role="tablist" aria-label={t('tabs.label')}
          tabIndex={view === 'menu' && active?.type !== 'launcher' && tabs.length > 0 ? 0 : undefined}
          onKeyDown={(event) => {
            const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]:not(:disabled)'))
            const index = buttons.indexOf(event.target as HTMLButtonElement)
            if (buttons.length === 0 || (index < 0 && event.target !== event.currentTarget)) return
            const next = event.key === 'ArrowRight' ? (index + 1) % buttons.length
              : event.key === 'ArrowLeft' ? (index - 1 + buttons.length) % buttons.length
                : event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : -1
            if (next < 0) return
            event.preventDefault()
            buttons[next]?.click()
            buttons[next]?.focus()
          }}>
          {tabs.map((tab, index) => {
            if (tab.type === 'launcher') {
              const selected = view === 'menu' && activeId === tab.id
              const name = t('tabs.new')
              return <div className={clsx(css.tab, selected && css.tabActive)} role="presentation" key={tab.id}>
                <button type="button" className={css.tabSelect} role="tab" aria-selected={selected}
                  tabIndex={selected || (view === 'menu' && active?.type !== 'launcher' && index === 0) ? 0 : -1}
                  aria-controls={tabDomId(panelPrefix, props.sessionId, tab.id, 'panel')}
                  id={tabDomId(panelPrefix, props.sessionId, tab.id, 'tab')} title={name}
                  onClick={(event) => { selectTab(tab.id, event.detail !== 0) }}>
                  <span className={css.tabGlyph} aria-hidden="true"><IconGlobeOutline14 /></span>
                  <span className={css.tabName}>{name}</span>
                </button>
                <button type="button" className={css.tabClose} aria-label={t('tabs.close', { name })}
                  title={t('tabs.close', { name })} onClick={() => {
                    focusAfterClose.current = true
                    closeTab(tab.id, actions.closeTab)
                  }}><IconCloseOutline16 size={12} /></button>
              </div>
            }
            if (tab.type === 'external') {
              const selected = view === 'external' && activeId === tab.id
              const definitionId = tabDefinitions.find(candidate => candidate.kind === tab.kind)?.id ?? tab.definitionId
              const owner = externalTabOwner(tab, shown && selected, panelPrefix, props.sessionId,
                () => { selectTab(tab.id, true) }, () => { closeTab(tab.id, actions.closeExternalTab) })
              return <div className={clsx(css.tab, selected && css.tabActive)} role="presentation" key={tab.id}>
                <button type="button" className={css.tabSelect} role="tab" aria-selected={selected}
                  tabIndex={selected || (view === 'menu' && active?.type !== 'launcher' && index === 0) ? 0 : -1}
                  aria-controls={owner.panelDomId} id={owner.tabDomId} title={tab.name}
                  onClick={(event) => { selectTab(tab.id, event.detail !== 0) }}>
                  <span className={css.tabGlyph} aria-hidden="true"><IconCordisPluginOutline14 /></span>
                  <span className={css.externalTitle}>
                    {renderSlot('sidebar.right.pane.tab.title', owner, {
                      entryKey: definitionId, hookContext: owner, fallback: tab.name,
                    })}
                  </span>
                </button>
                <button type="button" className={css.tabClose}
                  aria-label={t('tabs.close', { name: tab.name })}
                  title={t('tabs.close', { name: tab.name })} onClick={() => {
                    focusAfterClose.current = true
                    closeTab(tab.id, actions.closeExternalTab)
                  }}>
                  <IconCloseOutline16 size={12} />
                </button>
              </div>
            }
            const name = tab.type === 'terminal' ? t('terminal.tab', { number: String(tab.number) })
              : tab.type === 'file-manager' ? t('files.tab')
                : tab.type === 'history' ? t('workbench.menu.review') : tab.name
            const selected = tab.id === activeId && view === (tab.type === 'file' || tab.type === 'file-manager'
              ? 'files' : tab.type === 'history' ? 'history' : 'terminal')
            return <div className={clsx(css.tab, selected && css.tabActive)} role="presentation" key={tab.id}>
              <button type="button" className={css.tabSelect} role="tab" aria-selected={selected}
                tabIndex={selected || (view === 'menu' && active?.type !== 'launcher' && index === 0) ? 0 : -1}
                aria-controls={tabDomId(panelPrefix, props.sessionId, tab.id, 'panel')}
                id={tabDomId(panelPrefix, props.sessionId, tab.id, 'tab')} title={name}
                onClick={(event) => { selectTab(tab.id, event.detail !== 0) }}>
                <span className={css.tabGlyph} aria-hidden="true">
                  {tab.type === 'terminal' ? <Icon name="terminal-menu" size={14} />
                    : tab.type === 'history' ? <IconBranchOutline16 size={14} />
                      : tab.type === 'file-manager' ? <IconFolderOpenOutline16 size={14} /> : <FileGlyph />}
                </span>
                <span className={css.tabName}>{name}</span>
              </button>
              <button type="button" className={css.tabClose} aria-label={t('tabs.close', { name })}
                title={t('tabs.close', { name })} onClick={() => {
                  focusAfterClose.current = true
                  closeTab(tab.id, actions.closeTab)
                }}>
                <IconCloseOutline16 size={12} />
              </button>
            </div>
          })}
          <ToolbarButton label={t('tabs.add')} onClick={showLauncher} icon={<IconPlusOutline16 size={14} />} />
        </div>
        <div className={css.viewControls}>
          {view !== 'menu' && (
            <ToolbarButton
              label={t('workbench.menu.back')}
              onClick={showMenu}
              buttonRef={returnButton}
              icon={<IconChevronLeftOutline14 size={14} />}
            />
          )}
          {fullscreen && (
            <ToolbarButton
              label={bottomOpen ? t('workbench.bottom.hide') : t('workbench.bottom.show')}
              pressed={bottomOpen}
              onClick={toggleBottom}
              icon={<Icon name="bottom-panel" size={18} />}
            />
          )}
          <ToolbarButton
            label={fullscreen ? t('workbench.fullscreen.exit') : t('workbench.fullscreen.enter')}
            pressed={fullscreen}
            onClick={toggleWorkbenchFullscreen}
            icon={<IconFullscreenOutline16 size={14} />}
          />
          <ToolbarButton
            label={t('workbench.close')}
            onClick={closeWorkbench}
            icon={<IconCloseOutline16 size={14} />}
          />
        </div>
      </header>
      <div className={clsx(css.body, !treeVisible && css.filesClosed)}
        data-file-manager={view === 'files' && active?.type === 'file-manager' || undefined}>
        <main className={css.previewStack}>
          <div className={css.menuView} hidden={view !== 'menu'} {...view !== 'menu' ? { inert: '' } : {}}
            {...view === 'menu' && active?.type === 'launcher' ? {
              id: tabDomId(panelPrefix, props.sessionId, active.id, 'panel'),
              role: 'tabpanel',
              'aria-labelledby': tabDomId(panelPrefix, props.sessionId, active.id, 'tab'),
            } : {}}>
            <nav className={css.functionMenu} aria-label={t('workbench.menu.label')}>
              <button type="button" className={css.functionItem} onClick={() => {
                pendingFocus.current = 'return'
                actions.openHistory()
              }}>
                <IconBranchOutline16 size={18} />
                <span>{t('workbench.menu.review')}</span>
              </button>
              <button type="button" ref={menuTerminalButton} className={css.functionItem} onClick={() => {
                actions.openTerminal()
              }}>
                <Icon name="terminal-menu" size={18} />
                <span>{t('workbench.menu.terminal')}</span>
              </button>
              <button type="button" className={css.functionItem} onClick={showFiles}>
                <IconFolderOpenOutline16 size={18} />
                <span>{t('workbench.menu.files')}</span>
              </button>
              {guideEntries.map(({ definition, entry }) => {
                let title: string
                let description: string | undefined
                try {
                  title = entry.title()
                  description = entry.description?.()
                } catch {
                  // 第三方词条失效只隐藏自身，不中断内置功能菜单。
                  return null
                }
                const available = guideAvailable(definition)
                const GuideIcon = entry.icon ?? IconPlusOutline16
                return <button type="button" className={css.functionItem} key={`${definition.id}:${entry.id}`}
                  disabled={!available || creating !== null} title={!available ? t('workbench.menu.unavailable') : undefined}
                  onClick={() => {
                    if (pendingCreate.current !== null) return
                    // 只有共享 + 新建的入口替用户创建资源；打开边栏补的空闲入口和普通菜单一样查看现有内容。
                    if (active?.type === 'launcher' && active.fresh && entry.create !== undefined) {
                      const launcherId = active.id
                      pendingCreate.current = launcherId
                      pendingCreateSession.current = props.sessionId
                      setCreating(launcherId)
                      setGuideError(null)
                      void entry.create(props.sessionId).then((created) => {
                        if (pendingCreate.current !== launcherId || pendingCreateSession.current !== props.sessionId) return
                        openCreatedSidebarTab(definition.kind, created.address, launcherId, created.params)
                      }).catch(() => {
                        if (pendingCreate.current === launcherId) setGuideError(t('workbench.menu.unavailable'))
                      }).finally(() => {
                        if (pendingCreate.current === launcherId) {
                          pendingCreate.current = null
                          pendingCreateSession.current = null
                          setCreating(null)
                        }
                      })
                      return
                    }
                    pendingFocus.current = 'return'
                    try {
                      openSidebarTab(definition.kind)
                      setGuideError(null)
                    } catch {
                      pendingFocus.current = null
                      setGuideError(t('workbench.menu.unavailable'))
                    }
                  }}>
                  <GuideIcon size={18} />
                  <span>{title}</span>
                  {description !== undefined && <small>{description}</small>}
                </button>
              })}
              {guideError !== null && <p className={css.guideError} role="alert">{guideError}</p>}
            </nav>
          </div>
          {tabs.filter(tab => tab.type === 'launcher' && tab.id !== activeId).map(tab => (
            <div key={tab.id} id={tabDomId(panelPrefix, props.sessionId, tab.id, 'panel')}
              role="tabpanel" aria-labelledby={tabDomId(panelPrefix, props.sessionId, tab.id, 'tab')} hidden />
          ))}
          <div className={css.fileView} hidden={view !== 'files'} {...view !== 'files' ? { inert: '' } : {}}>
            {tabs.filter(tab => tab.type === 'file-manager' && !narrow).map(tab => (
              <div id={tabDomId(panelPrefix, props.sessionId, tab.id, 'panel')}
                role="tabpanel" aria-labelledby={tabDomId(panelPrefix, props.sessionId, tab.id, 'tab')}
                hidden={tab.id !== activeId || view !== 'files'} className={css.previewSlot} key={tab.id}>
                <div className={css.emptyState}>
                  <IconFolderOpenOutline16 size={36} />
                  <strong>{t('workbench.empty.title')}</strong>
                  <span>{t('workbench.empty.detail')}</span>
                </div>
              </div>
            ))}
            {tabs.filter(tab => tab.type === 'file').map(tab => (
              <div id={tabDomId(panelPrefix, props.sessionId, tab.id, 'panel')}
                role="tabpanel" aria-labelledby={tabDomId(panelPrefix, props.sessionId, tab.id, 'tab')}
                hidden={tab.id !== activeId || view !== 'files'} className={css.previewSlot} key={tab.id}>
                <FilePreview tab={tab} visible={tab.id === activeId && view === 'files'}
                  readFile={readFile} readMedia={readMedia} t={t} />
              </div>
            ))}
            {active === undefined && (
              <div className={css.emptyState}>
                <IconFolderOpenOutline16 size={36} />
                <strong>{t('workbench.empty.title')}</strong>
                <span>{t('workbench.empty.detail')}</span>
              </div>
            )}
          </div>
          <div className={css.historyView} hidden={view !== 'history' || !shown}
            {...view !== 'history' || !shown ? { inert: '' } : {}}>
            {tabs.filter(tab => tab.type === 'history').map(tab => <div key={tab.id}
              id={tabDomId(panelPrefix, props.sessionId, tab.id, 'panel')}
              role="tabpanel" aria-labelledby={tabDomId(panelPrefix, props.sessionId, tab.id, 'tab')}
              hidden={view !== 'history' || activeId !== tab.id}>
              <GitHistoryPanel shown={shown && view === 'history' && activeId === tab.id}
                history={gitHistory} t={t} />
            </div>)}
          </div>
          {tabs.filter((tab): tab is WorkbenchExternalTab => tab.type === 'external').map((tab) => {
            const visible = shown && view === 'external' && activeId === tab.id
            const definition = tabDefinitions.find(candidate => candidate.kind === tab.kind)
            if (!visible && definition?.keepMounted !== true) return null
            const owner = externalTabOwner(tab, visible, panelPrefix, props.sessionId,
              () => { selectTab(tab.id, true) }, () => { closeTab(tab.id, actions.closeExternalTab) })
            return <div className={css.externalPanel} key={tab.id} id={owner.panelDomId}
              role="tabpanel" aria-labelledby={owner.tabDomId} hidden={!visible}
              {...!visible ? { inert: '' } : {}}>
              {renderSlot('sidebar.right.pane.tab', owner, {
                entryKey: definition?.id ?? tab.definitionId, hookContext: owner,
                fallback: <p className={css.previewMessage} role="status">{t('workbench.menu.unavailable')}</p>,
              })}
            </div>
          })}
        </main>
        <div className={css.treeView} hidden={!treeVisible}
          {...narrowFileManager !== undefined ? {
            id: tabDomId(panelPrefix, props.sessionId, narrowFileManager.id, 'panel'),
            role: 'tabpanel',
            'aria-labelledby': tabDomId(panelPrefix, props.sessionId, narrowFileManager.id, 'tab'),
          } : {}}
          {...!treeVisible ? { inert: '' } : {}}>
          <FileTree
            shown={treeVisible}
            onOpen={(entry) => {
              actions.openFile({ name: entry.name, segments: entry.segments })
            }}
            query={filesQuery}
            setQuery={actions.setFilesQuery}
            expanded={expanded}
            levels={filesLevels}
            toggle={toggle}
            load={load}
            entryAction={entryAction}
            renameEntry={applyRename}
            removeEntry={applyRemove}
            t={t}
          />
        </div>
      </div>
    </>
  )
}
