// Web e2e 设置场景：全屏页面（触发器、导航、模型三列、独立图片识别分区、两种返回路径）、外观偏好
// （点击“深色”会依次经过 ThemeRuntime 偏好、Host 设置、theme/change、ui-layout
// presenter、body 属性、别名 token 与浏览器主题色元数据）、语言行、繁忙态 Enter 偏好，
// 以及作为后续会话持久默认值的权限。场景不调用模型；所有操作都发生在空白页面的
// 客户端与持久化状态中，因此无需 fixture，意外 stream 会在开放 llm seam 上明确失败。
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { join } from 'node:path'
import { SessionId } from 'coding-session'
import { credentialRef } from 'coding-credentials'
import {
  acknowledgeReloadConnectionLoss, assertFixtureInventory, captureStableAria, compareOrRefreshGolden,
  launchWebScaffold, watchConsole, webSnapshotMode, type WebScaffold,
} from './scaffold.ts'
import { ZH_BROWSER_LOCALE, saveFailureShot } from './support.ts'

const SNAPSHOT_DIR = fileURLToPath(new URL('./snapshots/settings-chrome', import.meta.url))
const DIALOG_EXPECTED = join(SNAPSHOT_DIR, 'dialog.expected.md')
const PLUGINS_EXPECTED = join(SNAPSHOT_DIR, 'plugins.expected.md')
// 显式选择英文后才使用这份英文设置页快照。
const DIALOG_EN_EXPECTED = join(SNAPSHOT_DIR, 'dialog-en.expected.md')
const PLUGIN_ROW_SELECTOR = '[data-plugin-entry$="ui-settings"]'
const MODE = webSnapshotMode()
const settingsPage = (page: Page, title = '设置') => page.getByRole('main', { name: title, exact: true }).first()

/** 打开设置并停到「主题外观」分区：内置外观与主题库都在这一页。 */
async function openAppearancePage(page: Page) {
  await page.getByRole('button', { name: '设置', exact: true }).click()
  const dialog = settingsPage(page)
  await dialog.waitFor({ timeout: 10_000 })
  await dialog.getByRole('navigation').getByRole('button', { name: '主题外观' }).click()
  await dialog.getByRole('button', { name: '跟随系统', exact: true }).waitFor({ timeout: 10_000 })
  return dialog
}
const settingsDocument = async (home: string): Promise<string> => readFile(join(home, 'settings.yaml'), 'utf8')
  .catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw error
  })

/** 普通设置测试不驱动首次模型引导；独立 Home 用测试凭据启动默认模型。 */
async function launchReadyScaffold(options: { harnessHome?: string } = {}): Promise<WebScaffold> {
  const scaffold = await launchWebScaffold({ ...options, localePreference: null, deepSeekMissingCredential: true,
    defaultModel: { provider: 'deepseek-official', model: 'deepseek-v4-flash' } })
  if (options.harnessHome === undefined) {
    await scaffold.ctx.credentials.set(credentialRef('DEEPSEEK_API_KEY'), 'sk-e2e-settings-chrome')
  }
  return scaffold
}

describe('web e2e: settings page and General preferences', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    scaffold = await launchReadyScaffold()
    // 固定浏览器暂不可用时，允许本场景复用开发机现有的 Chromium 内核浏览器。
    const executablePath = process.env.DSH_PLAYWRIGHT_EXECUTABLE_PATH
    browser = await chromium.launch(executablePath === undefined ? {} : { executablePath })
    // 中文页面保留 Host 无语言偏好；下方另以 en-US 浏览器验证默认值。
    page = await browser.newPage({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    tripwire = watchConsole(page)
    await page.goto(scaffold.baseUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  it('opens the settings page, switches sections, and returns by every path', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-settings-shell'))
    const trigger = page.getByRole('button', { name: '设置', exact: true })
    expect(await trigger.getAttribute('aria-haspopup')).toBeNull()
    expect(await trigger.getAttribute('aria-expanded')).toBe('false')
    await trigger.click()
    const dialog = settingsPage(page)
    await dialog.waitFor({ timeout: 10_000 })
    expect(await trigger.getAttribute('aria-expanded')).toBe('true')
    // 「通用设置」默认激活；权限、语言和外观控件均可用。
    expect(await dialog.getByRole('button', { name: '通用设置' }).getAttribute('aria-current')).toBe('true')
    await dialog.getByRole('button', { name: '工作区写入' }).waitFor({ timeout: 10_000 })
    await expect.poll(() => dialog.getByText('语言', { exact: true }).count(), { timeout: 5_000 }).toBe(1)
    const openDocument = dialog.getByRole('button', { name: '打开配置文件' })
    await openDocument.waitFor({ timeout: 10_000 })
    let openRequests = 0
    await page.route('**/api/settings.openDocument', async (route) => {
      const envelope = route.request().postDataJSON() as {
        rpcId: string
        payload: Record<string, never>
      }
      expect(envelope.payload).toEqual({})
      openRequests += 1
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          type: 'server-response',
          rpcId: envelope.rpcId,
          result: { ok: true, value: { opened: true } },
        }),
      })
    })
    await openDocument.click()
    await expect.poll(() => openRequests, { timeout: 5_000 }).toBe(1)
    await expect.poll(() => openDocument.isEnabled(), { timeout: 5_000 }).toBe(true)
    await page.unroute('**/api/settings.openDocument')
    // 刚打开的中文设置页快照，此时「通用设置」处于激活状态。
    const snapshot = await captureStableAria(page, 'main[aria-labelledby]:has(> div > nav)', scaffold.workspaceCwd)
    await compareOrRefreshGolden(DIALOG_EXPECTED, snapshot, MODE)
    // 模型分区仍在同一个全屏页面内；设置导航、渠道目录和详情三列互不遮挡。
    await dialog.getByRole('button', { name: '模型' }).click()
    const navigation = dialog.getByRole('navigation')
    await expect.poll(() => navigation.getByRole('button', { name: '模型' }).getAttribute('aria-current'), { timeout: 5_000 }).toBe('true')
    expect(await dialog.getByRole('button', { name: '通用设置' }).getAttribute('aria-current')).toBeNull()
    const channels = dialog.getByRole('complementary', { name: '提供方' })
    await channels.getByRole('button', { name: /^DeepSeek/ }).click()
    const detail = dialog.getByRole('main')
    await dialog.getByRole('main', { name: 'DeepSeek', exact: true }).waitFor({ timeout: 10_000 })
    const [dialogBox, navBox, channelsBox, detailBox] = await Promise.all([
      dialog.boundingBox(), navigation.boundingBox(), channels.boundingBox(), detail.boundingBox(),
    ])
    if (dialogBox === null || navBox === null || channelsBox === null || detailBox === null) {
      throw new Error('模型设置三列未全部绘制')
    }
    expect(navBox.x + navBox.width).toBeLessThanOrEqual(channelsBox.x + 1)
    expect(channelsBox.x + channelsBox.width).toBeLessThanOrEqual(detailBox.x + 1)
    expect(detailBox.x + detailBox.width).toBeLessThanOrEqual(dialogBox.x + dialogBox.width + 1)
    expect(await channels.getByRole('button', { name: '图片识别' }).count()).toBe(0)
    const visionNav = navigation.getByRole('button', { name: '图片识别' })
    await visionNav.click()
    await dialog.getByRole('region', { name: '视觉理解工具' }).waitFor({ timeout: 10_000 })
    expect(await visionNav.getAttribute('aria-current')).toBe('true')
    expect(await navigation.getByRole('button', { name: '模型' }).getAttribute('aria-current')).toBeNull()
    expect(await dialog.getByRole('complementary', { name: '提供方' }).count()).toBe(0)
    const visionBox = await dialog.boundingBox()
    const visionNavBox = await navigation.boundingBox()
    const visionContentBox = await dialog.getByRole('region', { name: '视觉理解工具' }).boundingBox()
    if (visionBox === null || visionNavBox === null || visionContentBox === null) {
      throw new Error('图片识别普通分区未全部绘制')
    }
    expect(visionBox).toEqual(dialogBox)
    expect(visionNavBox).toEqual(navBox)
    expect(visionNavBox.x + visionNavBox.width).toBeLessThanOrEqual(visionContentBox.x + 24)
    expect(visionContentBox.x + visionContentBox.width).toBeLessThanOrEqual(visionBox.x + visionBox.width + 1)
    await page.setViewportSize({ width: 375, height: 812 })
    const mobileBox = await dialog.boundingBox()
    if (mobileBox === null) throw new Error('375px 图片识别分区未显示')
    expect(mobileBox.x).toBeGreaterThanOrEqual(0)
    expect(mobileBox.x + mobileBox.width).toBeLessThanOrEqual(375)
    expect(mobileBox.width).toBe(375)
    expect(await dialog.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
    const mobileNavBox = await navigation.boundingBox()
    const mobileContentBox = await dialog.getByRole('region', { name: '视觉理解工具' }).boundingBox()
    if (mobileNavBox === null || mobileContentBox === null) throw new Error('375px 图片识别导航或详情未显示')
    expect(mobileNavBox.y + mobileNavBox.height).toBeLessThanOrEqual(mobileContentBox.y + 1)
    expect(mobileContentBox.width).toBeGreaterThanOrEqual(280)
    expect(mobileContentBox.x + mobileContentBox.width).toBeLessThanOrEqual(mobileBox.x + mobileBox.width + 1)
    const visionSelect = dialog.getByRole('combobox', { name: '视觉模型' })
    await visionSelect.scrollIntoViewIfNeeded()
    expect(await visionSelect.isVisible()).toBe(true)
    if (process.env.DSH_SCREENSHOT_DIR !== undefined) {
      await page.screenshot({ path: join(process.env.DSH_SCREENSHOT_DIR, 'settings-chrome-vision-mobile.png') })
    }
    await navigation.getByRole('button', { name: '通用设置' }).click()
    await dialog.getByRole('button', { name: '工作区写入' }).waitFor({ timeout: 10_000 })
    expect(await navigation.getByRole('button', { name: '通用设置' }).getAttribute('aria-current')).toBe('true')
    await navigation.getByRole('button', { name: '模型' }).click()
    await channels.getByRole('button', { name: /^DeepSeek/ }).waitFor({ timeout: 10_000 })
    await page.setViewportSize({ width: 1680, height: 1000 })
    // 只固定一个交付插件行，避免无关插件增删改写此处快照。
    await dialog.getByRole('button', { name: '插件', exact: true }).click()
    await dialog.getByRole('heading', { name: '插件', exact: true }).waitFor({ timeout: 10_000 })
    await dialog.getByRole('tab', { name: '插件列表', exact: true }).click()
    const pluginRow = dialog.locator(PLUGIN_ROW_SELECTOR)
    await pluginRow.waitFor({ timeout: 10_000 })
    const expectedPluginCount = [...scaffold.ctx.loader.entries()]
      .filter(entry => !entry.options.group)
      .length
    expect(await dialog.getByRole('searchbox', { name: '搜索插件' }).count()).toBe(1)
    expect(await dialog.locator('[data-plugin-entry]').count()).toBe(expectedPluginCount)
    expect(await dialog.locator('[data-plugin-count]').getAttribute('data-plugin-count'))
      .toBe(String(expectedPluginCount))
    expect(await dialog.getByRole('button', { name: '插件', exact: true }).getAttribute('aria-current')).toBe('true')
    expect(await dialog.getByRole('tab', { name: '插件列表', exact: true }).getAttribute('aria-selected')).toBe('true')
    expect(await dialog.getByRole('button', { name: '模型' }).getAttribute('aria-current')).toBeNull()
    const pluginsSnapshot = await captureStableAria(
      page,
      PLUGIN_ROW_SELECTOR,
      scaffold.workspaceCwd,
    )
    await compareOrRefreshGolden(PLUGINS_EXPECTED, pluginsSnapshot, MODE)
    // Escape 与返回按钮分别固定两条离开路径。
    await page.keyboard.press('Escape')
    await expect.poll(() => settingsPage(page).count(), { timeout: 5_000 }).toBe(0)
    expect(await trigger.getAttribute('aria-expanded')).toBe('false')
    await trigger.click()
    await settingsPage(page).getByRole('button', { name: '返回' }).click()
    await expect.poll(() => settingsPage(page).count(), { timeout: 5_000 }).toBe(0)
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('keeps every settings section and navigation fixed across viewport sizes', async () => {
    const dialog = settingsPage(page)
    try {
      await page.getByRole('button', { name: '设置', exact: true }).click()
      const navigation = dialog.getByRole('navigation')
      const general = navigation.getByRole('button', { name: '通用设置', exact: true })
      const sections = ['通用设置', '模型', '图片识别', '联网搜索', '插件', 'MCP 连接', 'Agent 预设']
      for (const viewport of [
        { width: 1920, height: 1080 }, { width: 1024, height: 768 },
        { width: 768, height: 1024 }, { width: 375, height: 812 },
      ]) {
        await page.setViewportSize(viewport)
        await general.click()
        const panel = await dialog.boundingBox()
        const nav = await navigation.boundingBox()
        const firstButton = await general.boundingBox()
        if (panel === null || nav === null || firstButton === null) throw new Error('设置外框或导航未绘制')
        expect(panel.width).toBe(viewport.width)
        expect(panel.height).toBe(viewport.height)
        expect(panel.x).toBe(0)
        expect(panel.y).toBe(0)
        if (viewport.width > 620) expect(nav.width).toBe(250)
        for (const section of sections) {
          const target = navigation.getByRole('button', { name: section, exact: true })
          await target.click()
          await expect.poll(() => target.getAttribute('aria-current')).toBe('true')
          expect(await dialog.boundingBox()).toEqual(panel)
          expect(await navigation.boundingBox()).toEqual(nav)
          // 窄屏导航横向滚动会移动条目，但不应移动导航容器。
          if (viewport.width > 620) expect(await general.boundingBox()).toEqual(firstButton)
          expect(await dialog.evaluate(node => node.scrollWidth - node.clientWidth),
            `${viewport.width}×${viewport.height}px ${section} 设置外框横向溢出`).toBeLessThanOrEqual(1)
          if (section === 'MCP 连接') {
            const mcp = dialog.getByRole('region', { name: section })
            for (const name of ['添加连接', '导入 JSON']) {
              const action = mcp.getByRole('button', { name, exact: true })
              await action.click()
              const modal = page.getByRole('dialog', { name, exact: true })
              await modal.waitFor({ timeout: 5_000 })
              expect(await modal.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
              await page.keyboard.press('Escape')
              await modal.waitFor({ state: 'hidden', timeout: 5_000 })
              expect(await action.evaluate(node => document.activeElement === node)).toBe(true)
            }
          }
          if (section === '模型') {
            await dialog.getByRole('complementary', { name: '提供方' }).getByRole('button', { name: /^DeepSeek/ }).click()
            const modelId = dialog.getByRole('textbox', { name: '模型 ID 1', exact: true })
            const modelName = dialog.getByRole('textbox', { name: '模型名称 1', exact: true })
            for (const input of [modelId, modelName]) {
              await input.scrollIntoViewIfNeeded()
              const label = await input.getAttribute('aria-label')
              const box = await input.boundingBox()
              if (box === null) throw new Error(`${viewport.width}×${viewport.height}px ${label} 未绘制`)
              // 120px 至少保留十余个正文字符的编辑空间，防止三列把字段挤至不可扫描。
              expect(box.width, `${viewport.width}×${viewport.height}px ${label} 实际宽度 ${box.width}px`).toBeGreaterThanOrEqual(120)
              expect(box.height).toBeGreaterThanOrEqual(28)
              expect(box.x).toBeGreaterThanOrEqual(panel.x)
              expect(box.x + box.width).toBeLessThanOrEqual(panel.x + panel.width + 1)
              expect(await input.isEditable()).toBe(true)
              expect(await input.evaluate((node, point) => document.elementFromPoint(point.x, point.y) === node,
                { x: box.x + box.width / 2, y: box.y + box.height / 2 })).toBe(true)
            }
            expect((await modelId.inputValue()).trim().length).toBeGreaterThan(0)
            for (const button of [
              dialog.getByRole('button', { name: '模型设置 1', exact: true }),
              // 模型列表逐项即时保存，底部常驻操作是添加模型。
              dialog.getByRole('button', { name: '添加模型', exact: true }),
            ]) {
              await button.scrollIntoViewIfNeeded()
              expect(await button.isVisible()).toBe(true)
              expect(await button.isEnabled()).toBe(true)
            }
            expect(await dialog.getByRole('main').evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
            const trigger = dialog.getByRole('button', { name: '模型设置 1', exact: true })
            const card = page.getByRole('dialog', { name: '模型设置 1' })
            const table = dialog.locator('[class*="modelTableScroller"]')
            await trigger.scrollIntoViewIfNeeded()
            const [tableBefore, rowBefore] = await Promise.all([table.boundingBox(), trigger.locator('..').boundingBox()])
            if (tableBefore === null || rowBefore === null) throw new Error('DeepSeek 模型行未绘制')
            await trigger.click()
            await card.waitFor()
            expect(await card.evaluate(node => node.closest('[class*="modelTableScroller"]') === null)).toBe(true)
            expect(await dialog.evaluate(node =>
              !node.contains(document.querySelector('[role="dialog"][aria-label="模型设置 1"]')))).toBe(true)
            expect(await table.boundingBox()).toEqual(tableBefore)
            expect(await trigger.locator('..').boundingBox()).toEqual(rowBefore)
            const cardBox = await card.boundingBox()
            if (cardBox === null) throw new Error('DeepSeek 模型独立窗口未绘制')
            expect(cardBox.x).toBeGreaterThanOrEqual(0)
            expect(cardBox.x + cardBox.width).toBeLessThanOrEqual(viewport.width + 1)
            expect(cardBox.y).toBeGreaterThanOrEqual(0)
            expect(cardBox.y + cardBox.height).toBeLessThanOrEqual(viewport.height + 1)
            expect(cardBox.x + cardBox.width / 2).toBeCloseTo(viewport.width / 2, 0)
            expect(cardBox.y + cardBox.height / 2).toBeCloseTo(viewport.height / 2, 0)
            const vision = card.getByRole('button', { name: '视觉', exact: true })
            const initialVision = await vision.getAttribute('aria-pressed')
            expect(['true', 'false']).toContain(initialVision)
            await vision.click()
            expect(await vision.getAttribute('aria-pressed')).toBe(initialVision === 'true' ? 'false' : 'true')
            await vision.click()
            expect(await vision.getAttribute('aria-pressed')).toBe(initialVision)
            await card.getByRole('button', { name: '取消', exact: true }).click()
            await expect.poll(() => card.count()).toBe(0)
            expect(await trigger.evaluate(node => document.activeElement === node)).toBe(true)
            await modelId.scrollIntoViewIfNeeded()
          }
          if (process.env.DSH_SCREENSHOT_DIR !== undefined) {
            await page.screenshot({ path: join(process.env.DSH_SCREENSHOT_DIR, `settings-${viewport.width}-${sections.indexOf(section)}.png`) })
          }
        }
        const close = dialog.getByRole('button', { name: '返回', exact: true })
        await close.scrollIntoViewIfNeeded()
        const closeBox = await close.boundingBox()
        if (closeBox === null) throw new Error('设置返回按钮未绘制')
        expect(await close.evaluate((node, point) => {
          const hit = document.elementFromPoint(point.x, point.y)
          return hit !== null && (hit === node || node.contains(hit))
        }, { x: closeBox.x + closeBox.width / 2, y: closeBox.y + closeBox.height / 2 })).toBe(true)
      }
      await dialog.getByRole('button', { name: '返回', exact: true }).click()
      await expect.poll(() => dialog.count()).toBe(0)
      expect(tripwire.pageErrors).toEqual([])
    } catch (error) {
      // 在清理弹窗和视口前保存失败现场，随后保留原始断言错误。
      await saveFailureShot(page, 'web-e2e-settings-stable-geometry')
      throw error
    } finally {
      try {
        const modelDialog = page.getByRole('dialog', { name: '模型设置 1', exact: true })
        if (await modelDialog.count() > 0) {
          await modelDialog.getByRole('button', { name: '取消', exact: true }).click()
          await modelDialog.waitFor({ state: 'hidden', timeout: 5_000 })
        }
        if (await dialog.count() > 0) {
          await dialog.getByRole('button', { name: '返回', exact: true }).first().click()
          await dialog.waitFor({ state: 'hidden', timeout: 5_000 })
        }
      } finally {
        await page.setViewportSize({ width: 1680, height: 1000 })
      }
    }
  }, 60_000)

  it('stores Permission as the default for future sessions without changing an existing session', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-settings-permission'))
    const existing = scaffold.ctx.sessions.create(SessionId('settings-permission-before'))
    expect(existing.events.find(event => event.type === 'permission/preset')?.data)
      .toEqual({ preset: 'workspace-write' })

    await page.getByRole('button', { name: '设置', exact: true }).click()
    const dialog = settingsPage(page)
    await dialog.waitFor({ timeout: 10_000 })
    const selector = dialog.getByRole('button', { name: '工作区写入' })
    await selector.waitFor({ timeout: 10_000 })
    await expect.poll(() => selector.isEnabled(), { timeout: 5_000 }).toBe(true)
    await selector.click()
    await page.getByRole('menuitem', { name: '只读' }).click()
    await dialog.getByRole('button', { name: '只读' }).waitFor({ timeout: 10_000 })

    const document = await readFile(join(scaffold.harnessHome, 'settings.yaml'), 'utf8')
    expect(document).toContain('permission:')
    expect(document).toContain('defaultPreset: read-only')
    expect(existing.events.find(event => event.type === 'permission/preset')?.data)
      .toEqual({ preset: 'workspace-write' })

    const created = scaffold.ctx.sessions.create(SessionId('settings-permission-after'))
    expect(created.events.map(event => [event.type, event.data])).toEqual([
      ['permission/preset', { preset: 'read-only' }],
      ['sandbox/mode', { mode: 'read-only' }],
      ['approval/policy', { policy: 'ask' }],
    ])

    await dialog.getByRole('button', { name: '只读' }).click()
    await page.getByRole('menuitem', { name: '完全访问' }).click()
    const confirmation = page.getByRole('dialog', { name: '确认启用完全访问？' })
    const enable = confirmation.getByRole('button', { name: '启用完全访问' })
    expect(await enable.isDisabled()).toBe(true)
    await confirmation.getByRole('checkbox').click()
    await enable.click()
    await dialog.getByRole('button', { name: '完全访问' }).waitFor({ timeout: 10_000 })
    const confirmedDocument = await readFile(join(scaffold.harnessHome, 'settings.yaml'), 'utf8')
    expect(confirmedDocument).toContain('defaultPreset: danger-full-access')
    const confirmed = scaffold.ctx.sessions.create(SessionId('settings-permission-confirmed'))
    expect(confirmed.events.map(event => [event.type, event.data])).toEqual([
      ['permission/preset', { preset: 'danger-full-access' }],
      ['sandbox/mode', { mode: 'danger-full-access' }],
      ['approval/policy', { policy: 'never' }],
    ])
    await page.keyboard.press('Escape')
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('uses the persisted dark preference while plugins are still loading', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-settings-boot-theme'))
    await page.emulateMedia({ colorScheme: 'light' })
    const initialDialog = await openAppearancePage(page)
    const darkCube = initialDialog.getByRole('button', { name: '深色' })
    await darkCube.click()
    await expect.poll(() => darkCube.getAttribute('aria-pressed'), { timeout: 5_000 }).toBe('true')
    await expect.poll(async () => readFile(join(scaffold.harnessHome, 'settings.yaml'), 'utf8'), { timeout: 5_000 })
      .toMatch(/ui-theme:\n\s+preference: dark/)
    await page.keyboard.press('Escape')

    // Hold real plugin bundles so the shell-owned loading page remains observable.
    const pluginPattern = /\/plugins\/coding-client-ui-theme\/client\.js(?:\?.*)?$/
    let releaseBundles = (): void => {}
    const bundlesReleased = new Promise<void>((resolve) => { releaseBundles = resolve })
    await page.route(pluginPattern, async (route) => {
      await bundlesReleased
      await route.continue()
    })

    const warningStart = tripwire.warnings.length
    let reload: ReturnType<Page['reload']> | undefined
    try {
      reload = page.reload({ waitUntil: 'domcontentloaded' })
      const loading = page.getByText('正在加载插件…', { exact: true })
      await loading.waitFor({ timeout: 10_000 })
      const state = await loading.evaluate((element) => {
        const boot = element.parentElement?.parentElement
        if (boot === undefined || boot === null) throw new Error('loading hint is detached from the boot page')
        return {
          attr: document.body.hasAttribute('data-ds-dark-theme'),
          background: getComputedStyle(boot).backgroundColor,
          colorScheme: document.documentElement.style.colorScheme,
        }
      })
      expect(state).toEqual({
        attr: true,
        background: 'rgb(21, 21, 23)',
        colorScheme: 'dark',
      })
    } finally {
      releaseBundles()
      await reload
      await page.unroute(pluginPattern)
    }

    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    acknowledgeReloadConnectionLoss(tripwire, warningStart)
    const restoredDialog = await openAppearancePage(page)
    const systemCube = restoredDialog.getByRole('button', { name: '跟随系统', exact: true })
    await systemCube.click()
    await expect.poll(() => systemCube.getAttribute('aria-pressed'), { timeout: 5_000 }).toBe('true')
    await expect.poll(() => page.evaluate(() => document.body.hasAttribute('data-ds-dark-theme')), {
      timeout: 5_000,
    }).toBe(false)
    await page.keyboard.press('Escape')
    expect(tripwire.pageErrors).toEqual([])
  }, 90_000)

  it('flips the theme through the Appearance cubes and persists across reload and a distinct port', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-settings-appearance'))
    interface ThemeState {
      attr: boolean
      background: string
      /** Pre-migration localStorage key; the Host-backed world never writes it. */
      legacy: string | null
      themeColor: string | null
      themeColorCount: number
      token: string
    }
    const readState = async (target: Page = page): Promise<ThemeState> => await target.evaluate(() => {
      const metas = document.head.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')
      const computed = getComputedStyle(document.body)
      return {
        attr: document.body.hasAttribute('data-ds-dark-theme'),
        background: computed.backgroundColor,
        legacy: localStorage.getItem('dsh.theme'),
        themeColor: metas[0]?.content ?? null,
        themeColorCount: metas.length,
        token: computed.getPropertyValue('--dsw-alias-bg-base').trim(),
      }
    })
    const expectThemeColorSynchronized = (state: ThemeState): void => {
      expect(state.themeColorCount).toBe(1)
      expect(state.background).not.toBe('rgba(0, 0, 0, 0)')
      expect(state.themeColor).toBe(state.background)
    }
    // Pin the OS scheme to light so the default `system` preference resolves
    // light and the dark flip below is unambiguously the gesture's doing.
    await page.emulateMedia({ colorScheme: 'light' })
    const light = await readState()
    expect(light.attr).toBe(false)
    expectThemeColorSynchronized(light)

    const dialog = await openAppearancePage(page)
    const darkCube = dialog.getByRole('button', { name: '深色' })
    expect(await darkCube.getAttribute('aria-pressed')).toBe('false')
    await darkCube.click()
    // The full cascade: pressed state, Host-backed preference, body attribute,
    // alias token flip — all from one real user gesture.
    await expect.poll(() => darkCube.getAttribute('aria-pressed'), { timeout: 5_000 }).toBe('true')
    const dark = await readState()
    expect(dark.attr).toBe(true)
    expect(dark.legacy).toBeNull()
    expect(dark.token).not.toBe(light.token)
    expectThemeColorSynchronized(dark)
    await expect.poll(async () => readFile(join(scaffold.harnessHome, 'settings.yaml'), 'utf8'), { timeout: 5_000 })
      .toMatch(/ui-theme:\n\s+preference: dark/)
    await page.keyboard.press('Escape')

    // Reload: the preference survives the background Host read + presenter update.
    const warningStart = tripwire.warnings.length
    await page.reload({ waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    acknowledgeReloadConnectionLoss(tripwire, warningStart)
    await page.emulateMedia({ colorScheme: 'light' })
    await expect.poll(async () => (await readState()).attr, { timeout: 5_000 }).toBe(true)
    const reloaded = await readState()
    expect(reloaded.legacy).toBeNull()
    expectThemeColorSynchronized(reloaded)

    // A second live Host binds another ephemeral port but shares the same
    // user-settings home. Its fresh origin has no theme localStorage and still
    // converges to dark before the settings dialog opens.
    const second = await launchReadyScaffold({ harnessHome: scaffold.harnessHome })
    const secondPage = await browser.newPage({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    const secondTripwire = watchConsole(secondPage)
    try {
      expect(second.baseUrl).not.toBe(scaffold.baseUrl)
      await secondPage.emulateMedia({ colorScheme: 'light' })
      await secondPage.goto(second.baseUrl, { waitUntil: 'load' })
      await secondPage.waitForSelector('[class*="frame"]', { timeout: 30_000 })
      await expect.poll(async () => (await readState(secondPage)).attr, { timeout: 5_000 }).toBe(true)
      const secondState = await readState(secondPage)
      expect(secondState.legacy).toBeNull()
      expectThemeColorSynchronized(secondState)
      expect(secondTripwire.pageErrors).toEqual([])
      expect(secondTripwire.warnings).toEqual([])
    } finally {
      await secondPage.close()
      await second.close()
    }

    // `system` follows the emulated OS scheme (dark stays dark, light clears).
    const appearancePage = await openAppearancePage(page)
    const systemCube = appearancePage.getByRole('button', { name: '跟随系统', exact: true })
    await systemCube.click()
    await expect.poll(() => systemCube.getAttribute('aria-pressed'), { timeout: 5_000 }).toBe('true')
    await expect.poll(async () => (await readState()).attr, { timeout: 5_000 }).toBe(false)
    expectThemeColorSynchronized(await readState())
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect.poll(async () => (await readState()).attr, { timeout: 5_000 }).toBe(true)
    expectThemeColorSynchronized(await readState())
    // Restore for the specs that follow: light preference beats the emulated
    // dark OS scheme, leaving the shared page in the light default.
    await appearancePage.getByRole('button', { name: '浅色' }).click()
    await expect.poll(async () => (await readState()).attr, { timeout: 5_000 }).toBe(false)
    expectThemeColorSynchronized(await readState())
    await page.keyboard.press('Escape')
    expect(tripwire.pageErrors).toEqual([])
  }, 90_000)

  it('persists the busy-state Enter behavior across reload and a distinct port', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-settings-enter-behavior'))
    await page.getByRole('button', { name: '设置', exact: true }).click()
    const dialog = settingsPage(page)
    await dialog.waitFor({ timeout: 10_000 })
    await dialog.getByRole('button', { name: '排队发送' }).click()
    await page.getByRole('menuitem', { name: '插话发送' }).click()
    await dialog.getByRole('button', { name: '插话发送' }).waitFor({ timeout: 10_000 })
    expect(await page.evaluate(() => localStorage.getItem('dsh.conversation.busyEnter'))).toBeNull()
    await expect.poll(async () => readFile(join(scaffold.harnessHome, 'settings.yaml'), 'utf8'), { timeout: 5_000 })
      .toMatch(/ui-conversation:\n\s+busyEnter: steer/)
    await page.keyboard.press('Escape')

    const warningStart = tripwire.warnings.length
    await page.reload({ waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    acknowledgeReloadConnectionLoss(tripwire, warningStart)
    await page.getByRole('button', { name: '设置', exact: true }).click()
    const reloaded = settingsPage(page)
    await reloaded.getByRole('button', { name: '插话发送' }).waitFor({ timeout: 10_000 })

    const second = await launchReadyScaffold({ harnessHome: scaffold.harnessHome })
    const secondPage = await browser.newPage({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    const secondTripwire = watchConsole(secondPage)
    try {
      expect(second.baseUrl).not.toBe(scaffold.baseUrl)
      await secondPage.goto(second.baseUrl, { waitUntil: 'load' })
      await secondPage.waitForSelector('[class*="frame"]', { timeout: 30_000 })
      await secondPage.getByRole('button', { name: '设置', exact: true }).click()
      await settingsPage(secondPage)
        .getByRole('button', { name: '插话发送' }).waitFor({ timeout: 10_000 })
      expect(await secondPage.evaluate(() => localStorage.getItem('dsh.conversation.busyEnter'))).toBeNull()
      expect(secondTripwire.pageErrors).toEqual([])
      expect(secondTripwire.warnings).toEqual([])
    } finally {
      await secondPage.close()
      await second.close()
    }

    await reloaded.getByRole('button', { name: '插话发送' }).click()
    await page.getByRole('menuitem', { name: '排队发送' }).click()
    await reloaded.getByRole('button', { name: '排队发送' }).waitFor({ timeout: 10_000 })
    expect(await page.evaluate(() => localStorage.getItem('dsh.conversation.busyEnter'))).toBeNull()
    await expect.poll(async () => readFile(join(scaffold.harnessHome, 'settings.yaml'), 'utf8'), { timeout: 5_000 })
      .toMatch(/ui-conversation:\n\s+busyEnter: queue/)
    await page.keyboard.press('Escape')
    expect(tripwire.pageErrors).toEqual([])
  }, 90_000)

  it('persists the settings language across reload and a distinct port', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-settings-language'))
    await page.getByRole('button', { name: '设置', exact: true }).click()
    const zhDialog = settingsPage(page)
    await zhDialog.waitFor({ timeout: 10_000 })
    // 文档语言跟随已组合客户端的当前语言，而非仅依赖服务端 HTML 的初始值。
    expect(await page.evaluate(() => document.documentElement.lang)).toBe('zh-CN')
    // 语言选择器显示当前语言的本名。
    const selector = zhDialog.getByRole('button', { name: '中文' })
    expect(await selector.getAttribute('aria-haspopup')).toBe('menu')
    await selector.click()
    await page.getByRole('menuitem', { name: 'English' }).click()
    // 切换后设置页的标题、导航和外观标签一起使用英文词典。
    const enDialog = settingsPage(page, 'Settings')
    await enDialog.waitFor({ timeout: 10_000 })
    // 已组合页面的 lang 属性也随显式选择更新。
    await expect.poll(() => page.evaluate(() => document.documentElement.lang), { timeout: 5_000 }).toBe('en')
    expect(await enDialog.getByRole('button', { name: 'General' }).getAttribute('aria-current')).toBe('true')
    await expect.poll(() => enDialog.getByText('Appearance', { exact: true }).count(), { timeout: 5_000 }).toBe(1)
    expect(await page.evaluate(() => localStorage.getItem('dsh.locale'))).toBeNull()
    await expect.poll(async () => readFile(join(scaffold.harnessHome, 'settings.yaml'), 'utf8'), { timeout: 5_000 })
      .toMatch(/locale:\n\s+preference: en/)
    // 刷新保持英文；本用例结束前恢复中文，避免影响共用页面的其他断言。
    const warningStart = tripwire.warnings.length
    await page.reload({ waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    acknowledgeReloadConnectionLoss(tripwire, warningStart)
    const enTrigger = page.getByRole('button', { name: 'Settings' })
    await enTrigger.waitFor({ timeout: 10_000 })

    // 另一端口仍读取共享 Host 文档里的显式英文选择。
    const second = await launchReadyScaffold({ harnessHome: scaffold.harnessHome })
    const secondPage = await browser.newPage({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    const secondTripwire = watchConsole(secondPage)
    try {
      expect(second.baseUrl).not.toBe(scaffold.baseUrl)
      await secondPage.goto(second.baseUrl, { waitUntil: 'load' })
      await secondPage.waitForSelector('[class*="frame"]', { timeout: 30_000 })
      await secondPage.getByRole('button', { name: 'Settings', exact: true }).click()
      await settingsPage(secondPage, 'Settings')
        .getByRole('button', { name: 'English' }).waitFor({ timeout: 10_000 })
      expect(await secondPage.evaluate(() => localStorage.getItem('dsh.locale'))).toBeNull()
      expect(secondTripwire.pageErrors).toEqual([])
      expect(secondTripwire.warnings).toEqual([])
    } finally {
      await secondPage.close()
      await second.close()
    }

    await enTrigger.click()
    await settingsPage(page, 'Settings').getByRole('button', { name: 'English' }).click()
    await page.getByRole('menuitem', { name: '中文' }).click()
    await settingsPage(page).waitFor({ timeout: 10_000 })
    expect(await page.evaluate(() => localStorage.getItem('dsh.locale'))).toBeNull()
    await expect.poll(async () => readFile(join(scaffold.harnessHome, 'settings.yaml'), 'utf8'), { timeout: 5_000 })
      .toMatch(/locale:\n\s+preference: zh/)
    await page.keyboard.press('Escape')
    expect(tripwire.pageErrors).toEqual([])
  }, 90_000)

  it('defaults to Chinese in an English browser until English is explicitly selected', async () => {
    const fresh = await launchReadyScaffold()
    const enPage = await browser.newPage({ viewport: { width: 1680, height: 1000 }, locale: 'en-US' })
    const enTripwire = watchConsole(enPage)
    onTestFailed(() => saveFailureShot(enPage, 'web-e2e-settings-browser-language'))
    try {
      await enPage.goto(fresh.baseUrl, { waitUntil: 'load' })
      await enPage.waitForSelector('[class*="frame"]', { timeout: 30_000 })
      expect(await enPage.evaluate(() => navigator.language)).toBe('en-US')
      expect(await enPage.evaluate(() => localStorage.getItem('dsh.locale'))).toBeNull()
      expect(await enPage.evaluate(() => document.documentElement.lang)).toBe('zh-CN')
      // 其他服务可写入设置文档；默认语言读取不得写入 locale 分节。
      expect(await settingsDocument(fresh.harnessHome)).not.toMatch(/(?:^|\n)locale:/u)
      await enPage.getByRole('button', { name: '设置', exact: true }).click()
      const zhDialog = settingsPage(enPage)
      await zhDialog.waitFor({ timeout: 10_000 })
      await zhDialog.getByRole('button', { name: '中文' }).click()
      await enPage.getByRole('menuitem', { name: 'English' }).click()
      const enDialog = settingsPage(enPage, 'Settings')
      await enDialog.waitFor({ timeout: 10_000 })
      await enDialog.getByRole('button', { name: 'English' }).waitFor({ timeout: 10_000 })
      await expect.poll(() => enDialog.getByRole('button', { name: 'Standard mode' }).isEnabled(), { timeout: 10_000 })
        .toBe(true)
      await expect.poll(() => enPage.evaluate(() => document.documentElement.lang), { timeout: 5_000 }).toBe('en')
      await expect.poll(async () => readFile(join(fresh.harnessHome, 'settings.yaml'), 'utf8'), { timeout: 5_000 })
        .toMatch(/locale:\n\s+preference: en/)
      // 保存状态是瞬时文案：等它消失再快照，基准里不留「Applying…」这类过程提示。
      await expect.poll(
        () => enDialog.getByRole('status').filter({ hasText: 'Applying…' }).count(),
        { timeout: 10_000 },
      ).toBe(0)
      const snapshot = await captureStableAria(enPage, 'main[aria-labelledby]:has(> div > nav)', fresh.workspaceCwd)
      await compareOrRefreshGolden(DIALOG_EN_EXPECTED, snapshot, MODE)
      expect(enTripwire.pageErrors).toEqual([])
      expect(enTripwire.warnings).toEqual([])
    } finally {
      await enPage.close()
      await fresh.close()
    }
  }, 90_000)

  it('defaults to Chinese when the browser requests an unsupported language', async () => {
    const fresh = await launchReadyScaffold()
    const frPage = await browser.newPage({ viewport: { width: 1680, height: 1000 }, locale: 'fr-FR' })
    const frTripwire = watchConsole(frPage)
    onTestFailed(() => saveFailureShot(frPage, 'web-e2e-settings-unshipped-language'))
    try {
      await frPage.goto(fresh.baseUrl, { waitUntil: 'load' })
      await frPage.waitForSelector('[class*="frame"]', { timeout: 30_000 })
      expect(await frPage.evaluate(() => localStorage.getItem('dsh.locale'))).toBeNull()
      await frPage.getByRole('button', { name: '设置', exact: true }).click()
      const dialog = settingsPage(frPage)
      await dialog.waitFor({ timeout: 10_000 })
      await dialog.getByRole('button', { name: '中文' }).waitFor({ timeout: 10_000 })
      await expect.poll(() => dialog.getByRole('button', { name: '标准模式' }).isEnabled(), { timeout: 10_000 })
        .toBe(true)
      expect(await frPage.evaluate(() => document.documentElement.lang)).toBe('zh-CN')
      // 其他服务可写入设置文档；默认语言读取不得写入 locale 分节。
      expect(await settingsDocument(fresh.harnessHome)).not.toMatch(/(?:^|\n)locale:/u)
      expect(frTripwire.pageErrors).toEqual([])
      expect(frTripwire.warnings).toEqual([])
    } finally {
      await frPage.close()
      await fresh.close()
    }
  }, 90_000)

  it.skipIf(MODE === 'record')('keeps the fixture inventory closed', async () => {
    expect(tripwire.warnings).toEqual([])
    await assertFixtureInventory(SNAPSHOT_DIR, ['dialog-en.expected.md', 'dialog.expected.md', 'plugins.expected.md'])
  })
})
