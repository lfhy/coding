// 浏览器回放：插件配置只展示本部署开放的 Host 命名空间卡片；字段编辑经真实
// wire 写入 `$DSH_HOME/settings.yaml`，并验证覆盖标记与重置。不调用模型，
// 因此无需 fixture；意外的模型流会由未封闭的 llm seam 暴露。
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { join } from 'node:path'
import { credentialRef } from 'coding-credentials'
import { CallId } from 'coding-llm'
import {
  assertFixtureInventory, captureStableAria, compareOrRefreshGolden,
  launchWebScaffold, watchConsole, webSnapshotMode, type WebScaffold,
} from './scaffold.ts'
import { ZH_BROWSER_LOCALE, saveFailureShot } from './support.ts'

const SNAPSHOT_DIR = fileURLToPath(new URL('./snapshots/plugin-config', import.meta.url))
const SECTION_EXPECTED = join(SNAPSHOT_DIR, 'section.expected.md')
const MODE = webSnapshotMode()

describe('web e2e: plugin configuration section', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    scaffold = await launchWebScaffold({ localePreference: null })
    browser = await chromium.launch()
    // Host 无语言偏好时验证中文设置文案；浏览器语言同样固定为中文。
    page = await browser.newPage({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    tripwire = watchConsole(page)
    await page.goto(scaffold.baseUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  /** 测试共用页面与设置文档；重新打开前先离开旧设置页。 */
  async function openPlugins() {
    const settingsPage = page.getByRole('main', { name: '设置', exact: true }).first()
    if (await settingsPage.count() > 0) {
      await page.keyboard.press('Escape')
      await expect.poll(() => settingsPage.count(), { timeout: 5_000 }).toBe(0)
    }
    await page.getByRole('button', { name: '设置', exact: true }).click()
    await settingsPage.waitFor({ timeout: 10_000 })
    await settingsPage.getByRole('button', { name: '插件', exact: true }).click()
    await expect
      .poll(() => settingsPage.getByRole('button', { name: '插件', exact: true }).getAttribute('aria-current'), { timeout: 5_000 })
      .toBe('true')
    await expect
      .poll(() => settingsPage.getByRole('tab', { name: '插件配置', exact: true }).getAttribute('aria-selected'), { timeout: 5_000 })
      .toBe('true')
    return settingsPage
  }

  /** 读取测试 Host 已落盘的设置。 */
  async function settingsDocument(): Promise<string> {
    return readFile(join(scaffold.harnessHome, 'settings.yaml'), 'utf8').catch(() => '')
  }

  it('shows three plugin cards and keeps search in its own section', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-plugin-config-cards'))
    const dialog = await openPlugins()

    const cards = dialog.getByRole('tabpanel', { name: '插件配置' }).getByRole('listitem')
    await dialog.getByRole('button', { name: '展开设置: 终端' }).waitFor({ timeout: 10_000 })
    await expect.poll(() => cards.count(), { timeout: 10_000 }).toBe(3)
    expect(await dialog.getByRole('button', { name: '展开设置: Agent 循环' }).count()).toBe(1)
    expect(await dialog.getByRole('button', { name: '展开设置: 浏览器' }).count()).toBe(1)
    expect(await dialog.getByRole('button', { name: '展开设置: 网页搜索' }).count()).toBe(0)
    expect(await dialog.getByRole('radio', { name: /DuckDuckGo|DeepSeek 官方/ }).count()).toBe(0)
    // 卡片收起时，其字段不应出现。
    expect(await dialog.getByLabel('命令超时（毫秒）').count()).toBe(0)

    const snapshot = await captureStableAria(page, 'main[aria-labelledby]:has(> div > nav)', scaffold.workspaceCwd)
    await compareOrRefreshGolden(SECTION_EXPECTED, snapshot, MODE)

    await dialog.getByRole('navigation').getByRole('button', { name: '联网搜索', exact: true }).click()
    const search = dialog.getByRole('region', { name: '联网搜索' })
    await search.getByRole('heading', { name: '联网搜索' }).waitFor({ timeout: 10_000 })
    const source = search.getByRole('button', { name: 'DuckDuckGo', exact: true })
    await source.waitFor()
    await source.click()
    expect(await page.getByRole('menuitem', { name: /DeepSeek 官方/ }).count()).toBe(1)
    await page.keyboard.press('Escape')
    expect(await dialog.getByRole('tab', { name: '插件配置' }).count()).toBe(0)
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('从设置导航独立管理 MCP 连接，重开后保留配置且不回显凭据', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-mcp-settings'))
    const settings = await openPlugins()
    expect(await settings.getByRole('tab', { name: 'MCP 连接' }).count()).toBe(0)
    const nav = settings.getByRole('navigation').getByRole('button', { name: 'MCP 连接', exact: true })
    await nav.click()
    const section = settings.getByRole('region', { name: 'MCP 连接' })
    await section.getByText('暂无 MCP 连接').waitFor()
    expect(await nav.getAttribute('aria-current')).toBe('true')
    expect(await settings.getByRole('tablist').count()).toBe(0)
    await section.getByRole('button', { name: '添加连接' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('名称', { exact: true }).fill('docs')
    await dialog.getByLabel('服务器地址').fill('https://example.test/mcp')
    // 禁用测试连接，真实设置写入不应发起外部请求。
    await dialog.getByLabel('保存后启用').uncheck()
    await dialog.getByRole('button', { name: '添加', exact: true }).click()
    await dialog.getByLabel('标头名称').fill('Authorization')
    await dialog.getByLabel('标头值').fill('local-test-value')
    await dialog.getByRole('button', { name: '保存', exact: true }).click()
    await dialog.waitFor({ state: 'hidden', timeout: 10_000 })
    await section.getByText('已停用').waitFor({ timeout: 10_000 })
    const stored = await settingsDocument()
    const ref = credentialRef('MCP_DOCS_HEADER_AUTHORIZATION')
    expect(stored).toContain(ref)
    expect(stored).not.toContain('local-test-value')
    expect(await scaffold.ctx.credentials.describe(ref)).toMatchObject({ configured: true })

    await page.reload()
    await page.getByRole('button', { name: '设置', exact: true }).click()
    await nav.click()
    await section.getByRole('button', { name: '编辑 docs' }).click()
    expect(await dialog.getByLabel('服务器地址').inputValue()).toBe('https://example.test/mcp')
    expect(await dialog.getByLabel('标头值').inputValue()).toBe('')
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    expect(await nav.getAttribute('aria-current')).toBe('true')
    await section.getByRole('button', { name: '删除 docs' }).click()
    await dialog.getByRole('button', { name: '删除', exact: true }).click()
    await dialog.waitFor({ state: 'hidden', timeout: 10_000 })
    await section.getByText('暂无 MCP 连接').waitFor()
    expect(await settingsDocument()).not.toContain(ref)
    expect(await scaffold.ctx.credentials.describe(ref)).toMatchObject({ configured: false })
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('检测停用的 MCP 不注册工具，启用后按真实状态展示工具和原始名称', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-mcp-stdio'))
    const settings = await openPlugins()
    await settings.getByRole('button', { name: 'MCP 连接', exact: true }).click()
    const section = settings.getByRole('region', { name: 'MCP 连接' })
    await section.getByRole('button', { name: '导入 JSON' }).click()
    const dialog = page.getByRole('dialog')
    const fixture = fileURLToPath(new URL('../../../packages/mcp/mcp-client/tests/fixture-server.ts', import.meta.url))
    await dialog.getByLabel('mcpServers JSON').fill(JSON.stringify({ mcpServers: {
      local: { command: 'node', args: [fixture], disabled: true },
      docs: { url: `${scaffold.baseUrl}/missing-mcp-service`, disabled: true },
    } }))
    await dialog.getByRole('button', { name: '导入', exact: true }).click()
    await dialog.waitFor({ state: 'hidden', timeout: 10_000 })
    const toggle = section.getByRole('switch', { name: '启用 local' })
    const hasTool = () => scaffold.ctx.tools.get('mcp__local__add') !== undefined
    const test = section.getByRole('button', { name: '测试连接 local' })
    const details = section.getByRole('button', { name: '查看 local 的工具' })
    const tools = section.getByRole('list', { name: 'local 提供的工具' })
    await details.click()
    const local = section.getByRole('listitem').filter({ has: page.getByRole('button', { name: '查看 local 的工具' }) })
    await local.getByText(/点击「测试连接」可临时查看工具/).waitFor({ timeout: 5_000 })
    await test.click()
    await section.getByText('测试通过').waitFor({ timeout: 10_000 })
    expect(await tools.getByRole('listitem').count()).toBe(6)
    expect(await tools.getByText('admin.reset', { exact: true }).count()).toBe(1)
    expect(await tools.getByText('Adds two numbers.').count()).toBe(1)
    expect(await toggle.isChecked()).toBe(false)
    expect(hasTool()).toBe(false)
    await details.click()
    expect(await tools.count()).toBe(0)
    await toggle.click()
    await expect.poll(hasTool, { timeout: 10_000 }).toBe(true)
    await section.getByText('已连接', { exact: true }).waitFor({ timeout: 10_000 })
    expect(await section.getByText('测试通过').count()).toBe(0)
    const registered = scaffold.ctx.tools.get('mcp__local__add')
    await details.click()
    await tools.getByText('greet', { exact: true }).waitFor({ timeout: 5_000 })
    expect(await details.getAttribute('aria-expanded')).toBe('true')
    await test.click()
    await section.getByText('测试通过').waitFor({ timeout: 5_000 })
    expect(scaffold.ctx.tools.get('mcp__local__add')).toBe(registered)
    expect(await toggle.isChecked()).toBe(true)
    if (process.env.DSH_SCREENSHOT_DIR !== undefined) {
      await page.screenshot({ path: join(process.env.DSH_SCREENSHOT_DIR, 'mcp-tools.png') })
    }
    // 夹具的 crash 回复后退出，用它验证无须用户刷新或再次测试就能看见断线和恢复。
    await scaffold.ctx.tools.execute({
      signal: AbortSignal.timeout(5_000), callId: CallId('mcp-settings-reconnect'), name: 'tool_call',
      arguments: { name: 'mcp__local__crash', arguments: {} },
    })
    await local.getByText('重连中', { exact: true }).waitFor({ timeout: 5_000 })
    expect(await tools.count()).toBe(0)
    await local.getByText('已连接', { exact: true }).waitFor({ timeout: 10_000 })
    expect(await tools.getByRole('listitem').count()).toBe(6)
    expect(scaffold.ctx.tools.get('mcp__local__add')).not.toBe(registered)
    await toggle.click()
    await expect.poll(hasTool, { timeout: 10_000 }).toBe(false)
    expect(await toggle.isChecked()).toBe(false)
    await section.getByRole('button', { name: '测试连接 docs' }).click()
    await section.getByText(/测试失败/).waitFor({ timeout: 10_000 })
    expect(await section.getByText('已停用').count()).toBe(2)
    expect(await section.getByRole('listitem').count()).toBe(2)
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('MCP 状态和测试只允许回环同源调用，拒绝由请求指定命令或地址', async () => {
    for (const endpoint of ['status', 'test']) {
      const url = `${scaffold.baseUrl}/mcp-connections/${endpoint}`
      const body = JSON.stringify({
        type: 'client-request', method: endpoint, rpcId: 'mcp-boundary',
        payload: { name: 'local', command: 'node', url: scaffold.baseUrl },
      })
      const headers = { 'content-type': 'application/json' }
      const other = await fetch(url, { method: 'POST', headers: { ...headers, origin: 'https://other.test' }, body })
      expect(other.status).toBe(403)
      const local = await fetch(url, { method: 'POST', headers, body })
      expect(await local.json()).toMatchObject({ result: { ok: false, error: { code: 'bad-request' } } })
    }
  })

  it('stages an edit and writes it only when saved', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-plugin-config-write'))
    const dialog = await openPlugins()
    await dialog.getByText('终端', { exact: true }).click()

    const timeout = dialog.getByLabel('命令超时（毫秒）')
    await timeout.waitFor({ timeout: 10_000 })
    // The composed default this deployment ships, before any user layer.
    expect(await timeout.inputValue()).toBe('60000')
    await timeout.fill('12000')
    await timeout.blur()

    // Nothing crosses the wire until the user saves: leaving the control is
    // not a decision to store the value.
    expect(await settingsDocument()).not.toContain('timeoutMs')
    const save = dialog.getByRole('button', { name: '保存', exact: true })
    await expect.poll(() => save.isEnabled(), { timeout: 5_000 }).toBe(true)
    await save.click()

    await expect.poll(async () => (await settingsDocument()).includes('timeoutMs: 12000'), { timeout: 10_000 })
      .toBe(true)
    // Presence in the user layer is what the badge reports, and the reset is
    // offered only for a field that has one.
    await expect.poll(() => dialog.getByText('已覆盖').count(), { timeout: 5_000 }).toBe(1)
    expect(await dialog.getByRole('button', { name: '恢复默认' }).count()).toBe(1)
    // A settled form offers no save to repeat.
    await expect.poll(() => save.isDisabled(), { timeout: 5_000 }).toBe(true)
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('drops a staged edit on discard without touching the document', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-plugin-config-discard'))
    const dialog = await openPlugins()
    await dialog.getByText('终端', { exact: true }).click()
    const timeout = dialog.getByLabel('命令超时（毫秒）')
    await timeout.waitFor({ timeout: 10_000 })

    await timeout.fill('7000')
    await dialog.getByRole('button', { name: '放弃修改' }).click()

    await expect.poll(() => timeout.inputValue(), { timeout: 5_000 }).toBe('12000')
    expect(await settingsDocument()).toContain('timeoutMs: 12000')
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('refuses to save a draft that is not a number', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-plugin-config-invalid'))
    const dialog = await openPlugins()
    await dialog.getByText('终端', { exact: true }).click()
    const timeout = dialog.getByLabel('命令超时（毫秒）')
    await timeout.waitFor({ timeout: 10_000 })

    await timeout.fill('soon')

    const save = dialog.getByRole('button', { name: '保存', exact: true })
    await expect.poll(() => save.isDisabled(), { timeout: 5_000 }).toBe(true)
    expect(await dialog.getByText('请填数字；留空表示使用默认值。').count()).toBe(1)
    await dialog.getByRole('button', { name: '放弃修改' }).click()
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('clears the field back to the composed default on reset', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-plugin-config-reset'))
    const dialog = await openPlugins()
    await dialog.getByText('终端', { exact: true }).click()
    const timeout = dialog.getByLabel('命令超时（毫秒）')
    await timeout.waitFor({ timeout: 10_000 })
    expect(await timeout.inputValue()).toBe('12000')

    // The reset stages the composed default; the document still carries the
    // override until the save lands.
    await dialog.getByRole('button', { name: '恢复默认' }).click()
    await expect.poll(() => timeout.inputValue(), { timeout: 5_000 }).toBe('60000')
    expect(await settingsDocument()).toContain('timeoutMs: 12000')

    await dialog.getByRole('button', { name: '保存', exact: true }).click()

    await expect.poll(async () => (await settingsDocument()).includes('timeoutMs'), { timeout: 10_000 })
      .toBe(false)
    expect(await timeout.inputValue()).toBe('60000')
    expect(await dialog.getByText('已覆盖').count()).toBe(0)
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it.skipIf(MODE === 'record')('keeps the fixture inventory closed', async () => {
    expect(tripwire.warnings).toEqual([])
    await assertFixtureInventory(SNAPSHOT_DIR, ['section.expected.md'])
  })
})
