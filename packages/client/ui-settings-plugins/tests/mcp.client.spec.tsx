// @vitest-environment jsdom
/** 通过分区实际控件验证连接设置与凭据的写入边界。 */
import { Context } from '@deepseek-ai/cordis'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LocaleRuntime } from 'coding-client-locale/client'
import * as common from 'coding-client-locale/src/locales/index.ts'
import { bindSnapshotSelector, stubSettingsScope } from 'coding-client-test-runtime'
import type { McpServerConfig, McpSettings } from 'coding-mcp-config'
import { McpSettingsSection, type McpSettingsSectionProps } from '../src/client/McpSettingsSection.tsx'
import { McpSettingsController } from '../src/client/mcp-controller.ts'
import { en, zh } from '../src/client/locales.ts'

afterEach(cleanup)

const docs: McpServerConfig = {
  name: 'docs', enabled: true, transport: 'streamable-http', url: 'https://example.test/mcp',
  headers: { Authorization: 'MCP_DOCS_HEADER_AUTHORIZATION' },
}
const local: McpServerConfig = { name: 'local', enabled: false, transport: 'stdio', command: 'node' }

function setup(servers: McpServerConfig[] = []) {
  const host = stubSettingsScope<McpSettings>()
  const publish = (rows: McpServerConfig[]): void => {
    // Host 脱敏时按 schema 重建记录，往返后的字段顺序与草稿可能不同。
    const saved = rows.map(row => Object.fromEntries(Object.entries(row).reverse()))
    host.publish({ status: 'ready', writable: true, value: { servers: rows }, user: { servers: saved } })
  }
  publish(servers)
  host.set.mockImplementation((_field: string, rows: McpServerConfig[]) => { publish(rows) })
  const credentials = {
    set: vi.fn().mockResolvedValue({ result: { ok: true } }),
    unset: vi.fn().mockResolvedValue({ result: { ok: true } }),
  }
  const controller = new McpSettingsController(host.scope, { credentials } as never)
  const { hooks, ...actions } = controller.inject()
  const locale = new LocaleRuntime(new Context())
  locale.register('common', common)
  locale.register('settings.plugins', { zh, en })
  locale.setLocale('zh')
  const props = {
    ...actions, t: locale.bind('settings.plugins'),
    useMcp: bindSnapshotSelector(hooks.mcp), useMcpBusy: bindSnapshotSelector(hooks.mcpBusy),
  } as McpSettingsSectionProps
  const view = render(<McpSettingsSection {...props} />)
  return { host, credentials, controller, view, actions }
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name)
const fill = (name: string, value: string) => fireEvent.change(field(name), { target: { value } })
async function submit(name = '保存'): Promise<void> {
  await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name })) })
}

describe('MCP 连接设置分区', () => {
  it('空态不挂载表单，加载、不可用和只读时均禁止写入', () => {
    const { host, view } = setup()
    expect(screen.getByRole('region', { name: 'MCP 连接' })).toBeTruthy()
    expect(screen.getByText(zh.mcpEmpty)).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull()
    act(() => { host.publish({ status: 'loading', value: undefined }) })
    expect(screen.getByRole('status').textContent).toBe('加载中…')
    expect(button(zh.mcpAdd).disabled).toBe(true)
    act(() => { host.publish({ status: 'unavailable' }) })
    expect(screen.getByRole('status').textContent).toBe(zh.mcpUnavailable)
    expect(button(zh.mcpImport).disabled).toBe(true)
    act(() => { host.publish({ status: 'ready', value: { servers: [docs] }, writable: false }) })
    expect(screen.getByRole('status').textContent).toBe(zh.readOnly)
    expect(button('编辑 docs').disabled).toBe(true)
    expect(screen.getByRole<HTMLInputElement>('switch').disabled).toBe(true)
    view.unmount()
    expect(host.listenerCount()).toBe(0)
  })

  it('校验名称、地址与标头，写入时分离凭据，关闭后焦点回到发起按钮', async () => {
    const { host, credentials } = setup([local])
    fireEvent.click(button(zh.mcpAdd))
    expect(document.activeElement).toBe(field(zh.mcpName))
    await submit()
    expect(screen.getByRole('alert').textContent).toBe(zh.mcpInvalidName)
    fill(zh.mcpName, 'local')
    await submit()
    expect(screen.getByRole('alert').textContent).toBe(zh.mcpDuplicateName)
    fill(zh.mcpName, 'docs')
    await submit()
    expect(screen.getByRole('alert').textContent).toBe(zh.mcpInvalidUrl)
    fill(zh.mcpUrl, 'https://example.test/?token=test')
    await submit()
    expect(screen.getByRole('alert').textContent).toBe(zh.mcpInvalidUrl)
    fill(zh.mcpUrl, docs.url!)
    fireEvent.click(button(zh.mcpAddField))
    expect(document.activeElement).toBe(field(zh.mcpHeaderName))
    fill(zh.mcpHeaderName, 'Authorization')
    await submit()
    expect(screen.getByRole('alert').textContent).toBe(zh.mcpInvalidField)
    expect(host.set).not.toHaveBeenCalled()
    expect(credentials.set).not.toHaveBeenCalled()
    fill(zh.mcpHeaderValue, 'example value')
    await submit()
    expect(credentials.set).toHaveBeenCalledWith({ ref: 'MCP_DOCS_HEADER_AUTHORIZATION', value: 'example value' })
    expect(host.set).toHaveBeenCalledWith('servers', [local, docs])
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(button(zh.mcpAdd))
    fireEvent.click(button('编辑 docs'))
    expect(field(zh.mcpName).disabled).toBe(true)
    expect(field(zh.mcpHeaderValue).value).toBe('')
    expect(field(zh.mcpHeaderName).value).toBe('Authorization')
    fill(zh.mcpUrl, 'https://example.test/v2')
    await submit()
    expect(credentials.set).toHaveBeenCalledTimes(1)
    expect(host.set).toHaveBeenLastCalledWith('servers', [local, { ...docs, url: 'https://example.test/v2' }])
  })

  it('切换传输方式只保存当前字段，STDIO 参数保留空格，环境变量支持增删', async () => {
    const { host, credentials } = setup()
    fireEvent.click(button(zh.mcpAdd))
    fill(zh.mcpName, 'local')
    fill(zh.mcpUrl, 'https://example.test/mcp')
    fireEvent.click(button(zh.mcpAddField))
    fill(zh.mcpHeaderName, 'Authorization')
    fill(zh.mcpHeaderValue, 'unused')
    fill(zh.mcpTransport, 'stdio')
    await submit()
    expect(screen.getByRole('alert').textContent).toBe(zh.mcpCommandRequired)
    fill(zh.mcpCommand, 'node')
    fill(zh.mcpTransport, 'streamable-http')
    expect(field(zh.mcpUrl).value).toBe('https://example.test/mcp')
    fill(zh.mcpTransport, 'stdio')
    expect(field(zh.mcpCommand).value).toBe('node')
    fill(zh.mcpCwd, '/some path')
    fireEvent.change(screen.getByRole('textbox', { name: /参数/ }), { target: { value: 'my script.js\n--quiet' } })
    fireEvent.click(button(zh.mcpAddField))
    fill(zh.mcpEnvName, 'API_KEY')
    fill(zh.mcpEnvValue, 'sample')
    fireEvent.click(button(zh.mcpAddField))
    fireEvent.click(screen.getAllByRole('button', { name: zh.mcpRemoveField })[1]!)
    fireEvent.click(field(zh.mcpEnableOnSave))
    await submit()
    expect(host.set).toHaveBeenCalledWith('servers', [{
      ...local, args: ['my script.js', '--quiet'], cwd: '/some path', env: { API_KEY: 'MCP_LOCAL_ENV_API_KEY' },
    }])
    expect(credentials.set).toHaveBeenCalledExactlyOnceWith({ ref: 'MCP_LOCAL_ENV_API_KEY', value: 'sample' })
    expect(screen.getByText(zh.mcpDisabled)).toBeTruthy()
  })

  it('编辑 STDIO 时保留超时和启动策略，清除参数及托管变量不影响外部引用', async () => {
    const { host, credentials } = setup([{
      ...local, args: ['demo.js'], toolCallTimeoutMs: 3000, failOnStartupError: true,
      env: { TOKEN: 'MCP_LOCAL_ENV_TOKEN', PATH: 'SHARED_PATH' },
    }])
    credentials.unset.mockRejectedValueOnce(new Error('missing'))
    fireEvent.click(button('编辑 local'))
    fireEvent.change(screen.getByRole('textbox', { name: /参数/ }), { target: { value: '' } })
    fireEvent.click(screen.getAllByRole('button', { name: zh.mcpRemoveField })[0]!)
    fireEvent.click(button(zh.mcpAddField))
    fireEvent.change(screen.getAllByLabelText(zh.mcpEnvName)[1]!, { target: { value: 'PATH' } })
    fireEvent.change(screen.getAllByLabelText(zh.mcpEnvValue)[1]!, { target: { value: 'conflict' } })
    await submit()
    expect(screen.getByRole('alert').textContent).toBe(zh.mcpInvalidField)
    fireEvent.click(screen.getAllByRole('button', { name: zh.mcpRemoveField })[1]!)
    await submit()
    expect(host.set).toHaveBeenCalledWith('servers', [{
      ...local, args: [], toolCallTimeoutMs: 3000, failOnStartupError: true, env: { PATH: 'SHARED_PATH' },
    }])
    expect(credentials.unset).toHaveBeenCalledExactlyOnceWith({ ref: 'MCP_LOCAL_ENV_TOKEN' })
    expect(credentials.set).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('启停被拒后显示真实状态，重试成功再更新开关', async () => {
    const { host } = setup([docs])
    act(() => { host.publish({ user: undefined }) })
    host.set.mockResolvedValueOnce(undefined)
    const toggle = screen.getByRole<HTMLInputElement>('switch')
    fireEvent.click(toggle)
    expect((await screen.findByRole('alert')).textContent).toBe(zh.mcpSaveFailed)
    expect(toggle.checked).toBe(true)
    fireEvent.click(toggle)
    await waitFor(() => { expect(toggle.disabled).toBe(false) })
    expect(toggle.checked).toBe(false)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('启停保留列表顺序，删除须确认且被拒绝时不能清理凭据', async () => {
    const { host, credentials } = setup([docs, local])
    fireEvent.click(screen.getByRole('switch', { name: '启用 docs' }))
    await waitFor(() => { expect(button('删除 docs').disabled).toBe(false) })
    expect(host.set).toHaveBeenCalledWith('servers', [{ ...docs, enabled: false }, local])
    fireEvent.click(button('删除 docs'))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(document.activeElement).toBe(button('删除 docs'))
    expect(host.set).toHaveBeenCalledTimes(1)
    fireEvent.click(button('删除 docs'))
    host.set.mockResolvedValueOnce(undefined)
    await submit('删除')
    expect(screen.getByRole('alert').textContent).toBe(zh.mcpSaveFailed)
    expect(credentials.unset).not.toHaveBeenCalled()
    await submit('删除')
    expect(host.set).toHaveBeenLastCalledWith('servers', [local])
    expect(credentials.unset).toHaveBeenCalledWith({ ref: 'MCP_DOCS_HEADER_AUTHORIZATION' })
    expect(document.activeElement).toBe(button(zh.mcpAdd))
  })

  it('导入失败只在弹窗中提示，修正后合并同名配置，保留外部引用', async () => {
    const { host, credentials } = setup([{ ...docs, headers: { Authorization: 'SHARED_KEY' } }, local])
    fireEvent.click(button(zh.mcpImport))
    expect(button(zh.mcpImportSubmit).disabled).toBe(true)
    fill('mcpServers JSON', '{"invalid":"private-text"')
    await submit('导入')
    expect(screen.getByRole('alert').textContent).toBe(zh.mcpInvalidJson)
    expect(host.set).not.toHaveBeenCalled()
    const input = JSON.stringify({ mcpServers: {
      docs: { url: docs.url, headers: { Authorization: 'example' } },
      test: { command: 'node', disabled: true },
    } })
    fill('mcpServers JSON', input)
    credentials.set.mockResolvedValueOnce({ result: { ok: false } })
    await submit('导入')
    expect(screen.getByRole('alert').textContent).toBe(zh.mcpCredentialFailed)
    expect(field('mcpServers JSON').value).toBe(input)
    expect(host.set).not.toHaveBeenCalled()
    await submit('导入')
    expect(host.set).toHaveBeenCalledWith('servers', [
      { ...docs, args: [] }, local, { ...local, name: 'test', args: [] },
    ])
    expect(credentials.unset).not.toHaveBeenCalled()
    fireEvent.click(button(zh.mcpImport))
    expect(field('mcpServers JSON').value).toBe('')
    fireEvent.click(button('取消'))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('导入前拒绝归一化后重名的连接或凭据，避免改写其他字段', async () => {
    const { host, credentials } = setup([docs])
    fireEvent.click(button(zh.mcpImport))
    fill('mcpServers JSON', JSON.stringify({ mcpServers: { 'a b': local, a_b: local } }))
    await submit('导入')
    expect(screen.getByRole('alert').textContent).toBe(zh.mcpInvalidJson)
    fill('mcpServers JSON', JSON.stringify({ mcpServers: {
      DOCS: { url: docs.url, headers: { Authorization: 'other' } },
    } }))
    await submit('导入')
    expect(screen.getByRole('alert').textContent).toBe(zh.mcpCredentialConflict)
    expect(credentials.set).not.toHaveBeenCalled()
    expect(host.set).not.toHaveBeenCalled()
  })

  it('提交期间阻止重复提交和关闭，失败后仍可修正草稿', async () => {
    const { host } = setup([local])
    const pending = Promise.withResolvers<undefined>()
    host.set.mockReturnValueOnce(pending.promise)
    fireEvent.click(button('编辑 local'))
    fill(zh.mcpCommand, 'python')
    fireEvent.click(button('保存'))
    expect(button('正在提交…').disabled).toBe(true)
    fireEvent.submit(field(zh.mcpCommand).form!)
    expect(host.set).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.getByRole('dialog')).toBeTruthy()
    await act(async () => { pending.reject(new Error('write failure')) })
    expect(screen.getByRole('alert').textContent).toBe(zh.mcpSaveFailed)
    expect(field(zh.mcpCommand).value).toBe('python')
    await submit()
    expect(screen.getByText('python')).toBeTruthy()
  })

  it.each([1, 2])('写入 %i 个凭据时若设置有变，停止后续写入并保留新视图', async (count) => {
    const { host, actions, credentials, controller } = setup([docs])
    credentials.set.mockImplementationOnce(() => {
      host.publish({ revision: 1, value: { servers: [local] } })
      return Promise.resolve({ result: { ok: true } })
    })
    await act(async () => {
      expect(await actions.save(docs, [
        { key: 'Authorization', value: 'test' }, { key: 'X-Other', value: 'another' },
      ].slice(0, count))).toBe('mcpSaveFailed')
    })
    expect(credentials.set).toHaveBeenCalledTimes(1)
    expect(screen.getByText('local')).toBeTruthy()
    controller.dispose()
    expect(await actions.remove('local')).toBe('mcpSaveFailed')
    expect(host.set).not.toHaveBeenCalled()
  })
})
