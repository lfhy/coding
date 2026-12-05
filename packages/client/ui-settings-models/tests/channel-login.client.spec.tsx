// @vitest-environment jsdom
/**
 * 「登录渠道」向导的用户可见行为：基础信息 → 内嵌登录 → 分组与模型 → 创建渠道。
 * 断言落在写入请求与界面状态上，Host 侧的控制台调用由替身 fetch 应答。
 */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Schema from '@deepseek-ai/schemastery'
import type { SettingsNamespaceView } from 'coding-api-remotes/client'
import { bindSnapshotSelector } from 'coding-client-test-runtime'
import { SettingsDescribeMirror } from 'coding-client-ui-settings/src/client/settings-mirror.ts'
import { ModelsSection } from '../src/client/ModelsSection.tsx'
import { ModelsSettingsStore } from '../src/client/store.ts'
import { en } from '../src/client/locales.ts'
import { settingsSchema } from './settings-schema.client.ts'

afterEach(cleanup)

/** Fixture 层明确是可按路径编辑的对象；wire 契约故意将它们公开为 unknown。 */
type EditableNamespace = Omit<SettingsNamespaceView, 'value' | 'user'> & {
  value: Record<string, unknown>
  user: Record<string, unknown>
}

/** 一次登录向导的替身应答。 */
interface LoginStub {
  /** 探测是否已登录；第一次调用前为 false。 */
  signedIn: () => boolean
  /** 探测返回的会话凭据。 */
  session: Record<string, unknown>
  /** 建 key 后返回的分组与模型。 */
  provision: Record<string, unknown>
  /** 改绑分组后的模型目录，按分组 id 取。 */
  modelsByGroup: Readonly<Record<string, readonly string[]>>
  /** 记录每个登录端点的请求体。 */
  calls: { path: string; body: unknown }[]
  /** 让创建 key 的调用失败一次，用来模拟控制台暂时没准备好。 */
  provisionFails: boolean
}

let stub: LoginStub
let originalFetch: typeof globalThis.fetch

beforeEach(() => {
  stub = {
    signedIn: () => true,
    session: { kind: 'new-api', baseUrl: 'https://gw.test', accessToken: 'access-1', refreshToken: 'refresh-1', userId: 7 },
    provision: {
      session: { kind: 'new-api', baseUrl: 'https://gw.test', accessToken: 'access-1', refreshToken: 'refresh-1', userId: 7 },
      key: { id: '12', secret: 'sk-coding-1', name: 'coding', group: 'default' },
      groups: [{ id: 'default', name: 'Default' }, { id: 'vip', name: 'VIP' }],
      models: ['gpt-4o', 'claude'],
      group: 'default',
    },
    modelsByGroup: { default: ['gpt-4o', 'claude'], vip: ['claude-opus'] },
    calls: [],
    provisionFails: false,
  }
  originalFetch = globalThis.fetch
  const stubFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const path = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    stub.calls.push({ path, body })
    const respond = (value: unknown): Response => new Response(JSON.stringify(value), {
      status: 200, headers: { 'content-type': 'application/json' },
    })
    if (path === '/api/channel-login/open') {
      return respond({ ok: true, value: { opened: true, sessionId: 'settings-channel-login' } })
    }
    // 轮询只问「看起来登录了吗」；确认之后才一次性读取会话并建 key。
    if (path === '/api/channel-login/probe') return respond({ ok: true, value: { ready: stub.signedIn() } })
    if (path === '/api/channel-login/provision') {
      if (stub.provisionFails) {
        return respond({ ok: false, reason: 'key-creation-failed', message: 'console refused' })
      }
      return respond(stub.signedIn()
        ? { ok: true, value: stub.provision }
        : { ok: false, reason: 'not-logged-in', message: 'sign in to the console in the browser view first' })
    }
    if (path === '/api/channel-login/remember') return respond({ ok: true, value: { remembered: true } })
    if (path === '/api/channel-login/models') {
      const group = (body as { group?: string } | undefined)?.group ?? 'default'
      return respond({ ok: true, value: {
        key: { id: '12', secret: 'sk-coding-1', name: 'coding', group },
        models: stub.modelsByGroup[group] ?? [],
      } })
    }
    if (path.startsWith('/api/ego/spaces')) {
      return respond({ ok: true, spaces: [], frameRelay: true })
    }
    if (path.startsWith('/api/ego/frame')) {
      return respond({ targetId: 'page-1', data: '', vw: 800, vh: 600, ts: 1 })
    }
    return new Response('{}', { status: 404 })
  }
  globalThis.fetch = stubFetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
})

async function mount() {
  const profiles = { ready: { apiKeyEnv: 'READY_API_KEY', baseURL: 'https://ready.test' } }
  let namespace: EditableNamespace = {
    ns: 'llm-pi-ai',
    schema: JSON.parse(JSON.stringify(Schema.object({ providers: Schema.dict(Schema.object({
      apiKeyEnv: Schema.string().role('credential-ref'),
      displayName: Schema.string(),
      baseURL: Schema.string(),
      models: Schema.array(Schema.object({ id: Schema.string().required() })),
    })) }).toJSON())) as unknown,
    value: { providers: profiles },
    user: { providers: profiles },
    revision: 2, applies: 'live' as const, secrets: [],
  }
  const stored = new Set(['READY_API_KEY'])
  const mutate = vi.fn(async (request: { ns: string; expectedRevision?: number; ops: { op: 'set' | 'unset'; path: string[]; value?: unknown }[] }) => {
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
  const set = vi.fn(async (request: { ref: string; value: string }) => {
    stored.add(request.ref)
    return { result: { ok: true, value: {} } }
  })
  const api = {
    llm: { providers: vi.fn(async () => ({ result: { ok: true, value: { providers: [
      { provider: 'ready', displayName: 'Ready', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'ready'], active: true },
      ...Object.entries(namespace.value.providers as Record<string, { displayName?: string }>)
        .filter(([provider]) => provider !== 'ready')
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
  return { api, controller, mutate, set }
}

/** 打开登录向导并填好基础信息。 */
function openWizard(name = 'Acme Gateway', baseUrl = 'https://gw.test'): HTMLElement {
  const rail = screen.getByRole('complementary', { name: en.provider })
  fireEvent.click(within(rail).getByRole('button', { name: en.loginChannel }))
  const dialog = screen.getByRole('dialog', { name: en.loginChannel })
  fireEvent.change(within(dialog).getByRole('textbox', { name: en.channelName }), { target: { value: name } })
  fireEvent.change(within(dialog).getByRole('textbox', { name: en.loginConsoleUrl }), { target: { value: baseUrl } })
  return dialog
}

describe('登录渠道向导', () => {
  it('第一步只填名称、控制台类型与地址，填好前不能进入登录', async () => {
    await mount()
    const dialog = openWizard('', '')
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: en.loginModeBrowser }).disabled).toBe(true)
    // 手动填认证是第一步的另一个出口。
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: en.loginModeManual }).disabled).toBe(true)
    // 控制台类型是共享菜单，不用浏览器原生下拉。
    expect(within(dialog).queryByRole('combobox')).toBeNull()
    expect(within(dialog).getByRole('button', { name: en.loginGateway })).toBeTruthy()

    fireEvent.change(within(dialog).getByRole('textbox', { name: en.channelName }), { target: { value: 'Acme' } })
    fireEvent.change(within(dialog).getByRole('textbox', { name: en.loginConsoleUrl }), { target: { value: 'https://gw.test' } })
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: en.loginModeBrowser }).disabled).toBe(false)
    // 填好基础信息之前不打开控制台；详情读取分组只是只读探测。
    expect(stub.calls.filter(call => call.path !== '/api/channel-login/saved')).toEqual([])
  })

  it('进入登录步骤后轮询登录态，登录完成即自动进入确认步骤', async () => {
    await mount()
    stub.signedIn = () => false
    const dialog = openWizard()
    fireEvent.click(within(dialog).getByRole('button', { name: en.loginModeBrowser }))

    await waitFor(() => {
      expect(stub.calls.some(call => call.path === '/api/channel-login/open')).toBe(true)
    })
    // 还没登录：停在登录步骤，提示用户在浏览器视图里完成登录。
    await waitFor(() => {
      expect(stub.calls.filter(call => call.path === '/api/channel-login/probe').length).toBeGreaterThan(0)
    })
    expect(within(dialog).getByText(en.loginBrowserHint)).toBeTruthy()

    stub.signedIn = () => true
    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: en.loginGroup })).toBeTruthy()
    }, { timeout: 5000 })
    // 登录后自动建 key 并列出模型。
    expect(stub.calls.some(call => call.path === '/api/channel-login/provision')).toBe(true)
    expect(within(dialog).getByText('gpt-4o')).toBeTruthy()
    expect(within(dialog).getByText('claude')).toBeTruthy()
  })

  it('切换分组时改绑 key 并重拉该分组的模型目录', async () => {
    await mount()
    const dialog = openWizard()
    fireEvent.click(within(dialog).getByRole('button', { name: en.loginModeBrowser }))
    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: en.loginGroup })).toBeTruthy()
    }, { timeout: 5000 })

    fireEvent.click(within(dialog).getByRole('button', { name: en.loginGroup }))
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'VIP' }))

    await waitFor(() => {
      expect(within(dialog).getByText('claude-opus')).toBeTruthy()
    })
    // 旧分组的模型不再出现。
    expect(within(dialog).queryByText('gpt-4o')).toBeNull()
    const rebind = stub.calls.findLast(call => call.path === '/api/channel-login/models')
    expect(rebind?.body).toMatchObject({ group: 'vip' })
  })

  it('自动判断没认出登录时，用户可以主动点「我已登录」直接读取', async () => {
    await mount()
    // 页面里没有任何登录痕迹：自动判断一直是 false，轮询会一直等下去。
    stub.signedIn = () => false
    const dialog = openWizard()
    fireEvent.click(within(dialog).getByRole('button', { name: en.loginModeBrowser }))
    await waitFor(() => {
      expect(stub.calls.filter(call => call.path === '/api/channel-login/probe').length).toBeGreaterThan(0)
    })
    // 用户在页面里登录完成后主动确认：这一条路径不看痕迹，直接读一次会话。
    stub.signedIn = () => true
    fireEvent.click(within(dialog).getByRole('button', { name: en.loginConfirm }))
    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: en.loginGroup })).toBeTruthy()
    }, { timeout: 5000 })
    expect(stub.calls.some(call => call.path === '/api/channel-login/provision')).toBe(true)
  })

  it('主动确认时控制台还没认出来，就提示并继续等待', async () => {
    await mount()
    stub.signedIn = () => false
    const dialog = openWizard()
    fireEvent.click(within(dialog).getByRole('button', { name: en.loginModeBrowser }))
    // 等登录步骤真的挂上（打开控制台是异步的），再点主动确认。
    await waitFor(() => { expect(within(dialog).getByText(en.loginBrowserHint)).toBeTruthy() })
    fireEvent.click(within(dialog).getByRole('button', { name: en.loginConfirm }))
    await waitFor(() => { expect(within(dialog).getByText(en.loginNotYet)).toBeTruthy() })
    // 仍停在登录步骤，用户可以重新登录后再点一次。
    expect(within(dialog).getByText(en.loginBrowserHint)).toBeTruthy()
  })

  it('读取会话失败时提示一句并继续等待，恢复后自动进入下一步', async () => {
    await mount()
    // 控制台刚登录完、接口还没准备好：第一次读取会失败。
    stub.provisionFails = true
    const dialog = openWizard()
    fireEvent.click(within(dialog).getByRole('button', { name: en.loginModeBrowser }))
    await waitFor(() => { expect(within(dialog).getByText(en.loginProvisionFailed)).toBeTruthy() })
    // 提示出现后仍停在登录步骤，没有把用户赶回第一步。
    expect(within(dialog).getByText(en.loginBrowserHint)).toBeTruthy()

    stub.provisionFails = false
    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: en.loginGroup })).toBeTruthy()
    }, { timeout: 20_000 })
  }, 30_000)

  it('手动填认证：不打开浏览器，直接提交这组信息建渠道', async () => {
    await mount()
    const dialog = openWizard()
    fireEvent.click(within(dialog).getByRole('button', { name: en.loginModeManual }))
    fireEvent.change(dialog.querySelector('#channel-login-manual-token') as HTMLInputElement,
      { target: { value: 'Bearer-token-1' } })
    fireEvent.change(dialog.querySelector('#channel-login-manual-user') as HTMLInputElement, { target: { value: '7' } })
    // 手动认证是独立一步：填完在页脚点「下一步」。
    fireEvent.click(within(dialog).getByRole('button', { name: en.customNext }))

    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: en.loginGroup })).toBeTruthy()
    })
    const provision = stub.calls.find(call => call.path === '/api/channel-login/provision')
    expect(provision?.body).toMatchObject({ credentials: { accessToken: 'Bearer-token-1', userId: 7 } })
    // 默认「自动检测」不指定网关也不指定版本，交给 Host 逐个试。
    expect(provision?.body).toMatchObject({ kind: 'auto' })
    expect(provision?.body).not.toHaveProperty('apiVersion')
    // 手动模式不碰浏览器。
    expect(stub.calls.some(call => call.path === '/api/channel-login/open')).toBe(false)
  })

  it('选 New API V1 时手动认证必须给会话 cookie 与用户 id', async () => {
    await mount()
    const dialog = openWizard()
    // 控制台类型切成 V1。
    fireEvent.click(within(dialog).getByRole('button', { name: en.loginGateway }))
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'New API V1' }))
    fireEvent.click(within(dialog).getByRole('button', { name: en.loginModeManual }))

    // 只填访问令牌不够：V1 认的是会话 cookie。
    fireEvent.change(dialog.querySelector('#channel-login-manual-token') as HTMLInputElement,
      { target: { value: 'token-1' } })
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: en.customNext }).disabled).toBe(true)

    fireEvent.change(dialog.querySelector('#channel-login-manual-cookie') as HTMLInputElement,
      { target: { value: 'sess-1' } })
    fireEvent.change(dialog.querySelector('#channel-login-manual-user') as HTMLInputElement, { target: { value: '2' } })
    fireEvent.click(within(dialog).getByRole('button', { name: en.customNext }))
    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: en.loginGroup })).toBeTruthy()
    })
    const provision = stub.calls.find(call => call.path === '/api/channel-login/provision')
    expect(provision?.body).toMatchObject({ apiVersion: 'v1', credentials: { sessionCookie: 'sess-1', userId: 2 } })
  })

  it('手动填认证时信息不全就不能提交', async () => {
    await mount()
    const dialog = openWizard()
    fireEvent.click(within(dialog).getByRole('button', { name: en.loginModeManual }))
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: en.customNext }).disabled).toBe(true)
    // 只有会话 cookie 而没有用户 id 也不行。
    fireEvent.change(dialog.querySelector('#channel-login-manual-cookie') as HTMLInputElement,
      { target: { value: 'sess-1' } })
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: en.customNext }).disabled).toBe(true)
    fireEvent.change(dialog.querySelector('#channel-login-manual-user') as HTMLInputElement, { target: { value: '3' } })
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: en.customNext }).disabled).toBe(false)
  })

  it('确认创建时写入渠道 profile 与推理 key，并保存控制台会话', async () => {
    const { mutate, set, controller } = await mount()
    const dialog = openWizard('Acme Gateway', 'https://gw.test')
    fireEvent.click(within(dialog).getByRole('button', { name: en.loginModeBrowser }))
    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: en.loginGroup })).toBeTruthy()
    }, { timeout: 5000 })
    fireEvent.click(within(dialog).getByRole('button', { name: en.create }))

    await waitFor(() => { expect(mutate).toHaveBeenCalledOnce() })
    const write = mutate.mock.calls[0]?.[0]
    expect(write?.ns).toBe('llm-pi-ai')
    const profile = (write?.ops[0] as { op: string; path: string[]; value: Record<string, unknown> }).value
    expect(profile).toMatchObject({ displayName: 'Acme Gateway', baseURL: 'https://gw.test/v1' })
    // 显示名称随模型 ID 一起写好，详情里的模型目录不是空列。
    expect(profile.models).toEqual([{ id: 'gpt-4o', name: 'GPT 4o' }, { id: 'claude', name: 'Claude' }])
    expect(String(profile.apiKeyEnv)).toMatch(/^CHANNEL_.*_API_KEY$/u)

    await waitFor(() => { expect(set).toHaveBeenCalledOnce() })
    expect(set.mock.calls[0]?.[0]).toMatchObject({ ref: profile.apiKeyEnv, value: 'sk-coding-1' })
    // 渠道与凭据落盘后，把控制台会话与 key 归属交给 Host，供后台续期与分组切换用。
    await waitFor(() => {
      expect(stub.calls.some(call => call.path === '/api/channel-login/remember')).toBe(true)
    })
    const remembered = stub.calls.findLast(call => call.path === '/api/channel-login/remember')
    expect(remembered?.body).toMatchObject({ credentialRef: profile.apiKeyEnv, key: { id: '12', secret: 'sk-coding-1' } })
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: en.loginChannel })).toBeNull() })
    // 新渠道出现在渠道栏里。
    await act(async () => { await controller.load() })
    expect(screen.getByRole('button', { name: 'Acme Gateway' })).toBeTruthy()
  })

  it('浏览器打不开控制台时给出可操作的原因，不进入登录步骤', async () => {
    await mount()
    const refusing = async (input: RequestInfo | URL): Promise<Response> => {
      const path = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (path === '/api/channel-login/open') {
        return new Response(JSON.stringify({ ok: false, reason: 'browser-unavailable' }), { status: 200 })
      }
      return new Response('{}', { status: 404 })
    }
    globalThis.fetch = refusing
    const dialog = openWizard()
    fireEvent.click(within(dialog).getByRole('button', { name: en.loginModeBrowser }))
    await waitFor(() => {
      expect(within(dialog).getByRole('alert').textContent).toBe(en.loginOpenFailed)
    })
    expect(within(dialog).queryByText(en.loginBrowserHint)).toBeNull()
  })

  it('取消向导不写任何设置', async () => {
    const { mutate, set } = await mount()
    const dialog = openWizard()
    fireEvent.click(within(dialog).getByRole('button', { name: en.cancel }))
    expect(screen.queryByRole('dialog', { name: en.loginChannel })).toBeNull()
    expect(mutate).not.toHaveBeenCalled()
    expect(set).not.toHaveBeenCalled()
  })
})
