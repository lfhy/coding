/** 工作区选择菜单、目录采用流程、Remote-SSH 向导与“打开仓库”向导的挂载点。 */
import type { ReactNode, RefObject } from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import clsx from 'clsx'
import {
  Button, IconCloudOutline16, IconCloseOutline16, IconCodeOutline16, IconFolderClose16,
  IconDataOutline16, IconDownloadOutline16, IconFolderOpenOutline16, IconProjectAddOutline16,
  IconNewChatOutline16, IconSearchOutline16, IconSettingsOutline16, Input,
  Menu, Modal, type MenuEntry,
} from 'coding-client-ui-primitives'
import { isRemoteWorkspacePath } from 'coding-client-runtime/client'
import type {
  WorkspaceId, WorkspaceListState, WorkspaceView,
} from 'coding-client-runtime/client'
import type { SnapshotSelectorHook } from 'coding-client-ui-slots'
import type {
  DirectoryFlowOwnerProps, GitCloneOutcome, GitCloneRequestInput, WorkspacePickerProps,
} from './contract/slots.ts'
import { GitCloneWizard } from './GitCloneWizard.tsx'
import css from './WorkspacePicker.module.css'
import remoteCss from './RemoteSshWizard.module.css'
import {
  getRemoteSshBridge, RemoteSshBridgeError, RemoteSshConfigError,
  validateRemoteSshConfig, type RemoteSshAuthKind, type RemoteSshConnectInput,
  type RemoteSshDirectoryListing, type RemoteSshMode, type RemoteSshProfile,
  type RemoteSshProgress,
} from './remote.ts'

const OPEN_FOLDER = '::open-folder'
const CONNECT_REMOTE = '::connect-remote'
const CLONE_REPOSITORY = '::clone-repository'
const WITHOUT_PROJECT = '::without-project'

/**
 * 菜单卡片的限高（px）。工作区会越积越多，超过这个高度的行在菜单内部滚动，
 * 页头的搜索框与页脚固定操作保持可见，菜单因此不会长到视口高度。
 */
const WORKSPACE_MENU_MAX_HEIGHT = 440

/** 选择器核心属性；侧边栏只传目录操作，Hero 额外传远程和无项目操作。 */
export interface WorkspacePickFlowProps {
  /** 所在 slot 的本地化函数。 */
  t: WorkspacePickerProps['t']
  /** 锚点选择器是否展开。 */
  open: boolean
  /** 菜单定位锚点。 */
  anchorRef?: RefObject<HTMLElement | null> | undefined
  /** 工作区列表的标准 selector hook。 */
  useWorkspaces: <S>(selector: (state: WorkspaceListState) => S) => S
  /** 注册所选目录；可选标题仅供远程 marker 首次创建时使用。 */
  createWorkspace: (input: { path: string; title?: string }) => Promise<WorkspaceView>
  /** 当前表层的目录流是否已由能力包占用。 */
  useDirectoryFlow: SnapshotSelectorHook<boolean>
  /** 渲染目录流 slot。 */
  renderDirectoryFlow: (owner: DirectoryFlowOwnerProps) => ReactNode
  /** 选中已有或新建的工作区。 */
  onPick: (workspaceId: WorkspaceId) => void
  /** 关闭菜单。 */
  onClose: () => void
  /** 侧边栏“添加工作区”入口只保留目录流。 */
  addOnly?: boolean
  /** 菜单相对锚点的展开方向。 */
  side?: 'bottom' | 'top' | 'right'
  /** 当前工作区。 */
  selectedId?: WorkspaceId | undefined
  /** 创建并打开不归属任何工作区的会话。 */
  startSessionWithoutWorkspace?: (() => Promise<void>) | undefined
  /**
   * 把远端仓库克隆到 Host 目录；与 `forgetGitCredentials` 一起注入时菜单才出现
   * “打开仓库”。侧栏只负责添加工作区，因此不传这两项。
   */
  cloneRepository?: ((input: GitCloneRequestInput) => Promise<GitCloneOutcome>) | undefined
  /** 清除本机为该远端保存的 Git 凭据；克隆向导在凭据被拒时调用。 */
  forgetGitCredentials?: ((ref: string) => Promise<void>) | undefined
}

/** 将任意失败值转换为可显示的错误文本。 */
function errorText(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}

/**
 * 渲染工作区选择菜单及其目录、打开仓库、Remote-SSH 和无项目操作。
 * @param props - 选择器的数据、操作与 slot 渲染权限。
 * @returns 菜单与所拥有的对话框。
 */
export function WorkspacePickFlow({
  t,
  open,
  anchorRef,
  useWorkspaces,
  createWorkspace,
  useDirectoryFlow,
  renderDirectoryFlow,
  onPick,
  onClose,
  addOnly = false,
  side = 'bottom',
  selectedId,
  startSessionWithoutWorkspace,
  cloneRepository,
  forgetGitCredentials,
}: WorkspacePickFlowProps) {
  const workspaceSnapshot = useWorkspaces(state => state)
  const workspaces = workspaceSnapshot.items
  const getAnchorRect = useCallback(
    () => anchorRef?.current?.getBoundingClientRect() ?? null,
    [anchorRef],
  )
  const [folderErrorOpen, setFolderErrorOpen] = useState(false)
  const [folderError, setFolderError] = useState<string | null>(null)
  const [flowOpen, setFlowOpen] = useState(false)
  // 目录流程的两个用途：注册工作区，或替克隆向导挑保存路径。挂起回调非空即后者。
  const pendingClonePath = useRef<((path: string) => void) | undefined>(undefined)
  const [pickingFolder, setPickingFolder] = useState(false)
  const [query, setQuery] = useState('')
  const [remoteOpen, setRemoteOpen] = useState(false)
  const [cloneOpen, setCloneOpen] = useState(false)
  const [startingWithoutProject, setStartingWithoutProject] = useState(false)
  const [sessionError, setSessionError] = useState<string | null>(null)
  const flowBusy = flowOpen || pickingFolder
  const actionBusy = flowBusy || startingWithoutProject
  const flowAvailable = useDirectoryFlow(occupied => occupied)
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const visibleWorkspaces = useMemo(() => workspaces.filter(workspace => (
    normalizedQuery === ''
      || workspace.title.toLocaleLowerCase().includes(normalizedQuery)
      || workspace.path.toLocaleLowerCase().includes(normalizedQuery)
  )), [normalizedQuery, workspaces])

  useEffect(() => {
    if (!open) setQuery('')
  }, [open])

  useEffect(() => {
    if (flowOpen && !flowAvailable) setFlowOpen(false)
  }, [flowAvailable, flowOpen])

  const closeFolderError = (): void => {
    setFolderErrorOpen(false)
    setFolderError(null)
  }

  const adoptDirectory = (path: string): Promise<void> => (
    createWorkspace({ path }).then((workspace) => {
      setFlowOpen(false)
      onPick(workspace.workspaceId)
    }).catch((reason: unknown) => {
      setFolderError(errorText(reason))
      setFlowOpen(false)
      setFolderErrorOpen(true)
    })
  )

  const openDirectoryFlow = useCallback((): void => {
    onClose()
    setFolderErrorOpen(false)
    setFolderError(null)
    pendingClonePath.current = undefined
    setFlowOpen(true)
  }, [onClose])

  /**
   * 让克隆向导借用同一个目录流程：选中的路径交回调用方，而不是直接注册工作区。
   * @param applyPath - 选中目录后的落点，由向导提供。
   */
  const requestClonePath = useCallback((applyPath: (path: string) => void): void => {
    pendingClonePath.current = applyPath
    setFlowOpen(true)
  }, [])

  const startWithoutProject = (): void => {
    if (startSessionWithoutWorkspace === undefined || startingWithoutProject) return
    onClose()
    setSessionError(null)
    setStartingWithoutProject(true)
    void startSessionWithoutWorkspace().catch((reason: unknown) => {
      setSessionError(errorText(reason))
    }).finally(() => { setStartingWithoutProject(false) })
  }

  const folderEntries: MenuEntry[] = flowAvailable
    ? [{
      id: OPEN_FOLDER,
      label: addOnly ? t('menu.addWorkspace') : t('picker.openFolder'),
      icon: <IconProjectAddOutline16 size={16} />,
      disabled: actionBusy,
    }]
    : []
  const workspaceEntries: MenuEntry[] = visibleWorkspaces.map(workspace => ({
    id: workspace.workspaceId,
    label: workspace.title,
    // 远端工作区用云朵区分，避免和本地目录混淆。
    icon: isRemoteWorkspacePath(workspace.path) ? <IconCloudOutline16 size={16} /> : <IconFolderClose16 size={16} />,
    disabled: actionBusy,
  }))
  if (!addOnly && normalizedQuery !== '' && workspaceEntries.length === 0 && workspaceSnapshot.phase === 'ready') {
    workspaceEntries.push({ type: 'label', id: '::no-matches', text: t('picker.noMatches') })
  }
  // 克隆需要同时具备克隆与清除凭据两个动作；缺任一个都不显示入口。
  const cloneAvailable = cloneRepository !== undefined && forgetGitCredentials !== undefined
  const auxiliaryEntries: MenuEntry[] = addOnly
    ? []
    : [
      ...folderEntries,
      ...(cloneAvailable ? [{
        id: CLONE_REPOSITORY,
        label: t('picker.clone.menu'),
        icon: <IconDownloadOutline16 size={16} />,
        disabled: actionBusy,
      }] : []),
      {
        id: CONNECT_REMOTE,
        label: t('picker.remoteConnect'),
        icon: <IconCodeOutline16 size={16} />,
        disabled: actionBusy,
      },
      ...(startSessionWithoutWorkspace === undefined ? [] : [{
        id: WITHOUT_PROJECT,
        label: t('picker.noProject'),
        icon: <IconNewChatOutline16 size={16} />,
        disabled: actionBusy,
      }]),
    ]
  const menuEntries = addOnly ? folderEntries : workspaceEntries
  const menuFooter = addOnly ? undefined : auxiliaryEntries
  const menuIsEmpty = menuEntries.length === 0 && (menuFooter?.length ?? 0) === 0
  const listSettled = addOnly || workspaceSnapshot.phase === 'ready'
  const addIsTheOnlyEntry = addOnly && listSettled && folderEntries.length === 1

  useEffect(() => {
    if (open && addIsTheOnlyEntry && !flowBusy) openDirectoryFlow()
  }, [addIsTheOnlyEntry, flowBusy, open, openDirectoryFlow])

  const flowOwner: DirectoryFlowOwnerProps = {
    open: flowOpen,
    busy: pickingFolder,
    onPicked: (path) => {
      const applyClonePath = pendingClonePath.current
      if (applyClonePath !== undefined) {
        // 向导只是要一个目录：交回路径即可，不注册工作区，也不关闭向导。
        pendingClonePath.current = undefined
        setFlowOpen(false)
        applyClonePath(path)
        return
      }
      setPickingFolder(true)
      void adoptDirectory(path).finally(() => { setPickingFolder(false) })
    },
    onCancel: () => {
      pendingClonePath.current = undefined
      setFlowOpen(false)
    },
    onError: (message) => {
      pendingClonePath.current = undefined
      setFlowOpen(false)
      setFolderError(message)
      setFolderErrorOpen(true)
    },
  }

  const handleSelect = (id: string): void => {
    if (id === OPEN_FOLDER) {
      openDirectoryFlow()
      return
    }
    if (id === CONNECT_REMOTE) {
      onClose()
      setRemoteOpen(true)
      return
    }
    if (id === CLONE_REPOSITORY) {
      onClose()
      setCloneOpen(true)
      return
    }
    if (id === WITHOUT_PROJECT) {
      startWithoutProject()
      return
    }
    onPick(id as WorkspaceId)
  }

  return (
    <>
      <Menu
        open={open && !addIsTheOnlyEntry && !menuIsEmpty}
        anchor={null}
        header={!addOnly ? (
          <Input
            className={css.searchInput ?? ''}
            icon={<IconSearchOutline16 size={16} />}
            aria-label={t('picker.search.aria')}
            placeholder={t('picker.search.placeholder')}
            value={query}
            autoFocus
            onChange={(event) => { setQuery(event.target.value) }}
          />
        ) : undefined}
        items={menuEntries}
        {...menuFooter !== undefined ? { footer: menuFooter } : {}}
        selectedId={selectedId}
        onSelect={handleSelect}
        onClose={onClose}
        side={side}
        portal
        maxHeight={WORKSPACE_MENU_MAX_HEIGHT}
        getAnchorRect={getAnchorRect}
        anchorRef={anchorRef}
      />
      {open && !addIsTheOnlyEntry && !menuIsEmpty && workspaceSnapshot.phase === 'pending' && (
        <div className={css.menuStatus} role="status">{t('picker.loading')}</div>
      )}
      {renderDirectoryFlow(flowOwner)}
      <Modal
        open={folderErrorOpen}
        onClose={closeFolderError}
        closeLabel={t('close')}
        title={t('folderError.title')}
        footer={(
          <>
            <Button variant="outline" className={css.modalAction} onClick={closeFolderError}>{t('cancel')}</Button>
            <Button variant="primary" className={css.modalAction} disabled={!flowAvailable} onClick={openDirectoryFlow}>{t('folderError.retry')}</Button>
          </>
        )}
      >
        <div className={css.modalError} role="alert">{folderError}</div>
      </Modal>
      <RemoteSshWizard
        open={remoteOpen}
        onClose={() => { setRemoteOpen(false) }}
        t={t}
        createWorkspace={createWorkspace}
        onPick={onPick}
      />
      {cloneRepository !== undefined && forgetGitCredentials !== undefined && (
        <GitCloneWizard
          open={cloneOpen}
          onClose={() => { setCloneOpen(false) }}
          t={t}
          createWorkspace={createWorkspace}
          cloneRepository={cloneRepository}
          forgetGitCredentials={forgetGitCredentials}
          onPick={onPick}
          {...flowAvailable ? { requestDirectory: requestClonePath } : {}}
        />
      )}
      <Modal
        open={sessionError !== null}
        onClose={() => { setSessionError(null) }}
        closeLabel={t('close')}
        title={t('picker.sessionError.title')}
        footer={<Button variant="primary" className={css.modalAction} onClick={() => { setSessionError(null) }}>{t('close')}</Button>}
      >
        <div className={css.modalError} role="alert">{sessionError}</div>
      </Modal>
    </>
  )
}

/** 将 Hero slot 的属性适配到通用选择器。 */
export function WorkspacePicker({
  open,
  anchorRef,
  useWorkspaces,
  selectedId,
  onPick,
  onClose,
  createWorkspace,
  startSessionWithoutWorkspace,
  startUnscopedSession,
  cloneRepository,
  forgetGitCredentials,
  useDirectoryFlow,
  renderSlot,
  t,
}: WorkspacePickerProps) {
  return (
    <WorkspacePickFlow
      t={t}
      open={open}
      anchorRef={anchorRef}
      useWorkspaces={useWorkspaces}
      createWorkspace={createWorkspace}
      startSessionWithoutWorkspace={startSessionWithoutWorkspace ?? startUnscopedSession}
      cloneRepository={cloneRepository}
      forgetGitCredentials={forgetGitCredentials}
      useDirectoryFlow={useDirectoryFlow}
      renderDirectoryFlow={owner => renderSlot('conversation.hero.workspace.directoryFlow', owner)}
      selectedId={selectedId}
      onPick={onPick}
      onClose={onClose}
    />
  )
}

type WizardStep = 'config' | 'progress' | 'directory'

type ConnectedRemote = {
  connectionId: string
  mode: RemoteSshMode
  homePath?: string | undefined
}

type HostKeyConfirmation = {
  confirmationId: string
  fingerprint: string
  algorithm: string
  mode: RemoteSshMode
}

const remoteSteps = [
  { id: 'config', label: 'picker.remote.step.config', icon: IconSettingsOutline16 },
  { id: 'progress', label: 'picker.remote.step.progress', icon: IconDataOutline16 },
  { id: 'directory', label: 'picker.remote.step.directory', icon: IconFolderOpenOutline16 },
] as const

const remoteProgressPhases: readonly RemoteSshProgress['phase'][] = [
  'authenticating', 'probing', 'uploading', 'starting', 'ready',
]

let fallbackRemoteAttemptSequence = 0

/** 为一次 native Connect 生成只用于取消与进度关联的短期标识。 */
function remoteAttemptId(): string {
  const cryptoApi = (globalThis as { crypto?: Crypto }).crypto
  if (typeof cryptoApi?.randomUUID === 'function') return cryptoApi.randomUUID()
  fallbackRemoteAttemptSequence++
  return `wizard-${Date.now().toString(36)}-${fallbackRemoteAttemptSequence.toString(36)}`
}

/** 将 bridge 或表单异常转为不包含认证材料的可显示文本。 */
function remoteErrorText(t: WorkspacePickerProps['t'], reason: unknown): string {
  if (reason instanceof RemoteSshConfigError) {
    switch (reason.code) {
      case 'host': return t('picker.remote.error.host')
      case 'mode': return t('picker.remote.error.bridge')
      case 'port': return t('picker.remote.error.port')
      case 'username': return t('picker.remote.error.username')
      case 'secret': return t('picker.remote.error.secret')
    }
  }
  if (reason instanceof RemoteSshBridgeError) return t('picker.remote.error.bridge')
  return reason instanceof Error ? reason.message : t('picker.remote.error.bridge')
}

function remoteDirectoryName(path: string): string {
  if (/^[A-Za-z]:[\\/]$/u.test(path)) return path
  const name = path.split(/[\\/]/u).filter(Boolean).at(-1)
  return name?.trim() ? name : path
}

/** 把远端路径向上一层折叠，兼容 POSIX 与 Windows agent 返回的路径。 */
function remoteParentPath(path: string): string {
  const separator = path.includes('\\') ? '\\' : '/'
  if (separator === '\\' && /^[A-Za-z]:\\$/u.test(path)) return path
  if (separator === '\\') {
    const uncRoot = path.match(/^\\\\[^\\]+\\[^\\]+/u)?.[0]
    if (uncRoot !== undefined && (path === uncRoot || path === `${uncRoot}\\`)) return uncRoot
  }
  const trimmed = path.endsWith(separator) && path.length > 1 ? path.slice(0, -1) : path
  const at = trimmed.lastIndexOf(separator)
  if (at <= 0) return separator
  if (separator === '\\' && at === 2 && /^[A-Za-z]:/u.test(trimmed)) return trimmed.slice(0, at + 1)
  return trimmed.slice(0, at)
}

/** 将当前向导步骤映射到静态字典键，避免把运行时字符串扩宽为未校验的翻译键。 */
function remoteStepCopy(t: WorkspacePickerProps['t'], step: WizardStep, mode: RemoteSshMode): { title: string; description: string } {
  switch (step) {
    case 'config': return { title: t('picker.remote.config.title'), description: t('picker.remote.config.description') }
    case 'progress': return {
      title: t(mode === 'basic' ? 'picker.remote.progress.basic.title' : 'picker.remote.progress.title'),
      description: t(mode === 'basic' ? 'picker.remote.progress.basic.description' : 'picker.remote.progress.description'),
    }
    case 'directory': return {
      title: t('picker.remote.directory.title'),
      description: t(mode === 'basic' ? 'picker.remote.directory.basic.description' : 'picker.remote.directory.description'),
    }
  }
}

/** 连接阶段的静态本地化名称。 */
function remoteProgressLabel(t: WorkspacePickerProps['t'], phase: RemoteSshProgress['phase'], mode: RemoteSshMode): string {
  switch (phase) {
    case 'authenticating': return t('picker.remote.progress.authenticating')
    case 'probing': return t('picker.remote.progress.probing')
    case 'uploading': return t('picker.remote.progress.uploading')
    case 'starting': return t('picker.remote.progress.starting')
    case 'ready': return t(mode === 'basic' ? 'picker.remote.progress.basic.ready' : 'picker.remote.progress.ready')
    case 'failed': return t('picker.remote.progress.failed')
  }
}

/** 已完成的连接阶段使用过去时，避免转发被拒后仍显示正在运行。 */
function remoteCompletedProgressLabel(t: WorkspacePickerProps['t'], phase: RemoteSshProgress['phase']): string {
  switch (phase) {
    case 'authenticating': return t('picker.remote.forwarding.authenticating')
    case 'probing': return t('picker.remote.forwarding.probing')
    case 'uploading': return t('picker.remote.forwarding.uploading')
    case 'starting': return t('picker.remote.forwarding.starting')
    case 'ready': return t('picker.remote.progress.ready')
    case 'failed': return t('picker.remote.progress.failed')
  }
}

/** 远程工作区向导的属性。 */
interface RemoteSshWizardProps {
  open: boolean
  onClose: () => void
  t: WorkspacePickerProps['t']
  createWorkspace: (input: { path: string; title?: string }) => Promise<WorkspaceView>
  onPick: (workspaceId: WorkspaceId) => void
  /**
   * 只是要一个远端终端时，连上即可在远端主目录开工：连接成功后主按钮换成
   * 「在主目录打开终端」，另留一个入口去挑别的目录。
   */
  quickStart?: boolean
}

/**
 * 从 SSH 配置、主机密钥确认到 marker 工作区创建的一次性桌面流程。
 * @param props - 对话框控制、工作区采用和本地化属性。
 * @returns 三步 Remote-SSH 对话框。
 */
export function RemoteSshWizard({
  open, onClose, t, createWorkspace, onPick, quickStart = false,
}: RemoteSshWizardProps) {
  const bridge = useMemo(() => (open ? getRemoteSshBridge() : undefined), [open])
  const [step, setStep] = useState<WizardStep>('config')
  // 已保存的主机优先：有档案时先给一份列表，选一台就用保存的凭据重连，不必重填。
  const [profiles, setProfiles] = useState<readonly RemoteSshProfile[]>([])
  const [formOpen, setFormOpen] = useState(false)
  const [host, setHost] = useState('')
  const [port, setPort] = useState('22')
  const [username, setUsername] = useState('')
  const [authKind, setAuthKind] = useState<RemoteSshAuthKind>('password')
  const [mode, setMode] = useState<RemoteSshMode>('basic')
  const [secret, setSecret] = useState('')
  const [progress, setProgress] = useState<Omit<RemoteSshProgress, 'attemptId'>>({ phase: 'authenticating', message: '' })
  const [hostKey, setHostKey] = useState<HostKeyConfirmation | undefined>()
  const [remember, setRemember] = useState(true)
  const [connection, setConnection] = useState<ConnectedRemote | undefined>()
  const [directory, setDirectory] = useState<RemoteSshDirectoryListing | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [forwardingDenied, setForwardingDenied] = useState(false)
  const forwardingAlert = useRef<HTMLDivElement>(null)
  const [connecting, setConnecting] = useState(false)
  const [directoryLoading, setDirectoryLoading] = useState(false)
  const [selectingDirectory, setSelectingDirectory] = useState(false)
  const attempt = useRef(0)
  const directoryRequest = useRef(0)
  const activeConnection = useRef<ConnectedRemote | undefined>()
  const pendingHostKey = useRef<HostKeyConfirmation | undefined>()
  const connectOperation = useRef<number | undefined>()
  const nativeConnectAttempt = useRef<{ generation: number; attemptId: string } | undefined>()
  const selectionInFlight = useRef(false)
  // 已经发出的选择请求临时持有连接。外部关闭向导时，不能在 marker 发布前
  // 抢先关闭它；若选择失败，持有者再归还连接。
  const pendingSelections = useRef(new Map<string, boolean>())
  const lastBridge = useRef<typeof bridge>()

  useEffect(() => {
    if (bridge !== undefined) lastBridge.current = bridge
  }, [bridge])

  // 每次打开向导都重新读一次档案，并用「已保存的主机」作为起点。
  useEffect(() => {
    if (!open || bridge === undefined) return
    let alive = true
    setFormOpen(false)
    void bridge.profiles().then(
      (list) => { if (alive) setProfiles(list) },
      () => { if (alive) setProfiles([]) },
    )
    return () => { alive = false }
  }, [open, bridge])

  const rejectPendingHostKey = useCallback(async (): Promise<void> => {
    const confirmation = pendingHostKey.current
    pendingHostKey.current = undefined
    if (confirmation !== undefined) {
      await lastBridge.current?.rejectHostKey(confirmation.confirmationId)
    }
  }, [])

  const closeActiveConnection = useCallback(async (): Promise<void> => {
    const ownedConnection = activeConnection.current
    activeConnection.current = undefined
    if (ownedConnection !== undefined) {
      await lastBridge.current?.close(ownedConnection.connectionId)
    }
  }, [])

  const cancelNativeConnect = useCallback(async (): Promise<void> => {
    const nativeAttempt = nativeConnectAttempt.current
    if (nativeAttempt === undefined) return
    nativeConnectAttempt.current = undefined
    await lastBridge.current?.cancelConnect(nativeAttempt.attemptId)
  }, [])

  const clearNativeConnectAttempt = (generation: number): void => {
    if (nativeConnectAttempt.current?.generation === generation) {
      nativeConnectAttempt.current = undefined
    }
  }

  const invalidateOperations = useCallback((): void => {
    attempt.current++
    directoryRequest.current++
    connectOperation.current = undefined
    selectionInFlight.current = false
  }, [])

  const releaseOwnedResources = useCallback(async (): Promise<void> => {
    const ownedConnection = activeConnection.current
    const selectionOwnsConnection = ownedConnection !== undefined
      && pendingSelections.current.has(ownedConnection.connectionId)
    if (selectionOwnsConnection) {
      pendingSelections.current.set(ownedConnection.connectionId, true)
      activeConnection.current = undefined
    }
    await Promise.all([
      cancelNativeConnect().catch(() => {}),
      rejectPendingHostKey().catch(() => {}),
      ...(selectionOwnsConnection ? [] : [closeActiveConnection().catch(() => {})]),
    ])
  }, [cancelNativeConnect, closeActiveConnection, rejectPendingHostKey])

  useEffect(() => {
    if (!open) {
      invalidateOperations()
      void releaseOwnedResources()
      setStep('config')
      setMode('basic')
      setSecret('')
      setProgress({ phase: 'authenticating', message: '' })
      setHostKey(undefined)
      setConnection(undefined)
      setDirectory(undefined)
      setError(undefined)
      setForwardingDenied(false)
      setConnecting(false)
      setDirectoryLoading(false)
      setSelectingDirectory(false)
      return
    }
  }, [invalidateOperations, open, releaseOwnedResources])

  useEffect(() => {
    if (!open || bridge === undefined) return
    return bridge.subscribeProgress((next) => {
      if (nativeConnectAttempt.current?.attemptId !== next.attemptId) return
      if (mode === 'basic' && (next.phase === 'uploading' || next.phase === 'starting' || next.phase === 'probing')) return
      const failed = next.phase === 'failed'
      setProgress({
        phase: next.phase,
        message: failed ? t('picker.remote.progress.failed') : (mode === 'basic' ? remoteProgressLabel(t, next.phase, mode) : next.message),
      })
      if (failed) setError(t('picker.remote.progress.failed'))
    })
  }, [bridge, mode, open, t])

  useEffect(() => {
    if (forwardingDenied) forwardingAlert.current?.focus()
  }, [forwardingDenied])

  useEffect(() => () => {
    invalidateOperations()
    void releaseOwnedResources()
  }, [invalidateOperations, releaseOwnedResources])

  const dismiss = (): void => {
    if (selectionInFlight.current) return
    invalidateOperations()
    void releaseOwnedResources()
    onClose()
  }

  const connect = (confirmation?: HostKeyConfirmation): void => {
    if (bridge === undefined || connectOperation.current !== undefined || selectionInFlight.current) return
    let input: RemoteSshConnectInput
    const nativeAttemptId = remoteAttemptId()
    try {
      input = validateRemoteSshConfig({
        attemptId: nativeAttemptId,
        mode: confirmation?.mode ?? mode,
        host: host.trim(),
        port: Number(port),
        username: username.trim(),
        auth: { kind: authKind, secret },
        remember,
        confirmationId: confirmation?.confirmationId,
        acceptHostKeyFingerprint: confirmation?.fingerprint,
      })
    } catch (reason) {
      setError(remoteErrorText(t, reason))
      return
    }
    const currentAttempt = ++attempt.current
    connectOperation.current = currentAttempt
    setError(undefined)
    setForwardingDenied(false)
    setHostKey(undefined)
    setConnection(undefined)
    setDirectory(undefined)
    setProgress({ phase: 'authenticating', message: t('picker.remote.progress.authenticating') })
    setConnecting(true)
    setStep('progress')
    void (async () => {
      if (confirmation === undefined) {
        await Promise.all([
          rejectPendingHostKey().catch(() => {}),
          closeActiveConnection().catch(() => {}),
        ])
      } else {
        const pending = pendingHostKey.current
        if (pending?.confirmationId !== confirmation.confirmationId) return
        pendingHostKey.current = undefined
      }
      if (currentAttempt !== attempt.current) {
        if (confirmation !== undefined) {
          await bridge.rejectHostKey(confirmation.confirmationId).catch(() => {})
        }
        return
      }
      nativeConnectAttempt.current = { generation: currentAttempt, attemptId: nativeAttemptId }
      const result = await bridge.connect(input)
      clearNativeConnectAttempt(currentAttempt)
      if (currentAttempt !== attempt.current) {
        if (confirmation !== undefined) await bridge.rejectHostKey(confirmation.confirmationId).catch(() => {})
        if (result.kind === 'ready') await bridge.close(result.connectionId).catch(() => {})
        if (result.kind === 'host-key-confirmation') await bridge.rejectHostKey(result.confirmationId).catch(() => {})
        return
      }
      switch (result.kind) {
        case 'ready': {
          const ready = { connectionId: result.connectionId, homePath: result.homePath, mode: result.mode }
          activeConnection.current = ready
          setConnection(ready)
          setSecret('')
          setError(undefined)
          setProgress({ phase: 'ready', message: remoteProgressLabel(t, 'ready', result.mode) })
          break
        }
        case 'host-key-confirmation':
          pendingHostKey.current = { ...result, mode: input.mode }
          setHostKey({ ...result, mode: input.mode })
          break
        case 'error':
          if (confirmation !== undefined) await bridge.rejectHostKey(confirmation.confirmationId).catch(() => {})
          setProgress({ phase: 'failed', message: t('picker.remote.progress.failed') })
          setForwardingDenied(input.mode === 'agent' && result.code === 'port-forwarding-denied')
          setError(result.code === 'port-forwarding-denied'
            ? (input.mode === 'agent' ? undefined : t('picker.remote.progress.basic.forwardingError'))
            : result.message)
          break
      }
    })().catch((reason: unknown) => {
      clearNativeConnectAttempt(currentAttempt)
      if (confirmation !== undefined) void bridge.rejectHostKey(confirmation.confirmationId).catch(() => {})
      if (currentAttempt === attempt.current) {
        setProgress({ phase: 'failed', message: t('picker.remote.progress.failed') })
        setError(remoteErrorText(t, reason))
      }
    }).finally(() => {
      if (connectOperation.current === currentAttempt) connectOperation.current = undefined
      if (currentAttempt === attempt.current) setConnecting(false)
    })
  }

  const loadDirectory = (path: string): void => {
    if (bridge === undefined || activeConnection.current === undefined) return
    const currentRequest = ++directoryRequest.current
    setDirectoryLoading(true)
    setError(undefined)
    void bridge.listDirectories(activeConnection.current.connectionId, path).then((listing) => {
      if (currentRequest === directoryRequest.current) setDirectory(listing)
    }).catch((reason: unknown) => {
      if (currentRequest === directoryRequest.current) setError(remoteErrorText(t, reason))
    }).finally(() => {
      if (currentRequest === directoryRequest.current) setDirectoryLoading(false)
    })
  }

  /** 已保存主机在列表里的标题：`user@host`，非默认端口带上端口。 */
  const profileTitle = (profile: RemoteSshProfile): string =>
    `${profile.username}@${profile.host}${profile.port === 22 ? '' : `:${String(profile.port)}`}`

  /**
   * 用保存的凭据重连一台已知主机。
   *
   * 走 `reconnectWorkspace`：桌面端会复用活连接或重新握手，并把档案里记下的远端
   * 目录重新发布成 marker，所以不需要再选一次目录；重连期间的进度与错误沿用
   * 现有进度步骤和错误区。
   * @param profile - 选中的主机档案。
   */
  const connectKnown = (profile: RemoteSshProfile): void => {
    const current = bridge
    const markerPath = profile.markerPath
    /* v8 ignore next -- 列表只对有 marker 的档案调用重连。 */
    if (current === undefined || markerPath === undefined) return
    const currentAttempt = attempt.current
    setStep('progress')
    setForwardingDenied(false)
    setError(undefined)
    setProgress({ phase: 'authenticating', message: remoteProgressLabel(t, 'authenticating', profile.mode) })
    void (async () => {
      try {
        const result = await current.reconnectWorkspace(markerPath)
        if (currentAttempt !== attempt.current) return
        if (result.kind === 'host-key-confirmation') {
          setError(t('picker.remote.known.hostKeyChanged'))
          setStep('config')
          return
        }
        if (result.kind === 'error') {
          setProgress({ phase: 'failed', message: remoteProgressLabel(t, 'failed', profile.mode) })
          setError(result.message)
          setStep('config')
          return
        }
        setProgress({ phase: 'ready', message: remoteProgressLabel(t, 'ready', result.mode) })
        const workspace = await createWorkspace({
          path: markerPath,
          title: profile.remoteRoot === undefined ? profileTitle(profile) : remoteDirectoryName(profile.remoteRoot),
        })
        if (currentAttempt !== attempt.current) return
        onPick(workspace.workspaceId)
        onClose()
      } catch (reason: unknown) {
        if (currentAttempt !== attempt.current) return
        setError(remoteErrorText(t, reason))
        setStep('config')
      }
    })()
  }

  /**
   * 选一台还没选过目录的已知主机：把地址预填进表单，省掉重新输入主机与用户名。
   * @param profile - 选中的主机档案。
   */
  const prefillKnown = (profile: RemoteSshProfile): void => {
    setHost(profile.host)
    setPort(String(profile.port))
    setUsername(profile.username)
    setMode(profile.mode)
    setSecret('')
    setError(undefined)
    setFormOpen(true)
  }

  const openDirectoryStep = (): void => {
    if (connection === undefined) return
    setStep('directory')
    setDirectory(undefined)
    loadDirectory(connection.homePath ?? '/')
  }

  /**
   * 在指定远端目录发布 marker 并交出工作区。
   * @param remotePath - 要打开的远端目录；快捷入口传连接给出的主目录。
   */
  const commitDirectory = (remotePath: string): void => {
    const ownedConnection = activeConnection.current
    if (
      bridge === undefined
      || connection === undefined
      || ownedConnection === undefined
      || ownedConnection.connectionId !== connection.connectionId
      || selectionInFlight.current
    ) return
    const currentAttempt = attempt.current
    selectionInFlight.current = true
    pendingSelections.current.set(ownedConnection.connectionId, false)
    setSelectingDirectory(true)
    setError(undefined)
    void (async () => {
      let markerPublished = false
      try {
        const selection = await bridge.selectDirectory(ownedConnection.connectionId, remotePath)
        markerPublished = true
        // 选择已提交 marker；连接此时由 marker 持有，不能被向导关闭路径释放。
        if (activeConnection.current?.connectionId === ownedConnection.connectionId) {
          activeConnection.current = undefined
        }
        const workspace = await createWorkspace({
          path: selection.markerPath,
          title: remoteDirectoryName(selection.remotePath),
        })
        if (currentAttempt !== attempt.current) return
        onPick(workspace.workspaceId)
        onClose()
      } catch (reason: unknown) {
        if (currentAttempt !== attempt.current) return
        if (markerPublished) {
          setConnection(undefined)
          setDirectory(undefined)
          setStep('config')
        }
        setError(remoteErrorText(t, reason))
      } finally {
        const releaseOnFailure = pendingSelections.current.get(ownedConnection.connectionId) === true
        pendingSelections.current.delete(ownedConnection.connectionId)
        if (!markerPublished && releaseOnFailure) {
          await lastBridge.current?.close(ownedConnection.connectionId).catch(() => {})
        }
        if (currentAttempt === attempt.current) {
          selectionInFlight.current = false
          setSelectingDirectory(false)
        }
      }
    })()
  }

  const selectCurrentDirectory = (): void => {
    if (directory === undefined) return
    commitDirectory(directory.path)
  }

  const goBack = (): void => {
    if (directoryLoading || selectingDirectory) return
    setError(undefined)
    setForwardingDenied(false)
    if (step === 'directory') {
      directoryRequest.current++
      setDirectoryLoading(false)
      setStep('progress')
      return
    }
    invalidateOperations()
    void releaseOwnedResources()
    setHostKey(undefined)
    setConnection(undefined)
    setDirectory(undefined)
    setStep('config')
  }

  const rejectHostKey = (): void => {
    if (connecting) return
    invalidateOperations()
    void releaseOwnedResources()
    setHostKey(undefined)
    setConnection(undefined)
    setStep('config')
  }

  const selectMode = (next: RemoteSshMode): void => {
    if (step !== 'config' || next === mode) return
    invalidateOperations()
    void releaseOwnedResources()
    setMode(next)
    setSecret('')
    setHostKey(undefined)
    setConnection(undefined)
    setDirectory(undefined)
    setProgress({ phase: 'authenticating', message: '' })
    setError(undefined)
    setForwardingDenied(false)
    setConnecting(false)
    setDirectoryLoading(false)
    setSelectingDirectory(false)
  }

  const activeMode = connection?.mode ?? mode
  const visiblePhases = activeMode === 'basic'
    ? remoteProgressPhases.filter(phase => phase === 'authenticating' || phase === 'ready')
    : remoteProgressPhases.slice(0, 4)
  const currentStepIndex = remoteSteps.findIndex(item => item.id === step)
  const progressIndex = visiblePhases.indexOf(progress.phase)

  const { title, description } = remoteStepCopy(t, step, activeMode)
  // 已保存的主机比表单更常用：有档案时先列出来，表单只在主动新建时展开。
  const showKnown = bridge !== undefined && profiles.length > 0 && !formOpen

  return (
    <Modal open={open} onClose={dismiss} title={t('picker.remote.title')} closeLabel={t('close')} headless className={remoteCss.dialog ?? ''}>
      <div className={remoteCss.shell}>
        <nav className={remoteCss.steps} aria-label={t('picker.remote.steps.aria')}>
          <div className={remoteCss.stepsTitle}>{t('picker.remote.title')}</div>
          <ol className={remoteCss.stepList}>
            {remoteSteps.map((item, index) => (
              <li
                key={item.id}
                className={clsx(
                  remoteCss.step,
                  index === currentStepIndex && remoteCss.stepActive,
                )}
                {...index === currentStepIndex ? { 'aria-current': 'step' as const } : {}}
              >
                <item.icon className={remoteCss.stepIcon} size={16} />
                <span className={remoteCss.stepTitle}>{t(item.label)}</span>
              </li>
            ))}
          </ol>
        </nav>
        <section className={remoteCss.content}>
          <button type="button" className={remoteCss.close} aria-label={t('close')} disabled={selectingDirectory} onClick={dismiss}><IconCloseOutline16 size={14} /></button>
          <header className={remoteCss.header}>
            <h2 className={remoteCss.title}>{forwardingDenied ? t('picker.remote.forwarding.heading') : title}</h2>
            <p className={remoteCss.description}>{forwardingDenied ? t('picker.remote.forwarding.summary') : description}</p>
          </header>
          <div className={remoteCss.body}>
            {step === 'config' && (
              bridge === undefined ? (
                <div className={remoteCss.notice} role="status">{t('picker.remote.desktopOnly')}</div>
              ) : showKnown ? (
                <div className={remoteCss.known}>
                  <h3 className={remoteCss.knownHeading}>{t('picker.remote.known.title')}</h3>
                  <ul className={remoteCss.knownList}>
                    {profiles.map(profile => <li key={profile.id}>
                      <button type="button" className={remoteCss.knownRow}
                        onClick={() => {
                          if (profile.markerPath === undefined) prefillKnown(profile)
                          else connectKnown(profile)
                        }}>
                        <span className={remoteCss.knownIcon} aria-hidden="true"><IconCloudOutline16 size={16} /></span>
                        <span className={remoteCss.knownText}>
                          <span className={remoteCss.knownTitle}>{profileTitle(profile)}</span>
                          <span className={remoteCss.knownMeta}>
                            {profile.remoteRoot ?? t('picker.remote.known.noDirectory')}
                          </span>
                        </span>
                      </button>
                    </li>)}
                  </ul>
                  <Button variant="outline" onClick={() => { setFormOpen(true); setError(undefined) }}>
                    {t('picker.remote.known.new')}
                  </Button>
                </div>
              ) : (
                <form className={remoteCss.form} onSubmit={(event) => { event.preventDefault(); connect() }}>
                  {profiles.length > 0 && <button type="button" className={remoteCss.knownBack}
                    onClick={() => { setFormOpen(false); setError(undefined) }}>
                    {t('picker.remote.known.back')}
                  </button>}
                  <fieldset className={remoteCss.field}>
                    <legend className={remoteCss.label}>{t('picker.remote.field.mode')}</legend>
                    <div className={remoteCss.connectionModes}>
                      {(['basic', 'agent'] as const).map(option => (
                        <label key={option} className={remoteCss.connectionMode}>
                          <input type="radio" name="remote-connection-mode" value={option} checked={mode === option} onChange={() => { selectMode(option) }} />
                          <span className={remoteCss.connectionModeText}>
                            <span className={remoteCss.connectionModeName}>{t(option === 'basic' ? 'picker.remote.mode.basic' : 'picker.remote.mode.agent')}</span>
                            <span className={remoteCss.connectionModeDescription}>{t(option === 'basic' ? 'picker.remote.mode.basic.description' : 'picker.remote.mode.agent.description')}</span>
                          </span>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                  <div className={remoteCss.field}>
                    <label className={remoteCss.label} htmlFor="remote-ssh-host">{t('picker.remote.field.host')}</label>
                    <Input id="remote-ssh-host" className={remoteCss.input ?? ''} autoFocus autoComplete="off" value={host} placeholder={t('picker.remote.placeholder.host')} onChange={(event) => { setHost(event.target.value) }} />
                  </div>
                  <div className={remoteCss.field}>
                    <label className={remoteCss.label} htmlFor="remote-ssh-port">{t('picker.remote.field.port')}</label>
                    <Input id="remote-ssh-port" className={remoteCss.input ?? ''} inputMode="numeric" value={port} onChange={(event) => { setPort(event.target.value) }} />
                  </div>
                  <div className={remoteCss.field}>
                    <label className={remoteCss.label} htmlFor="remote-ssh-user">{t('picker.remote.field.username')}</label>
                    <Input id="remote-ssh-user" className={remoteCss.input ?? ''} autoComplete="username" value={username} placeholder={t('picker.remote.placeholder.username')} onChange={(event) => { setUsername(event.target.value) }} />
                  </div>
                  <fieldset className={remoteCss.field}>
                    <legend className={remoteCss.label}>{t('picker.remote.field.authentication')}</legend>
                    <div className={remoteCss.authModes}>
                      <Button className={clsx(remoteCss.authMode, authKind === 'password' && remoteCss.authModeActive)} aria-pressed={authKind === 'password'} onClick={() => { setAuthKind('password'); setSecret('') }}>{t('picker.remote.auth.password')}</Button>
                      <Button className={clsx(remoteCss.authMode, authKind === 'privateKey' && remoteCss.authModeActive)} aria-pressed={authKind === 'privateKey'} onClick={() => { setAuthKind('privateKey'); setSecret('') }}>{t('picker.remote.auth.privateKey')}</Button>
                    </div>
                  </fieldset>
                  <div className={remoteCss.field}>
                    <label className={remoteCss.label} htmlFor="remote-ssh-secret">{authKind === 'password' ? t('picker.remote.field.password') : t('picker.remote.field.privateKey')}</label>
                    {authKind === 'password' ? (
                      <Input id="remote-ssh-secret" className={remoteCss.input ?? ''} type="password" autoComplete="current-password" value={secret} onChange={(event) => { setSecret(event.target.value) }} />
                    ) : (
                      <textarea id="remote-ssh-secret" className={remoteCss.privateKey} value={secret} spellCheck={false} onChange={(event) => { setSecret(event.target.value) }} />
                    )}
                  </div>
                  <label className={remoteCss.remember}>
                    <input type="checkbox" checked={remember} onChange={(event) => { setRemember(event.target.checked) }} />
                    <span>{t('picker.remote.field.remember')}</span>
                  </label>
                </form>
              )
            )}
            {step === 'progress' && (
              hostKey !== undefined ? (
                <div className={remoteCss.warning}>
                  <div>{t('picker.remote.hostKey.description')}</div>
                  <div className={remoteCss.fingerprint}>{hostKey.algorithm}: {hostKey.fingerprint}</div>
                </div>
              ) : (
                <div className={remoteCss.progressList} aria-live={forwardingDenied ? 'off' : 'polite'}>
                  {visiblePhases.map((phase, index) => (
                    <div
                      key={phase}
                      className={clsx(
                        remoteCss.progressRow,
                        (forwardingDenied || progressIndex > index) && remoteCss.progressDone,
                        !forwardingDenied && progressIndex === index && remoteCss.progressCurrent,
                        forwardingDenied && remoteCss.forwardingCompleted,
                      )}
                    >
                      <span className={remoteCss.progressDot} />
                      <span>{forwardingDenied ? remoteCompletedProgressLabel(t, phase) : remoteProgressLabel(t, phase, activeMode)}</span>
                    </div>
                  ))}
                  {progress.phase !== 'failed' && progress.message !== '' && <div className={remoteCss.notice}>{progress.message}</div>}
                  {forwardingDenied && (
                    <div className={clsx(remoteCss.progressRow, remoteCss.forwardingFailure)} role="alert" tabIndex={-1} ref={forwardingAlert}>
                      <span className={remoteCss.progressDot} />
                      <div className={remoteCss.forwardingDetail}>
                        <h3 className={remoteCss.forwardingTitle}>{t('picker.remote.forwarding.title')}</h3>
                        <p>{t('picker.remote.forwarding.disconnected')}</p>
                        <ol className={remoteCss.forwardingSteps}>
                          <li>{t('picker.remote.forwarding.check')}</li>
                          <li>{t('picker.remote.forwarding.restrictions')}</li>
                          <li>{t('picker.remote.forwarding.apply')}</li>
                          <li>{t('picker.remote.forwarding.alternate')}</li>
                        </ol>
                        <Button variant="primary" className={remoteCss.forwardingBack} onClick={goBack}>{t('picker.remote.forwarding.back')}</Button>
                      </div>
                    </div>
                  )}
                </div>
              )
            )}
            {step === 'directory' && (
              <>
                <div className={remoteCss.secretRow}>
                  <div className={remoteCss.directoryPath} title={directory?.path}>{directory?.path ?? t('picker.remote.directory.loading')}</div>
                  <Button size="sm" variant="outline" disabled={directory === undefined || directoryLoading} onClick={() => { if (directory !== undefined) loadDirectory(remoteParentPath(directory.path)) }}>{t('picker.remote.directory.up')}</Button>
                </div>
                <div className={remoteCss.directoryList} aria-busy={directoryLoading}>
                  {directory?.entries.filter(entry => entry.directory).map(entry => (
                    <button key={entry.path} type="button" className={remoteCss.directoryRow} onClick={() => { loadDirectory(entry.path) }}>
                      <IconFolderOpenOutline16 size={16} />
                      <span>{entry.name}</span>
                    </button>
                  ))}
                  {directory !== undefined && !directoryLoading && directory.entries.every(entry => !entry.directory) && (
                    <div className={remoteCss.directoryEmpty}>{t('picker.remote.directory.empty')}</div>
                  )}
                </div>
              </>
            )}
            {step !== 'directory' && error !== undefined
              && <div className={remoteCss.error} role="alert">{error}</div>}
          </div>
          <footer className={remoteCss.footer}>
            {step !== 'config' && !forwardingDenied && <Button variant="ghost" className={remoteCss.back} disabled={directoryLoading || selectingDirectory} onClick={goBack}>{t('picker.remote.back')}</Button>}
            <div className={remoteCss.footerActions}>
              {step === 'config' && <Button variant="outline" onClick={dismiss}>{t('cancel')}</Button>}
              {step === 'config' && !showKnown && <Button variant="primary" disabled={bridge === undefined || connecting} onClick={() => { connect() }}>{t('picker.remote.connect')}</Button>}
              {step === 'progress' && hostKey !== undefined && <><Button variant="outline" disabled={connecting} onClick={rejectHostKey}>{t('picker.remote.hostKey.reject')}</Button><Button variant="primary" disabled={connecting} onClick={() => { connect(hostKey) }}>{t('picker.remote.hostKey.accept')}</Button></>}
              {step === 'progress' && hostKey === undefined && connection !== undefined && (quickStart
                ? <>
                  <Button variant="outline" disabled={selectingDirectory} onClick={openDirectoryStep}>{t('picker.remote.progress.pickDirectory')}</Button>
                  <Button variant="primary" disabled={selectingDirectory}
                    onClick={() => { commitDirectory(connection.homePath ?? '/') }}>{t('picker.remote.progress.openHome')}</Button>
                </>
                : <Button variant="primary" onClick={openDirectoryStep}>{t('picker.remote.progress.continue')}</Button>)}
              {step === 'directory' && <Button variant="primary" disabled={directory === undefined || directoryLoading || selectingDirectory} onClick={selectCurrentDirectory}>{t('picker.remote.directory.select')}</Button>}
            </div>
          </footer>
        </section>
      </div>
    </Modal>
  )
}
