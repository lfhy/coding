// @vitest-environment jsdom
/** 通过脚本化 RPC 验证模型渠道详情、创建与编辑行为。 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Schema from '@deepseek-ai/schemastery'
import { bindSnapshotSelector } from 'coding-client-test-runtime'
import { Modal } from 'coding-client-ui-primitives'
import type { RpcResponse, SettingsNamespaceView } from 'coding-api-remotes/client'
import {
  ModelsSection, needsSetup, providerCopy, providerTargetLabel, removeProviderProfile,
} from '../src/client/ModelsSection.tsx'
import type { ModelsSectionInjected, ModelsSectionProps } from '../src/client/ModelsSection.tsx'
import { pathOps } from '../src/client/provider-draft.ts'
import { formatCapacity, modelDrafts, parseCapacity, validateModels } from '../src/client/model-editor-helpers.ts'
import { apiKeyFailure } from '../src/client/apiKey.ts'
import { SettingsDescribeMirror } from 'coding-client-ui-settings/src/client/settings-mirror.ts'
import { deriveKeyRef, ModelsSettingsStore } from '../src/client/store.ts'
import type { ProviderRow } from '../src/client/store.ts'
import { en, zh } from '../src/client/locales.ts'
import { settingsSchema } from './settings-schema.client.ts'

afterEach(cleanup)

const t: ModelsSectionInjected['t'] = key => en[key]
const OPENAI_TARGET = { provider: 'openai', displayName: 'openai' }
const openaiCopy = (template: string): string => providerCopy(template, OPENAI_TARGET)

/** 按显示顺序打开一行的模型设置悬浮表单。 */
function expandRow(position: number): void {
  fireEvent.click(screen.getByRole('button', { name: `${en.modelAdvanced} ${String(position)}` }))
}

/** 当前悬浮表单中的容量输入框。 */
function capacityInputs(label: string): HTMLInputElement[] {
  return screen.getAllByLabelText<HTMLInputElement>(new RegExp(label))
}

/** 将悬浮表单的局部草稿并入渠道草稿，不写入设置。 */
function saveRow(position: number): void {
  fireEvent.click(within(screen.getByRole('dialog', { name: `${en.modelAdvanced} ${String(position)}` }))
    .getByRole('button', { name: en.save }))
}

/** 放弃悬浮表单的局部草稿。 */
function cancelRow(position: number): void {
  fireEvent.click(within(screen.getByRole('dialog', { name: `${en.modelAdvanced} ${String(position)}` }))
    .getByRole('button', { name: en.cancel }))
}

const PI_AI_REASONING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const PiAiApi = Schema.union<string>(['openai-completions', 'openai-responses'])
const PiAiModelFields = {
  api: PiAiApi,
  name: Schema.string(),
  contextWindow: Schema.number().step(1).min(1),
  maxTokens: Schema.number().step(1).min(1),
  input: Schema.array(Schema.union(['text', 'image'])),
  reasoningEfforts: Schema.union([
    Schema.const(false),
    Schema.dict(Schema.union([Schema.string(), Schema.const(null)]), Schema.union(PI_AI_REASONING_LEVELS)),
  ]),
}

const PiAiConfig = Schema.object({
  providers: Schema.dict(Schema.object({
    apiKeyEnv: Schema.string().role('credential-ref'),
    baseURL: Schema.string(),
    api: PiAiApi,
    reasoning: Schema.union(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']),
    headers: Schema.dict(Schema.string()),
    models: Schema.array(Schema.object({ id: Schema.string().required(), ...PiAiModelFields })),
    modelOverrides: Schema.dict(Schema.object(PiAiModelFields)),
  })),
})

const DeepSeekApi = Schema.union<string>(['openai-completions', 'openai-responses', 'anthropic-messages'])

const DeepSeekModel: Schema<{
  id: string
  api?: string
  name?: string
  description?: string
  contextWindow?: number
  maxTokens?: number
  inputModalities?: ('text' | 'image')[]
  reasoningEfforts?: ('off' | 'low' | 'high' | 'max')[]
}> = Schema.object({
  id: Schema.string().required(),
  api: DeepSeekApi,
  name: Schema.string(),
  description: Schema.string(),
  contextWindow: Schema.number().step(1).min(1),
  maxTokens: Schema.number().step(1).min(1),
  inputModalities: Schema.array(Schema.union(['text', 'image'])),
  reasoningEfforts: Schema.union([Schema.array(Schema.union(['off', 'low', 'high', 'max']))]),
})

const DeepSeekConfig = Schema.object({
  channelName: Schema.string().min(1).max(64).pattern(/\S/u).default('DeepSeek'),
  apiKeyEnv: Schema.string().role('credential-ref').default('DEEPSEEK_API_KEY'),
  baseURL: Schema.string().pattern(/^https:\/\//),
  userAgent: Schema.string().min(1).max(256),
  outbound: Schema.object({
    mode: Schema.union(['direct', 'pool', 'custom']),
    customUrl: Schema.string(),
  }),
  api: DeepSeekApi,
  thinking: Schema.union(['enabled', 'disabled']),
  reasoningEffort: Schema.union(['off', 'low', 'high', 'max']),
  defaultContextWindow: Schema.number().step(1).min(1),
  maxTokens: Schema.number().step(1).min(1),
  // 适配器将目录声明为 schema 默认值，恢复默认模型不能只读取部署层。
  models: Schema.array(DeepSeekModel).default([
    {
      id: 'deepseek-v4-flash',
      name: 'DeepSeek-V4-Flash',
      description: '',
      contextWindow: 1_000_000,
    },
    {
      id: 'deepseek-v4-pro',
      name: 'DeepSeek-V4-Pro',
      description: '',
      contextWindow: 1_000_000,
    },
  ]),
})

const DEFAULT_DEEPSEEK_MODELS = [
  {
    id: 'deepseek-v4-flash',
    name: 'DeepSeek-V4-Flash',
    description: 'Preserved hidden detail',
    contextWindow: 1_000_000,
  },
  { id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro', contextWindow: 1_000_000 },
]

function wireNamespaces(): SettingsNamespaceView[] {
  return [
    {
      ns: 'llm-deepseek',
      schema: JSON.parse(JSON.stringify(DeepSeekConfig.toJSON())) as unknown,
      value: {
        channelName: 'DeepSeek',
        apiKeyEnv: 'DEEPSEEK_API_KEY',
        baseURL: 'https://base',
        defaultContextWindow: 1_000_000,
        maxTokens: 256_000,
        models: DEFAULT_DEEPSEEK_MODELS,
      },
      base: { defaultContextWindow: 1_000_000, maxTokens: 256_000, models: DEFAULT_DEEPSEEK_MODELS },
      user: { baseURL: 'https://base' },
      applies: 'live',
      secrets: [],
      revision: 0,
    },
    {
      ns: 'llm-plain',
      schema: JSON.parse(JSON.stringify(Schema.object({
        profiles: Schema.dict(Schema.object({ note: Schema.string() })),
      }).toJSON())) as unknown,
      value: {},
      applies: 'live',
      secrets: [],
      revision: 0,
    },
    {
      ns: 'llm-pi-ai',
      schema: JSON.parse(JSON.stringify(PiAiConfig.toJSON())) as unknown,
      value: { providers: { openai: { apiKeyEnv: 'OPENAI_API_KEY', baseURL: 'https://proxy', headers: { 'X-Team': 'a' } }, zombie: {} } },
      user: { providers: { openai: { apiKeyEnv: 'OPENAI_API_KEY', baseURL: 'https://proxy', headers: { 'X-Team': 'a' } }, zombie: {} } },
      applies: 'live',
      secrets: [],
      revision: 0,
    },
  ]
}

let nextRpc = 0
function ok<T>(value: T): RpcResponse<T> {
  return { rpcId: `r-${nextRpc++}` as never, result: { ok: true, value } }
}
function fail<T>(message: string, code = 'settings-rejected'): RpcResponse<T> {
  return {
    rpcId: `r-${nextRpc++}` as never,
    result: { ok: false, error: { code, message, details: { ns: 'x' } } as never },
  }
}

function scriptedFace(overrides: {
  namespaces?: () => SettingsNamespaceView[]
  update?: ReturnType<typeof vi.fn>
  replace?: ReturnType<typeof vi.fn>
  mutate?: ReturnType<typeof vi.fn>
  discover?: ReturnType<typeof vi.fn>
  set?: ReturnType<typeof vi.fn>
  unset?: ReturnType<typeof vi.fn>
} = {}) {
  const namespaces = overrides.namespaces ?? wireNamespaces
  const update = overrides.update ?? vi.fn(() => Promise.resolve(ok(wireNamespaces()[2])))
  const replace = overrides.replace ?? vi.fn(() => Promise.resolve(ok(wireNamespaces()[2])))
  const mutate = overrides.mutate ?? vi.fn(() => Promise.resolve(ok(wireNamespaces()[2])))
  const set = overrides.set ?? vi.fn(() => Promise.resolve(ok({})))
  const unset = overrides.unset ?? vi.fn(() => Promise.resolve(ok({})))
  const face = {
    agentPresets: {
      list: vi.fn(() => Promise.resolve(ok({ presets: [], authorable: false, hasDocument: false }))),
    },
    llm: {
      providers: vi.fn(() => {
        const channelName = settingsSchema.getPath(namespaces().find(view => view.ns === 'llm-deepseek')?.value, ['channelName'])
        return Promise.resolve(ok({
          providers: [
            { provider: 'deepseek-official', displayName: typeof channelName === 'string' ? channelName : 'DeepSeek', settingsNs: 'llm-deepseek', settingsPath: [], active: true },
            { provider: 'openai', displayName: 'openai', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'openai'], active: true },
            { provider: 'anthropic', displayName: 'anthropic', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'anthropic'], active: false },
            { provider: 'zombie', displayName: 'zombie', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'zombie'], active: false },
            { provider: 'broken', displayName: 'broken', settingsNs: 'llm-pi-ai', settingsPath: ['nope', 'x'], active: false },
            { provider: 'plain', displayName: 'plain', settingsNs: 'llm-plain', settingsPath: ['profiles', 'plain'], active: false },
          ],
        }))
      }),
      models: vi.fn(() => Promise.resolve(ok({ groups: [], failures: [] }))),
      discoverModels: overrides.discover ?? vi.fn(() => Promise.resolve(ok({ models: [] }))),
    },
    settings: {
      describe: vi.fn(() => Promise.resolve(ok({ writable: true, hasDocument: false, namespaces: namespaces() }))),
      update,
      replace,
      mutate,
    },
    credentials: {
      describe: vi.fn((payload: { refs: string[] }) => Promise.resolve(ok({
        credentials: Object.fromEntries(payload.refs.map(ref => [ref, {
          configured: ref === 'OPENAI_API_KEY',
          ...ref === 'OPENAI_API_KEY' ? { source: 'file' } : {},
          writable: true,
        }])),
      }))),
      set,
      unset,
    },
  }
  return { face, update, replace, mutate, set, unset }
}

type WireFace = ConstructorParameters<typeof ModelsSettingsStore>[0]

async function mountFace(scripted: ReturnType<typeof scriptedFace>) {
  const { face, update, replace, mutate, set, unset } = scripted
  const mirror = new SettingsDescribeMirror(face as never)
  const controller = new ModelsSettingsStore(face as unknown as WireFace, settingsSchema, mirror)
  await controller.load()
  const injected: ModelsSectionProps = {
    controller,
    useSnapshot: bindSnapshotSelector(controller.store),
    api: face as never,
    schema: settingsSchema,
    t,
  }
  const view = render(<ModelsSection {...injected} />)
  return { view, injected, face, update, replace, mutate, set, unset, controller, mirror }
}

async function mountSection(overrides: Parameters<typeof scriptedFace>[0] = {}) {
  return mountFace(scriptedFace(overrides))
}

/** 模拟所有凭据均未保存的首次使用用户，渠道详情仍常显。 */
async function mountFirstRun(overrides: Parameters<typeof scriptedFace>[0] = {}) {
  const scripted = scriptedFace(overrides)
  scripted.face.credentials.describe.mockImplementation((payload: { refs: string[] }) =>
    Promise.resolve(ok({
      credentials: Object.fromEntries(payload.refs.map(ref => [ref, { configured: false, writable: true }])),
    })))
  return mountFace(scripted)
}

/** 默认选中目录首项 DeepSeek，其详情常显于右栏。 */
async function mountDeepSeekCard(overrides: Parameters<typeof scriptedFace>[0] = {}) {
  return mountSection(overrides)
}

/** 从目录选择已有渠道，右侧常显该渠道详情。 */
function selectChannel(name: string): void {
  const rail = screen.getByRole('complementary', { name: en.provider })
  fireEvent.click(within(rail).getByRole('button', { name: new RegExp(`^${name}$`) }))
}

/** 渠道列表行上的删除入口：hover 时出现，可访问名称带渠道显示名。 */
function removeChannel(displayName: string): void {
  const rail = screen.getByRole('complementary', { name: en.provider })
  fireEvent.click(within(rail).getByRole('button', { name: `${en.remove} ${displayName}` }))
}

function openCustomChannel(): HTMLElement {
  const rail = screen.getByRole('complementary', { name: en.provider })
  fireEvent.click(within(rail).getByRole('button', { name: en.add }))
  return screen.getByRole('dialog', { name: en.add })
}

function fillCustomChannel(dialog: HTMLElement, name = 'Acme', key = ''): void {
  fireEvent.change(within(dialog).getByRole('textbox', { name: en.channelName }), { target: { value: name } })
  fireEvent.change(within(dialog).getByRole('textbox', { name: en.baseUrl }), { target: { value: 'https://acme.test/v1' } })
  if (key !== '') fireEvent.change(within(dialog).getByLabelText(en.keyInput), { target: { value: key } })
  fireEvent.click(within(dialog).getByRole('button', { name: en.customNext }))
  fireEvent.click(within(dialog).getByRole('button', { name: en.addModel }))
  fireEvent.change(within(dialog).getByRole('textbox', { name: `${en.modelId} 1` }), { target: { value: 'acme-chat' } })
}

/** 引导弹窗仍折叠高级设置；渠道详情已常显。 */
function openAdvanced(): void {
  const summary = screen.queryByText(en.customized)
  if (summary !== null) fireEvent.click(summary)
}

/** 出站与渠道级 UA 收在默认收起的高级设置里。 */
function openAdvancedSettings(): void {
  fireEvent.click(screen.getByText(en.advancedSettings))
}

describe('ModelsSection', () => {
  it('opens the custom route form without installed catalog choices', async () => {
    await mountSection()
    expect(screen.queryByRole('button', { name: en.visionFallback })).toBeNull()
    expect(screen.queryByText(en.general)).toBeNull()
    const rail = screen.getByRole('complementary', { name: en.provider })
    expect(within(rail).getByRole('button', { name: en.add })).toBeTruthy()
    expect(within(rail).getAllByRole('button', { name: en.add })).toHaveLength(1)
    const dialog = openCustomChannel()
    expect(within(dialog).getByRole('textbox', { name: en.channelName })).toBe(document.activeElement)
    expect(within(dialog).queryByRole('textbox', { name: 'Provider ID' })).toBeNull()
    expect(within(dialog).getAllByRole('tab')).toHaveLength(2)
    expect(within(dialog).getByRole('button', { name: en.customNext })).toBeTruthy()
    expect(within(dialog).queryByRole('button', { name: en.create })).toBeNull()
    expect(screen.queryByRole('combobox', { name: en.provider })).toBeNull()
    expect(within(dialog).queryByRole('button', { name: /anthropic/i })).toBeNull()
    expect(within(dialog).queryByRole('textbox', { name: en.searchProviders })).toBeNull()
    expect(screen.getByRole('main', { name: 'DeepSeek' })).toBeTruthy()
  })

  it('allows a containing onboarding modal to own the models title', async () => {
    const { view, injected } = await mountSection()
    expect(screen.getByRole('heading', { name: en.title, level: 1 })).toBeTruthy()
    view.rerender(<ModelsSection {...injected} hideHeader />)
    expect(screen.queryByRole('heading', { name: en.title, level: 1 })).toBeNull()
    expect(screen.getByRole('complementary', { name: en.provider })).toBeTruthy()
  })

  it('renders nothing before the slot injects its dependencies', () => {
    const uninjected = {} as ModelsSectionProps
    render(<ModelsSection {...uninjected} />)
    expect(document.body.textContent).toBe('')
  })

  it('shows the first configured channel detail even when no credential is stored', async () => {
    await mountFirstRun()
    expect(screen.getByRole('main', { name: 'DeepSeek' })).toBeTruthy()
    expect(screen.getByLabelText(en.keyInput)).toBeTruthy()
    expect(within(screen.getByRole('complementary', { name: en.provider })).getByRole('button', { name: 'openai' })).toBeTruthy()
    expect(within(screen.getByRole('complementary', { name: en.provider })).queryByRole('button', { name: 'anthropic' })).toBeNull()
    expect(screen.getByLabelText<HTMLInputElement>(en.channelName).value).toBe('DeepSeek')
    const dialog = openCustomChannel()
    expect(within(dialog).queryByRole('button', { name: /anthropic/i })).toBeNull()
    expect(within(dialog).getByRole('textbox', { name: en.channelName })).toBeTruthy()
    expect(screen.getByRole('main', { name: 'DeepSeek' })).toBeTruthy()
  })

  it('shows only credential-confirmed badges and retains always-visible detail', async () => {
    await mountSection()
    const rail = screen.getByRole('complementary', { name: en.provider })
    expect(within(rail).getByRole('button', { name: 'openai' })).toBeTruthy()
    expect(within(rail).getByRole('button', { name: 'DeepSeek' })).toBeTruthy()
    expect(screen.getByLabelText(en.keyInput)).toBeTruthy()
    selectChannel('openai')
    expect(screen.getByRole('main', { name: 'openai' })).toBeTruthy()
    await waitFor(() => { expect(screen.getByLabelText<HTMLInputElement>(en.keyInput).placeholder).toBe(en.keyStored) })
  })

  it('searches channels and imports a discovered model into the selected detail draft', async () => {
    const discover = vi.fn(() => Promise.resolve(ok({ models: [
      { id: 'deepseek-v5-preview', name: 'DeepSeek V5 Preview', contextWindow: 128_000 },
    ] })))
    const { mutate } = await mountSection({ discover, mutate: vi.fn(() => Promise.resolve(ok(wireNamespaces()[0]))) })
    const rail = screen.getByRole('complementary', { name: en.provider })
    fireEvent.change(within(rail).getByRole('textbox', { name: en.searchProviders }), { target: { value: 'open' } })
    expect(within(rail).getByRole('button', { name: 'openai' })).toBeTruthy()
    expect(within(rail).queryByRole('button', { name: 'DeepSeek' })).toBeNull()
    fireEvent.change(within(rail).getByRole('textbox', { name: en.searchProviders }), { target: { value: '' } })
    selectChannel('DeepSeek')

    fireEvent.click(screen.getByRole('button', { name: en.fetchModels }))
    const dialog = await screen.findByRole('dialog', { name: `DeepSeek ${en.models}` })
    expect(discover).toHaveBeenCalledWith({
      settingsNs: 'llm-deepseek', provider: 'deepseek-official', baseURL: 'https://base',
    })
    const candidate = within(dialog).getByRole<HTMLInputElement>('checkbox', { name: 'deepseek-v5-preview' })
    expect(candidate.checked).toBe(false)
    // 勾选只停留在发现弹窗里，导入之前不写设置。
    expect(mutate).not.toHaveBeenCalled()
    fireEvent.click(candidate)
    expect(mutate).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: en.fetchAdopt }))
    expect(screen.getByLabelText<HTMLInputElement>(`${en.modelId} 3`).value).toBe('deepseek-v5-preview')
    // 渠道详情的目录改动即时写入：导入即提交，不再等待任何保存按钮。
    await waitFor(() => { expect(mutate).toHaveBeenCalledOnce() })
    expect(mutate.mock.calls[0]?.[0]).toEqual({ ns: 'llm-deepseek', expectedRevision: 0, ops: [{
      op: 'set', path: ['models'], value: [
        ...DEFAULT_DEEPSEEK_MODELS,
        { id: 'deepseek-v5-preview', name: 'DeepSeek V5 Preview', contextWindow: 128_000,
          inputModalities: ['text', 'image'], reasoningEfforts: ['off', 'low', 'high', 'max'] },
      ],
    }] })
  })

  it('does not claim a credential is configured without a confirmed reference', async () => {
    const { face } = scriptedFace()
    face.credentials.describe.mockImplementation((payload: { refs: string[] }) => Promise.resolve(ok({
      credentials: Object.fromEntries(payload.refs.map(ref => [ref, { configured: false, writable: true }])),
    })))
    const controller = new ModelsSettingsStore(face as unknown as WireFace, settingsSchema, new SettingsDescribeMirror(face as never))
    await controller.load()
    render(<ModelsSection
      controller={controller}
      useSnapshot={bindSnapshotSelector(controller.store)}
      api={face as never}
      schema={settingsSchema}
      t={t}
    />)

    const rail = screen.getByRole('complementary', { name: en.provider })
    expect(within(rail).getByRole('button', { name: 'openai' })).toBeTruthy()
    expect(within(rail).getByRole('button', { name: 'zombie' })).toBeTruthy()
  })

  it('keeps the credential placeholder honest when a credential becomes configured', async () => {
    const { face } = await mountFirstRun()
    face.credentials.describe.mockImplementation((payload: { refs: string[] }) => Promise.resolve(ok({
      credentials: Object.fromEntries(payload.refs.map(ref => [ref, { configured: true, writable: true }])),
    })))
    const controller = new ModelsSettingsStore(face as unknown as WireFace, settingsSchema, new SettingsDescribeMirror(face as never))
    await controller.load()
    cleanup()
    render(<ModelsSection
      controller={controller}
      useSnapshot={bindSnapshotSelector(controller.store)}
      api={face as never}
      schema={settingsSchema}
      t={t}
    />)
    expect(within(screen.getByRole('complementary', { name: en.provider }))
      .getByRole('button', { name: 'DeepSeek' })).toBeTruthy()
    // 渠道行不再展示「已配置」徽标；凭据状态仍由密钥输入框的占位文案表达。
    expect(await screen.findByLabelText<HTMLInputElement>(en.keyInput)).toBeTruthy()
  })

  it('decides setup need from the joined credential state and the first-run posture', () => {
    const entry = { provider: 'p', displayName: 'p', settingsNs: 'llm-deepseek', settingsPath: [], active: true }
    const row = (credential: ProviderRow['credential']): ProviderRow => ({
      entry,
      configured: true,
      removable: false,
      apiKeyEnv: 'X',
      credential,
    })
    expect(needsSetup(row(undefined), false)).toBe(true)
    expect(needsSetup(row({ configured: true, writable: true }), false)).toBe(false)
    const nested = { ...row(undefined), entry: { ...entry, settingsPath: ['providers', 'x'] } }
    expect(needsSetup(nested, false)).toBe(false)
    // A user who can already reach some provider is not in the first-run
    // posture, so nothing on the page opens itself.
    expect(needsSetup(row(undefined), true)).toBe(false)
  })

  it('derives conventional credential references from route ids', () => {
    expect(deriveKeyRef('anthropic')).toBe('ANTHROPIC_API_KEY')
    expect(deriveKeyRef('minimax-cn')).toBe('MINIMAX_CN_API_KEY')
  })

  it('names a provider by its display name in action copy', () => {
    const target = { provider: 'deepseek-official', displayName: 'DeepSeek' }
    // 确认弹窗不展示自动生成的路由 ID，避免长串破坏排版。
    expect(providerTargetLabel(target)).toBe('DeepSeek')
    expect(providerCopy(en.deleteTitle, target)).toBe('Delete DeepSeek?')
    expect(providerTargetLabel(OPENAI_TARGET)).toBe('openai')
  })

  it('names only changed fields instead of rebuilding the section', () => {
    expect(pathOps(['providers', 'openai'], { baseURL: 'https://old', reasoning: 'high' }, { reasoning: 'high' }))
      .toEqual([{ op: 'unset', path: ['providers', 'openai', 'baseURL'] }])
    expect(pathOps([], { b: 1 }, { b: 2, d: 3 }))
      .toEqual([{ op: 'set', path: ['b'], value: 2 }, { op: 'set', path: ['d'], value: 3 }])
    expect(pathOps([], undefined, {})).toEqual([])
    expect(pathOps([], { a: 1 }, { a: 1 })).toEqual([])
  })

  it('stores a typed key write-only from the setup card without touching settings', async () => {
    const { set, update, mutate } = await mountFirstRun()
    const key = screen.getByLabelText<HTMLInputElement>(en.keyInput)
    fireEvent.change(key, { target: { value: '  sk-live  ' } })
    // 渠道详情没有保存按钮：密钥在失焦时直接写入凭据服务。
    fireEvent.blur(key)
    await waitFor(() => { expect(set).toHaveBeenCalledWith({ ref: 'DEEPSEEK_API_KEY', value: 'sk-live' }) })
    expect(update).not.toHaveBeenCalled()
    expect(mutate).not.toHaveBeenCalled()
    // 写入成功后输入框清空，避免把已提交的密钥留在表单里。
    await waitFor(() => { expect(screen.getByLabelText<HTMLInputElement>(en.keyInput).value).toBe('') })
    // 渠道详情不再展示「已保存」提示。
    expect(screen.queryByRole('status')).toBeNull()
    const dialog = openCustomChannel()
    expect(within(dialog).getByRole('textbox', { name: en.channelName })).toBeTruthy()
    expect(screen.getByRole('main', { name: 'DeepSeek' })).toBeTruthy()
  })

  it('reuses the provider editor as a required credential-only onboarding form', async () => {
    let finishSet: ((response: RpcResponse<Record<string, never>>) => void) | undefined
    const set = vi.fn(() => new Promise<RpcResponse<Record<string, never>>>((resolve) => {
      finishSet = resolve
    }))
    const { face, mutate } = scriptedFace({ set })
    const onClose = vi.fn()
    const { ProviderEditor } = await import('../src/client/ProviderEditor.tsx')

    render(<ProviderEditor
      provider="deepseek-official"
      displayName="DeepSeek"
      hideTitle
      namespace={wireNamespaces()[0]!}
      schema={settingsSchema}
      settingsPath={[]}
      api={face as never}
      t={t}
      readOnly={false}
      credentialOnly
      credentialRequired
      autoFocusCredential
      cancelLabel="onboardingLater"
      submitLabel="onboardingSave"
      submitBusyLabel="onboardingSaving"
      onClose={onClose}
    />)

    const key = screen.getByLabelText<HTMLInputElement>(en.keyInput)
    const save = screen.getByText<HTMLButtonElement>(en.onboardingSave)
    expect(document.activeElement).toBe(key)
    expect(key.required).toBe(true)
    expect(save.disabled).toBe(true)
    expect(screen.getByText(en.onboardingLater)).toBeTruthy()
    expect(screen.queryByText(en.customized)).toBeNull()
    expect(screen.queryByLabelText(en.baseUrl)).toBeNull()

    fireEvent.change(key, { target: { value: '   ' } })
    expect(screen.getByText(en.keyRequired)).toBeTruthy()
    expect(key.getAttribute('aria-invalid')).toBe('true')
    expect(save.disabled).toBe(true)

    fireEvent.change(key, { target: { value: '  sk-onboarding  ' } })
    expect(screen.queryByText(en.keyRequired)).toBeNull()
    expect(save.disabled).toBe(false)
    fireEvent.click(save)

    expect(await screen.findByText(en.onboardingSaving)).toBeTruthy()
    expect(set).toHaveBeenCalledWith({ ref: 'DEEPSEEK_API_KEY', value: 'sk-onboarding' })
    expect(mutate).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()

    if (finishSet === undefined) throw new Error('credential write did not start')
    await act(async () => {
      finishSet?.(ok({}))
      await Promise.resolve()
    })
    expect(onClose).toHaveBeenCalledWith(true)
  })

  it('applies customized deepseek fields as path ops', async () => {
    const { mutate } = await mountDeepSeekCard({
      mutate: vi.fn(() => Promise.resolve(ok(wireNamespaces()[0]))),
    })
    openAdvanced()
    const baseURL = screen.getByLabelText<HTMLInputElement>(en.baseUrl)
    // 公开端点占位提示保持稳定，不回显可能来自启动环境的生效地址。
    expect(baseURL.placeholder).toBe('https://api.deepseek.com')
    fireEvent.change(baseURL, { target: { value: 'https://next2' } })
    // 渠道详情没有保存按钮：地址在失焦时写入。
    fireEvent.blur(baseURL)
    await waitFor(() => { expect(mutate).toHaveBeenCalledTimes(1) })
    expect(mutate.mock.calls[0]?.[0]).toEqual({
      ns: 'llm-deepseek',
      ops: [{ op: 'set', path: ['baseURL'], value: 'https://next2' }],
      expectedRevision: 0,
    })
  })

  it('clears the stored DeepSeek channel and model formats back to automatic Chat', async () => {
    const original = wireNamespaces()[0]!
    const stored = { api: 'openai-responses', models: [{ id: 'deepseek-custom', api: 'anthropic-messages' }] }
    const namespace = { ...original, user: stored, value: { ...original.value as object, ...stored } }
    // 即时保存会连续写两次：每次应答都必须回显当前用户层，否则编辑器会把
    // 宿主答复里的无关字段当成「已被删除」而补一条 unset。
    const user: Record<string, unknown> = { ...stored }
    const mutate = vi.fn((payload: { ops: { op: string; path: string[] }[] }) => {
      for (const op of payload.ops) {
        if (op.op === 'unset') Reflect.deleteProperty(user, op.path[0] as string)
      }
      return Promise.resolve(ok({ ...namespace, user, revision: 0 }))
    })
    await mountDeepSeekCard({ mutate, namespaces: () => [namespace, ...wireNamespaces().slice(1)] })

    const channel = screen.getByRole('button', { name: en.customApi })
    expect(channel.textContent).toBe('OpenAI Responses')
    fireEvent.click(channel)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Automatic (OpenAI Chat Completions)' }))
    expect(channel.textContent).toBe('Automatic (OpenAI Chat Completions)')
    // 渠道详情里选中格式即写：渠道级协议清空覆盖立刻落盘。
    await waitFor(() => { expect(mutate).toHaveBeenCalledWith({
      ns: 'llm-deepseek', expectedRevision: 0, ops: [{ op: 'unset', path: ['api'] }],
    }) })
    expect(mutate).toHaveBeenCalledTimes(1)

    expandRow(1)
    const dialog = screen.getByRole('dialog', { name: `${en.modelAdvanced} 1` })
    const model = within(dialog).getByRole('button', { name: en.modelApi })
    expect(model.textContent).toBe('Anthropic Messages')
    fireEvent.click(model)
    fireEvent.click(within(dialog).getByRole('menuitem', { name: 'Use channel format (OpenAI Chat Completions)' }))
    expect(model.textContent).toBe('Use channel format (OpenAI Chat Completions)')
    // 「模型设置」保存即提交目录，这一行不再需要额外的保存动作。
    saveRow(1)

    await waitFor(() => { expect(mutate).toHaveBeenCalledTimes(2) })
    expect(mutate.mock.calls[1]?.[0]).toEqual({ ns: 'llm-deepseek', expectedRevision: 0, ops: [
      { op: 'set', path: ['models'], value: [{ id: 'deepseek-custom' }] },
    ] })
  })

  it('writes the channel User-Agent only when it changes and refuses unprintable values', async () => {
    const { mutate } = await mountDeepSeekCard({
      mutate: vi.fn(() => Promise.resolve(ok(wireNamespaces()[0]))),
    })
    openAdvanced()
    openAdvancedSettings()
    const ua = screen.getByLabelText<HTMLInputElement>(en.userAgent)
    // 留空就是跟随产品默认，因此字段初始为空并显示占位说明。
    expect(ua.value).toBe('')
    expect(ua.placeholder).toBe(en.userAgentPlaceholder)
    // 单行输入会剥掉折行，因此用非 ASCII 字符验证「不符 HTTP 标头值」这一类拒绝。
    fireEvent.change(ua, { target: { value: '编码/2' } })
    expect(screen.getByRole('alert').textContent).toBe(en.userAgentInvalid)
    // 非法值在失焦时被拦下，不产生任何写入。
    fireEvent.blur(ua)
    expect(mutate).not.toHaveBeenCalled()

    fireEvent.change(ua, { target: { value: 'acme-gateway/2 (+https://acme.test)' } })
    fireEvent.blur(ua)
    await waitFor(() => { expect(mutate).toHaveBeenCalledTimes(1) })
    expect(mutate.mock.calls[0]?.[0]).toEqual({
      ns: 'llm-deepseek',
      ops: [{ op: 'set', path: ['userAgent'], value: 'acme-gateway/2 (+https://acme.test)' }],
      expectedRevision: 0,
    })
  })

  it('把高级设置里的出站选择交给共享分段控件并写入 outbound 路径', async () => {
    const { mutate } = await mountDeepSeekCard({
      mutate: vi.fn(() => Promise.resolve(ok(wireNamespaces()[0]))),
    })
    openAdvanced()
    openAdvancedSettings()
    // 与 Free 渠道、代理池、联网搜索是同一个控件：一个 group、三个分段按钮，按下状态即当前值。
    const group = screen.getByRole('group', { name: en.channelOutbound })
    expect(within(group).getAllByRole('button').map(button => button.textContent)).toEqual([
      en.channelOutboundDirect, en.channelOutboundPool, en.channelOutboundCustom,
    ])
    expect(within(group).getByRole('button', { name: en.channelOutboundDirect }).getAttribute('aria-pressed')).toBe('true')

    // 渠道详情里选择即写：切到代理池立刻落盘。
    fireEvent.click(within(group).getByRole('button', { name: en.channelOutboundPool }))
    await waitFor(() => { expect(mutate).toHaveBeenCalledTimes(1) })
    expect(mutate.mock.calls[0]?.[0]).toEqual({
      ns: 'llm-deepseek',
      ops: [{ op: 'set', path: ['outbound'], value: { mode: 'pool' } }],
      expectedRevision: 0,
    })

    // 自定义模式展开同一个地址输入；地址不合法时就地报错。
    fireEvent.click(within(screen.getByRole('group', { name: en.channelOutbound }))
      .getByRole('button', { name: en.channelOutboundCustom }))
    await waitFor(() => { expect(mutate).toHaveBeenCalledTimes(2) })
    expect(mutate.mock.calls[1]?.[0]).toEqual({
      ns: 'llm-deepseek',
      ops: [{ op: 'set', path: ['outbound'], value: { mode: 'custom', customUrl: '' } }],
      expectedRevision: 0,
    })
    const url = screen.getByLabelText<HTMLInputElement>(en.channelOutboundUrl)
    fireEvent.change(url, { target: { value: 'ftp://proxy.test' } })
    expect(screen.getByRole('alert').textContent).toBe(en.channelOutboundInvalid)
    // 地址键入同样即时写入，合法地址写完即不再报错。
    fireEvent.change(url, { target: { value: 'http://10.0.0.1:8080' } })
    await waitFor(() => {
      expect(mutate).toHaveBeenLastCalledWith({
        ns: 'llm-deepseek',
        ops: [{ op: 'set', path: ['outbound'], value: { mode: 'custom', customUrl: 'http://10.0.0.1:8080' } }],
        expectedRevision: 0,
      })
    })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('edits and reloads the DeepSeek channel name without changing route or credential', async () => {
    const original = wireNamespaces()[0]!
    const profile = { ...original.user as object, reasoningEffort: 'high', models: DEFAULT_DEEPSEEK_MODELS }
    let namespace: SettingsNamespaceView = { ...original, user: profile, value: { ...original.value as object, ...profile } }
    const mutate = vi.fn((payload: { ops: { op: string; path: string[]; value: string }[] }) => {
      const name = payload.ops.find(op => op.path.join('.') === 'channelName')?.value
      if (name !== undefined) {
        namespace = { ...namespace, value: { ...namespace.value as object, channelName: name },
          user: { ...namespace.user as object, channelName: name }, revision: namespace.revision + 1 }
      }
      return Promise.resolve(ok(namespace))
    })
    const scripted = scriptedFace({ mutate, namespaces: () => [namespace, ...wireNamespaces().slice(1)] })
    const { face, set, controller, mirror } = await mountFace(scripted)
    selectChannel('DeepSeek')
    const name = screen.getByLabelText<HTMLInputElement>(en.channelName)
    expect(name.value).toBe('DeepSeek')
    expect(screen.getByRole('main', { name: name.value })).toBeTruthy()
    expect(screen.queryByLabelText(zh.channelName)).toBeNull()
    fireEvent.change(name, { target: { value: '  团队 渠道  ' } })
    // 渠道详情没有保存按钮：名称在失焦时写入，两端空白被裁掉。
    fireEvent.blur(name)
    await waitFor(() => { expect(mutate).toHaveBeenCalledTimes(1) })
    expect(mutate.mock.calls[0]?.[0]).toEqual({
      ns: 'llm-deepseek', expectedRevision: 0,
      ops: [{ op: 'set', path: ['channelName'], value: '团队 渠道' }],
    })
    expect(set).not.toHaveBeenCalled()
    expect(namespace.user).toEqual({ ...profile, channelName: '团队 渠道' })
    const credentialCalls = face.credentials.describe.mock.calls as { refs: string[] }[][]
    expect(credentialCalls.some(([payload]) => payload?.refs.includes('DEEPSEEK_API_KEY'))).toBe(true)
    const rail = screen.getByRole('complementary', { name: en.provider })
    await waitFor(() => { expect(within(rail).getByRole('button', { name: '团队 渠道' })).toBeTruthy() })
    expect(screen.getByRole('main', { name: '团队 渠道' })).toBeTruthy()
    fireEvent.change(within(rail).getByRole('textbox', { name: en.searchProviders }), { target: { value: '团队' } })
    expect(within(rail).getByRole('button', { name: '团队 渠道' })).toBeTruthy()
    expect(within(rail).queryByRole('button', { name: 'DeepSeek' })).toBeNull()
    fireEvent.change(within(rail).getByRole('textbox', { name: en.searchProviders }), { target: { value: '' } })
    selectChannel('openai')
    selectChannel('团队 渠道')
    expect(screen.getByLabelText<HTMLInputElement>(en.channelName).value).toBe('团队 渠道')
    await act(async () => { await mirror.load(); await controller.load() })
    selectChannel('团队 渠道')
    expect(screen.getByLabelText<HTMLInputElement>(en.channelName).value).toBe('团队 渠道')
  })

  it('validates a blank or overlong channel name before any write', async () => {
    const { mutate, set } = await mountDeepSeekCard()
    const name = screen.getByLabelText<HTMLInputElement>(en.channelName)
    fireEvent.change(name, { target: { value: '   ' } })
    expect(name.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByRole('alert').textContent).toBe(en.channelNameInvalid)
    // 空白名称在失焦时既不写设置也不写凭据。
    fireEvent.blur(name)
    fireEvent.change(name, { target: { value: 'a'.repeat(65) } })
    expect(name.getAttribute('aria-invalid')).toBe('true')
    fireEvent.blur(name)
    expect(mutate).not.toHaveBeenCalled()
    expect(set).not.toHaveBeenCalled()
    fireEvent.change(name, { target: { value: 'a'.repeat(64) } })
    expect(screen.queryByRole('alert')).toBeNull()
    // 边界长度可以落盘，长度上限仍是 64。
    fireEvent.blur(name)
    await waitFor(() => { expect(mutate).toHaveBeenCalledOnce() })
    expect(mutate.mock.calls[0]?.[0]).toEqual({
      ns: 'llm-deepseek', expectedRevision: 0,
      ops: [{ op: 'set', path: ['channelName'], value: 'a'.repeat(64) }],
    })
    expect(screen.queryByRole('button', { name: /reset channel name/i })).toBeNull()
  })

  it('keeps an untouched stored name and hidden model fields while saving address and key', async () => {
    const original = wireNamespaces()[0]!
    const profile = {
      channelName: '  Saved name  ',
      baseURL: 'https://base',
      models: DEFAULT_DEEPSEEK_MODELS,
      reasoningEffort: 'high',
    }
    const current: SettingsNamespaceView = {
      ...original,
      user: profile,
      value: { ...original.value as object, ...profile },
    }
    const { face, mutate, set } = scriptedFace({ mutate: vi.fn(() => Promise.resolve(ok(current))) })
    const { ProviderEditor } = await import('../src/client/ProviderEditor.tsx')
    render(<ProviderEditor provider="deepseek-official" displayName={profile.channelName} namespace={current}
      schema={settingsSchema} settingsPath={[]} api={face as never} t={t}
      readOnly={false} onClose={vi.fn()} />)
    expect(screen.getByLabelText<HTMLInputElement>(en.channelName).value).toBe(profile.channelName)
    openAdvanced()
    fireEvent.change(screen.getByLabelText(en.baseUrl), { target: { value: 'https://changed' } })
    fireEvent.change(screen.getByLabelText(en.keyInput), { target: { value: 'sk-replaced' } })
    fireEvent.click(screen.getByRole('button', { name: en.apply }))
    await waitFor(() => { expect(set).toHaveBeenCalledWith({ ref: 'DEEPSEEK_API_KEY', value: 'sk-replaced' }) })
    expect(mutate).toHaveBeenCalledWith({
      ns: 'llm-deepseek', expectedRevision: 0,
      ops: [{ op: 'set', path: ['baseURL'], value: 'https://changed' }],
    })
    expect(current.user).toEqual(profile)
  })

  it('localizes the channel input and its validation in Chinese', async () => {
    const { face } = scriptedFace()
    const { ProviderEditor } = await import('../src/client/ProviderEditor.tsx')
    render(<ProviderEditor provider="deepseek-official" displayName="DeepSeek" namespace={wireNamespaces()[0]!}
      schema={settingsSchema} settingsPath={[]} api={face as never}
      t={key => zh[key]} readOnly={false} onClose={vi.fn()} />)
    const name = screen.getByLabelText<HTMLInputElement>(zh.channelName)
    expect(name.value).toBe('DeepSeek')
    fireEvent.change(name, { target: { value: '' } })
    expect(screen.getByRole('alert').textContent).toBe(zh.channelNameInvalid)
    expect(screen.queryByRole('button', { name: /重置|恢复默认/u })).toBeNull()
  })

  it('saves a manually typed default over a custom channel name', async () => {
    const { face, mutate } = scriptedFace({ mutate: vi.fn(() => Promise.resolve(ok(wireNamespaces()[0]))) })
    const { ProviderEditor } = await import('../src/client/ProviderEditor.tsx')
    const current: SettingsNamespaceView = {
      ...wireNamespaces()[0]!, value: { ...wireNamespaces()[0]!.value as object, channelName: 'Custom' },
      user: { channelName: 'Custom' },
    }
    render(<ProviderEditor provider="deepseek-official" displayName="Custom" namespace={current}
      schema={settingsSchema} settingsPath={[]} api={face as never} t={t}
      readOnly={false} onClose={vi.fn()} />)
    const name = screen.getByLabelText<HTMLInputElement>(en.channelName)
    expect(name.value).toBe('Custom')
    fireEvent.change(name, { target: { value: ' default ' } })
    expect(name.value).toBe(' default ')
    fireEvent.click(screen.getByRole('button', { name: en.apply }))
    await waitFor(() => { expect(mutate).toHaveBeenCalledWith({
      ns: 'llm-deepseek', expectedRevision: 0,
      ops: [{ op: 'set', path: ['channelName'], value: 'default' }],
    }) })
  })

  it('materializes inherited models and adds an arbitrary DeepSeek id', async () => {
    const { mutate } = await mountDeepSeekCard({
      mutate: vi.fn(() => Promise.resolve(ok(wireNamespaces()[0]))),
    })
    openAdvanced()
    expect(screen.getByText(en.modelsInherited)).toBeTruthy()
    expect(screen.getAllByLabelText(new RegExp(en.modelId)).map(input => (input as HTMLInputElement).value))
      .toEqual(['deepseek-v4-flash', 'deepseek-v4-pro'])

    fireEvent.click(screen.getByText(en.addModel))
    // 新增的空行还缺模型 ID，目录校验拦下这次写入。
    expect(mutate).not.toHaveBeenCalled()
    const ids = screen.getAllByLabelText(new RegExp(en.modelId))
    const names = screen.getAllByLabelText(new RegExp(en.modelName))
    expandRow(3)
    fireEvent.change(ids[2] as HTMLInputElement, { target: { value: 'private-preview' } })
    fireEvent.change(names[2] as HTMLInputElement, { target: { value: 'Private Preview' } })
    // 只有第三行打开，可直接通过该行的可访问名称找到容量输入框。
    fireEvent.change(screen.getByLabelText(`${en.contextWindow} 3`), { target: { value: '131072' } })
    saveRow(3)

    await waitFor(() => {
      expect(mutate).toHaveBeenLastCalledWith({
        ns: 'llm-deepseek',
        ops: [{
          op: 'set',
          path: ['models'],
          value: [
            ...DEFAULT_DEEPSEEK_MODELS,
            { id: 'private-preview', name: 'Private Preview', contextWindow: 131_072,
              inputModalities: ['text', 'image'], reasoningEfforts: ['off', 'low', 'high', 'max'] },
          ],
        }],
        expectedRevision: 0,
      })
    })
  })

  it('rejects duplicate DeepSeek model ids before writing', async () => {
    const { mutate } = await mountDeepSeekCard()
    openAdvanced()
    fireEvent.click(screen.getByText(en.addModel))
    const ids = screen.getAllByLabelText(new RegExp(en.modelId))
    // 目录改动即时写入，但重复的模型 ID 被校验拦下，不产生任何写入。
    fireEvent.change(ids[2] as HTMLInputElement, { target: { value: 'deepseek-v4-flash' } })

    await screen.findByText(`Model 3: ${en.modelIdDuplicate}`)
    expect(mutate).not.toHaveBeenCalled()
  })

  it('validates every adapter-owned model catalog invariant', () => {
    expect(modelDrafts(undefined)).toEqual([])
    expect(modelDrafts([null, 'bad', { id: 'ok' }])).toEqual([{}, {}, { id: 'ok' }])
    expect(validateModels([{}])).toEqual({ index: 0, key: 'modelIdRequired' })
    expect(validateModels([{ id: 'same' }, { id: 'same' }]))
      .toEqual({ index: 1, key: 'modelIdDuplicate' })
    expect(validateModels([{ id: 'model', name: '' }]))
      .toEqual({ index: 0, key: 'modelNameInvalid' })
    expect(validateModels([{ id: 'model', contextWindow: null }]))
      .toEqual({ index: 0, key: 'modelContextInvalid' })
    expect(validateModels([{ id: 'model', contextWindow: 1.5 }]))
      .toEqual({ index: 0, key: 'modelContextInvalid' })
    expect(validateModels([{ id: 'model', contextWindow: 0 }]))
      .toEqual({ index: 0, key: 'modelContextInvalid' })
    expect(validateModels([{ id: 'model', contextWindow: 1 }])).toBeUndefined()
    expect(validateModels([{ id: 'model', maxTokens: null }]))
      .toEqual({ index: 0, key: 'modelMaxTokensInvalid' })
    expect(validateModels([{ id: 'model', maxTokens: 1.5 }]))
      .toEqual({ index: 0, key: 'modelMaxTokensInvalid' })
    expect(validateModels([{ id: 'model', maxTokens: 0 }]))
      .toEqual({ index: 0, key: 'modelMaxTokensInvalid' })
    expect(validateModels([{ id: 'model', maxTokens: 8192 }])).toBeUndefined()
  })

  it('reads context windows written as counts, thousands, or millions', () => {
    expect(parseCapacity('')).toBeUndefined()
    expect(parseCapacity('   ')).toBeUndefined()
    expect(parseCapacity('131072')).toBe(131_072)
    expect(parseCapacity(' 256K ')).toBe(256_000)
    expect(parseCapacity('256k')).toBe(256_000)
    expect(parseCapacity('1M')).toBe(1_000_000)
    expect(parseCapacity('1m')).toBe(1_000_000)
    // 1M is 1000K, not 1024K: capacities are quoted in decimal.
    expect(parseCapacity('1M')).toBe(parseCapacity('1000K'))
    // 2.3 * 1e6 is a few ULPs high in binary floating point; an integral
    // intent must not become a fractional count the validator rejects.
    expect(parseCapacity('2.3M')).toBe(2_300_000)
    expect(Number.isInteger(parseCapacity('1.5M'))).toBe(true)
    // A genuinely fractional count survives as one, for the validator to reject.
    expect(parseCapacity('0.0001K')).toBeCloseTo(0.1)
    expect(parseCapacity('abc')).toBeNaN()
    expect(parseCapacity('1G')).toBeNaN()
    expect(parseCapacity('1M1')).toBeNaN()
  })

  it('spells a stored count in the shortest form that round-trips', () => {
    expect(formatCapacity(1_000_000)).toBe('1M')
    expect(formatCapacity(256_000)).toBe('256K')
    expect(formatCapacity(1_500_000)).toBe('1500K')
    expect(formatCapacity(131_072)).toBe('131072')
    // Values the validator will reject are shown as-is rather than dressed up.
    expect(formatCapacity(Number.NaN)).toBe('NaN')
    expect(formatCapacity(0)).toBe('0')
    for (const text of ['1M', '256K', '131072', '1500K']) {
      expect(formatCapacity(parseCapacity(text) as number)).toBe(text)
    }
  })

  it('accepts a suffixed context window and stores the plain count', async () => {
    const { mutate } = await mountDeepSeekCard({
      mutate: vi.fn(() => Promise.resolve(ok(wireNamespaces()[0]))),
    })
    openAdvanced()
    expandRow(1)
    // 继承的 1000000 以简短形式回显。
    const first = screen.getByLabelText<HTMLInputElement>(`${en.contextWindow} 1`)
    expect(first.value).toBe('1M')

    // 输入中保持原文，不在输入 1000 途中改写为 1K。
    fireEvent.change(first, { target: { value: '1000' } })
    expect(first.value).toBe('1000')
    fireEvent.change(first, { target: { value: '1000K' } })
    expect(first.value).toBe('1000K')
    // 悬浮表单保留用户键入的拼写，局部保存后转换为数值并即时写入。
    fireEvent.blur(first)
    expect(first.value).toBe('1000K')
    saveRow(1)
    await waitFor(() => { expect(mutate).toHaveBeenCalledOnce() })
    expect(mutate.mock.calls[0]?.[0]).toEqual({
      ns: 'llm-deepseek',
      ops: [{
        op: 'set',
        path: ['models'],
        value: [
          { ...DEFAULT_DEEPSEEK_MODELS[0], contextWindow: 1_000_000 },
          DEFAULT_DEEPSEEK_MODELS[1],
        ],
      }],
      expectedRevision: 0,
    })

    expandRow(2)
    const second = screen.getByLabelText<HTMLInputElement>(`${en.contextWindow} 2`)
    fireEvent.change(second, { target: { value: '256K' } })
    fireEvent.blur(second)
    saveRow(2)

    await waitFor(() => {
      expect(mutate).toHaveBeenLastCalledWith({
        ns: 'llm-deepseek',
        ops: [{
          op: 'set',
          path: ['models'],
          value: [
            { ...DEFAULT_DEEPSEEK_MODELS[0], contextWindow: 1_000_000 },
            { ...DEFAULT_DEEPSEEK_MODELS[1], contextWindow: 256_000 },
          ],
        }],
        expectedRevision: 0,
      })
    })
  })

  it('keeps unreadable context-window text on screen and refuses the write', async () => {
    const { mutate } = await mountDeepSeekCard()
    openAdvanced()
    expandRow(1)
    const first = screen.getByLabelText<HTMLInputElement>(`${en.contextWindow} 1`)
    fireEvent.change(first, { target: { value: '1 gazillion' } })
    fireEvent.blur(first)
    expect(first.value).toBe('1 gazillion')
    expect(screen.getByRole('alert').textContent).toBe(en.modelContextInvalid)
    expect(within(screen.getByRole('dialog', { name: `${en.modelAdvanced} 1` }))
      .getByRole<HTMLButtonElement>('button', { name: en.save }).disabled).toBe(true)
    cancelRow(1)
    expandRow(1)
    expect(screen.getByLabelText<HTMLInputElement>(`${en.contextWindow} 1`).value).toBe('1M')
    expect(mutate).not.toHaveBeenCalled()
  })

  it.each([
    ['the schema default', undefined],
    ['the composition entry', { models: [{ id: 'pinned-by-deployment' }] }],
  ])('restores %s the moment the override is dropped, not after a reload', async (_label, base) => {
    // 重置应立即展示部署目录或 schema 默认目录，不能沿用仍含用户覆盖的生效快照。
    const { face } = scriptedFace()
    const stored = { models: [{ id: 'user-only-model', name: 'User Only' }] }
    const overridden: SettingsNamespaceView = {
      ns: 'llm-deepseek',
      schema: JSON.parse(JSON.stringify(DeepSeekConfig.toJSON())) as unknown,
      value: { ...stored, defaultContextWindow: 1_000_000 },
      ...base === undefined ? {} : { base },
      user: stored,
      applies: 'live',
      secrets: [],
      revision: 0,
    }
    const { ProviderEditor } = await import('../src/client/ProviderEditor.tsx')
    render(<ProviderEditor
      provider="deepseek-official"
      displayName="DeepSeek"
      namespace={overridden}
      schema={settingsSchema}
      settingsPath={[]}
      api={face as never}
      t={t}
      readOnly={false}
      onClose={() => {}}
    />)
    expect(screen.getByLabelText<HTMLInputElement>(en.channelName).value).toBe('DeepSeek')
    openAdvanced()
    expect(screen.getByText(en.modelsCustomized)).toBeTruthy()
    expect(screen.getAllByLabelText(new RegExp(en.modelId)).map(input => (input as HTMLInputElement).value))
      .toEqual(['user-only-model'])

    fireEvent.click(screen.getByText(en.resetModels))

    expect(screen.getByText(en.modelsInherited)).toBeTruthy()
    expect(screen.getAllByLabelText(new RegExp(en.modelId)).map(input => (input as HTMLInputElement).value))
      .toEqual(base === undefined ? ['deepseek-v4-flash', 'deepseek-v4-pro'] : ['pinned-by-deployment'])
  })

  it('discards an unreadable row draft when switching rows without saving', async () => {
    const { mutate } = await mountDeepSeekCard()
    openAdvanced()
    expandRow(1)
    const first = screen.getByLabelText<HTMLInputElement>(`${en.contextWindow} 1`)
    fireEvent.change(first, { target: { value: 'not a number' } })
    fireEvent.blur(first)
    expect(first.value).toBe('not a number')
    expandRow(2)
    fireEvent.change(screen.getByLabelText(`${en.contextWindow} 2`), { target: { value: '2M' } })
    saveRow(2)

    expandRow(1)
    expect(screen.getByLabelText<HTMLInputElement>(`${en.contextWindow} 1`).value).toBe('1M')
    cancelRow(1)
    expandRow(2)
    expect(screen.getByLabelText<HTMLInputElement>(`${en.contextWindow} 2`).value).toBe('2M')
    expect(mutate).not.toHaveBeenCalled()
  })

  it('keeps saved row capacities attached to their models after removal', async () => {
    await mountDeepSeekCard()
    openAdvanced()
    const windows = (): HTMLInputElement[] => capacityInputs(en.contextWindow)
    const removeRow = (at: number): void => {
      fireEvent.click(screen.getAllByLabelText(new RegExp(en.removeModel))[at] as HTMLElement)
    }
    // 第一行和第三行分别保存有效容量，再删除中间行。
    fireEvent.click(screen.getByText(en.addModel))
    expandRow(1)
    fireEvent.change(screen.getByLabelText(`${en.contextWindow} 1`), { target: { value: '128K' } })
    saveRow(1)
    expandRow(3)
    fireEvent.change(screen.getByLabelText(`${en.contextWindow} 3`), { target: { value: '64K' } })
    saveRow(3)

    // 删除中间行后，两侧模型的容量仍各归其主。
    removeRow(1)
    expandRow(2)
    expect(screen.getByLabelText<HTMLInputElement>(`${en.contextWindow} 2`).value).toBe('64K')
    cancelRow(2)
    expandRow(1)
    expect(screen.getByLabelText<HTMLInputElement>(`${en.contextWindow} 1`).value).toBe('128K')
    cancelRow(1)

    // 删除第一行后，剩余模型只保留自己的容量。
    removeRow(0)
    expandRow(1)
    expect(windows()).toHaveLength(1)
    expect((windows()[0] as HTMLInputElement).value).toBe('64K')
  })

  it('discards a half-typed capacity when reopening the channel model settings', async () => {
    await mountDeepSeekCard()
    openAdvanced()
    expandRow(1)
    const windows = capacityInputs(en.contextWindow)
    fireEvent.change(windows[0] as HTMLInputElement, { target: { value: 'garbage' } })
    fireEvent.blur(windows[0] as HTMLInputElement)
    expect(screen.queryByRole('button', { name: en.resetModels })).toBeNull()
    expandRow(1)
    expandRow(1)
    expect((capacityInputs(en.contextWindow)[0] as HTMLInputElement).value).toBe('1M')
  })

  it('edits an output cap per model and carries its text across a removal', async () => {
    const { mutate } = await mountDeepSeekCard({
      mutate: vi.fn(() => Promise.resolve(ok(wireNamespaces()[0]))),
    })
    openAdvanced()
    expandRow(1)
    // DeepSeek 渠道的空字段提示按它自己的回退显示：256K 上下文与 256K 输出。
    expect(screen.getByLabelText<HTMLInputElement>(`${en.contextWindow} 1`).placeholder).toBe('256K')
    expect(screen.getByLabelText<HTMLInputElement>(`${en.maxTokens} 1`).placeholder).toBe('256K')
    expandRow(2)
    // 两行继承同一个渠道容量，但浮动卡片只显示当前行。
    expect(screen.getByLabelText<HTMLInputElement>(`${en.maxTokens} 2`).placeholder).toBe('256K')

    fireEvent.change(screen.getByLabelText(`${en.maxTokens} 2`), { target: { value: '64K' } })
    fireEvent.blur(screen.getByLabelText(`${en.maxTokens} 2`))
    expect(screen.getByLabelText<HTMLInputElement>(`${en.maxTokens} 2`).value).toBe('64K')
    // 「模型设置」保存即写：这一行的输出上限立刻落盘。
    saveRow(2)
    await waitFor(() => { expect(mutate).toHaveBeenCalledOnce() })
    expect(mutate.mock.calls[0]?.[0]).toEqual({
      ns: 'llm-deepseek',
      ops: [{
        op: 'set',
        path: ['models'],
        value: [
          DEFAULT_DEEPSEEK_MODELS[0],
          { ...DEFAULT_DEEPSEEK_MODELS[1], maxTokens: 64_000 },
        ],
      }],
      expectedRevision: 0,
    })

    // 删除前一行即时写入，已保存的输出上限跟随原模型移动。
    fireEvent.click(screen.getAllByLabelText(new RegExp(en.removeModel))[0] as HTMLElement)
    await waitFor(() => {
      expect(mutate).toHaveBeenLastCalledWith({
        ns: 'llm-deepseek',
        ops: [{
          op: 'set',
          path: ['models'],
          value: [{ ...DEFAULT_DEEPSEEK_MODELS[1], maxTokens: 64_000 }],
        }],
        expectedRevision: 0,
      })
    })
    expandRow(1)
    expect(screen.getByLabelText<HTMLInputElement>(`${en.maxTokens} 1`).value).toBe('64K')
    cancelRow(1)
  })

  it('keeps a pasted id visible while validation refuses whitespace duplicates', async () => {
    await mountDeepSeekCard()
    openAdvanced()
    const ids = screen.getAllByLabelText<HTMLInputElement>(new RegExp(en.modelId))
    fireEvent.change(ids[0] as HTMLInputElement, { target: { value: '  deepseek-v4-flash  ' } })
    fireEvent.blur(ids[0] as HTMLInputElement)
    expect((ids[0] as HTMLInputElement).value).toBe('  deepseek-v4-flash  ')
    fireEvent.blur(ids[0] as HTMLInputElement)
    expect((ids[0] as HTMLInputElement).value).toBe('  deepseek-v4-flash  ')

    // An id that is only whitespace is as absent as an empty one, and a padded
    // id is a duplicate of its trimmed twin.
    expect(validateModels([{ id: '   ' }])).toEqual({ index: 0, key: 'modelIdRequired' })
    expect(validateModels([{ id: 'model' }, { id: 'model ' }]))
      .toEqual({ index: 1, key: 'modelIdDuplicate' })
  })

  it('clears optional model fields without dropping hidden data in channel layout', async () => {
    const { mutate } = await mountDeepSeekCard({
      mutate: vi.fn(() => Promise.resolve(ok(wireNamespaces()[0]))),
    })
    openAdvanced()
    expect(screen.queryByRole('button', { name: en.resetModels })).toBeNull()
    expect(screen.getByText(en.modelsInherited)).toBeTruthy()

    const names = screen.getAllByLabelText(new RegExp(en.modelName))
    expandRow(1)
    const windows = capacityInputs(en.contextWindow)
    // 清空名称即时写入；隐藏的 description 字段必须随行保留。
    fireEvent.change(names[0] as HTMLInputElement, { target: { value: '' } })
    await waitFor(() => { expect(mutate).toHaveBeenCalledOnce() })
    expect(mutate.mock.calls[0]?.[0]).toEqual({
      ns: 'llm-deepseek',
      ops: [{
        op: 'set',
        path: ['models'],
        value: [
          { id: 'deepseek-v4-flash', description: 'Preserved hidden detail', contextWindow: 1_000_000 },
          DEFAULT_DEEPSEEK_MODELS[1],
        ],
      }],
      expectedRevision: 0,
    })
    // 「模型设置」里清空容量同样即时写入。
    fireEvent.change(windows[0] as HTMLInputElement, { target: { value: '' } })
    saveRow(1)

    await waitFor(() => {
      expect(mutate).toHaveBeenLastCalledWith({
        ns: 'llm-deepseek',
        ops: [{
          op: 'set',
          path: ['models'],
          value: [
            { id: 'deepseek-v4-flash', description: 'Preserved hidden detail' },
            DEFAULT_DEEPSEEK_MODELS[1],
          ],
        }],
        expectedRevision: 0,
      })
    })
  })

  it('clears an inherited override with an unset op, never a whole-section replace', async () => {
    // A whole-section replace would clobber sibling overrides to clear one field.
    const { replace, update, mutate } = await mountDeepSeekCard()
    openAdvanced()
    const url = screen.getByLabelText<HTMLInputElement>(en.baseUrl)
    expect(url.value).toBe('https://base')
    fireEvent.change(url, { target: { value: '' } })
    // 渠道详情没有保存按钮：清空地址在失焦时以 unset 落盘。
    fireEvent.blur(url)
    await waitFor(() => { expect(mutate).toHaveBeenCalledTimes(1) })
    expect(replace).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
    expect(mutate.mock.calls[0]?.[0]).toEqual({
      ns: 'llm-deepseek',
      ops: [{ op: 'unset', path: ['baseURL'] }],
      expectedRevision: 0,
    })
  })

  it('pins the deepseek placeholder and clears typed input back to inherited', async () => {
    const { face } = scriptedFace()
    const bare: SettingsNamespaceView = {
      ns: 'llm-deepseek',
      schema: JSON.parse(JSON.stringify(DeepSeekConfig.toJSON())) as unknown,
      value: {},
      applies: 'live',
      secrets: [],
      revision: 0,
    }
    const { ProviderEditor } = await import('../src/client/ProviderEditor.tsx')
    render(<ProviderEditor
      provider="deepseek-official"
      displayName="DeepSeek"
      namespace={bare}
      schema={settingsSchema}
      settingsPath={[]}
      api={face as never}
      t={t}
      readOnly={false}
      onClose={() => {}}
    />)
    openAdvanced()
    const baseURL = screen.getByLabelText<HTMLInputElement>(en.baseUrl)
    expect(baseURL.placeholder).toBe('https://api.deepseek.com')
    fireEvent.change(baseURL, { target: { value: 'https://x' } })
    expect(baseURL.value).toBe('https://x')
    fireEvent.change(baseURL, { target: { value: '' } })
    expect(baseURL.value).toBe('')
  })

  it('rejects an invalid draft before writing', async () => {
    const { update, mutate } = await mountDeepSeekCard()
    openAdvanced()
    const url = screen.getByLabelText<HTMLInputElement>(en.baseUrl)
    fireEvent.change(url, { target: { value: 'not-a-url' } })
    // 渠道详情没有保存按钮：失焦即提交，schema 校验拦住非法地址。
    fireEvent.blur(url)
    await screen.findByText(/baseURL/)
    expect(mutate).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
  })

  it('edits a pi-ai profile with the curated fields only', async () => {
    const { mutate } = await mountSection()
    selectChannel('openai')
    // The configured credential shows as the stored placeholder.
    const editorKey = await screen.findByLabelText<HTMLInputElement>(en.keyInput)
    await waitFor(() => { expect(editorKey.placeholder).toBe(en.keyStored) })
    // pi-ai carries Base URL too: the stored override shows as the value and
    // the effective profile endpoint as its placeholder source.
    openAdvanced()
    const url = screen.getByLabelText<HTMLInputElement>(en.baseUrl)
    expect(url.value).toBe('https://proxy')
    fireEvent.change(url, { target: { value: 'https://proxy/v2' } })
    // 渠道详情没有保存按钮：地址在失焦时写入。
    fireEvent.blur(url)
    await waitFor(() => { expect(mutate).toHaveBeenCalledTimes(1) })
    // Only the edited field travels: apiKeyEnv and headers were already stored
    // with these values, so no op restates them.
    expect(mutate.mock.calls[0]?.[0]).toEqual({
      ns: 'llm-pi-ai',
      ops: [{ op: 'set', path: ['providers', 'openai', 'baseURL'], value: 'https://proxy/v2' }],
      expectedRevision: 0,
    })
  })

  it('creates a custom route from the modal and stores its derived credential', async () => {
    const { mutate, set } = await mountSection()
    const dialog = openCustomChannel()
    fillCustomChannel(dialog, 'Acme', 'sk-acme')
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: en.create }).disabled).toBe(false)
    fireEvent.click(within(dialog).getByRole('button', { name: en.create }))
    await waitFor(() => { expect(mutate).toHaveBeenCalledOnce() })
    const request = mutate.mock.calls[0]?.[0] as { ops: Array<{ path: string[] }> }
    const route = request.ops[0]?.path[1]
    if (route === undefined) throw new Error('created route is missing')
    expect(route).toMatch(/^channel-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/)
    expect(mutate.mock.calls[0]?.[0]).toEqual({
      ns: 'llm-pi-ai', expectedRevision: 0,
      ops: [{ op: 'set', path: ['providers', route], value: {
        displayName: 'Acme', apiKeyEnv: deriveKeyRef(route), baseURL: 'https://acme.test/v1',
        models: [{ id: 'acme-chat', name: 'Acme Chat', input: ['text', 'image'], reasoningEfforts: {
          off: null, low: 'low', high: 'high', max: 'max',
        } }],
      } }],
    })
    await waitFor(() => { expect(set).toHaveBeenCalledWith({ ref: deriveKeyRef(route), value: 'sk-acme' }) })
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: en.add })).toBeNull() })
  })

  it('keeps provider-native authentication when a new custom route has no key', async () => {
    const { mutate, set } = await mountSection()
    const dialog = openCustomChannel()
    fillCustomChannel(dialog)
    fireEvent.click(within(dialog).getByRole('button', { name: en.create }))
    await waitFor(() => { expect(mutate).toHaveBeenCalledOnce() })
    const request = mutate.mock.calls[0]?.[0] as { ops: Array<{ value: Record<string, unknown> }> }
    expect(request.ops[0]?.value).not.toHaveProperty('apiKeyEnv')
    expect(set).not.toHaveBeenCalled()
  })

  it('retries only the credential when custom profile creation already committed', async () => {
    const set = vi.fn()
      .mockResolvedValueOnce(fail('credential store unavailable', 'credential-rejected'))
      .mockResolvedValueOnce(ok({}))
    const { mutate } = await mountSection({ set })
    const dialog = openCustomChannel()
    fillCustomChannel(dialog, 'Acme', 'sk-acme')
    fireEvent.click(within(dialog).getByRole('button', { name: en.create }))
    expect(await within(dialog).findByText('credential store unavailable')).toBeTruthy()
    expect(mutate).toHaveBeenCalledOnce()
    expect(within(dialog).getByRole<HTMLInputElement>('textbox', { name: en.channelName }).disabled).toBe(true)
    expect(within(dialog).getByLabelText<HTMLInputElement>(en.keyInput).disabled).toBe(false)
    expect(document.activeElement).toBe(within(dialog).getByLabelText(en.keyInput))
    expect(within(dialog).queryByRole('button', { name: en.create })).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: en.retry }))
    await waitFor(() => { expect(set).toHaveBeenCalledTimes(2) })
    expect(mutate).toHaveBeenCalledOnce()
    const request = mutate.mock.calls[0]?.[0] as { ops: Array<{ path: string[] }> }
    const route = request.ops[0]?.path[1]
    if (route === undefined) throw new Error('created route is missing')
    expect(set).toHaveBeenLastCalledWith({ ref: deriveKeyRef(route), value: 'sk-acme' })
  })

  it('leaves the custom modal open when settings rejects creation and never stores the key', async () => {
    const { set } = await mountSection({
      mutate: vi.fn(() => Promise.resolve(fail('llm-pi-ai: rejected custom route'))),
    })
    const dialog = openCustomChannel()
    fillCustomChannel(dialog, 'Acme', 'sk-acme')
    fireEvent.click(within(dialog).getByRole('button', { name: en.create }))
    expect(await within(dialog).findByText(/rejected custom route/)).toBeTruthy()
    expect(set).not.toHaveBeenCalled()
  })

  it('renders the card without the stored-key hint when the credential probe rejects', async () => {
    // The probe is a placeholder hint, not a precondition: an escaping
    // rejection would surface in the browser as an unhandled rejection.
    const { face } = scriptedFace()
    face.credentials.describe = vi.fn(() => Promise.reject(new Error('connection lost')))
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      const controller = new ModelsSettingsStore(face as unknown as WireFace, settingsSchema, new SettingsDescribeMirror(face as never))
      await controller.load()
      render(<ModelsSection
        controller={controller}
        useSnapshot={bindSnapshotSelector(controller.store)}
        api={face as never}
        schema={settingsSchema}
        t={t}
      />)
      const key = await screen.findByLabelText<HTMLInputElement>(en.keyInput)
      expect(key.placeholder).toBe(en.keyPlaceholder)
      await new Promise(resolve => setTimeout(resolve, 10))
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })

  it('tells the user to reopen when another writer moved the namespace first', async () => {
    // The stale-draft overwrite: two tabs open the same card, the other saves,
    // and this one must be refused rather than replay its opening snapshot.
    const { set } = await mountDeepSeekCard({
      mutate: vi.fn(() => Promise.resolve(fail('changed since it was read', 'settings-conflict'))),
    })
    openAdvanced()
    const url = screen.getByLabelText<HTMLInputElement>(en.baseUrl)
    fireEvent.change(url, { target: { value: 'https://mine' } })
    // 渠道详情没有保存按钮：失焦即提交，revision 冲突的诊断留在详情里。
    fireEvent.blur(url)
    await screen.findByText(en.conflict)
    expect(set).not.toHaveBeenCalled()
  })

  it('keeps the card usable when the write rejects instead of answering', async () => {
    // A transport failure (disconnect, or the 403 a non-loopback browser now
    // gets on the whole configuration plane) rejects rather than returning a
    // failed envelope: without a catch the card would stay busy forever.
    await mountDeepSeekCard({ mutate: vi.fn(() => Promise.reject(new Error('connection lost'))) })
    openAdvanced()
    const url = screen.getByLabelText<HTMLInputElement>(en.baseUrl)
    fireEvent.change(url, { target: { value: 'https://next' } })
    fireEvent.blur(url)
    await screen.findByText('connection lost')
    // Not stuck in a pending write: the finally cleared busy, so fields are live again.
    expect(url.disabled).toBe(false)
    expect(url.value).toBe('https://next')
  })

  it('surfaces a shadowed credential write on the card', async () => {
    await mountFirstRun({
      set: vi.fn(() => Promise.resolve(fail('credentials: DEEPSEEK_API_KEY is shadowed by the read-only environment', 'credential-rejected'))),
    })
    const key = screen.getByLabelText<HTMLInputElement>(en.keyInput)
    fireEvent.change(key, { target: { value: 'sk-live' } })
    // 渠道详情没有保存按钮：密钥在失焦时写入，被拒的诊断留在详情里。
    fireEvent.blur(key)
    await screen.findByText(/shadowed by the read-only environment/)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('locks the key input when the launch environment provides the credential', async () => {
    const { face } = await mountSection()
    face.credentials.describe.mockImplementation((payload: { refs: string[] }) => Promise.resolve(ok({
      credentials: Object.fromEntries(payload.refs.map(ref => [ref, {
        configured: ref === 'OPENAI_API_KEY', source: 'env', writable: false,
      }])),
    })))
    selectChannel('openai')
    const editorKey = await screen.findByLabelText<HTMLInputElement>(en.keyInput)
    await waitFor(() => { expect(editorKey.placeholder).toBe(en.keyEnvLocked) })
    expect(editorKey.disabled).toBe(true)
  })

  it('keeps a failed credential describe silent and the input usable', async () => {
    const { face, set } = await mountSection()
    face.credentials.describe.mockImplementation(() => Promise.resolve(fail('down', 'internal')) as never)
    selectChannel('openai')
    const editorKey = await screen.findByLabelText<HTMLInputElement>(en.keyInput)
    expect(editorKey.placeholder).toBe(en.keyPlaceholderNative)
    fireEvent.change(editorKey, { target: { value: 'sk-live' } })
    // 渠道详情没有保存按钮：密钥在失焦时写入。
    fireEvent.blur(editorKey)
    await waitFor(() => { expect(set).toHaveBeenCalledTimes(1) })
  })

  it('requires confirmation before removing a user-added provider', async () => {
    const { replace, mutate, unset } = await mountSection()
    selectChannel('openai')
    removeChannel('openai')
    const dialog = screen.getByRole('dialog', { name: openaiCopy(en.deleteTitle) })
    expect(dialog.textContent).toContain(openaiCopy(en.deleteDescriptionWithCredential))
    expect(within(dialog).getByRole('button', { name: en.cancel })).toBeTruthy()
    expect(unset).not.toHaveBeenCalled()
    expect(mutate).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: en.cancel }))
    expect(screen.queryByRole('dialog', { name: openaiCopy(en.deleteTitle) })).toBeNull()
    expect(mutate).not.toHaveBeenCalled()

    selectChannel('openai')
    removeChannel('openai')
    fireEvent.click(within(screen.getByRole('dialog', { name: openaiCopy(en.deleteTitle) }))
      .getByRole('button', { name: en.close }))
    expect(screen.queryByRole('dialog', { name: openaiCopy(en.deleteTitle) })).toBeNull()
    expect(mutate).not.toHaveBeenCalled()

    selectChannel('openai')
    removeChannel('openai')
    fireEvent.click(within(screen.getByRole('dialog', { name: openaiCopy(en.deleteTitle) }))
      .getByRole('button', { name: openaiCopy(en.deleteConfirm) }))
    await waitFor(() => { expect(unset).toHaveBeenCalledWith({ ref: 'OPENAI_API_KEY' }) })
    await waitFor(() => { expect(mutate).toHaveBeenCalledTimes(1) })
    expect(unset.mock.invocationCallOrder[0]).toBeLessThan(mutate.mock.invocationCallOrder[0] as number)
    expect(screen.queryByRole('dialog', { name: openaiCopy(en.deleteTitle) })).toBeNull()
    expect(replace).not.toHaveBeenCalled()
    expect(mutate.mock.calls[0]?.[0]).toEqual({
      ns: 'llm-pi-ai',
      ops: [{ op: 'unset', path: ['providers', 'openai'] }],
    })
  })

  it('keeps the destructive action in the same action row as cancel and apply', async () => {
    await mountSection()
    selectChannel('openai')
    const rail = screen.getByRole('complementary', { name: en.provider })
    // 删除入口属于渠道列表的那一行，详情里不再有底部操作区。
    const remove = within(rail).getByRole('button', { name: `${en.remove} openai` })
    expect(remove.closest('main')).toBeNull()
    expect(screen.queryByRole('button', { name: en.apply })).toBeNull()
    expect(screen.queryByRole('button', { name: en.cancel })).toBeNull()
    expect(screen.getAllByRole('button', { name: `${en.remove} openai` })).toHaveLength(1)
  })

  it('clears the saved notice after removing that same provider', async () => {
    const { mutate } = await mountSection()
    selectChannel('openai')
    const url = screen.getByLabelText<HTMLInputElement>(en.baseUrl)
    fireEvent.change(url, { target: { value: 'https://changed' } })
    // 渠道详情没有保存按钮：地址失焦即写，也不产生「已保存」提示。
    fireEvent.blur(url)
    await waitFor(() => { expect(mutate).toHaveBeenCalledOnce() })
    expect(screen.queryByRole('status')).toBeNull()
    removeChannel('openai')
    fireEvent.click(within(screen.getByRole('dialog', { name: openaiCopy(en.deleteTitle) }))
      .getByRole('button', { name: openaiCopy(en.deleteConfirm) }))
    await waitFor(() => { expect(mutate).toHaveBeenCalledTimes(2) })
    await waitFor(() => { expect(screen.queryByRole('status')).toBeNull() })
  })

  it('blocks duplicate deletion while the confirmed removal is pending', async () => {
    let resolveRemoval!: (response: RpcResponse<SettingsNamespaceView>) => void
    const mutate = vi.fn(() => new Promise<RpcResponse<SettingsNamespaceView>>((resolve) => {
      resolveRemoval = resolve
    }))
    await mountSection({ mutate })
    selectChannel('openai')
    removeChannel('openai')
    const dialog = screen.getByRole('dialog', { name: openaiCopy(en.deleteTitle) })
    const confirm = within(dialog).getByRole<HTMLButtonElement>('button', { name: openaiCopy(en.deleteConfirm) })
    fireEvent.click(confirm)
    fireEvent.click(confirm)
    await waitFor(() => { expect(mutate).toHaveBeenCalledOnce() })
    expect(confirm.disabled).toBe(true)
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: en.cancel }).disabled).toBe(true)
    expect(within(dialog).getByRole('button', { name: openaiCopy(en.deleteConfirm) })).toBe(confirm)
    fireEvent.click(within(dialog).getByRole('button', { name: en.close }))
    expect(screen.getByRole('dialog', { name: openaiCopy(en.deleteTitle) })).toBe(dialog)
    expect(mutate).toHaveBeenCalledOnce()
    await act(async () => { resolveRemoval(ok(wireNamespaces()[2]!)) })
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: openaiCopy(en.deleteTitle) })).toBeNull()
    })
  })

  it('renders the load failure with a retry control', async () => {
    const face = scriptedFace()
    face.face.llm.providers = vi.fn(() => Promise.resolve(fail('directory down', 'internal'))) as never
    const controller = new ModelsSettingsStore(
      face.face as unknown as WireFace, settingsSchema, new SettingsDescribeMirror(face.face as never))
    await controller.load()
    render(<ModelsSection
      controller={controller}
      useSnapshot={bindSnapshotSelector(controller.store)}
      api={face.face as never}
      schema={settingsSchema}
      t={t}
    />)
    expect(screen.getByText(/directory down/)).toBeTruthy()
    fireEvent.click(screen.getByText(en.retry))
    await waitFor(() => { expect(screen.queryByText(/directory down/)).toBeNull() })
  })

  it('keeps loaded channel details visible through a failed refresh and retries from its alert', async () => {
    const { controller, face, view, injected } = await mountSection()
    selectChannel('openai')
    const url = screen.getByRole<HTMLInputElement>('textbox', { name: en.baseUrl })
    fireEvent.change(url, { target: { value: 'https://unsaved.test' } })
    face.llm.providers.mockResolvedValueOnce(fail('directory refresh unavailable') as never)
    await act(async () => { await controller.load() })
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('directory refresh unavailable')
    expect(screen.getByRole('main', { name: 'openai' })).toBeTruthy()
    // 目录刷新失败时详情仍保留未失焦的草稿；状态不是 ready，字段不可写。
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: en.baseUrl }).value).toBe('https://unsaved.test')
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: en.baseUrl }).disabled).toBe(true)

    view.rerender(<ModelsSection {...injected} hideHeader />)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('main', { name: 'openai' })).toBeTruthy()
    view.rerender(<ModelsSection {...injected} />)
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: en.retry }))
    await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
    const restored = screen.getByRole<HTMLInputElement>('textbox', { name: en.baseUrl })
    expect(restored.value).toBe('https://unsaved.test')
    expect(restored.disabled).toBe(false)
    expect(face.settings.describe).toHaveBeenCalledTimes(2)
  })

  it('shows the read-only notice and disables mutations for a read-only provider', async () => {
    const { face } = await mountSection()
    face.settings.describe.mockImplementation(() => Promise.resolve(ok({
      writable: false,
      hasDocument: false,
      namespaces: wireNamespaces(),
    })))
    const controller = new ModelsSettingsStore(face as unknown as WireFace, settingsSchema, new SettingsDescribeMirror(face as never))
    await controller.load()
    cleanup()
    render(<ModelsSection
      controller={controller}
      useSnapshot={bindSnapshotSelector(controller.store)}
      api={face as never}
      schema={settingsSchema}
      t={t}
    />)
    expect(screen.getByText(en.readOnly)).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.add }).disabled).toBe(true)
    selectChannel('openai')
    const rail = screen.getByRole('complementary', { name: en.provider })
    expect(within(rail).getByRole<HTMLButtonElement>('button', { name: `${en.remove} openai` }).disabled).toBe(true)
  })

  it('keeps a selected detail visible and holds an unblurred draft without writing', async () => {
    const { update, mutate } = await mountSection()
    selectChannel('openai')
    const url = screen.getByLabelText<HTMLInputElement>(en.baseUrl)
    fireEvent.change(url, { target: { value: 'https://draft-only' } })
    // 渠道详情没有取消按钮：未失焦的键入只是草稿，不产生任何写入。
    expect(screen.getByRole('main', { name: 'openai' })).toBeTruthy()
    expect(url.value).toBe('https://draft-only')
    expect(update).not.toHaveBeenCalled()
    expect(mutate).not.toHaveBeenCalled()
    // 失焦才落盘。
    fireEvent.blur(url)
    await waitFor(() => { expect(mutate).toHaveBeenCalledOnce() })
    expect(mutate.mock.calls[0]?.[0]).toEqual({
      ns: 'llm-pi-ai',
      ops: [{ op: 'set', path: ['providers', 'openai', 'baseURL'], value: 'https://draft-only' }],
      expectedRevision: 0,
    })
  })

  it('keeps the selected channel draft and returns focus after modal dismissal', async () => {
    const { mutate } = await mountSection()
    selectChannel('openai')
    const url = screen.getByRole<HTMLInputElement>('textbox', { name: en.baseUrl })
    fireEvent.change(url, { target: { value: 'https://unsaved.test' } })
    const trigger = within(screen.getByRole('complementary', { name: en.provider }))
      .getByRole<HTMLButtonElement>('button', { name: en.add })
    trigger.focus()
    let dialog = openCustomChannel()
    fillCustomChannel(dialog, 'Discard')
    fireEvent.click(within(dialog).getByRole('button', { name: en.cancel }))
    expect(screen.queryByRole('dialog', { name: en.add })).toBeNull()
    expect(document.activeElement).toBe(trigger)
    expect(screen.getByRole('main', { name: 'openai' })).toBeTruthy()
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: en.baseUrl }).value).toBe('https://unsaved.test')
    dialog = openCustomChannel()
    expect(within(dialog).getByRole<HTMLInputElement>('textbox', { name: en.channelName }).value).toBe('')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: en.add })).toBeNull()
    expect(document.activeElement).toBe(trigger)
    dialog = openCustomChannel()
    fireEvent.click(dialog.previousElementSibling as Element)
    expect(screen.queryByRole('dialog', { name: en.add })).toBeNull()
    expect(document.activeElement).toBe(trigger)
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: en.baseUrl }).value).toBe('https://unsaved.test')
    expect(mutate).not.toHaveBeenCalled()
  })

  it('keeps custom creation available when every installed route is configured', async () => {
    const scripted = scriptedFace()
    scripted.face.llm.providers.mockResolvedValue(ok({ providers: [
      { provider: 'deepseek-official', displayName: 'DeepSeek', settingsNs: 'llm-deepseek', settingsPath: [], active: true },
      { provider: 'openai', displayName: 'openai', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'openai'], active: true },
    ] }))
    await mountFace(scripted)
    const dialog = openCustomChannel()
    expect(within(dialog).getByRole('textbox', { name: en.channelName })).toBeTruthy()
    expect(within(dialog).queryByRole('button', { name: 'anthropic' })).toBeNull()
  })

  it('closes only the nested model settings when Escape is pressed over a custom draft', async () => {
    const { mutate, set } = await mountSection()
    const dialog = openCustomChannel()
    fillCustomChannel(dialog)
    fireEvent.click(within(dialog).getByRole('button', { name: `${en.modelAdvanced} 1` }))
    expect(screen.getByRole('dialog', { name: `${en.modelAdvanced} 1` })).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: `${en.modelAdvanced} 1` })).toBeNull()
    expect(screen.getByRole('dialog', { name: en.add })).toBe(dialog)
    expect(within(dialog).getByRole<HTMLInputElement>('textbox', { name: `${en.modelId} 1` }).value).toBe('acme-chat')
    expect(mutate).not.toHaveBeenCalled()
    expect(set).not.toHaveBeenCalled()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: en.add })).toBeNull()
  })

  it('preserves the custom draft when a higher-priority app modal receives Escape', async () => {
    const { mutate, set } = await mountSection()
    const dialog = openCustomChannel()
    fillCustomChannel(dialog)
    const onClose = vi.fn()
    const appDialog = render(<Modal open trapFocus title="Application confirmation" onClose={onClose}>
      <button type="button">Keep editing</button>
    </Modal>)
    const confirmation = screen.getByRole('dialog', { name: 'Application confirmation' })
    within(confirmation).getByRole('button', { name: 'Keep editing' }).focus()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()
    expect(screen.getByRole('dialog', { name: en.add })).toBe(dialog)
    expect(within(dialog).getByRole<HTMLInputElement>('textbox', { name: `${en.modelId} 1` }).value).toBe('acme-chat')
    expect(mutate).not.toHaveBeenCalled()
    expect(set).not.toHaveBeenCalled()

    appDialog.rerender(<Modal open={false} title="Application confirmation" onClose={onClose} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: en.add })).toBeNull()
    expect(onClose).toHaveBeenCalledOnce()
    expect(mutate).not.toHaveBeenCalled()
    expect(set).not.toHaveBeenCalled()
  })

  it('retains a cancellable custom draft when its adapter namespace disappears during refresh', async () => {
    let namespaces = wireNamespaces()
    const { controller, mirror, mutate, set } = await mountSection({ namespaces: () => namespaces })
    const dialog = openCustomChannel()
    fireEvent.change(within(dialog).getByRole('textbox', { name: en.channelName }), { target: { value: 'Draft' } })
    namespaces = namespaces.filter(view => view.ns !== 'llm-pi-ai')
    await act(async () => { await mirror.refresh(); await controller.load() })
    expect(screen.getByRole('dialog', { name: en.add })).toBe(dialog)
    expect(within(dialog).getByRole<HTMLInputElement>('textbox', { name: en.channelName }).value).toBe('Draft')
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: en.customNext }).disabled).toBe(true)
    fireEvent.click(within(dialog).getByRole('button', { name: en.cancel }))
    expect(screen.queryByRole('dialog', { name: en.add })).toBeNull()
    const rail = screen.getByRole('complementary', { name: en.provider })
    expect(within(rail).getByRole<HTMLButtonElement>('button', { name: en.add }).disabled).toBe(true)
    expect(mutate).not.toHaveBeenCalled()
    expect(set).not.toHaveBeenCalled()
  })

  it('disables the add action when no installed or custom route can be added', async () => {
    const scripted = scriptedFace({ namespaces: () => [wireNamespaces()[0]!] })
    scripted.face.llm.providers.mockResolvedValue(ok({ providers: [
      { provider: 'deepseek-official', displayName: 'DeepSeek', settingsNs: 'llm-deepseek', settingsPath: [], active: true },
    ] }))
    await mountFace(scripted)
    const rail = screen.getByRole('complementary', { name: en.provider })
    const add = within(rail).getByRole<HTMLButtonElement>('button', { name: en.add })
    expect(add.disabled).toBe(true)
    fireEvent.click(add)
    expect(screen.queryByRole('dialog', { name: en.add })).toBeNull()
  })

  it('opens the custom form above onboarding on a narrow viewport', async () => {
    const { view, injected } = await mountFirstRun()
    const oldWidth = window.innerWidth
    try {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 })
      fireEvent(window, new Event('resize'))
      view.rerender(<div role="dialog" aria-label={en.onboardingTitle}>
        <ModelsSection {...injected} hideHeader />
      </div>)
      const dialog = openCustomChannel()
      expect(screen.getByRole('dialog', { name: en.onboardingTitle })).toBeTruthy()
      expect(within(dialog).getByRole('textbox', { name: en.channelName })).toBeTruthy()
      fireEvent.click(within(dialog).getByRole('button', { name: en.cancel }))
      expect(screen.queryByRole('dialog', { name: en.add })).toBeNull()
      expect(screen.getByRole('dialog', { name: en.onboardingTitle })).toBeTruthy()
      expect(screen.getByRole('main', { name: 'DeepSeek' })).toBeTruthy()
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: oldWidth })
      fireEvent(window, new Event('resize'))
    }
  })

  it('loads on first render of an idle controller', async () => {
    const { face } = scriptedFace()
    const controller = new ModelsSettingsStore(face as unknown as WireFace, settingsSchema, new SettingsDescribeMirror(face as never))
    render(<ModelsSection
      controller={controller}
      useSnapshot={bindSnapshotSelector(controller.store)}
      api={face as never}
      schema={settingsSchema}
      t={t}
    />)
    await screen.findByRole('main', { name: 'DeepSeek' })
  })

  it('removes by unsetting the profile path, never by rebuilding the section', async () => {
    // The page only needs to name the profile path; rebuilding the section
    // would widen the write for no benefit.
    const { face, mutate, replace, controller } = await mountSection()
    await removeProviderProfile(
      face as unknown as Parameters<typeof removeProviderProfile>[0],
      controller,
      { settingsNs: 'llm-plain', settingsPath: ['ghost-profile'] },
    )
    expect(mutate.mock.calls[0]?.[0]).toEqual({
      ns: 'llm-plain',
      ops: [{ op: 'unset', path: ['ghost-profile'] }],
    })
    expect(replace).not.toHaveBeenCalled()
  })

  it('keeps the snapshot untouched and reports the message when a removal write is refused', async () => {
    const { face, controller } = await mountSection({
      mutate: vi.fn(() => Promise.resolve(fail('read-only'))),
    })
    const before = controller.store.getSnapshot().rows
    const failure = await removeProviderProfile(
      face as unknown as Parameters<typeof removeProviderProfile>[0],
      controller,
      { settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'openai'] },
    )
    expect(failure).toBe('read-only')
    expect(controller.store.getSnapshot().rows).toBe(before)
  })

  it('keeps a failed identified deletion recoverable in its confirmation dialog', async () => {
    const mutate = vi.fn()
      .mockResolvedValueOnce(fail('the host refused'))
      .mockResolvedValueOnce(ok(wireNamespaces()[2]!))
    const { unset } = await mountSection({ mutate })
    selectChannel('openai')
    removeChannel('openai')
    const dialog = screen.getByRole('dialog', { name: openaiCopy(en.deleteTitle) })
    const confirm = within(dialog).getByRole('button', { name: openaiCopy(en.deleteConfirm) })
    fireEvent.click(confirm)
    await within(dialog).findByText('the host refused')
    expect(screen.getByRole('dialog', { name: openaiCopy(en.deleteTitle) })).toBe(dialog)
    expect(unset).toHaveBeenCalledOnce()
    expect(mutate).toHaveBeenCalledOnce()

    fireEvent.click(confirm)
    await waitFor(() => { expect(unset).toHaveBeenCalledTimes(2) })
    await waitFor(() => { expect(mutate).toHaveBeenCalledTimes(2) })
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: openaiCopy(en.deleteTitle) })).toBeNull()
    })
  })

  it('retains credentials that are not identified as page-managed', async () => {
    const { unset, mutate } = await mountSection()
    const target = { provider: 'zombie', displayName: 'zombie' }
    selectChannel('zombie')
    removeChannel('zombie')
    const dialog = screen.getByRole('dialog', { name: providerCopy(en.deleteTitle, target) })
    expect(dialog.textContent).toContain(providerCopy(en.deleteDescription, target))
    fireEvent.click(within(dialog).getByRole('button', { name: providerCopy(en.deleteConfirm, target) }))
    await waitFor(() => { expect(mutate).toHaveBeenCalledOnce() })
    expect(unset).not.toHaveBeenCalled()
    expect(mutate.mock.calls[0]?.[0]).toEqual({
      ns: 'llm-pi-ai',
      ops: [{ op: 'unset', path: ['providers', 'zombie'] }],
    })
  })

  it('does not remove provider settings when its managed credential removal is refused', async () => {
    const { face, controller, mutate } = await mountSection({
      unset: vi.fn(() => Promise.resolve(fail('credential is read-only', 'credential-rejected'))),
    })
    const failure = await removeProviderProfile(
      face as unknown as Parameters<typeof removeProviderProfile>[0],
      controller,
      {
        settingsNs: 'llm-pi-ai',
        settingsPath: ['providers', 'openai'],
        credentialRef: 'OPENAI_API_KEY',
      },
    )
    expect(failure).toBe('credential is read-only')
    expect(mutate).not.toHaveBeenCalled()
  })

  it('reports a transport rejection instead of failing the removal silently', async () => {
    const { face, controller } = await mountSection({
      mutate: vi.fn(() => Promise.reject(new Error('connection lost'))),
    })
    const failure = await removeProviderProfile(
      face as unknown as Parameters<typeof removeProviderProfile>[0],
      controller,
      { settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'openai'] },
    )
    expect(failure).toBe('connection lost')
  })
})

describe('apiKeyFailure', () => {
  it('treats a blank field as no failure — it means keep the stored key', () => {
    expect(apiKeyFailure('')).toBeUndefined()
  })

  it.each([
    ['a printable-ASCII key', 'sk-0123456789'],
    ['a padded key, which the caller trims', '  sk-abc  '],
    ['the printable-ASCII boundary characters', '!~'],
    ['a hyphenated key carrying an equals sign', 'sk-ABC=xyz'],
    ['an all-upper-case key ending in base64 padding', 'ABCD=='],
    ['an all-upper-case key ending in one padding character', 'MNOPQRST='],
  ])('accepts %s', (_label, draft) => {
    expect(apiKeyFailure(draft)).toBeUndefined()
  })

  it.each([
    ['spaces', '   '],
    ['a tab', '\t'],
  ])('fails a field holding only %s instead of silently dropping it', (_label, draft) => {
    expect(apiKeyFailure(draft)).toBe('keyBlank')
  })

  it.each([
    ['an emoji', 'sk-\u{1F600}'],
    ['CJK text', 'sk-你好'],
    ['full-width punctuation', 'sk-abc，'],
    ['an interior space', 'sk-abc def'],
    ['a C0 control character', 'sk-abc\x01'],
    ['a latin-1 character', 'sk-café'],
  ])('fails %s as illegal characters', (_label, draft) => {
    expect(apiKeyFailure(draft)).toBe('keyIllegalCharacters')
  })

  it.each([
    ['a pasted environment line', 'DEEPSEEK_API_KEY=sk-abc'],
    ['double quotes', '"sk-abc"'],
    ['single quotes', '\'sk-abc\''],
    ['backticks', '`sk-abc`'],
  ])('fails %s as a format failure', (_label, draft) => {
    expect(apiKeyFailure(draft)).toBe('keyIllegalCharacters')
  })

  it('needs a matching closing quote before it calls a value wrapped', () => {
    // A lone quote and an unbalanced one are legal printable ASCII, so the
    // heuristic leaves them alone rather than guessing at a paste error.
    expect(apiKeyFailure('"')).toBeUndefined()
    expect(apiKeyFailure('"a')).toBeUndefined()
  })
})
