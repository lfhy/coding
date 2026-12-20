/**
 * 设置模态框的模型分区：中列显示渠道，右列显示渠道详情。
 * 写入由编辑器和页面控制器执行，组件只持有导航、草稿和弹窗交互状态。
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { IApiClient } from 'coding-api-remotes/client'
import { Button, Modal } from 'coding-client-ui-primitives'
import { IconBrowseOutline16, IconChevronLeftOutline14, IconLinkOutline16, IconPlusOutline16, IconSearchOutline16, IconTrashOutline16 } from 'coding-client-ui-icons'
import type { InjectFace } from 'coding-client-ui-slots'
import { ChannelLoginDialog } from './ChannelLoginDialog.tsx'
import { CustomProviderCard } from './CustomProviderCard.tsx'
import { describeModelSchema } from './model-editor-schema.ts'
import { BuiltinChannelCard } from './BuiltinChannelCard.tsx'
import { ChannelOutboundRow } from './ChannelOutboundRow.tsx'
import { channelOutboundOf, deriveKeyRef, isBuiltinChannel, messageOf, protocolChoices } from './store.ts'
import type { ModelsSettingsStore, ProviderRow } from './store.ts'
import type { SettingsSchemaOperations } from './schema-operations.ts'
import { ProviderEditor } from './ProviderEditor.tsx'
import type { AcpDirectories } from './AcpProfileFields.tsx'
import type { AcpProgram } from './acp-protocol.ts'
import { AcpConnectDialog } from './AcpConnectDialog.tsx'
import type { en } from './locales.ts'
import styles from './ModelsSection.module.css'

/** 模型分区由 slot 注入的设置镜像与写入能力。 */
export interface ModelsSectionInjected {
  /** 首次挂载时加载，接收推送失效通知后刷新的共享页面 store。 */
  controller: ModelsSettingsStore
  hooks: {
    /** 由 UI renderer 绑定为 useSnapshot 的页面快照。 */
    snapshot: ModelsSettingsStore['store']
  }
  /** 选择和查看本机 ACP 配置目录，未提供时仍可输入路径。 */
  directories?: AcpDirectories | undefined
  /** 编辑器写入使用的 wire 接口。 */
  api: Pick<IApiClient, 'settings' | 'credentials' | 'llm'>
  /** 设置 schema 与路径读取操作。 */
  schema: SettingsSchemaOperations
  /** 分区文案。 */
  t: (key: keyof typeof en) => string
}

/**
 * slot outlet 展开 inject face；引导可隐藏本分区标题，外层弹窗自行提供标题。
 */
export type ModelsSectionProps = Partial<InjectFace<ModelsSectionInjected>> & {
  /** 引导弹窗拥有自己的标题时隐藏设置分区标题。 */
  hideHeader?: boolean
}

type ModelsSectionFace = InjectFace<ModelsSectionInjected>

/** Provider identity shared by row actions and confirmation copy. */
export interface ProviderIdentity {
  /** Stable provider route id. */
  provider: string
  /** Human-facing provider name. */
  displayName: string
}

/** One existing row or dormant directory entry addressed by an editor action. */
interface EditorTarget extends ProviderIdentity {
  settingsNs: string
  settingsPath: readonly string[]
  /** Writable credential identified under this page's conventional reference. */
  credentialRef?: string
  /** The adapter reports this route as one it does not ship (see {@link ProviderEditorProps.declared}). */
  declared?: boolean
}

/**
 * Remove one user-added provider and its page-managed credential. Credential
 * removal comes first so a second-step failure leaves the provider row visible
 * and the whole operation safely retryable; both unsets are idempotent.
 * The settings removal names the profile rather than rebuilding its whole
 * namespace from a partial view.
 * @param api - settings and credential wire faces.
 * @param controller - the page store to refresh.
 * @param target - the provider's settings address and optional managed credential.
 * @returns the failure message, or undefined once the write and reload landed.
 */
export async function removeProviderProfile(
  api: Pick<IApiClient, 'settings' | 'credentials'>,
  controller: ModelsSettingsStore,
  target: { settingsNs: string; settingsPath: readonly string[]; credentialRef?: string },
): Promise<string | undefined> {
  try {
    if (target.credentialRef !== undefined) {
      const credential = await api.credentials.unset({ ref: target.credentialRef })
      if (!credential.result.ok) return credential.result.error.message
    }
    const response = await api.settings.mutate({
      ns: target.settingsNs,
      ops: [{ op: 'unset', path: [...target.settingsPath] }],
    })
    if (!response.result.ok) return response.result.error.message
  } catch (error) {
    // The transport rejected rather than answering; the caller must be able
    // to retry the idempotent operation instead of the row silently staying.
    return messageOf(error)
  }
  await controller.load()
  return undefined
}

/**
 * Whether a whole-section provider still needs its first key: an unconfigured
 * credential opens the setup card instead of showing a row. This is the
 * first-run posture alone — a user who can already reach some provider gets an
 * ordinary row with the missing-key dot, since nothing here is blocking them.
 * @param row - the joined provider row.
 * @param anyUsable - whether any joined row can already serve requests.
 * @returns whether to render the setup card.
 */
export function needsSetup(row: ProviderRow, anyUsable: boolean): boolean {
  if (anyUsable) return false
  if (row.entry.settingsPath.length > 0) return false
  return row.credential?.configured !== true
}

function targetOf(row: ProviderRow): EditorTarget {
  const managedRef = deriveKeyRef(row.entry.provider)
  const credentialRef = row.apiKeyEnv === managedRef
    && row.credential?.configured === true
    && row.credential.writable
    ? managedRef
    : undefined
  return {
    provider: row.entry.provider,
    displayName: row.entry.displayName,
    settingsNs: row.entry.settingsNs,
    settingsPath: row.entry.settingsPath,
    ...credentialRef === undefined ? {} : { credentialRef },
    // Absent is not "shipped": an adapter that answers nothing leaves the
    // route-level fields only a declared route owns off the card, exactly as
    // it leaves the custom tag off the row.
    ...row.entry.declared === true ? { declared: true } : {},
  }
}

/** 用户可读的渠道名；确认弹窗与提示只用显示名，不暴露自动生成的路由 ID。 */
export function providerTargetLabel(target: ProviderIdentity): string {
  return target.displayName
}

/** Replace the one provider placeholder in localized destructive-action copy. */
export function providerCopy(template: string, target: ProviderIdentity): string {
  return template.replace('{provider}', () => providerTargetLabel(target))
}

/**
 * 绘制模型设置中的渠道目录与详情。
 * @param props - slot 注入的能力及可选标题呈现配置。
 * @returns 模型分区；尚未注入依赖时不渲染。
 */
export function ModelsSection(props: ModelsSectionProps): ReactNode {
  const { controller, useSnapshot, api, schema, t, hideHeader = false } = props
  if (
    controller === undefined || useSnapshot === undefined || api === undefined
    || schema === undefined || t === undefined
  ) return null
  return <Loaded injected={{ controller, useSnapshot, api, schema, t, directories: props.directories }} hideHeader={hideHeader} />
}

function Loaded({ injected, hideHeader }: { injected: ModelsSectionFace; hideHeader: boolean }): ReactNode {
  const { controller, api, schema, t } = injected
  const state = injected.useSnapshot(snapshot => snapshot)
  const [deleteTarget, setDeleteTarget] = useState<EditorTarget | undefined>(undefined)
  const [deleting, setDeleting] = useState(false)
  const [deleteFailure, setDeleteFailure] = useState<string | undefined>(undefined)
  const [declaring, setDeclaring] = useState(false)
  const [signingIn, setSigningIn] = useState(false)
  const [acpProgram, setAcpProgram] = useState<AcpProgram>()
  const acpOpen = acpProgram !== undefined
  const [selected, setSelected] = useState<string | undefined>(undefined)
  const [providerQuery, setProviderQuery] = useState('')
  const [mobileDetail, setMobileDetail] = useState(false)
  const [editorEpoch, setEditorEpoch] = useState(0)
  // 详情逐项即时写入：每次提交都重读整份设置会让正在输入的控件掉焦点，
  // 因此把重读攒到用户停手之后再发一次。
  const reloadTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const addButtonRef = useRef<HTMLButtonElement>(null)
  useEffect(() => () => {
    if (reloadTimer.current !== null) clearTimeout(reloadTimer.current)
  }, [])
  const loginButtonRef = useRef<HTMLButtonElement>(null)
  const acpButtonRef = useRef<HTMLButtonElement>(null)
  const detailRef = useRef<HTMLElement>(null)
  const restoreTriggerFocus = useRef(false)
  const focusCreatedDetail = useRef(false)
  const customBusy = useRef(false)
  const committedRoute = useRef<string | undefined>(undefined)
  const closingCustom = useRef(false)
  const loginBusy = useRef(false)
  const focusLoginTrigger = useRef(false)
  const focusAcpTrigger = useRef(false)

  useLayoutEffect(() => {
    if (declaring || signingIn || acpOpen) return
    if (focusLoginTrigger.current) {
      focusLoginTrigger.current = false
      loginButtonRef.current?.focus()
    } else if (focusAcpTrigger.current) {
      focusAcpTrigger.current = false
      acpButtonRef.current?.focus()
    } else if (restoreTriggerFocus.current) {
      restoreTriggerFocus.current = false
      addButtonRef.current?.focus()
    } else if (focusCreatedDetail.current) {
      focusCreatedDetail.current = false
      const detail = detailRef.current
      // 创建后将焦点交给新渠道详情；无可编辑字段时仍停留在详情区域。
      const focusTarget = detail?.querySelector<HTMLElement>('input:not(:disabled), select:not(:disabled), textarea:not(:disabled)') ?? detail
      focusTarget?.focus()
    }
  }, [acpOpen, declaring, signingIn, mobileDetail])

  /** 关闭登录向导；渠道已创建时重新联接目录并选中它。 */
  const closeLogin = useCallback(async (provider?: string): Promise<void> => {
    if (closingCustom.current) return
    closingCustom.current = true
    try {
      if (provider !== undefined) {
        await controller.load()
        setProviderQuery('')
        setSelected(provider)
        setMobileDetail(true)
        focusCreatedDetail.current = true
      } else {
        restoreTriggerFocus.current = false
        focusLoginTrigger.current = true
      }
      setSigningIn(false)
    } finally {
      closingCustom.current = false
    }
  }, [controller])

  const dismissLogin = useCallback((): void => {
    if (loginBusy.current) return
    // 模型设置也会打开 Modal；其 Escape 不能顺带关闭登录向导。
    const dialogs = document.querySelectorAll('[role="dialog"][aria-modal="true"]')
    if (!dialogs[dialogs.length - 1]?.classList.contains(styles['loginChannelDialog'] as string)) return
    void closeLogin()
  }, [closeLogin])


  const closeCustom = useCallback(async (provider?: string): Promise<void> => {
    if (closingCustom.current) return
    closingCustom.current = true
    try {
      if (provider !== undefined) {
        await controller.load()
        setProviderQuery('')
        setSelected(provider)
        setMobileDetail(true)
        focusCreatedDetail.current = true
      } else {
        restoreTriggerFocus.current = true
      }
      setDeclaring(false)
    } finally {
      closingCustom.current = false
    }
  }, [controller])

  const dismissCustom = useCallback((): void => {
    if (customBusy.current) return
    // 模型设置也会打开 Modal；其 Escape 不能顺带关闭添加渠道。
    const dialogs = document.querySelectorAll('[role="dialog"][aria-modal="true"]')
    if (!dialogs[dialogs.length - 1]?.classList.contains(styles['customChannelDialog'] as string)) return
    void closeCustom(committedRoute.current)
  }, [closeCustom])

  const recordCustomBusy = useCallback((busy: boolean): void => {
    customBusy.current = busy
  }, [])

  const recordLoginBusy = useCallback((busy: boolean): void => {
    loginBusy.current = busy
  }, [])

  const closeDelete = (): void => {
    if (deleting) return
    setDeleteTarget(undefined)
    setDeleteFailure(undefined)
  }

  const confirmDelete = (): void => {
    /* v8 ignore next -- the action only renders with a target and is disabled while a deletion is pending */
    if (deleteTarget === undefined || deleting) return
    setDeleting(true)
    setDeleteFailure(undefined)
    void removeProviderProfile(api, controller, deleteTarget)
      .then((failure) => {
        if (failure !== undefined) {
          setDeleteFailure(failure)
          return
        }
        setDeleteTarget(undefined)
      })
      .finally(() => { setDeleting(false) })
  }

  if (state.status === 'idle') void controller.load()
  if (state.status === 'error' && !state.hasLoaded) {
    /* v8 ignore next -- an error status always carries text; the fallback satisfies the nullable type */
    const errorText = state.error ?? ''
    return (
      <div className={styles['section']}>
        <p className={styles['error']}>{`${t('loadFailed')}: ${errorText}`}</p>
        <button type="button" className={styles['secondaryButton']} onClick={() => { void controller.retry() }}>
          {t('retry')}
        </button>
      </div>
    )
  }

  const directory = state.rows.filter(row => row.entry.settingsNs !== '' && state.namespaces.has(row.entry.settingsNs))
  // 主列表只显示已有 profile；未配置目录路由不能在此创建。
  const channels = directory.filter(row => row.configured)
  // 内置渠道（提供方插件注册的存活路由）没有设置 profile，因此只能只读展示；
  // 它们是应用自带的默认渠道，排在用户渠道之前。
  const builtin = state.rows.filter(row => isBuiltinChannel(row) && row.entry.active)
  const listed = [...builtin, ...channels]
  // 自定义渠道由 pi-ai 分节持有；未挂载该分节时不能声明渠道。
  const customNamespace = state.namespaces.get('llm-pi-ai')
  const protocols = protocolChoices(customNamespace, schema)
  const newModelPath = ['providers', 'channel-draft', 'models', '0']
  const modelSchema = describeModelSchema(customNamespace === undefined ? undefined
    : schema.nodeAtPath(schema.rehydrate(customNamespace.schema), newModelPath))
  const modelProtocols = protocolChoices(customNamespace, schema, [...newModelPath, 'api'])
  // 目录可能尚未联接新 profile；生成 ID 时同时保留所有设置层已占用的键。
  const takenRoutes = new Set(state.rows.map(row => row.entry.provider))
  for (const namespace of state.namespaces.values()) {
    for (const layer of [namespace.value, namespace.user, namespace.base]) {
      const providers = schema.getPath(layer, ['providers'])
      if (typeof providers === 'object' && providers !== null && !Array.isArray(providers)) {
        for (const provider of Object.keys(providers)) takenRoutes.add(provider)
      }
    }
  }

  /**
   * 详情写入后按需重读设置。
   *
   * 重读会替换整份镜像，正在输入的控件会因此失焦；模型目录是逐键写入的，所以只有
   * 改了渠道名（左侧行名要跟上）才真的重读，目录与其它字段一律不重读。
   * @param displayName - 刚写入的渠道显示名。
   */
  const reloadIfRenamed = (displayName: unknown): void => {
    if (typeof displayName !== 'string' || displayName === current?.entry.displayName) return
    if (reloadTimer.current !== null) clearTimeout(reloadTimer.current)
    reloadTimer.current = setTimeout(() => {
      reloadTimer.current = null
      void controller.load()
    }, 800)
  }

  const currentAcp = state.acpChannels.find(channel => channel.id === selected)
    ?? (listed.length === 0 ? state.acpChannels[0] : undefined)
  const current = currentAcp ? undefined : listed.find(row => row.entry.provider === selected) ?? listed[0]
  const currentTarget = current === undefined ? undefined : targetOf(current)
  const currentNamespace = currentTarget === undefined ? undefined : state.namespaces.get(currentTarget.settingsNs)
  // 登录创建的渠道：设置里的登录记录是唯一判据，详情据此收起密钥并显示分组行。
  const loginRecord = currentTarget === undefined
    ? undefined : schema.getPath(state.namespaces.get('channel-login')?.value, ['keys', currentTarget.provider])
  const loginManaged = typeof loginRecord === 'object' && loginRecord !== null && !Array.isArray(loginRecord)
  const loginGroup = loginManaged ? (loginRecord as { group?: unknown }).group : undefined
  // 内置渠道没有可编辑字段，目录读取失败的诊断按路由取；其余路由由编辑器自行处理。
  const currentCatalogFailure = current === undefined || !isBuiltinChannel(current)
    ? undefined
    : state.onboardingModelFailures.find(failure => failure.id === current.entry.provider)?.message
  const visibleProviders = listed.filter(row =>
    `${row.entry.displayName} ${row.entry.provider}`.toLocaleLowerCase().includes(providerQuery.toLocaleLowerCase()))
  return (
    <div className={styles['modelsSurface']}>
      {state.status === 'error' && !hideHeader ? <div role="alert" className={styles['error']}>
        {t('loadFailed')}: {state.error}{' '}
        <button type="button" className={styles['secondaryButton']} onClick={() => { void controller.retry() }}>
          {t('retry')}
        </button>
      </div> : null}
      {!hideHeader ? <header className={styles['modelsHeader']}><h1>{t('title')}</h1></header> : null}
      <div className={styles['channelPage']}>
        <aside className={`${styles['channelRail']} ${mobileDetail ? styles['mobileHidden'] : ''}`} aria-label={t('provider')}>
          <label className={styles['channelSearch']}>
            <IconSearchOutline16 size={17} />
            <input value={providerQuery} onChange={(event) => { setProviderQuery(event.target.value) }}
              placeholder={t('searchProviders')} aria-label={t('searchProviders')} />
          </label>
          <div className={styles['channelRows']}>
            {visibleProviders.map(row => (
              <div key={row.entry.provider} className={styles['channelRowWrap']}>
                <button type="button"
                  className={`${styles['channelRow']} ${current?.entry.provider === row.entry.provider ? styles['channelSelected'] : ''}`}
                  aria-current={current?.entry.provider === row.entry.provider ? 'true' : undefined}
                  onClick={() => {
                    setSelected(row.entry.provider)
                    setMobileDetail(true)
                  }}>
                  <span className={styles['channelAvatar']} aria-hidden="true">{row.entry.displayName.charAt(0).toLocaleUpperCase()}</span>
                  <span className={styles['channelName']}>{row.entry.displayName}</span>
                </button>
                {/* 删除是不可撤销的低频操作：只在 hover 时出现在这条渠道上，点击后仍需确认。 */}
                {row.removable ? (
                  <button type="button" className={styles['channelRemove']}
                    aria-label={`${t('remove')} ${row.entry.displayName}`} title={t('remove')}
                    disabled={!state.writable || state.status !== 'ready'}
                    onClick={() => { setDeleteTarget(targetOf(row)) }}>
                    <IconTrashOutline16 size={16} />
                  </button>
                ) : null}
              </div>
            ))}
            {state.acpChannels.filter(channel => channel.name.toLocaleLowerCase().includes(providerQuery.toLocaleLowerCase()))
              .map(channel => (
                <div className={styles['channelRowWrap']} key={channel.id}>
                  <button type="button"
                    className={`${styles['channelRow']} ${currentAcp?.id === channel.id ? styles['channelSelected'] : ''}`}
                    aria-current={currentAcp?.id === channel.id ? 'true' : undefined}
                    onClick={() => { setSelected(channel.id); setMobileDetail(true) }}>
                    <span className={styles['channelAvatar']} aria-hidden="true"><IconLinkOutline16 size={16} /></span>
                    <span className={styles['channelName']}>{channel.name}</span>
                  </button>
                </div>
              ))}
          </div>
          <div className={styles['channelAddActions']}>
            <button ref={loginButtonRef} type="button" className={styles['channelAdd']}
              disabled={!state.writable || state.status !== 'ready'}
              onClick={() => {
                loginBusy.current = false
                closingCustom.current = false
                setSigningIn(true)
              }}>
              <IconBrowseOutline16 size={16} />{t('loginChannel')}
            </button>
            <button ref={acpButtonRef} type="button" className={styles['channelAdd']}
              onClick={() => { focusAcpTrigger.current = true; setAcpProgram('codex') }}>
              <IconLinkOutline16 size={16} />{t('acpConnect')}
            </button>
            <button ref={addButtonRef} type="button" className={styles['channelAdd']}
              disabled={protocols.length === 0 || !state.writable || state.status !== 'ready'}
              onClick={() => {
                customBusy.current = false
                committedRoute.current = undefined
                closingCustom.current = false
                setDeclaring(true)
              }}>
              <IconPlusOutline16 size={16} />{t('add')}
            </button>
          </div>
        </aside>
        <main ref={detailRef} tabIndex={-1} aria-label={currentAcp?.name ?? current?.entry.displayName}
          className={`${styles['channelDetail']} ${!mobileDetail ? styles['mobileHiddenDetail'] : ''}`}>
          <button type="button" className={styles['channelBack']} onClick={() => { setMobileDetail(false) }}>
            <IconChevronLeftOutline14 size={16} />{t('provider')}
          </button>
          {!state.writable ? <p className={styles['notice']}>{t('readOnly')}</p> : null}
          {currentAcp ? (
            <div className={styles['channelEditor']}>
              <div className={styles['channelFields']}>
                <p className={styles['notice']}>{t('acpChannelHint')}</p>
                <button type="button" className={styles['secondaryButton']}
                  onClick={() => { setAcpProgram(currentAcp.id.startsWith('acp:opencode-') ? 'opencode' : 'codex') }}>{t('acpManage')}</button>
                <BuiltinChannelCard models={currentAcp.models} t={t} />
              </div>
            </div>
          ) : current !== undefined && isBuiltinChannel(current) ? (
            <div className={styles['channelEditor']}>
              <div className={styles['channelFields']}>
                <ChannelOutboundRow key={current.entry.provider}
                  value={channelOutboundOf(state.namespaces, schema, current.entry.provider)}
                  disabled={!state.writable || state.status !== 'ready'} t={t}
                  onSave={mode => controller.setChannelOutbound(current.entry.provider, mode)} />
                <BuiltinChannelCard models={state.catalog.get(current.entry.provider) ?? []}
                  {...currentCatalogFailure === undefined ? {} : { failure: currentCatalogFailure }} t={t} />
              </div>
            </div>
          ) : currentTarget !== undefined && currentNamespace !== undefined ? (
            <div className={styles['channelEditor']}>
              <ProviderEditor key={`${currentTarget.provider}:${editorEpoch}`} {...currentTarget} namespace={currentNamespace}
                schema={schema} api={api} t={t} hideTitle channelLayout
                // 目录是逐键写入的：重读期间的 loading 不能把表单变成只读，否则输入会中断。
                readOnly={!state.writable || state.status === 'error'}
                presetNamespace={state.namespaces.get('agent-presets')} presets={state.presets}
                presetsError={state.presetsError}
                catalogModels={state.catalog.get(currentTarget.provider)}
                loginManaged={loginManaged}
                {...typeof loginGroup === 'string' ? { loginGroup } : {}}
                onSettingsCommitted={(view) => {
                  controller.acceptSettingsView(view)
                  // 只有改名才重读左侧行名；目录与其它字段的重读会打断输入。
                  // 两种分节形状：渠道列表里的 displayName，或内置渠道的 channelName。
                  reloadIfRenamed(schema.getPath(view.value, ['providers', currentTarget.provider, 'displayName'])
                    ?? schema.getPath(view.value, ['channelName']))
                }}
                onClose={() => { setEditorEpoch(n => n + 1) }} />
            </div>
          ) : <p className={styles['intro']}>{t('intro')}</p>}
        </main>
        <Modal open={declaring} trapFocus onClose={dismissCustom} title={t('add')}
          closeLabel={t('close')} description={t('customModalDescription')}
          className={styles['customChannelDialog'] as string}
          contentClassName={styles['customChannelContent'] as string}>
          {declaring ? <CustomProviderCard embedded autoFocusName taken={[...takenRoutes]}
            protocols={protocols} modelSchema={modelSchema} modelProtocols={modelProtocols}
            revision={customNamespace?.revision ?? 0}
            presetNamespace={state.namespaces.get('agent-presets')} presets={state.presets}
            presetsError={state.presetsError} schema={schema}
            api={api} t={t} readOnly={!state.writable || state.status !== 'ready'}
            onBusyChange={recordCustomBusy}
            onSettingsCommitted={(view, provider) => {
              controller.acceptSettingsView(view)
              committedRoute.current = provider
            }}
            onClose={(_changed, provider) => closeCustom(provider)} /> : null}
        </Modal>
        <Modal open={signingIn} trapFocus onClose={dismissLogin} title={t('loginChannel')}
          closeLabel={t('close')} description={t('loginModalDescription')}
          className={styles['loginChannelDialog'] as string}
          contentClassName={styles['customChannelContent'] as string}>
          {signingIn ? <ChannelLoginDialog taken={[...takenRoutes]}
            revision={customNamespace?.revision ?? 0}
            api={api} t={t} readOnly={!state.writable || state.status !== 'ready'}
            schema={schema} onBusyChange={recordLoginBusy}
            onSettingsCommitted={(view, provider) => {
              controller.acceptSettingsView(view)
              committedRoute.current = provider
            }}
            onClose={(_changed, provider) => {
              void closeLogin(provider ?? committedRoute.current)
            }} /> : null}
        </Modal>
        <Modal open={acpOpen} trapFocus onClose={() => { setAcpProgram(undefined) }} title={t('acpConnect')}
          closeLabel={t('close')} description={t('acpDescription')}
          className={styles['acpDialog'] as string}
          contentClassName={styles['customChannelContent'] as string}>
          {acpProgram ? <AcpConnectDialog t={t} initialProgram={acpProgram} directories={injected.directories} /> : null}
        </Modal>
        <Modal open={deleteTarget !== undefined} onClose={closeDelete}
          title={deleteTarget === undefined ? '' : providerCopy(t('deleteTitle'), deleteTarget)} closeLabel={t('close')}
          description={deleteTarget === undefined ? '' : providerCopy(deleteTarget.credentialRef === undefined
            ? t('deleteDescription') : t('deleteDescriptionWithCredential'), deleteTarget)}
          footer={<><Button variant="outline" autoFocus disabled={deleting} onClick={closeDelete}>{t('cancel')}</Button>
            <Button variant="outline" disabled={deleting} onClick={confirmDelete}>{deleteTarget === undefined ? '' : providerCopy(t('deleteConfirm'), deleteTarget)}</Button></>}>
          {deleteFailure === undefined ? null : <p role="alert" className={styles['error']}>{deleteFailure}</p>}
        </Modal>
      </div>
    </div>
  )

}
