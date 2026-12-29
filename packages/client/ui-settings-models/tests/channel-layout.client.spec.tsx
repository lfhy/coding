// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Schema from '@deepseek-ai/schemastery'
import type { SettingsNamespaceView } from 'coding-api-remotes/client'
import { bindSnapshotSelector } from 'coding-client-test-runtime'
import { SettingsDescribeMirror } from 'coding-client-ui-settings/src/client/settings-mirror.ts'
import { ModelsSection } from '../src/client/ModelsSection.tsx'
import { deriveKeyRef, ModelsSettingsStore } from '../src/client/store.ts'
import { en } from '../src/client/locales.ts'
import { settingsSchema } from './settings-schema.client.ts'

afterEach(cleanup)

/** Fixture 层明确是可按路径编辑的对象；wire 契约故意将它们公开为 unknown。 */
type EditableNamespace = Omit<SettingsNamespaceView, 'value' | 'user'> & {
  value: Record<string, unknown>
  user: Record<string, unknown>
}

async function mount(options: {
  dormantConfigured?: boolean
  failCustomCredentialOnce?: boolean
  customWriteGate?: Promise<void>
  catalogWriteGate?: Promise<void>
} = {}) {
  const profiles = {
    ready: { apiKeyEnv: 'READY_API_KEY', baseURL: 'https://ready.test',
      ...options.catalogWriteGate === undefined ? {} : {
        models: [{ id: 'kimi-k3.2-flash', name: 'Kimi' }, { id: 'other', name: 'Other' }],
      },
    },
    ...options.dormantConfigured === true ? { dormant: { apiKeyEnv: 'DORMANT_API_KEY', baseURL: 'https://dormant.test' } } : {},
  }
  let namespace: EditableNamespace = {
    ns: 'llm-pi-ai',
    schema: JSON.parse(JSON.stringify(Schema.object({ providers: Schema.dict(Schema.object({
      apiKeyEnv: Schema.string().role('credential-ref'),
      baseURL: Schema.string(),
      api: Schema.union(['openai-completions']),
      models: Schema.array(Schema.object({ id: Schema.string().required() })),
    })) }).toJSON())) as unknown,
    value: { providers: profiles },
    user: { providers: profiles },
    revision: 2, applies: 'live' as const, secrets: [],
  }
  const stored = new Set(['READY_API_KEY'])
  const mutate = vi.fn(async (request: { expectedRevision?: number; ops: { op: 'set' | 'unset'; path: string[]; value?: unknown }[] }) => {
    if (request.ops.some(op => op.op === 'set' && op.path.length === 2 && op.path[0] === 'providers'
      && op.path[1]?.startsWith('channel-'))) await options.customWriteGate
    if (request.ops.some(op => op.path.at(-1) === 'models')) await options.catalogWriteGate
    if (request.expectedRevision !== namespace.revision) {
      return { result: { ok: false, error: { code: 'settings-conflict', message: 'stale revision' } } }
    }
    let user = namespace.user
    let value = namespace.value
    for (const op of request.ops) {
      user = op.op === 'set' ? settingsSchema.setPath(user, op.path, op.value) : settingsSchema.deletePath(user, op.path)
      value = op.op === 'set' ? settingsSchema.setPath(value, op.path, op.value) : settingsSchema.deletePath(value, op.path)
    }
    namespace = { ...namespace, revision: namespace.revision + 1, user, value }
    return { result: { ok: true, value: namespace } }
  })
  let rejectCustomKey = options.failCustomCredentialOnce === true
  const set = vi.fn(async (request: { ref: string }) => {
    if (request.ref.startsWith('CHANNEL_') && rejectCustomKey) {
      rejectCustomKey = false
      return { result: { ok: false, error: { code: 'credential-rejected', message: 'credential store unavailable' } } }
    }
    stored.add(request.ref)
    return { result: { ok: true, value: {} } }
  })
  const api = {
    llm: { providers: vi.fn(async () => ({ result: { ok: true, value: { providers: [
      { provider: 'ready', displayName: 'Ready', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'ready'], active: true },
      { provider: 'dormant', displayName: 'Dormant', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'dormant'], active: false },
      { provider: 'reserve', displayName: 'Reserve', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'reserve'], active: false },
      ...Object.entries(namespace.value.providers as Record<string, { displayName?: string }>)
        .filter(([provider]) => !['ready', 'dormant', 'reserve'].includes(provider))
        .map(([provider, profile]) => ({
          provider, displayName: profile.displayName ?? provider, settingsNs: 'llm-pi-ai',
          settingsPath: ['providers', provider], active: true,
        })),
    ] } } })) },
    settings: { describe: vi.fn(async () => ({ result: { ok: true, value: {
      writable: true, hasDocument: true, namespaces: [namespace],
    } } })), mutate },
    credentials: {
      describe: vi.fn(async (request: { refs: string[] }) => ({ result: { ok: true, value: { credentials:
        Object.fromEntries(request.refs.map(ref => [ref, { configured: stored.has(ref), writable: true }])) } } })),
      set,
    },
  }
  const controller = new ModelsSettingsStore(api as never, settingsSchema, new SettingsDescribeMirror(api as never))
  await controller.load()
  render(<ModelsSection controller={controller} useSnapshot={bindSnapshotSelector(controller.store)}
    api={api as never} schema={settingsSchema} t={key => en[key]} />)
  return {
    api, controller, mutate, set,
    externallySetBaseUrl: async (url: string) => {
      const path = ['providers', 'ready', 'baseURL']
      namespace = {
        ...namespace,
        revision: namespace.revision + 1,
        value: settingsSchema.setPath(namespace.value, path, url),
        user: settingsSchema.setPath(namespace.user, path, url),
      }
      controller.acceptSettingsView(namespace)
      await controller.load()
    },
  }
}

describe('channel settings layout', () => {
  async function submitCustomChannel(key = ''): Promise<HTMLElement> {
    const rail = screen.getByRole('complementary', { name: en.provider })
    fireEvent.click(within(rail).getByRole('button', { name: en.add }))
    const dialog = screen.getByRole('dialog', { name: en.add })
    fireEvent.change(within(dialog).getByRole('textbox', { name: en.channelName }), { target: { value: 'Acme' } })
    fireEvent.change(within(dialog).getByRole('textbox', { name: en.baseUrl }), { target: { value: 'https://acme.test/v1' } })
    if (key !== '') fireEvent.change(within(dialog).getByLabelText(en.keyInput), { target: { value: key } })
    fireEvent.click(within(dialog).getByRole('button', { name: en.customNext }))
    fireEvent.click(within(dialog).getByRole('button', { name: en.addModel }))
    fireEvent.change(within(dialog).getByRole('textbox', { name: `${en.modelId} 1` }), { target: { value: 'acme-chat' } })
    fireEvent.click(within(dialog).getByRole('button', { name: en.create }))
    return dialog
  }

  it('lists configured channels but never offers dormant built-in routes for addition', async () => {
    const { mutate } = await mount()
    const rail = screen.getByRole('complementary', { name: en.provider })
    expect(within(rail).getByRole('button', { name: 'Ready' }).getAttribute('aria-current')).toBe('true')
    expect(within(rail).queryByRole('button', { name: 'Dormant' })).toBeNull()
    expect(within(rail).queryByRole('button', { name: 'Reserve' })).toBeNull()
    expect(screen.getByRole('textbox', { name: en.baseUrl })).toBeTruthy()
    // 详情常显端点与模型目录；出站和渠道级 UA 收在默认收起的高级设置里。
    expect(document.querySelector('details')?.hasAttribute('open')).toBe(false)
    expect(document.body.textContent).toContain(en.advancedSettings)

    fireEvent.change(within(rail).getByRole('textbox', { name: en.searchProviders }), { target: { value: 'Dormant' } })
    expect(within(rail).queryByRole('button', { name: 'Ready' })).toBeNull()
    expect(within(rail).queryByRole('button', { name: 'Dormant' })).toBeNull()
    fireEvent.change(within(rail).getByRole('textbox', { name: en.searchProviders }), { target: { value: '' } })
    fireEvent.click(within(rail).getByRole('button', { name: en.add }))
    const dialog = screen.getByRole('dialog', { name: en.add })
    expect(within(dialog).getByRole('textbox', { name: en.channelName })).toBeTruthy()
    expect(within(dialog).queryByRole('textbox', { name: 'Provider ID' })).toBeNull()
    expect(within(dialog).queryByRole('button', { name: 'Dormant' })).toBeNull()
    expect(within(dialog).queryByRole('button', { name: /Reserve/ })).toBeNull()
    expect(within(dialog).queryByRole('textbox', { name: en.searchProviders })).toBeNull()
    expect(mutate).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: en.cancel }))
    expect(screen.queryByRole('dialog', { name: en.add })).toBeNull()
    expect(within(rail).getByRole('button', { name: 'Ready' }).getAttribute('aria-current')).toBe('true')
    expect(within(rail).queryByRole('button', { name: 'Reserve' })).toBeNull()
  })

  it('keeps an instantly saved detail across custom-modal cancellation and channel switches', async () => {
    const { mutate, controller } = await mount({ dormantConfigured: true })
    const rail = screen.getByRole('complementary', { name: en.provider })
    const baseUrl = screen.getByRole('textbox', { name: en.baseUrl })
    fireEvent.change(baseUrl, { target: { value: 'https://ready-next.test' } })
    fireEvent.blur(baseUrl)
    // 渠道详情没有操作区：字段失焦即写，写入后详情不再出现「已保存」提示。
    await waitFor(() => { expect(mutate).toHaveBeenCalledOnce() })
    expect(mutate.mock.calls[0]?.[0].ops).toEqual([
      { op: 'set', path: ['providers', 'ready', 'baseURL'], value: 'https://ready-next.test' },
    ])
    expect(screen.queryByRole('status')).toBeNull()

    fireEvent.click(within(rail).getByRole('button', { name: en.add }))
    const dialog = screen.getByRole('dialog', { name: en.add })
    fireEvent.click(within(dialog).getByRole('button', { name: en.cancel }))
    expect(screen.queryByRole('dialog', { name: en.add })).toBeNull()
    // 取消添加渠道不改动已写入的详情。
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: en.baseUrl }).value).toBe('https://ready-next.test')
    expect(mutate).toHaveBeenCalledOnce()

    fireEvent.click(within(rail).getByRole('button', { name: 'Dormant' }))
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: en.baseUrl }).value).toBe('https://dormant.test')
    // 重新联接目录后回到 Ready：详情读的是刚写入的端点，而不是只留在草稿里的值。
    await controller.load()
    fireEvent.click(within(rail).getByRole('button', { name: 'Ready' }))
    expect(mutate).toHaveBeenCalledOnce()
    await waitFor(() => {
      expect(screen.getByRole<HTMLInputElement>('textbox', { name: en.baseUrl }).value).toBe('https://ready-next.test')
    })
  })

  it('moves between accessible local draft tabs without writing or discarding fields', async () => {
    const { mutate, set } = await mount()
    const rail = screen.getByRole('complementary', { name: en.provider })
    fireEvent.click(within(rail).getByRole('button', { name: en.add }))
    const dialog = screen.getByRole('dialog', { name: en.add })
    const tabs = within(dialog).getByRole('tablist', { name: en.customSteps })
    const infoTab = within(tabs).getByRole<HTMLButtonElement>('tab', { name: en.customChannelInfo })
    const modelsTab = within(tabs).getByRole<HTMLButtonElement>('tab', { name: en.customModelsStep })
    expect(infoTab.getAttribute('aria-selected')).toBe('true')
    expect(infoTab.tabIndex).toBe(0)
    expect(modelsTab.tabIndex).toBe(-1)
    expect(within(dialog).getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(infoTab.id)
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: en.customNext }).disabled).toBe(true)

    fireEvent.change(within(dialog).getByRole('textbox', { name: en.channelName }), { target: { value: 'Draft channel' } })
    fireEvent.change(within(dialog).getByRole('textbox', { name: en.baseUrl }), { target: { value: 'https://draft.test/v1' } })
    fireEvent.change(within(dialog).getByLabelText(en.keyInput), { target: { value: 'sk-draft' } })
    fireEvent.click(within(dialog).getByRole('button', { name: en.customNext }))
    expect(modelsTab.getAttribute('aria-selected')).toBe('true')
    expect(modelsTab.tabIndex).toBe(0)
    expect(infoTab.tabIndex).toBe(-1)
    expect(within(dialog).getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(modelsTab.id)
    expect(within(dialog).queryByRole('textbox', { name: en.channelName })).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: en.addModel }))
    fireEvent.change(within(dialog).getByRole('textbox', { name: `${en.modelId} 1` }), { target: { value: 'draft-chat' } })
    fireEvent.click(within(dialog).getByRole('button', { name: en.customBack }))
    expect(within(dialog).getByRole<HTMLInputElement>('textbox', { name: en.channelName }).value).toBe('Draft channel')
    expect(within(dialog).getByRole<HTMLInputElement>('textbox', { name: en.baseUrl }).value).toBe('https://draft.test/v1')
    expect(within(dialog).getByLabelText<HTMLInputElement>(en.keyInput).value).toBe('sk-draft')

    infoTab.focus()
    fireEvent.keyDown(infoTab, { key: 'ArrowRight' })
    expect(modelsTab.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(modelsTab)
    expect(within(dialog).getByRole<HTMLInputElement>('textbox', { name: `${en.modelId} 1` }).value).toBe('draft-chat')
    fireEvent.keyDown(modelsTab, { key: 'Home' })
    expect(infoTab.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(infoTab)
    fireEvent.keyDown(infoTab, { key: 'End' })
    expect(modelsTab.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(modelsTab)
    expect(mutate).not.toHaveBeenCalled()
    expect(set).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: en.cancel }))
    expect(within(rail).getByRole('button', { name: 'Ready' }).getAttribute('aria-current')).toBe('true')
    expect(screen.getByRole('main', { name: 'Ready' })).toBeTruthy()
    expect(mutate).not.toHaveBeenCalled()
    expect(set).not.toHaveBeenCalled()
  })

  it.each([375, 1280])('selects the generated custom route after clearing a filter at %ipx', async (width) => {
    const oldWidth = window.innerWidth
    try {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
      const { mutate, controller } = await mount()
      const rail = screen.getByRole('complementary', { name: en.provider })
      const search = within(rail).getByRole<HTMLInputElement>('textbox', { name: en.searchProviders })
      fireEvent.change(search, { target: { value: 'Ready' } })
      await submitCustomChannel()
      await waitFor(() => { expect(screen.queryByRole('dialog', { name: en.add })).toBeNull() })
      expect(search.value).toBe('')
      expect(within(rail).getByRole('button', { name: 'Acme' }).getAttribute('aria-current')).toBe('true')
      expect(screen.getByRole('main', { name: 'Acme' })).toBeTruthy()
      // 详情的第一个可编辑字段现在是端点，创建后焦点落在那里。
      expect(document.activeElement).toBe(screen.getByLabelText(en.baseUrl))
      expect(mutate).toHaveBeenCalledOnce()
      const route = mutate.mock.calls[0]?.[0].ops[0]?.path[1]
      expect(route).toMatch(/^channel-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/)
      expect(mutate.mock.calls[0]?.[0].ops[0]?.path).toEqual(['providers', route])
      expect(controller.store.getSnapshot().rows.find(row => row.entry.provider === route)?.entry.displayName).toBe('Acme')
      fireEvent.click(screen.getByRole('button', { name: en.provider }))
      expect(within(rail).getByRole('button', { name: 'Acme' }).getAttribute('aria-current')).toBe('true')
      expect(search.value).toBe('')
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: oldWidth })
      fireEvent(window, new Event('resize'))
    }
  })

  it('keeps focus inside the modal while the create action is pending and disabled', async () => {
    let release!: () => void
    const customWriteGate = new Promise<void>((resolve) => { release = resolve })
    const { mutate } = await mount({ customWriteGate })
    const dialog = await submitCustomChannel()
    const create = within(dialog).getByRole<HTMLButtonElement>('button', { name: en.creating })
    await waitFor(() => { expect(mutate).toHaveBeenCalledOnce() })
    expect(create.disabled).toBe(true)
    expect(dialog.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: en.close }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.getByRole('dialog', { name: en.add })).toBe(dialog)
    await act(async () => { release(); await customWriteGate })
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: en.add })).toBeNull() })
  })

  it('selects a committed route when the credential fails and the modal is dismissed', async () => {
    const { mutate, set } = await mount({ failCustomCredentialOnce: true })
    const dialog = await submitCustomChannel('sk-acme')
    expect(await within(dialog).findByText('credential store unavailable')).toBeTruthy()
    expect(within(dialog).getByRole<HTMLInputElement>('textbox', { name: en.channelName }).disabled).toBe(true)
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: en.add })).toBeNull() })
    expect(within(screen.getByRole('complementary', { name: en.provider }))
      .getByRole('button', { name: 'Acme' }).getAttribute('aria-current')).toBe('true')
    expect(screen.getByRole('main', { name: 'Acme' })).toBeTruthy()
    // 详情的第一个可编辑字段现在是端点，创建后焦点落在那里。
    expect(document.activeElement).toBe(screen.getByLabelText(en.baseUrl))
    expect(mutate).toHaveBeenCalledOnce()
    expect(set).toHaveBeenCalledOnce()
    const route = mutate.mock.calls[0]?.[0].ops[0]?.path[1]
    if (route === undefined) throw new Error('created route is missing')
    expect(set).toHaveBeenCalledWith({ ref: deriveKeyRef(route), value: 'sk-acme' })
  })

  it('凭据提交失败时若渠道目录仍在刷新，待输入可用再把焦点还给密钥字段', async () => {
    let release!: () => void
    const customWriteGate = new Promise<void>((resolve) => { release = resolve })
    const { controller, mutate, set } = await mount({ customWriteGate, failCustomCredentialOnce: true })
    const dialog = await submitCustomChannel('sk-test')
    await waitFor(() => { expect(mutate).toHaveBeenCalledOnce() })
    act(() => { controller.store.update((state) => { state.status = 'loading' }) })
    await act(async () => { release(); await customWriteGate })
    expect(await within(dialog).findByText('credential store unavailable')).toBeTruthy()
    const key = within(dialog).getByLabelText<HTMLInputElement>(en.keyInput)
    expect(key.disabled).toBe(true)
    act(() => { controller.store.update((state) => { state.status = 'ready' }) })
    expect(key.disabled).toBe(false)
    expect(document.activeElement).toBe(key)
    expect(set).toHaveBeenCalledOnce()
  })

  it('keeps the generated route selected after a credential-only retry succeeds', async () => {
    const { mutate, set, controller } = await mount({ failCustomCredentialOnce: true })
    const dialog = await submitCustomChannel('sk-acme')
    expect(await within(dialog).findByText('credential store unavailable')).toBeTruthy()
    const route = mutate.mock.calls[0]?.[0].ops[0]?.path[1]
    if (route === undefined) throw new Error('created route is missing')
    expect(within(dialog).getByRole('tab', { name: en.customChannelInfo }).getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(within(dialog).getByLabelText(en.keyInput))
    fireEvent.change(within(dialog).getByLabelText(en.keyInput), { target: { value: 'sk-corrected' } })
    fireEvent.click(within(dialog).getByRole('button', { name: en.retry }))
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: en.add })).toBeNull() })
    expect(mutate).toHaveBeenCalledOnce()
    expect(set).toHaveBeenCalledTimes(2)
    expect(set).toHaveBeenLastCalledWith({ ref: deriveKeyRef(route), value: 'sk-corrected' })
    expect(within(screen.getByRole('complementary', { name: en.provider }))
      .getByRole('button', { name: 'Acme' }).getAttribute('aria-current')).toBe('true')
    expect(screen.getByRole('main', { name: 'Acme' })).toBeTruthy()
    expect(controller.store.getSnapshot().rows.find(row => row.entry.provider === route)?.credential?.configured).toBe(true)
  })

  it('refreshes a committed route only once when dismissal repeats before the directory responds', async () => {
    const { api, mutate, set } = await mount({ failCustomCredentialOnce: true })
    const dialog = await submitCustomChannel('sk-acme')
    expect(await within(dialog).findByText('credential store unavailable')).toBeTruthy()
    const providers = await api.llm.providers()
    let release!: (response: typeof providers) => void
    api.llm.providers.mockImplementationOnce(() => new Promise<typeof providers>((resolve) => { release = resolve }))
    const callsBeforeClose = api.llm.providers.mock.calls.length
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => { expect(api.llm.providers).toHaveBeenCalledTimes(callsBeforeClose + 1) })
    expect(screen.getByRole('dialog', { name: en.add })).toBe(dialog)
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(within(dialog).getByRole('button', { name: en.close }))
    expect(api.llm.providers).toHaveBeenCalledTimes(callsBeforeClose + 1)
    await act(async () => { release(providers) })
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: en.add })).toBeNull() })
    expect(screen.getByRole('main', { name: 'Acme' })).toBeTruthy()
    // 详情的第一个可编辑字段现在是端点，创建后焦点落在那里。
    expect(document.activeElement).toBe(screen.getByLabelText(en.baseUrl))
    expect(mutate).toHaveBeenCalledOnce()
    expect(set).toHaveBeenCalledOnce()
  })

  it('uses each local commit revision for the next key, URL, and model save without losing the current catalog', async () => {
    const { mutate, set } = await mount({ dormantConfigured: true })
    fireEvent.click(within(screen.getByRole('complementary', { name: en.provider })).getByRole('button', { name: 'Dormant' }))
    expect(screen.getByRole('main', { name: 'Dormant' })).toBeTruthy()
    expect(within(screen.getByRole('complementary', { name: en.provider }))
      .getByRole('button', { name: 'Dormant' }).getAttribute('aria-current')).toBe('true')

    // 端点失焦即写；这次写入推进本卡片自己的 revision 基线。
    const baseUrl = screen.getByRole('textbox', { name: en.baseUrl })
    fireEvent.change(baseUrl, { target: { value: 'https://dormant-next.test' } })
    fireEvent.blur(baseUrl)
    await waitFor(() => { expect(mutate).toHaveBeenCalledTimes(1) })
    expect(mutate.mock.calls[0]?.[0].expectedRevision).toBe(2)
    expect(mutate.mock.calls[0]?.[0].ops).toEqual([
      { op: 'set', path: ['providers', 'dormant', 'baseURL'], value: 'https://dormant-next.test' },
    ])
    // 下一次写入沿用本次提交推进后的 revision（3），而不是过期基线。
    await waitFor(() => {
      expect(screen.getByRole<HTMLInputElement>('textbox', { name: en.baseUrl }).value).toBe('https://dormant-next.test')
    })

    // 密钥失焦即写凭据，不再依赖保存按钮。
    const keyInput = screen.getByLabelText(en.keyInput)
    fireEvent.change(keyInput, { target: { value: 'key-two' } })
    fireEvent.blur(keyInput)
    await waitFor(() => { expect(set).toHaveBeenCalledWith({ ref: 'DORMANT_API_KEY', value: 'key-two' }) })
    await waitFor(() => { expect(keyInput.getAttribute('placeholder')).toBe(en.keyStored) })
    expect(mutate).toHaveBeenCalledTimes(1)

    // 目录改动即时写入，并沿用上一次成功提交推进后的 revision。
    fireEvent.click(screen.getByRole('button', { name: en.addModel }))
    fireEvent.change(screen.getByRole('textbox', { name: `${en.modelId} 1` }), { target: { value: 'cerebras-one' } })
    await waitFor(() => { expect(mutate).toHaveBeenCalledTimes(2) })
    expect(mutate.mock.calls[1]?.[0].expectedRevision).toBe(3)
    expect(mutate.mock.calls[1]?.[0].ops).toEqual([
      { op: 'set', path: ['providers', 'dormant', 'models'], value: [{ id: 'cerebras-one', name: 'Cerebras One' }] },
    ])
    await waitFor(() => {
      expect(screen.getByRole<HTMLInputElement>('textbox', { name: `${en.modelId} 1` }).value).toBe('cerebras-one')
    })
    // 写入只带目录这一条路径，端点与凭据引用没有被整节重建抹掉。
    expect(mutate.mock.calls[1]?.[0].ops).toHaveLength(1)
    expect(screen.queryByText(en.modelsCustomized)).toBeNull()
    expect(screen.queryByRole('button', { name: en.resetModels })).toBeNull()
    expect(screen.queryByText(en.conflict)).toBeNull()
  })

  it('删除模型的应答较晚时，保留随后新增、尚未填完的模型行', async () => {
    const gate = Promise.withResolvers<undefined>()
    const { controller, mutate } = await mount({ catalogWriteGate: gate.promise })
    fireEvent.click(screen.getByRole('button', { name: `${en.removeModel} 1` }))
    await waitFor(() => { expect(mutate).toHaveBeenCalledOnce() })
    fireEvent.click(screen.getByRole('button', { name: en.addModel }))
    const row = () => screen.getByRole<HTMLInputElement>('textbox', { name: `${en.modelId} 2` })
    row().focus()
    await act(async () => { gate.resolve(undefined) })
    expect(row().value).toBe('')
    expect(document.activeElement).toBe(row())
    fireEvent.change(row(), { target: { value: 'global:kimi-k3.2-flash' } })
    await waitFor(() => { expect(controller.store.getSnapshot().namespaces.get('llm-pi-ai')?.revision).toBe(4) })
    expect(mutate.mock.calls[1]?.[0].ops[0]?.value).toMatchObject([{ id: 'other' }, { id: 'global:kimi-k3.2-flash' }])
    expect(screen.queryByText(en.conflict)).toBeNull()
  })

  it('编辑模型名称时，串行写入和目录刷新都不会禁用相邻字段或渠道操作', async () => {
    const gate = Promise.withResolvers<undefined>()
    const { controller, mutate } = await mount({ catalogWriteGate: gate.promise })
    const field = screen.getByRole<HTMLInputElement>('textbox', { name: `${en.modelName} 1` })
    const url = screen.getByRole<HTMLInputElement>('textbox', { name: en.baseUrl })
    const key = screen.getByLabelText<HTMLInputElement>(en.keyInput)
    const fetch = screen.getByRole<HTMLButtonElement>('button', { name: en.fetchModels })
    const actions = [en.loginChannel, en.add, `${en.remove} Ready`]
      .map(name => screen.getByRole<HTMLButtonElement>('button', { name }))
    field.focus()
    fireEvent.change(field, { target: { value: 'Kimi A' } })
    await waitFor(() => { expect(mutate).toHaveBeenCalledOnce() })
    expect([url, key, fetch].map(input => input.disabled)).toEqual([false, false, false])
    expect(document.activeElement).toBe(field)
    field.setSelectionRange(2, 3)
    act(() => { controller.store.update((s) => { s.status = 'loading' }) })
    expect(actions.map(button => button.disabled)).toEqual([false, false, false])
    expect(document.activeElement).toBe(field)
    expect([field.selectionStart, field.selectionEnd]).toEqual([2, 3])
    url.focus()
    await act(async () => { gate.resolve(undefined); await controller.load() })
    expect(document.activeElement).toBe(url)
    expect(field.value).toBe('Kimi A')
  })

  it('密钥保存只锁定密钥和模型探测，随后编辑地址不会丢失焦点或草稿', async () => {
    const { set } = await mount()
    const gate = Promise.withResolvers<undefined>()
    set.mockImplementationOnce(async () => {
      await gate.promise
      return { result: { ok: true, value: {} } }
    })
    const key = screen.getByLabelText<HTMLInputElement>(en.keyInput)
    const url = screen.getByRole<HTMLInputElement>('textbox', { name: en.baseUrl })
    const probe = screen.getByRole<HTMLButtonElement>('button', { name: en.fetchModels })
    fireEvent.change(key, { target: { value: 'local-test-value' } })
    fireEvent.blur(key)
    await waitFor(() => { expect(set).toHaveBeenCalledOnce() })
    expect(key.disabled).toBe(true)
    expect(probe.disabled).toBe(true)
    expect(url.disabled).toBe(false)
    url.focus()
    fireEvent.change(url, { target: { value: 'https://new.test' } })
    await act(async () => { gate.resolve(undefined) })
    expect(key.value).toBe('')
    expect(key.disabled).toBe(false)
    expect(probe.disabled).toBe(false)
    expect(document.activeElement).toBe(url)
    expect(url.value).toBe('https://new.test')
  })

  it('连续修改模型 ID 串行沿用自己的已提交修订，最终值不会回退', async () => {
    const gate = Promise.withResolvers<undefined>()
    const { controller, mutate } = await mount({ catalogWriteGate: gate.promise })
    const row = screen.getByRole<HTMLInputElement>('textbox', { name: `${en.modelId} 1` })
    const edit = (value: string) => fireEvent.change(row, { target: { value } })
    edit('g')
    await waitFor(() => { expect(mutate).toHaveBeenCalledOnce() })
    edit('global:')
    edit('global:kimi-k3.2-flash')
    await act(async () => { gate.resolve(undefined) })
    await waitFor(() => {
      expect(controller.store.getSnapshot().namespaces.get('llm-pi-ai')?.user).toMatchObject({
        providers: { ready: { models: [{ id: 'global:kimi-k3.2-flash', name: 'Kimi' }, { id: 'other' }] } },
      })
    })
    expect(row.value).toBe('global:kimi-k3.2-flash')
    expect(mutate.mock.calls.map(([request]) => request.expectedRevision)).toEqual([2, 3, 4])
    expect(screen.queryByText(en.conflict)).toBeNull()
  })

  it('保存后立即切换渠道再切回，使用新端点和最新修订号', async () => {
    const { mutate, controller } = await mount({ dormantConfigured: true })
    const rail = within(screen.getByRole('complementary', { name: en.provider }))
    const select = (name: string) => fireEvent.click(rail.getByRole('button', { name }))
    select('Dormant')
    const url = () => screen.getByRole<HTMLInputElement>('textbox', { name: en.baseUrl })
    fireEvent.change(url(), { target: { value: 'https://updated.test' } })
    fireEvent.blur(url())
    await waitFor(() => { expect(controller.store.getSnapshot().namespaces.get('llm-pi-ai')?.revision).toBe(3) })
    select('Ready')
    select('Dormant')
    expect(url().value).toBe('https://updated.test')
    fireEvent.change(url(), { target: { value: 'https://updated-again.test' } })
    fireEvent.blur(url())
    await waitFor(() => { expect(mutate.mock.calls[1]?.[0].expectedRevision).toBe(3) })
    expect(screen.queryByText(en.conflict)).toBeNull()
  })

  it('retains a draft and rejects a true external revision change while the card stays open', async () => {
    const { mutate, set, externallySetBaseUrl } = await mount()
    const baseUrl = screen.getByRole('textbox', { name: en.baseUrl })
    // 草稿只键入不失焦：即时保存的语义下，失焦就已经写入。
    fireEvent.change(baseUrl, { target: { value: 'https://my-draft.test' } })
    await externallySetBaseUrl('https://another-tab.test')
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: en.baseUrl }).value).toBe('https://my-draft.test')
    expect(mutate).not.toHaveBeenCalled()

    const keyInput = screen.getByLabelText(en.keyInput)
    fireEvent.change(keyInput, { target: { value: 'must-not-store' } })
    fireEvent.blur(baseUrl)
    expect(await screen.findByText(en.conflict)).toBeTruthy()
    expect(mutate.mock.calls[0]?.[0].expectedRevision).toBe(2)
    expect(set).not.toHaveBeenCalled()
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: en.baseUrl }).value).toBe('https://my-draft.test')

    // 冲突后仍不接受凭据写入：密钥失焦同样落在过期 revision 上。
    fireEvent.blur(keyInput)
    await waitFor(() => { expect(mutate).toHaveBeenCalledTimes(2) })
    expect(mutate.mock.calls[1]?.[0].expectedRevision).toBe(2)
    expect(set).not.toHaveBeenCalled()
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: en.baseUrl }).value).toBe('https://my-draft.test')
  })
})
