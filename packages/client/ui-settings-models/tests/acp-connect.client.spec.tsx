// @vitest-environment jsdom
/** 模型管理的 ACP 入口只展示 Host 确认的检测与安装状态。 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import Schema from '@deepseek-ai/schemastery'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SettingsNamespaceView } from 'coding-api-remotes/client'
import { bindSnapshotSelector } from 'coding-client-test-runtime'
import { SettingsDescribeMirror } from 'coding-client-ui-settings/src/client/settings-mirror.ts'
import type { AcpDirectories } from '../src/client/AcpProfileFields.tsx'
import type { AcpProgramStatus } from '../src/client/acp-protocol.ts'
import { ModelsSection } from '../src/client/ModelsSection.tsx'
import { en } from '../src/client/locales.ts'
import { ModelsSettingsStore } from '../src/client/store.ts'
import { settingsSchema } from './settings-schema.client.ts'

const terminalMocks = vi.hoisted(() => ({ writes: [] as string[], input: undefined as ((value: string) => void) | undefined }))

vi.mock('@xterm/xterm', () => ({ Terminal: class {
  cols = 80
  rows = 24
  options = {}
  textarea: HTMLTextAreaElement | undefined
  loadAddon(): void {}
  open(node: HTMLElement): void { this.textarea = document.createElement('textarea'); node.append(this.textarea) }
  attachCustomKeyEventHandler(): void {}
  onData(input: (data: string) => void) { terminalMocks.input = input; return { dispose: vi.fn() } }
  write(value: string): void { terminalMocks.writes.push(value) }
  focus(): void {}
  dispose(): void { this.textarea?.remove() }
} }))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit(): void {} } }))

class LoginSocket {
  static OPEN = 1
  static CONNECTING = 0
  static instances: LoginSocket[] = []
  readonly sent: unknown[] = []
  readonly listeners = new Map<string, ((event: { data?: string }) => void)[]>()
  readyState = 1
  constructor(readonly url: URL) { LoginSocket.instances.push(this) }
  addEventListener(name: string, listener: (event: { data?: string }) => void): void {
    this.listeners.set(name, [...this.listeners.get(name) ?? [], listener])
  }
  emit(frame: unknown): void {
    for (const listener of this.listeners.get('message') ?? []) listener({ data: JSON.stringify(frame) })
  }
  send(data: string): void { this.sent.push(JSON.parse(data) as unknown) }
  close(): void { this.readyState = 3 }
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  LoginSocket.instances = []
  terminalMocks.writes = []
  terminalMocks.input = undefined
})

function programs(): AcpProgramStatus[] {
  return [
    {
      program: 'codex',
      system: { state: 'installed', version: '0.177.4' },
      managed: { state: 'not-installed' },
      availableVersions: ['0.177.4'],
      canInstall: true,
      canUpgrade: false,
      operation: 'idle',
      progress: null,
      connection: { state: 'blocked', reason: 'codex-adapter-unverified' },
    },
    {
      program: 'opencode',
      system: { state: 'not-found' },
      managed: { state: 'not-installed' },
      availableVersions: ['1.19.6', '1.18.0'],
      canInstall: true,
      canUpgrade: true,
      operation: 'idle',
      progress: null,
      connection: { state: 'blocked', reason: 'cli-unavailable' },
    },
  ]
}

function json(value: unknown): Response {
  return new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } })
}

function statusResponse(value: readonly AcpProgramStatus[]): Response {
  return json({ ok: true, value: { programs: value } })
}

function requestPath(input: RequestInfo | URL): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

async function mount(fetcher: typeof fetch, writable = true, withAcp = false, directories?: AcpDirectories,
  loginStatus?: typeof fetch) {
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    if (requestPath(input) !== '/api/acp/login-status') return fetcher(input, init)
    if (loginStatus) return loginStatus(input, init)
    const { program } = JSON.parse(typeof init?.body === 'string' ? init.body : '') as { program: string }
    return Promise.resolve(json({ ok: true, value: { program, state: 'unknown' } }))
  })
  const profile = { apiKeyEnv: 'READY_API_KEY', baseURL: 'https://ready.test' }
  const namespace: SettingsNamespaceView = {
    ns: 'llm-pi-ai',
    schema: JSON.parse(JSON.stringify(Schema.object({ providers: Schema.dict(Schema.object({
      apiKeyEnv: Schema.string().role('credential-ref'),
      baseURL: Schema.string(),
      api: Schema.union(['openai-completions']),
      models: Schema.array(Schema.object({ id: Schema.string().required() })),
    })) }).toJSON())) as unknown,
    value: { providers: { ready: profile } },
    user: { providers: { ready: profile } },
    revision: 2,
    applies: 'live',
    secrets: [],
  }
  const api = {
    llm: {
      providers: vi.fn(async () => ({ result: { ok: true, value: { providers: [{
        provider: 'ready', displayName: 'Ready', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'ready'], active: true,
      }] } } })),
      models: async () => ({ result: { ok: true, value: { failures: [], groups: withAcp ? [{
        kind: 'acp', id: 'acp:codex-system', name: 'Codex · ACP', models: [{ id: 'acp-model', name: 'ACP Model' }],
      }, {
        kind: 'acp', id: 'acp:opencode-managed-isolated', name: 'OpenCode · ACP', models: [{ id: 'local/first', name: 'Local' }],
      }] : [] } } }),
    },
    settings: {
      describe: vi.fn(async () => ({ result: { ok: true, value: { writable, hasDocument: true, namespaces: [namespace] } } })),
      mutate: vi.fn(),
    },
    credentials: {
      describe: vi.fn(async () => ({ result: { ok: true, value: { credentials: {
        READY_API_KEY: { configured: true, writable: true },
      } } } })),
    },
  }
  const controller = new ModelsSettingsStore(api as never, settingsSchema, new SettingsDescribeMirror(api as never))
  await controller.load()
  render(<ModelsSection controller={controller} useSnapshot={bindSnapshotSelector(controller.store)}
    api={api as never} directories={directories} schema={settingsSchema} t={key => en[key]} />)
  return controller
}

function open(): { trigger: HTMLButtonElement; dialog: HTMLElement } {
  const rail = screen.getByRole('complementary', { name: en.provider })
  const trigger = within(rail).getByRole<HTMLButtonElement>('button', { name: en.acpConnect })
  trigger.focus()
  fireEvent.click(trigger)
  return { trigger, dialog: screen.getByRole('dialog', { name: en.acpConnect }) }
}

describe('模型管理 ACP 入口', () => {
  it('在同一个弹窗完成独立 Codex 登录、取消重试和后续连接', async () => {
    vi.stubGlobal('WebSocket', LoginSocket)
    vi.stubGlobal('ResizeObserver', class { observe(): void {} disconnect(): void {} })
    let loggedIn = false
    let connected = false
    const profile = { kind: 'isolated' }
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = requestPath(input)
      if (path === '/api/acp/status?local=1') return statusResponse(programs().map(item => item.program === 'codex' ? {
        ...item, connection: connected ? { state: 'connected', source: 'system', version: '0.177.4', profile: { kind: 'isolated' }, modelCount: 1 }
          : { state: 'available', source: 'system', version: '0.177.4' },
      } : item))
      if (path === '/api/acp/profile') return json({ ok: true, value: { program: 'codex', directory: '/private/acp/codex' } })
      expect(path).toBe('/api/acp/connect')
      expect(JSON.parse(typeof init?.body === 'string' ? init.body : '')).toEqual({ program: 'codex', source: 'system', profile })
      connected = true
      return json({ ok: true, value: { connectionId: 'codex-system-isolated', program: 'codex', source: 'system',
        version: '0.177.4', models: [{ id: 'gpt', name: 'GPT' }] } })
    })
    const loginStatus = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const { program } = JSON.parse(typeof init?.body === 'string' ? init.body : '') as { program: string }
      return json({ ok: true, value: { program, state: loggedIn ? 'configured' : 'missing' } })
    })
    await mount(fetcher, true, false, undefined, loginStatus)
    const { dialog } = open()
    const panel = within(dialog)
    fireEvent.change(await panel.findByLabelText(en.acpProfile), { target: { value: 'isolated' } })
    fireEvent.click(panel.getByRole('button', { name: en.acpPrepare }))
    await panel.findByText(en.acpCodexNotLoggedIn)
    fireEvent.click(panel.getByRole('button', { name: en.acpCodexSignIn }))
    const first = LoginSocket.instances[0]!
    expect(JSON.parse(first.url.searchParams.get('selection')!)).toEqual({ program: 'codex', source: 'system', profile })
    expect(panel.getByRole<HTMLButtonElement>('button', { name: en.acpConnect }).disabled).toBe(true)
    expect(panel.queryByRole('radio', { name: /^OpenCode/ })).toBeNull()
    expect(panel.getByText(`Codex · ${en.acpSystemSource} · ${en.acpIsolatedProfile}`)).toBeTruthy()
    act(() => { first.emit({ type: 'ready' }); first.emit({ type: 'output', data: 'Authorization prompt' }) })
    expect(panel.getByLabelText(en.acpLoginTerminal)).toBeTruthy()
    expect(terminalMocks.writes).toEqual(['Authorization prompt'])
    fireEvent.click(panel.getByRole('button', { name: en.acpLoginCancel }))
    expect(first.sent).toContainEqual({ type: 'cancel' })
    act(() => { first.emit({ type: 'result', state: 'cancelled' }) })
    await panel.findByText(en.acpLoginCancelled)
    expect(first.readyState).toBe(3)
    await panel.findByText(en.acpCodexNotLoggedIn)
    fireEvent.click(panel.getByRole('button', { name: en.acpCodexSignIn }))
    const second = LoginSocket.instances[1]!
    loggedIn = true
    act(() => { second.emit({ type: 'ready' }); second.emit({ type: 'result', state: 'completed' }) })
    await panel.findByText(en.acpCodexLoggedIn)
    expect(panel.getByText(en.acpLoginCompleted)).toBeTruthy()
    expect(screen.getByRole('dialog', { name: en.acpConnect })).toBe(dialog)
    fireEvent.click(panel.getByRole('button', { name: en.acpConnect }))
    await panel.findByText(en.acpModelCount.replace('{count}', '1'))
  })

  it('OpenCode 登录提示接收终端输入，关闭弹窗会断开登录连接', async () => {
    vi.stubGlobal('WebSocket', LoginSocket)
    vi.stubGlobal('ResizeObserver', class { observe(): void {} disconnect(): void {} })
    const fetcher = vi.fn(async () => statusResponse(programs().map(item => item.program === 'opencode' ? {
      ...item, managed: { state: 'ready', version: '1.19.6' },
      connection: { state: 'available', source: 'managed', version: '1.19.6' },
    } : item)))
    await mount(fetcher)
    const { dialog } = open()
    const panel = within(dialog)
    fireEvent.click(await panel.findByRole('radio', { name: /^OpenCode/ }))
    fireEvent.click(panel.getByRole('button', { name: en.acpOpenCodeSignIn }))
    const socket = LoginSocket.instances[0]!
    expect(JSON.parse(socket.url.searchParams.get('selection')!)).toEqual({ program: 'opencode', source: 'managed', profile: { kind: 'default' } })
    act(() => { socket.emit({ type: 'ready' }); terminalMocks.input?.('example') })
    expect(socket.sent).toContainEqual({ type: 'input', data: 'example' })
    fireEvent.click(panel.getByRole('button', { name: en.close }))
    expect(screen.queryByRole('dialog', { name: en.acpConnect })).toBeNull()
    expect(socket.readyState).toBe(3)
  })

  it('从已保存的 OpenCode 渠道打开管理页，程序与目录互不覆盖', async () => {
    const directories = { pickDirectory: vi.fn(async () => '/local/custom'), openPath: vi.fn(async () => {}) }
    let connected = true
    let selected: { kind: 'isolated' } | { kind: 'directory'; directory: string } = { kind: 'isolated' }
    const calls: unknown[] = []
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = requestPath(input)
      if (path === '/api/acp/status?local=1') return statusResponse(programs().map(item => item.program === 'opencode' ? {
        ...item, managed: { state: 'ready', version: '1.19.6' }, system: { state: 'installed', version: '1.18.0' },
        connection: connected ? { state: 'connected', source: 'managed', profile: selected, modelCount: 120, version: '1.19.6' }
          : { state: 'available', source: 'managed', version: '1.19.6' },
      } : {
        ...item, connection: { state: 'connected', source: 'system', profile: { kind: 'default' }, modelCount: 1, version: '0.177.4' },
      }))
      calls.push(JSON.parse(typeof init?.body === 'string' ? init.body : ''))
      if (path === '/api/acp/profile') {
        return json({ ok: true, value: { program: 'opencode', directory: '/app/config', dataHome: '/app/data' } })
      }
      if (path === '/api/acp/connect') {
        selected = { kind: 'directory', directory: '/local/custom' }
        return json({ ok: true, value: {
          program: 'opencode', source: 'managed', connectionId: 'opencode-managed-dir-123', version: '1.19.6',
          models: Array.from({ length: 120 }, (_, i) => ({ id: 'vendor/' + String(i), name: 'Vendor ' + String(i) })),
        } })
      }
      connected = false
      return json({ ok: true, value: { disconnected: true } })
    })
    await mount(fetcher, true, true, directories)
    fireEvent.click(screen.getByRole('button', { name: 'OpenCode · ACP' }))
    fireEvent.click(screen.getByRole('button', { name: en.acpManage }))
    const dialog = within(screen.getByRole('dialog', { name: en.acpConnect }))
    expect(await dialog.findByText(en.acpModelCount.replace('{count}', '120'))).toBeTruthy()
    const profile = () => dialog.getByRole<HTMLSelectElement>('combobox', { name: en.acpProfile })
    const source = (name: string) => dialog.getByRole<HTMLInputElement>('radio', { name: new RegExp(name) }).checked
    expect(source('^OpenCode')).toBe(true)
    expect(source(en.acpManagedSource)).toBe(true)
    expect(profile().value).toBe('isolated')
    fireEvent.click(dialog.getByRole('button', { name: en.acpPrepare }))
    expect((await dialog.findByLabelText<HTMLInputElement>(en.acpLoginDirectory)).value).toBe('/app/data')
    fireEvent.click(dialog.getByRole('button', { name: en.acpOpen }))
    await waitFor(() => { expect(directories.openPath).toHaveBeenCalledWith('/app/config') })
    fireEvent.change(profile(), { target: { value: 'directory' } })
    fireEvent.click(dialog.getByRole('button', { name: en.acpBrowse }))
    await dialog.findByDisplayValue('/local/custom')
    fireEvent.click(dialog.getByRole('radio', { name: /^Codex/ }))
    expect(profile().value).toBe('default')
    expect(source(en.acpSystemSource)).toBe(true)
    fireEvent.click(dialog.getByRole('radio', { name: /^OpenCode/ }))
    expect(dialog.getByDisplayValue('/local/custom')).toBeTruthy()
    fireEvent.click(dialog.getByRole('button', { name: en.acpApply }))
    await dialog.findByRole('button', { name: en.acpReload })
    fireEvent.click(dialog.getByRole('button', { name: en.acpDisconnect }))
    await dialog.findByRole('button', { name: en.acpConnect })
    expect(calls).toEqual([
      { program: 'opencode', profile: { kind: 'isolated' } },
      { program: 'opencode', source: 'managed', profile: { kind: 'directory', directory: '/local/custom' } },
      { program: 'opencode' },
    ])
    fireEvent.click(dialog.getByRole('radio', { name: /^Codex/ }))
    expect(dialog.getByText(en.acpModelCount.replace('{count}', '1'))).toBeTruthy()
  })

  it('查询官方版本期间可直接连接本机程序，切换后忽略旧程序的版本结果', async () => {
    const slow = Promise.withResolvers<Response>()
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const path = requestPath(input)
      if (path === '/api/acp/status?local=1') return statusResponse(programs().map(item => ({
        ...item, availableVersions: [], system: { state: 'installed', version: '1.0.0' },
        connection: { state: 'available', source: 'system', version: '1.0.0' },
      })))
      if (path === '/api/acp/versions?program=codex') return slow.promise
      return json({ ok: true, value: { program: 'opencode', availableVersions: ['2.0.0'] } })
    })
    await mount(fetcher)
    const dialog = within(open().dialog)
    await dialog.findByText(en.acpCheckingVersions)
    expect(dialog.getByRole<HTMLButtonElement>('button', { name: en.acpConnect }).disabled).toBe(false)
    fireEvent.click(dialog.getByRole('radio', { name: /^OpenCode/ }))
    const latest = en.acpLatest.replace('{version}', '2.0.0')
    await dialog.findByText(latest)
    await act(async () => {
      slow.resolve(json({ ok: true, value: { program: 'codex', availableVersions: ['0.177.5'] } }))
    })
    expect(dialog.getByText(latest)).toBeTruthy()
    expect(dialog.queryByText(/0\.177\.5/)).toBeNull()
  })

  it('主动查询官方最新版本，指定稳定版时只提交程序和数字版本', async () => {
    const installs: unknown[] = []
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = requestPath(input)
      if (path === '/api/acp/status?local=1') return statusResponse(programs().map(item =>
        item.program === 'opencode' ? { ...item, availableVersions: [] } : item))
      if (path === '/api/acp/versions?program=opencode') {
        return json({ ok: true, value: { program: 'opencode', availableVersions: ['1.19.6'] } })
      }
      if (path === '/api/acp/versions?program=opencode&refresh=1') {
        return json({ ok: true, value: { program: 'opencode', availableVersions: ['2.1.0'] } })
      }
      installs.push(JSON.parse(typeof init?.body === 'string' ? init.body : ''))
      return json({ ok: true, value: { program: 'opencode', managed: { state: 'ready', version: '1.22.3' } } })
    })
    await mount(fetcher)
    const dialog = within(open().dialog)
    await dialog.findByText(en.acpCodexBlocked)
    fireEvent.click(dialog.getByRole('radio', { name: /^OpenCode/ }))
    await dialog.findByText(en.acpLatest.replace('{version}', '1.19.6'))
    fireEvent.click(dialog.getByRole('button', { name: en.acpRefresh }))
    await dialog.findByText(en.acpLatest.replace('{version}', '2.1.0'))
    expect(installs).toHaveLength(0)
    fireEvent.change(dialog.getByRole('combobox', { name: en.acpVersion }), { target: { value: 'exact' } })
    const number = dialog.getByLabelText(en.acpExactVersion)
    fireEvent.change(number, { target: { value: '1.2.3/other' } })
    expect(dialog.getByRole<HTMLButtonElement>('button', { name: en.acpInstall }).disabled).toBe(true)
    fireEvent.change(number, { target: { value: '1.22.3' } })
    fireEvent.click(dialog.getByRole('button', { name: en.acpInstall }))
    await waitFor(() => { expect(installs).toEqual([{ program: 'opencode', version: '1.22.3', exact: true }]) })
    await dialog.findByRole('button', { name: en.acpInstall })
  })

  it('重新进入模型设置仍有独立的 ACP 渠道、模型和管理入口，不成为默认模型候选', async () => {
    const controller = await mount(vi.fn(async () => statusResponse(programs())), true, true)
    const rail = screen.getByRole('complementary', { name: en.provider })
    fireEvent.click(within(rail).getByRole('button', { name: 'Codex · ACP' }))
    const details = screen.getByRole('main', { name: 'Codex · ACP' })
    expect(within(details).getByText('ACP Model')).toBeTruthy()
    expect(within(details).getByText(en.acpChannelHint)).toBeTruthy()
    expect(controller.store.getSnapshot().usableModels).toEqual([])
    fireEvent.click(within(details).getByRole('button', { name: en.acpManage }))
    expect(await screen.findByRole('dialog', { name: en.acpConnect })).toBeTruthy()
  })

  it('检测并区分系统 CLI、应用托管版本和连接状态，可在两个程序之间切换', async () => {
    const pending = Promise.withResolvers<Response>()
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      expect(requestPath(input)).toBe('/api/acp/status?local=1')
      return pending.promise
    })
    await mount(fetcher)
    const { dialog } = open()
    expect(within(dialog).getByText(en.acpStatusLoading)).toBeTruthy()

    await act(async () => { pending.resolve(statusResponse(programs())) })
    const codex = within(dialog).getByRole<HTMLInputElement>('radio', { name: /^Codex/ })
    const opencode = within(dialog).getByRole<HTMLInputElement>('radio', { name: /^OpenCode/ })
    expect(codex.checked).toBe(true)
    expect(opencode.checked).toBe(false)
    expect(within(dialog).getAllByText(en.acpInstalled.replace('{version}', '0.177.4')).length).toBeGreaterThan(0)
    expect(within(dialog).getAllByText(en.acpNotInstalled).length).toBeGreaterThan(0)
    expect(within(dialog).getByText(en.acpCodexBlocked)).toBeTruthy()
    expect(within(dialog).getByRole<HTMLInputElement>('radio', { name: new RegExp(en.acpSystemSource) }).checked).toBe(true)
    // 复用系统 CLI 时没有安装动作，也不显示版本选择器。
    expect(within(dialog).queryByRole('button', { name: en.acpInstall })).toBeNull()
    expect(within(dialog).queryByRole('combobox', { name: en.acpVersion })).toBeNull()
    fireEvent.click(within(dialog).getByRole<HTMLInputElement>('radio', { name: new RegExp(en.acpManagedSource) }))
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: en.acpInstall }).disabled).toBe(false)

    fireEvent.click(opencode)
    expect(opencode.checked).toBe(true)
    expect(within(dialog).getAllByText(en.acpNotInstalled).length).toBeGreaterThan(0)
    expect(within(dialog).getByText(en.acpCliUnavailable)).toBeTruthy()
    expect(within(dialog).getByRole<HTMLSelectElement>('combobox', { name: en.acpVersion }).value).toBe('1.19.6')
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: en.acpInstall }).disabled).toBe(false)
  })

  it('仅在用户操作后安装所选程序和版本，完成后重新读取 Host 状态', async () => {
    let current = programs()
    const installing = Promise.withResolvers<Response>()
    const calls: { path: string; init?: RequestInit }[] = []
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = requestPath(input)
      calls.push({ path, ...init === undefined ? {} : { init } })
      if (path === '/api/acp/status?local=1') return statusResponse(current)
      if (path === '/api/acp/install') return installing.promise
      throw new Error(`unexpected request: ${path}`)
    })
    await mount(fetcher)
    const { dialog } = open()
    await within(dialog).findByRole('radio', { name: /^OpenCode/ })
    fireEvent.click(within(dialog).getByRole('radio', { name: /^OpenCode/ }))
    const install = within(dialog).getByRole<HTMLButtonElement>('button', { name: en.acpInstall })
    fireEvent.click(install)
    fireEvent.click(install)
    expect(calls.filter(call => call.path === '/api/acp/install')).toHaveLength(1)
    const request = calls.find(call => call.path === '/api/acp/install')?.init
    expect(request?.method).toBe('POST')
    expect(JSON.parse(typeof request?.body === 'string' ? request.body : '')).toEqual({ program: 'opencode', version: '1.19.6' })
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: en.acpInstalling }).disabled).toBe(true)

    current = programs().map(item => item.program === 'opencode'
      ? { ...item, managed: { state: 'ready', version: '1.19.6' } } : item)
    await act(async () => {
      installing.resolve(json({ ok: true, value: { program: 'opencode', managed: { state: 'ready', version: '1.19.6' } } }))
    })
    expect(within(dialog).getAllByText(en.acpInstalled.replace('{version}', '1.19.6')).length).toBeGreaterThan(0)
    expect(calls.filter(call => call.path === '/api/acp/status?local=1')).toHaveLength(2)
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: en.acpCurrentVersion }).disabled).toBe(true)
    fireEvent.change(within(dialog).getByRole('combobox', { name: en.acpVersion }), { target: { value: '1.18.0' } })
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: en.acpSwitchVersion }).disabled).toBe(false)
  })

  it('状态刷新时保留已加载内容，不重新显示初始加载态', async () => {
    let statusCalls = 0
    const refreshed = Promise.withResolvers<Response>()
    let current = programs()
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const path = requestPath(input)
      if (path === '/api/acp/status?local=1') {
        statusCalls += 1
        return statusCalls === 1 ? statusResponse(current) : refreshed.promise
      }
      if (path === '/api/acp/install') return json({ ok: true, value: { program: 'opencode', managed: { state: 'ready', version: '1.19.6' } } })
      throw new Error(`unexpected request: ${path}`)
    })
    await mount(fetcher)
    const { dialog } = open()
    fireEvent.click(await within(dialog).findByRole('radio', { name: /^OpenCode/ }))
    fireEvent.click(within(dialog).getByRole<HTMLButtonElement>('button', { name: en.acpInstall }))
    await waitFor(() => { expect(statusCalls).toBe(2) })
    expect(within(dialog).queryByText(en.acpStatusLoading)).toBeNull()
    expect(within(dialog).getByRole<HTMLInputElement>('radio', { name: /^OpenCode/ })).toBeTruthy()

    current = programs().map(item => item.program === 'opencode'
      ? { ...item, managed: { state: 'ready' as const, version: '1.19.6' } } : item)
    await act(async () => { refreshed.resolve(statusResponse(current)) })
    expect(within(dialog).getAllByText(en.acpInstalled.replace('{version}', '1.19.6')).length).toBeGreaterThan(0)
  })

  it('可以为 Codex 安装所选的受管 CLI 版本', async () => {
    let current = programs()
    const installing = Promise.withResolvers<Response>()
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = requestPath(input)
      if (path === '/api/acp/status?local=1') return statusResponse(current)
      if (path === '/api/acp/install') {
        expect(JSON.parse(typeof init?.body === 'string' ? init.body : '')).toEqual({ program: 'codex', version: '0.177.4' })
        return installing.promise
      }
      throw new Error(`unexpected request: ${path}`)
    })
    await mount(fetcher)
    const { dialog } = open()
    await within(dialog).findByRole('radio', { name: /^Codex/ })
    fireEvent.click(within(dialog).getByRole<HTMLInputElement>('radio', { name: new RegExp(en.acpManagedSource) }))
    fireEvent.click(within(dialog).getByRole<HTMLButtonElement>('button', { name: en.acpInstall }))

    current = programs().map(item => item.program === 'codex'
      ? { ...item, managed: { state: 'ready' as const, version: '0.177.4' } } : item)
    await act(async () => {
      installing.resolve(json({ ok: true, value: { program: 'codex', managed: { state: 'ready', version: '0.177.4' } } }))
    })
    await waitFor(() => {
      expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: en.acpCurrentVersion }).disabled).toBe(true)
    })
  })

  it('检测和安装失败都保留所选程序并允许重试', async () => {
    let statusCalls = 0
    let installCalls = 0
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const path = requestPath(input)
      if (path === '/api/acp/status?local=1') {
        statusCalls += 1
        return statusCalls === 1 ? json({ ok: false, error: 'failed' }) : statusResponse(programs())
      }
      if (path === '/api/acp/install') {
        installCalls += 1
        return json({ ok: false, error: 'failed' })
      }
      throw new Error(`unexpected request: ${path}`)
    })
    await mount(fetcher)
    const { dialog } = open()
    expect((await within(dialog).findByRole('alert')).textContent).toContain(en.acpStatusFailed)
    fireEvent.click(within(dialog).getByRole('button', { name: en.acpRefresh }))
    fireEvent.click(await within(dialog).findByRole('radio', { name: /^OpenCode/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: en.acpInstall }))
    expect((await within(dialog).findByRole('alert')).textContent).toContain(en.acpInstallFailed)
    expect(within(dialog).getByRole<HTMLInputElement>('radio', { name: /^OpenCode/ }).checked).toBe(true)
    fireEvent.click(within(dialog).getByRole('button', { name: en.acpInstall }))
    await waitFor(() => { expect(installCalls).toBe(2) })
  })

  it('关闭后中止浏览器请求并恢复焦点，迟到的旧结果不覆盖重新打开的状态', async () => {
    const first = Promise.withResolvers<Response>()
    let statusCalls = 0
    let firstSignal: AbortSignal | null | undefined
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(requestPath(input)).toBe('/api/acp/status?local=1')
      statusCalls += 1
      if (statusCalls === 1) {
        firstSignal = init?.signal
        return first.promise
      }
      return statusResponse(programs())
    })
    await mount(fetcher)
    const { trigger } = open()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: en.acpConnect })).toBeNull()
    expect(firstSignal?.aborted).toBe(true)
    await waitFor(() => { expect(document.activeElement).toBe(trigger) })

    fireEvent.click(trigger)
    const reopened = screen.getByRole('dialog', { name: en.acpConnect })
    await waitFor(() => {
      expect(within(reopened).queryAllByText(en.acpInstalled.replace('{version}', '0.177.4')).length).toBeGreaterThan(0)
    })
    const stale: AcpProgramStatus[] = programs().map(item => item.program === 'codex'
      ? { ...item, system: { state: 'installed' as const, version: '0.1.0' } } : item)
    await act(async () => { first.resolve(statusResponse(stale)) })
    expect(within(reopened).queryAllByText(en.acpInstalled.replace('{version}', '0.1.0'))).toHaveLength(0)
    expect(within(reopened).getAllByText(en.acpInstalled.replace('{version}', '0.177.4')).length).toBeGreaterThan(0)
  })

  it('Host 正在安装时禁止重复安装；设置只读不隐藏状态入口', async () => {
    const busy = programs().map(item => item.program === 'opencode'
      ? {
        ...item,
        operation: 'installing' as const,
        progress: { phase: 'downloading' as const, percent: 42, downloadedBytes: 42, totalBytes: 100 },
      } : item)
    const fetcher = vi.fn(async () => statusResponse(busy))
    await mount(fetcher, false)
    const { dialog } = open()
    fireEvent.click(await within(dialog).findByRole('radio', { name: /^OpenCode/ }))
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: en.acpInstallPhaseDownloading }).disabled).toBe(true)
    expect(within(dialog).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('42')
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('系统 CLI 存在时仍能连接已安装的应用托管 Codex', async () => {
    let connected = false
    const status = (): AcpProgramStatus[] => programs().map(item => item.program === 'codex'
      ? {
        ...item,
        managed: { state: 'ready' as const, version: '0.177.4' },
        connection: connected
          ? { state: 'connected' as const, modelCount: 1, profile: { kind: 'default' as const }, source: 'managed' as const, version: '0.177.4' }
          : { state: 'available' as const, source: 'system' as const, version: '0.177.4' },
      } : item)
    const calls: { path: string; init?: RequestInit }[] = []
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = requestPath(input)
      calls.push({ path, ...init === undefined ? {} : { init } })
      if (path === '/api/acp/status?local=1') return statusResponse(status())
      if (path === '/api/acp/connect') {
        connected = true
        return json({
          ok: true,
          value: { connectionId: 'managed-connection', program: 'codex', source: 'managed', version: '0.177.4', models: [{ id: 'gpt', name: 'GPT' }] },
        })
      }
      throw new Error(`unexpected request: ${path}`)
    })
    await mount(fetcher)
    const { dialog } = open()
    await within(dialog).findByRole('radio', { name: /^Codex/ })
    fireEvent.click(within(dialog).getByRole<HTMLInputElement>('radio', { name: new RegExp(en.acpManagedSource) }))
    const connect = within(dialog).getByRole<HTMLButtonElement>('button', { name: en.acpConnect })
    expect(connect.disabled).toBe(false)
    fireEvent.click(connect)
    await waitFor(() => {
      expect(within(dialog).getByRole<HTMLButtonElement>('button', {
        name: en.acpReload,
      }).disabled).toBe(false)
    })
    const request = calls.find(call => call.path === '/api/acp/connect')?.init
    expect(JSON.parse(typeof request?.body === 'string' ? request.body : '')).toEqual({ program: 'codex', source: 'managed' })
  })

  it('系统 Codex 可用时执行真实握手并显示模型数量', async () => {
    let connected = false
    const status = (): AcpProgramStatus[] => programs().map(item => item.program === 'codex'
      ? {
        ...item,
        connection: connected
          ? { state: 'connected' as const, modelCount: 1, profile: { kind: 'default' as const }, source: 'system' as const, version: '0.177.4' }
          : { state: 'available' as const, source: 'system' as const, version: '0.177.4' },
      } : item)
    const calls: { path: string; init?: RequestInit }[] = []
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = requestPath(input)
      calls.push({ path, ...init === undefined ? {} : { init } })
      if (path === '/api/acp/status?local=1') return statusResponse(status())
      if (path === '/api/acp/connect') {
        connected = true
        return json({
          ok: true,
          value: {
            connectionId: 'connection-1',
            program: 'codex',
            source: 'system',
            version: '0.177.4',
            models: [{ id: 'gpt-5', name: 'GPT-5' }],
            currentModel: 'gpt-5',
          },
        })
      }
      if (path === '/api/acp/disconnect') {
        connected = false
        return json({ ok: true, value: { disconnected: true } })
      }
      throw new Error(`unexpected request: ${path}`)
    })
    await mount(fetcher)
    const { dialog } = open()
    await within(dialog).findByRole('radio', { name: /^Codex/ })
    const connect = within(dialog).getByRole<HTMLButtonElement>('button', { name: en.acpConnect })
    expect(connect.disabled).toBe(false)
    fireEvent.click(connect)
    await waitFor(() => {
      expect(within(dialog).getByText(en.acpModelCount.replace('{count}', '1'))).toBeTruthy()
    })
    const request = calls.find(call => call.path === '/api/acp/connect')?.init
    expect(JSON.parse(typeof request?.body === 'string' ? request.body : '')).toEqual({ program: 'codex', source: 'system' })
    expect(within(dialog).getByRole<HTMLButtonElement>('button', {
      name: en.acpReload,
    }).disabled).toBe(false)
    fireEvent.click(within(dialog).getByRole<HTMLButtonElement>('button', { name: en.acpDisconnect }))
    await waitFor(() => {
      expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: en.acpConnect }).disabled).toBe(false)
    })
    const disconnect = calls.find(call => call.path === '/api/acp/disconnect')?.init
    expect(JSON.parse(typeof disconnect?.body === 'string' ? disconnect.body : '')).toEqual({ program: 'codex' })
  })
})
