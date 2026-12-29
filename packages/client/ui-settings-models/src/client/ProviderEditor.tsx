/**
 * 按所属设置 schema 编辑渠道，密钥只写入凭据服务。保存只提交显式修改的路径，
 * 不从脱敏视图重建配置分节。无设置分节的 Free 使用内置渠道卡片。
 */

import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { CredentialView, IApiClient, SettingsNamespaceView, SettingsPathOpView } from 'coding-api-remotes/client'
import { ChannelAdvancedFields, outboundDraftFailure } from './ChannelAdvancedFields.tsx'
import { ChannelGroupRow } from './ChannelGroupRow.tsx'
import { modelDrafts, validateModels } from './model-editor-helpers.ts'
import { apiKeyFailure } from './apiKey.ts'
import { validChannelUserAgent } from './user-agent.ts'
import { EditorFooter } from './EditorFooter.tsx'
import { ModelListEditor } from './ModelListEditor.tsx'
import { describeModelSchema } from './model-editor-schema.ts'
import { ProtocolPicker, protocolName } from './ProtocolPicker.tsx'
import { identitiesAfterRemoval, modelPresetOf, removeModelPreset, renameModelPreset, saveModelPresetChanges } from './model-presets.ts'
import type { ModelIdentity } from './model-presets.ts'
import { draftAt, pathOps, refFor } from './provider-draft.ts'
import { messageOf, protocolChoices } from './store.ts'
import type { CatalogModel, ModelPresetOption } from './store.ts'
import type { SettingsSchemaOperations } from './schema-operations.ts'
import type { en } from './locales.ts'
import styles from './ModelsSection.module.css'

const MAX_CHANNEL_NAME_LENGTH = 64

/** Props of {@link ProviderEditor}. */
export interface ProviderEditorProps {
  /** Provider route id. */
  provider: string
  /** 渠道的生效名称，供标题与名称输入共用。 */
  displayName: string
  /** 父页面已显示详情标题时隐藏表单标题。 */
  hideTitle?: boolean
  /** 手填路由可改显示名称，未声明请求格式时使用 Chat Completions。 */
  declared?: boolean
  /** The owning namespace view (schema, layers, secrets). */
  namespace: SettingsNamespaceView
  /** Settings-owned synchronous schema and immutable path operations. */
  schema: SettingsSchemaOperations
  /** Path from the section root to this provider's profile. */
  settingsPath: readonly string[]
  /** Wire faces for writes and for interrogating a provider endpoint. */
  api: Pick<IApiClient, 'settings' | 'credentials' | 'llm'>
  /** Section copy. */
  t: (key: keyof typeof en) => string
  /** Disable writes (read-only settings provider). */
  readOnly: boolean
  /** Render only the credential field and actions, without provider settings. */
  credentialOnly?: boolean
  /** Require a newly entered credential before this editor can submit. */
  credentialRequired?: boolean
  /** Give the credential field initial focus when this editor mounts. */
  autoFocusCredential?: boolean
  /** 初始展开自定义设置区；引导弹窗用它直接展示 Base URL 和模型目录。 */
  defaultCustomizedOpen?: boolean
  /** 模型页常显凭据、地址和目录；引导卡片仍使用折叠布局。 */
  channelLayout?: boolean
  /** Override the dismiss action copy. */
  cancelLabel?: keyof typeof en
  /** Override the idle commit action copy. */
  submitLabel?: keyof typeof en
  /** Override the in-flight commit action copy. */
  submitBusyLabel?: keyof typeof en
  /** Close the editor; `changed` reports whether an Apply committed. */
  onClose: (changed: boolean) => void | Promise<void>
  /** 本卡片成功写入后的脱敏分节应答，交给设置镜像而非另读文档。 */
  onSettingsCommitted?: (view: SettingsNamespaceView) => void
  /** 模型默认模式所属分节与可选名单，均来自共享设置镜像。 */
  presetNamespace?: SettingsNamespaceView | undefined
  presets?: readonly ModelPresetOption[]
  presetsError?: string | null | undefined
  /** 适配器实际列出的目录行，仅在 profile 未声明 models 时供独立设置窗口使用。 */
  catalogModels?: readonly CatalogModel[] | undefined
  /**
   * 这条渠道是否由「登录渠道」创建。由调用方从设置里的登录记录直接判定：
   * 只有它能同时决定「收起密钥字段」与「显示分组行」，且不随后续网络状态闪动。
   */
  loginManaged?: boolean
  /** 登录创建的渠道里 key 当前绑定的分组标识。 */
  loginGroup?: string
}

/**
 * Render one provider's editing card.
 * @param props - the addressed profile plus wire faces and copy.
 * @returns the editor card.
 */
export function ProviderEditor(props: ProviderEditorProps): ReactNode {
  const { namespace, schema, settingsPath, api, t } = props
  const channelNameId = useId()
  const [draft, setDraft] = useState<Record<string, unknown>>(() => draftAt(schema, namespace, settingsPath))
  // 即时保存下连续改动会连续提交；ref 始终持有最新草稿，提交不再读旧渲染的闭包值。
  const draftRef = useRef(draft)
  draftRef.current = draft
  const [channelNameDraft, setChannelNameDraft] = useState<string | undefined>(undefined)
  const [keyDraft, setKeyDraft] = useState('')
  const [keyState, setKeyState] = useState<CredentialView | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | undefined>(undefined)
  const [customizedOpen, setCustomizedOpen] = useState(() => props.defaultCustomizedOpen === true)
  // 登录渠道创建的渠道由登录流程管理密钥：这里不再显示手动填写的密钥字段。
  const loginManaged = props.loginManaged === true
  // 只用本卡片成功提交的应答推进版本，外部更新仍由 Host 检测冲突。
  const committed = useRef(namespace)
  const committedOriginal = schema.getPath(committed.current.user, settingsPath)
  const writing = useRef(Promise.resolve())
  const latestEdit = useRef(0)
  const [presetView, setPresetView] = useState(() => props.presetNamespace)
  const presetViewRef = useRef(presetView)
  presetViewRef.current = presetView
  const [presetChanges, setPresetChanges] = useState<ReadonlyMap<string, string | undefined>>(() => new Map())
  // 与草稿同理：即时提交不能读旧渲染的模式映射。
  const presetRef = useRef(presetChanges)
  presetRef.current = presetChanges
  const modelIdentity = useRef(new Map<number, ModelIdentity>())
  const [storedKeyRef, setStoredKeyRef] = useState<string>()
  const root = useMemo(() => schema.rehydrate(namespace.schema), [namespace.schema, schema])
  const node = useMemo(() => schema.nodeAtPath(root, settingsPath), [root, schema, settingsPath])
  const fallback = schema.getPath(namespace.value, settingsPath)
  // 渠道详情由写入队列串行提交。只有显式提交的引导表单需要锁住全部字段。
  const disabled = props.readOnly || (busy && props.channelLayout !== true)
  const fields = node?.type === 'object' ? node.dict : undefined
  const modelNode = fields?.['models']?.type === 'array'
    ? fields['models'].inner
    : fields?.['modelOverrides']?.type === 'dict'
      ? fields['modelOverrides'].inner
      : undefined
  const modelSchema = describeModelSchema(modelNode)
  const hasField = (key: string): boolean => fields?.[key] !== undefined
  const hasModelDirectory = modelNode !== undefined
  // 旧的整节渠道没有用户生成的路由 ID；其密钥引用和公开端点仍由宿主提供默认。
  const rootChannel = settingsPath.length === 0
  const keyRef = refFor(schema, namespace, settingsPath, props.provider)
  const keyCommitted = storedKeyRef === keyRef
  // 未编辑时与列表、标题共用目录的生效名称；只在本字段被编辑后写入名称覆盖。
  const channelName = channelNameDraft ?? props.displayName
  const outboundDraft = schema.getPath(draft, ['outbound'])
  const outboundFailure = hasField('outbound') && props.credentialOnly !== true
    ? outboundDraftFailure(outboundDraft)
    : undefined
  // 渠道级 UA：留空表示跟随产品默认，因此只有键入过才校验。
  const draftUserAgent = schema.getPath(draft, ['userAgent'])
  const userAgentFailure = props.credentialOnly !== true
    && typeof draftUserAgent === 'string' && !validChannelUserAgent(draftUserAgent)
    ? 'userAgentInvalid' as const
    : undefined
  const channelNameFailure = hasField('channelName') && props.credentialOnly !== true
    && channelNameDraft !== undefined
    && (channelName.trim().length === 0 || channelName.trim().length > MAX_CHANNEL_NAME_LENGTH)
    ? 'channelNameInvalid' as const
    : undefined

  const protocols = useMemo(
    () => protocolChoices(namespace, schema, [...settingsPath, 'api']),
    [namespace, schema, settingsPath],
  )

  useEffect(() => {
    let stale = false
    setKeyState(undefined)
    // The key state is a placeholder hint, not a precondition for editing:
    // neither a business rejection nor a transport failure may reach the
    // browser as an unhandled rejection, so the card simply renders without
    // the "already configured" hint.
    void api.credentials.describe({ refs: [keyRef] }).then(
      (response) => {
        if (stale || !response.result.ok) return
        setKeyState(response.result.value.credentials[keyRef])
      },
      () => undefined,
    )
    return () => { stale = true }
  }, [api.credentials, keyRef])

  const stringAt = (source: unknown, key: string): string | undefined => {
    const value = schema.getPath(source, [key])
    return typeof value === 'string' && value.trim().length > 0 ? value : undefined
  }
  const setField = (key: string, next: string | undefined): void => {
    // A value of nothing but whitespace is cleared, not stored: `stringAt`
    // already reports it as absent, so the field would otherwise render empty
    // while the draft still carried the spaces into `settings.yaml`, where
    // both adapters would accept that non-empty string as a real value.
    const value = next === undefined || next.trim().length === 0 ? undefined : next
    setDraft(current => value === undefined
      ? schema.deletePath(current, [key])
      : schema.setPath(current, [key], value))
  }

  // The model list is validated by the same per-row checker for both families,
  // so a bad row is named by its position rather than by a blanket message.
  const modelFailure = validateModels(schema.getPath(draft, ['models']), {
    reasoning: modelSchema.reasoningShape, reasoningLevels: modelSchema.reasoningLevels,
  })
  const keyFailure = apiKeyFailure(keyDraft)
  // What a probe or a write must carry: the typed key with paste whitespace
  // removed. A blank field yields an empty string, which both call sites read
  // as "no key supplied" rather than as a key — that is how a card whose
  // provider already has a stored key is edited without re-entering it.
  const keyValue = keyDraft.trim()
  const credentialRequiredFailure = props.credentialRequired === true && !keyCommitted
    && keyDraft.length > 0 && keyValue.length === 0
    ? 'keyRequired' as const
    : undefined
  const shownKeyFailure = credentialRequiredFailure ?? keyFailure
  // 渠道级协议的编辑值只沿用户层和 composition base 继承；清空用户覆盖后不能从
  // effective 层读取旧值，否则控件会把刚清除的覆盖重新显示出来。未声明时交给 Host
  // 使用默认的 Chat Completions 协议，但页面仍保留“未设置”状态以便清除覆盖。
  const inheritedApi = stringAt(schema.getPath(namespace.base, settingsPath), 'api')
  const channelApi = stringAt(draft, 'api') ?? inheritedApi
  const automaticApi = props.declared === true || rootChannel ? 'openai-completions' : undefined
  const probeApi = channelApi ?? (props.declared === true ? automaticApi : undefined)
  const unsetApiLabel = inheritedApi !== undefined ? `${t('channelApiInherit')} (${protocolName(inheritedApi)})`
    : automaticApi === undefined ? t('customApiUnset') : `${t('customApiUnset')} (${protocolName(automaticApi)})`
  const probeBaseURL = stringAt(draft, 'baseURL') ?? stringAt(fallback, 'baseURL')
  const probe = {
    settingsNs: namespace.ns,
    // Naming the route lets an adapter that already describes it answer from
    // its own registry — better metadata, no network call, no endpoint needed.
    provider: props.provider,
    ...probeBaseURL === undefined ? {} : { baseURL: probeBaseURL },
    ...probeApi === undefined ? {} : { api: probeApi },
    ...keyValue.length === 0 ? {} : { apiKey: keyValue },
  }
  /**
   * 只按可见路径提交差异。排队期间用户可以继续输入，轮到本次提交时才读取上一笔已确认的版本。
   */
  const applyOnce = async (options: {
    credential?: string
    edit?: number
    close?: boolean
    draft?: Record<string, unknown>
  } = {}): Promise<string | undefined> => {
    const { close = true } = options
    const { ns, user, revision: expectedRevision } = committed.current
    const original = schema.getPath(user, settingsPath)
    const source = options.draft ?? draft
    const withChannelName = props.channelLayout !== true && hasField('channelName') && channelNameDraft !== undefined
      ? schema.setPath(source, ['channelName'], channelNameDraft.trim())
      : source
    // 即时编辑只在密钥失焦的那一笔提交凭据，目录操作不得重复写入当前密钥。
    const submittedKey = options.credential ?? (close ? keyValue : '')
    // 排队时更早的凭据操作可能尚未完成。保留其新建的引用，避免后续目录写入将其删除。
    const reference = stringAt(original, 'apiKeyEnv')
      ?? (submittedKey.length > 0 && stringAt(fallback, 'apiKeyEnv') === undefined ? keyRef : undefined)
    const next = !rootChannel && hasField('apiKeyEnv') && reference !== undefined
      && stringAt(withChannelName, 'apiKeyEnv') === undefined
      ? schema.setPath(withChannelName, ['apiKeyEnv'], reference)
      : withChannelName
    if (props.credentialOnly !== true) {
      // 允许保留未填完的新增行，但不能把它写入配置文件。
      const failure = validateModels(schema.getPath(next, ['models']), {
        reasoning: modelSchema.reasoningShape, reasoningLevels: modelSchema.reasoningLevels,
      })
      if (failure !== undefined) {
        return `${t('model')} ${String(failure.index + 1)}: ${t(failure.key)}`
      }
    }
    /* v8 ignore next -- 只有已解析配置节点的卡片才能提交。 */
    if (props.credentialOnly !== true && node !== undefined && settingsPath.length === 0) {
      const sectionError = schema.validate(node, next)
      if (sectionError !== undefined) return sectionError
    }
    // 只对地址在分节内部的 profile 生效：整节渠道的配置对象始终存在。
    const materializesNativeProfile = settingsPath.length > 0
      && fallback === undefined
      && original === undefined
      && Object.keys(next).length === 0
    const ops: SettingsPathOpView[] = props.credentialOnly === true
      ? []
      : materializesNativeProfile
        ? [{ op: 'set', path: [...settingsPath], value: {} }]
        : pathOps(settingsPath, original, next)
    if (ops.length > 0) {
      const response = await api.settings.mutate({ ns, ops, expectedRevision })
      if (!response.result.ok) {
        return response.result.error.code === 'settings-conflict'
          ? t('conflict')
          : response.result.error.message
      }
      committed.current = response.result.value
      props.onSettingsCommitted?.(response.result.value)
      if (source === draftRef.current && next !== source) {
        draftRef.current = next
        setDraft(next)
      }
    }
    if (submittedKey.length > 0) {
      const stored = await api.credentials.set({ ref: keyRef, value: submittedKey })
      if (!stored.result.ok) return stored.result.error.message
      setStoredKeyRef(keyRef)
      setKeyDraft('')
    }
    // 后续改名会继续调整映射，旧目录尚未追上草稿时交给后面的提交处理。
    const currentDraft = () => options.edit === latestEdit.current
      && (draftRef.current === source || draftRef.current === next)
    if (!close && !currentDraft()) return undefined
    const prior = presetViewRef.current
    const changes = presetRef.current
    const presetResult = await saveModelPresetChanges(api, prior, changes, props.provider, props.onSettingsCommitted, t('conflict'))
    if (presetResult.failure !== undefined) return presetResult.failure
    if (presetResult.view !== undefined) {
      // 写模式期间还可能有新改名。按最新意图与刚落盘的映射重新求差，清除中间 ID。
      const pending = new Map<string, string | undefined>()
      if (presetRef.current !== changes) {
        for (const [id, preset] of presetRef.current) pending.set(id, preset)
        for (const id of changes.keys()) {
          const wanted = pending.has(id) ? pending.get(id) : modelPresetOf(prior, schema, props.provider, id)
          if (wanted === modelPresetOf(presetResult.view, schema, props.provider, id)) pending.delete(id)
          else pending.set(id, wanted)
        }
      }
      presetViewRef.current = presetResult.view
      setPresetView(presetResult.view)
      presetRef.current = pending
      setPresetChanges(pending)
    }
    if (currentDraft() && !presetRef.current.size) modelIdentity.current.clear()
    if (close) await props.onClose(true)
    return undefined
  }

  const apply = async (): Promise<void> => {
    setBusy(true)
    setFailure(undefined)
    try {
      const failure = await applyOnce()
      if (failure !== undefined) {
        setFailure(failure)
      }
    } catch (error) {
      // A transport failure (disconnect, a request the host refuses) rejects
      // rather than answering; without this the card would stay busy forever
      // with no error shown.
      setFailure(messageOf(error))
    } finally {
      setBusy(false)
    }
  }

  /**
   * 渠道详情的写入口：字段失焦后逐项提交，目录改动即时提交。
   * 详情没有操作区，因此提交后不关闭卡片，失败诊断留在详情里。
   * 连续改动串行执行，后一次等前一次推进 revision 后再发，避免自相冲突。
   */
  const commitDetail = async (credential?: string): Promise<string | undefined> => {
    const snapshot = draftRef.current
    const edit = ++latestEdit.current
    // 密钥写入成功会清空输入框，从排队开始保护本次值，普通编辑不切换控件的禁用状态。
    if (credential !== undefined) setBusy(true)
    const run = writing.current.then(async () => {
      try {
        const failure = await applyOnce({
          draft: snapshot, edit, close: false,
          ...credential === undefined ? {} : { credential },
        })
        setFailure(failure)
        return failure
      } catch (error) {
        setFailure(messageOf(error))
        return messageOf(error)
      } finally {
        if (credential !== undefined) setBusy(false)
      }
    })
    // 队列不因单次失败而中断；拒绝也留在详情诊断里。
    writing.current = run.then(() => undefined, () => undefined)
    return run
  }

  /**
   * 渠道详情里改草稿并立即提交：先推进本地草稿，再按同一变更写入，
   * 避免提交基于旧渲染的草稿而覆盖上一次改动。
   */
  const commitDraft = async (
    update: (current: Record<string, unknown>) => Record<string, unknown>,
    credential?: string,
  ): Promise<string | undefined> => {
    const next = update(draftRef.current)
    draftRef.current = next
    setDraft(next)
    // 目录改动与随之迁移的模式映射在同一次提交里落盘。
    return commitDetail(credential)
  }

  /** 渠道详情里改模式映射并立即提交；同一变更同时推进本地状态。 */
  const commitPresets = async (
    update: (current: ReadonlyMap<string, string | undefined>) => ReadonlyMap<string, string | undefined>,
  ): Promise<string | undefined> => {
    const next = update(presetRef.current)
    presetRef.current = next
    setPresetChanges(next)
    return commitDetail()
  }

  if (node === undefined) {
    // A directory entry addressing a position its schema cannot resolve is a
    // host-side inconsistency; showing it beats a blank card.
    return <p className={styles['error']}>{`${props.provider}: unresolvable settings path`}</p>
  }

  const keyLocked = keyState?.writable === false

  /**
   * The catalog beneath the user layer: what the composition entry pinned, or
   * else the schema default that `resolve` would supply. The effective value
   * cannot answer this — it still carries the stored override until the unset
   * is applied, so reading it would echo that override straight back the
   * moment reset drops it, leaving the rows unchanged until a reload.
   */
  const inheritedModels = (): unknown => {
    const pinned = schema.getPath(namespace.base, [...settingsPath, 'models'])
    return pinned ?? schema.nodeAtPath(root, [...settingsPath, 'models'])?.meta.default
  }

  const curatedFields = (): ReactNode => {
    const ownsIdentity = hasField('displayName') && props.declared === true
    const customModels = schema.getPath(draft, ['models'])
    const modelsOverridden = schema.hasPath(draft, ['models'])
    const defaults = modelDrafts(inheritedModels())
    const inherited = modelsOverridden ? modelDrafts(customModels) : defaults
    const catalogOnly = hasField('modelOverrides') && inherited.length === 0 && (props.catalogModels?.length ?? 0) > 0
    const deployedOverrides = schema.getPath(namespace.base, [...settingsPath, 'modelOverrides'])
    const catalogManaged = catalogOnly && typeof deployedOverrides === 'object' && deployedOverrides !== null
      && Object.keys(deployedOverrides).length > 0
    const modelProtocols = protocolChoices(namespace, schema, [
      ...settingsPath, ...(catalogOnly ? ['modelOverrides', 'model'] : ['models', '0']), 'api',
    ])
    const deploymentModelProtocols = new Map<string, string>()
    const models: Record<string, unknown>[] = catalogOnly ? (props.catalogModels ?? []).map((model) => {
      const fromBase = schema.getPath(namespace.base, [...settingsPath, 'modelOverrides', model.id])
      const fromDraft = schema.getPath(draft, ['modelOverrides', model.id])
      const base = typeof fromBase === 'object' && fromBase !== null && !Array.isArray(fromBase)
        ? fromBase as Record<string, unknown> : {}
      const override = typeof fromDraft === 'object' && fromDraft !== null && !Array.isArray(fromDraft)
        ? fromDraft as Record<string, unknown> : {}
      const deployedProtocol = stringAt(base, 'api')
      if (deployedProtocol !== undefined) deploymentModelProtocols.set(model.id, deployedProtocol)
      // 部署格式是单独的继承值，不是用户已选的选项。设回继承只取消用户覆盖。
      const row: Record<string, unknown> = { id: model.id, name: model.name, ...base, ...override }
      if (override['api'] === undefined) Reflect.deleteProperty(row, 'api')
      return row
    }) : inherited
    const keyPlaceholder = keyLocked
      ? t('keyEnvLocked')
      : (keyCommitted || keyState?.configured === true) && props.credentialRequired !== true
        ? t('keyStored')
        : t(rootChannel ? 'keyPlaceholder' : 'keyPlaceholderNative')
    // 渠道详情没有操作区：目录每改一次就提交一次，失败诊断留在详情里。
    // 就地编辑目录行只提交用户层字段，不能回写部署层字段。
    const applyCatalogRows = (
      current: Record<string, unknown>,
      nextRows: readonly Record<string, unknown>[],
    ): Record<string, unknown> => {
      if (!catalogOnly || nextRows.length !== models.length) {
        // 导入时整份目录具化，用户的模型覆盖随行迁移。
        const updated = schema.setPath(current, ['models'], nextRows)
        return catalogOnly ? schema.deletePath(updated, ['modelOverrides']) : updated
      }
      let updated = current
      for (const [index, before] of models.entries()) {
        const after = nextRows[index]
        const id = before['id']
        if (after === undefined || typeof id !== 'string' || after['id'] !== id) continue
        const stored = schema.getPath(updated, ['modelOverrides', id])
        const override = typeof stored === 'object' && stored !== null && !Array.isArray(stored)
          ? { ...stored as Record<string, unknown> } : {}
        for (const key of ['name', 'api', 'contextWindow', 'maxTokens', modelSchema.modalityKey, 'reasoningEfforts']) {
          if (key === undefined || JSON.stringify(before[key]) === JSON.stringify(after[key])) continue
          const value = after[key]
          if (value === undefined) Reflect.deleteProperty(override, key)
          else override[key] = value
        }
        updated = Object.keys(override).length === 0
          ? schema.deletePath(updated, ['modelOverrides', id])
          : schema.setPath(updated, ['modelOverrides', id], override)
      }
      return updated
    }
    const catalogProps = {
      models,
      overridden: modelsOverridden,
      t,
      // 请求依赖密钥，保存密钥期间暂停探测，目录本身仍可连续输入。
      disabled: props.readOnly,
      busy,
      onChange: (nextRows: Record<string, unknown>[]) => {
        if (props.channelLayout === true) {
          void commitDraft(current => applyCatalogRows(current, nextRows))
          return
        }
        setDraft(current => applyCatalogRows(current, nextRows))
      },
      ...defaults.length === 0 ? {} : {
        onReset: () => {
          if (props.channelLayout === true) {
            void commitDraft(current => schema.deletePath(current, ['models']))
            return
          }
          setDraft(current => schema.deletePath(current, ['models']))
        },
      },
      onModelIdChange: (index: number, oldId: string, newId: string, duplicate: boolean) => {
        const prior = modelIdentity.current.get(index)
          ?? { original: oldId || newId, invalid: false, lastValid: oldId || newId }
        const invalid = duplicate || newId.length === 0
        if (newId === prior.original && !invalid) modelIdentity.current.delete(index)
        else modelIdentity.current.set(index, { original: prior.original, invalid, lastValid: invalid ? prior.lastValid : newId })
        // 目录行改动紧接着触发 onChange，由它连同迁移后的模式映射一起提交。
        const renamed = renameModelPreset(presetRef.current, presetViewRef.current, schema, props.provider,
          prior.original, prior.invalid ? prior.lastValid : oldId, newId, invalid)
        presetRef.current = renamed
        setPresetChanges(renamed)
      },
      onModelRemove: (index: number, id: string) => {
        const identity = modelIdentity.current.get(index)
        const original = identity?.original ?? id
        const { shifted, recovered } = identitiesAfterRemoval(modelIdentity.current, models, index)
        modelIdentity.current = shifted
        let removed = removeModelPreset(presetRef.current, presetViewRef.current, schema, props.provider,
          original, identity?.invalid === true ? identity.lastValid : id)
        for (const row of recovered) {
          removed = renameModelPreset(removed, presetViewRef.current, schema, props.provider,
            row.identity.original, row.identity.lastValid, row.id, false)
        }
        presetRef.current = removed
        setPresetChanges(removed)
      },
      presets: props.presets ?? [],
      presetsError: props.presetsError,
      // 迁移后的选择要立刻反映在弹窗里，不能读旧渲染的模式映射。
      presetForModel: (id: string) => presetRef.current.has(id)
        ? presetRef.current.get(id) : modelPresetOf(presetViewRef.current, schema, props.provider, id),
      onPresetChange: (id: string, preset: string | undefined) => {
        const change = (current: ReadonlyMap<string, string | undefined>): ReadonlyMap<string, string | undefined> => {
          const next = new Map(current)
          if (preset === modelPresetOf(presetViewRef.current, schema, props.provider, id)) next.delete(id)
          else next.set(id, preset)
          return next
        }
        if (props.channelLayout === true) {
          void commitPresets(change)
          return
        }
        setPresetChanges(change)
      },
      presetDisabled: presetView === undefined,
    }
    // 渠道详情常显自定义区；引导卡片仍用折叠布局。
    const Customized = props.channelLayout === true ? 'div' : 'details'
    return (
      <>
        {hasField('channelName') && props.credentialOnly !== true ? (
          <div className={styles['field']}>
            <label className={styles['fieldLabel']} htmlFor={channelNameId}>{t('channelName')}</label>
            <input
              id={channelNameId}
              className={styles['input']}
              type="text"
              value={channelName}
              aria-invalid={channelNameFailure !== undefined}
              aria-describedby={channelNameFailure === undefined ? undefined : `${channelNameId}-error`}
              disabled={disabled}
              onChange={(event) => {
                setChannelNameDraft(event.target.value)
              }}
              onBlur={(event) => {
                // 渠道详情没有操作区：离开字段时写入，空白或超长名称不落盘。
                if (props.channelLayout !== true) return
                const next = event.target.value.trim()
                if (next.length === 0 || next.length > MAX_CHANNEL_NAME_LENGTH) return
                if (next === (stringAt(committedOriginal, 'channelName') ?? props.displayName.trim())) return
                void commitDraft(current => schema.setPath(current, ['channelName'], next))
              }}
            />
            {channelNameFailure === undefined ? null : (
              <p id={`${channelNameId}-error`} className={styles['error']} role="alert">
                {t(channelNameFailure)}
              </p>
            )}
          </div>
        ) : null}
        {props.credentialOnly === true
          ? null
          : (
            <div className={styles['field']}>
              <span className={styles['fieldLabel']}>{t('baseUrl')}</span>
              <input
                className={styles['input']}
                type="text"
                value={stringAt(draft, 'baseURL') ?? ''}
                placeholder={rootChannel ? 'https://api.deepseek.com' : stringAt(fallback, 'baseURL') ?? t('baseUrlDefault')}
                aria-label={t('baseUrl')}
                disabled={disabled}
                onChange={(event) => {
                  setField('baseURL', event.target.value === '' ? undefined : event.target.value)
                }}
                onBlur={(event) => {
                  if (props.channelLayout !== true) return
                  const next = event.target.value.trim()
                  if (next === (stringAt(committedOriginal, 'baseURL') ?? '')) return
                  void commitDraft((current) => {
                    if (next.length > 0) return schema.setPath(current, ['baseURL'], next)
                    const cleared = { ...current }
                    Reflect.deleteProperty(cleared, 'baseURL')
                    return cleared
                  })
                }}
              />
            </div>
          )}
        {loginManaged ? null : <div className={styles['field']}>
          <span className={styles['fieldLabel']}>{t('keyInput')}</span>
          <input
            className={styles['input']}
            type="password"
            autoComplete="off"
            value={keyDraft}
            placeholder={keyPlaceholder}
            aria-label={t('keyInput')}
            aria-invalid={shownKeyFailure !== undefined}
            required={props.credentialRequired === true}
            autoFocus={props.autoFocusCredential === true}
            disabled={props.readOnly || busy || keyLocked}
            onChange={(event) => { setKeyDraft(event.target.value) }}
            onBlur={() => {
              // 渠道详情没有操作区：离开字段时把键入的密钥写入凭据，空值表示保持已存密钥。
              if (props.channelLayout !== true || keyFailure !== undefined || keyValue.length === 0) return
              void commitDraft(current => current, keyValue)
            }}
          />
          {shownKeyFailure === undefined ? null : <p className={styles['error']}>{t(shownKeyFailure)}</p>}
        </div>}
        {/* 登录渠道创建的渠道在这里切换 key 绑定的分组：网关改绑与新目录写回一次完成。 */}
        {props.channelLayout === true && hasModelDirectory ? (
          <ChannelGroupRow route={props.provider} t={t} disabled={disabled}
            managed={loginManaged} {...props.loginGroup === undefined ? {} : { group: props.loginGroup }}
            onModels={async (models) => {
              const failure = await commitDraft(current => schema.setPath(current, ['models'],
                models.map(id => ({ id }))))
              return failure
            }} />
        ) : null}
        {props.credentialOnly === true ? null : <Customized
          className={styles['customized']}
          {...props.channelLayout === true ? {} : {
            open: customizedOpen,
            onToggle: (event: React.SyntheticEvent<HTMLDetailsElement>) => {
              setCustomizedOpen(event.currentTarget.open)
            },
          }}
        >
          {props.channelLayout === true ? null : <summary className={styles['customizedSummary']}>{t('customized')}</summary>}
          <div className={styles['customizedBody']}>
            {ownsIdentity
              ? (
                <div className={styles['field']}>
                  <span className={styles['fieldLabel']}>{t('customDisplayName')}</span>
                  <input
                    className={styles['input']}
                    type="text"
                    value={stringAt(draft, 'displayName') ?? ''}
                    // 清除名称后显示部署值，不能从生效层读回旧覆盖。
                    placeholder={stringAt(schema.getPath(namespace.base, settingsPath), 'displayName')
                      ?? props.provider}
                    aria-label={t('customDisplayName')}
                    disabled={disabled}
                    onChange={(event) => { setField('displayName', event.target.value) }}
                    onBlur={(event) => {
                      if (props.channelLayout !== true) return
                      const next = event.target.value.trim()
                      if (next === (stringAt(committedOriginal, 'displayName') ?? '')) return
                      void commitDraft((current) => {
                        if (next.length > 0) return schema.setPath(current, ['displayName'], next)
                        const cleared = { ...current }
                        Reflect.deleteProperty(cleared, 'displayName')
                        return cleared
                      })
                    }}
                  />
                </div>
              )
              : null}
            {protocols.length > 0
              ? (
                <div className={styles['field']}>
                  <span className={styles['fieldLabel']}>{t('customApi')}</span>
                  <ProtocolPicker label={t('customApi')} unsetLabel={unsetApiLabel} protocols={protocols}
                    value={stringAt(draft, 'api')} disabled={disabled}
                    onChange={(value) => {
                      if (props.channelLayout !== true) {
                        setField('api', value)
                        return
                      }
                      // 渠道详情没有操作区：选中格式后立即写入。
                      void commitDraft((current) => {
                        if (value !== undefined) return schema.setPath(current, ['api'], value)
                        const cleared = { ...current }
                        Reflect.deleteProperty(cleared, 'api')
                        return cleared
                      })
                    }} />
                </div>
              )
              : null}
            {/* 出站与渠道级 UA 只在特定网关或网络环境下需要，默认收起，避免挤压
                端点与模型目录这类常用字段。 */}
            <ChannelAdvancedFields t={t} disabled={disabled} outbound={outboundDraft} outboundFailure={outboundFailure}
              {...hasField('outbound') ? { onOutboundChange: (next) => {
                if (props.channelLayout !== true) {
                  setDraft(current => schema.setPath(current, ['outbound'], next))
                  return
                }
                void commitDraft(current => schema.setPath(current, ['outbound'], next))
              } } : {}}
              userAgent={typeof draftUserAgent === 'string' ? draftUserAgent : ''} userAgentFailure={userAgentFailure}
              onUserAgentChange={(value) => { setField('userAgent', value) }}
              {...props.channelLayout === true ? { onUserAgentCommit: (value) => {
                const next = value.trim()
                if (next.length > 0 && !validChannelUserAgent(next)) return
                if (next === (stringAt(committedOriginal, 'userAgent') ?? '')) return
                // 清空要让路径操作真正 unset：键必须从草稿里消失。
                void commitDraft((current) => {
                  if (next.length > 0) return schema.setPath(current, ['userAgent'], next)
                  const cleared = { ...current }
                  Reflect.deleteProperty(cleared, 'userAgent')
                  return cleared
                })
              } } : {}} />
            <ModelListEditor {...catalogProps} probe={probe} modelSchema={modelSchema}
              capacityHints={{ contextWindow: '256K', maxTokens: hasField('defaultMaxTokens') ? '32K' : '256K' }}
              probeBlocked={keyFailure ?? (catalogManaged ? 'catalogManaged' : undefined)} api={api}
              protocols={modelProtocols} channelProtocol={channelApi ?? automaticApi}
              deploymentModelProtocols={deploymentModelProtocols}
              catalogOnly={catalogOnly}
              providerName={props.displayName}
              {...hasField('thinking') ? { inheritedReasoningEfforts:
                schema.getPath(fallback, ['thinking']) === 'disabled' ? ['off'] : modelSchema.reasoningLevels } : {}}
              reasoningDisabled={schema.getPath(fallback, ['thinking']) === 'disabled'} />
          </div>
        </Customized>}
      </>
    )
  }

  return (
    <div className={props.channelLayout === true ? styles['channelFields'] : props.credentialOnly === true ? styles['addBlock'] : styles['editor']}>
      {props.hideTitle === true
        ? null
        : (
          <div className={styles['editorHeader']}>
            <span className={styles['editorTitle']}>{props.displayName}</span>
            {props.provider !== props.displayName
              ? <span className={styles['editorRoute']}>{props.provider}</span>
              : null}
          </div>
        )}
      {!hasModelDirectory
        ? <p className={styles['advancedHint']}>{t('advancedHint')}</p>
        : curatedFields()}
      {failure !== undefined ? <p className={styles['error']}>{failure}</p> : null}
      {props.credentialOnly === true || modelFailure === undefined
        ? null
        : (
          <p className={styles['advancedHint']}>
            {`${t('model')} ${String(modelFailure.index + 1)}: ${t(modelFailure.key)}`}
          </p>
        )}
      {/* 渠道详情不再有页面级操作区：连接字段走弹窗确认，模型目录自带保存，删除在渠道列表。 */}
      {props.channelLayout === true ? null : (
        <EditorFooter
          t={t}
          busy={busy}
          submitDisabled={disabled || !hasModelDirectory
            || (props.credentialOnly !== true && modelFailure !== undefined)
            || channelNameFailure !== undefined
            || outboundFailure !== undefined
            || userAgentFailure !== undefined
            || shownKeyFailure !== undefined
            || (props.credentialRequired === true && !keyCommitted && keyValue.length === 0)}
          submitLabel={props.submitLabel ?? 'apply'}
          submitBusyLabel={props.submitBusyLabel ?? 'applying'}
          {...props.cancelLabel === undefined ? {} : { cancelLabel: props.cancelLabel }}
          onCancel={() => { void props.onClose(false) }}
          onSubmit={() => { void apply() }}
        />
      )}
    </div>
  )
}
