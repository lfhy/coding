/** 无会话 Hero 的双面板入口经真实 Web 装配创建空白会话并保持面板独立。 */
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { launchWebScaffold, watchConsole, type WebScaffold } from './scaffold.ts'
import { newEnglishPage } from './support.ts'

const SIDEBAR = '#dsh-layout-sidebar'
const WORKBENCH = '#dsh-layout-workbench'
const BOTTOM = '#dsh-layout-workbench-bottom'

describe('web e2e: no-session Hero panel actions', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    scaffold = await launchWebScaffold({})
    const executablePath = process.env.DSH_PLAYWRIGHT_EXECUTABLE_PATH
    browser = await chromium.launch(executablePath === undefined ? {} : { executablePath })
    page = await newEnglishPage(browser)
    tripwire = watchConsole(page)
    await page.goto(scaffold.baseUrl, { waitUntil: 'load' })
    await page.locator(SIDEBAR).waitFor({ timeout: 30_000 })
    await page.getByTestId('hero-greeting').waitFor({ timeout: 15_000 })
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  it('opens the feature menu first and keeps bottom and right panels independent', async () => {
    onTestFailed(async () => { await page.screenshot({ path: '/tmp/dsh-hero-panel-failed.png', fullPage: true }) })
    const sidebar = page.locator(SIDEBAR)
    const frame = sidebar.locator('..')
    const hero = page.locator('[data-phase="hero"]')
    const workbench = page.locator(WORKBENCH)
    const bottom = page.locator(BOTTOM)
    const bottomButton = hero.getByRole('button', { name: 'Show terminal panel' })
    const rightButton = hero.getByRole('button', { name: 'Open right sidebar' })

    // 初始态无会话也显示两个 Hero 按钮；关闭的面板仍挂载，但不在可访问树中。
    expect(scaffold.ctx.sessions.list()).toEqual([])
    expect(await hero.count()).toBe(1)
    expect(await frame.getAttribute('data-sidebar-collapsed')).toBeNull()
    expect(await frame.getAttribute('data-workbench-shown')).toBeNull()
    expect(await frame.getAttribute('data-bottom-open')).toBeNull()
    expect(await bottomButton.getAttribute('aria-pressed')).toBe('false')
    expect(await rightButton.getAttribute('aria-pressed')).toBe('false')
    expect(await workbench.getAttribute('aria-hidden')).toBe('true')
    expect(await bottom.getAttribute('aria-hidden')).toBe('true')
    const sidebarBox = await sidebar.boundingBox()
    expect(sidebarBox).not.toBeNull()

    await bottomButton.click()
    await expect.poll(() => frame.getAttribute('data-bottom-open'), { timeout: 15_000 }).toBe('true')
    expect(scaffold.ctx.sessions.list()).toHaveLength(1)
    expect(await frame.getAttribute('data-workbench-shown')).toBeNull()
    expect(await workbench.getAttribute('aria-hidden')).toBe('true')
    expect(await workbench.getAttribute('inert')).toBe('')
    expect(await bottom.getAttribute('aria-hidden')).toBeNull()
    expect(await bottom.getAttribute('inert')).toBeNull()
    const hideBottom = hero.getByRole('button', { name: 'Hide terminal panel' })
    await expect.poll(() => hideBottom.getAttribute('aria-pressed')).toBe('true')
    expect(await rightButton.getAttribute('aria-pressed')).toBe('false')
    expect(await frame.getAttribute('data-sidebar-collapsed')).toBeNull()
    expect((await sidebar.boundingBox())?.width).toBe(sidebarBox!.width)

    // Hero 仍在空白会话中，原按钮可收起底栏；切到文件时不连带重开底栏。
    await hideBottom.click()
    await expect.poll(() => frame.getAttribute('data-bottom-open')).toBeNull()
    expect(await bottom.getAttribute('aria-hidden')).toBe('true')
    expect(await bottom.getAttribute('inert')).toBe('')
    await rightButton.click()
    await expect.poll(() => frame.getAttribute('data-workbench-shown'), { timeout: 15_000 }).toBe('true')
    expect(await frame.getAttribute('data-bottom-open')).toBeNull()
    expect(await workbench.getAttribute('aria-hidden')).toBeNull()
    expect(await workbench.getAttribute('inert')).toBeNull()
    expect(await bottom.getAttribute('aria-hidden')).toBe('true')
    expect(await bottom.getAttribute('inert')).toBe('')
    const menu = page.getByRole('navigation', { name: 'Workbench features' })
    await expect.poll(() => menu.isVisible()).toBe(true)
    // 打开右栏时该会话还没有标签页，先弹出承载功能菜单的“新标签页”。
    const newTab = workbench.getByRole('tab', { name: 'New tab' })
    await expect.poll(() => newTab.getAttribute('aria-selected')).toBe('true')
    await expect.poll(async () => (await workbench.boundingBox())?.width ?? 0).toBeGreaterThan(300)
    expect(await menu.getByRole('button').count()).toBe(4)
    for (const name of ['Change history', 'Terminal', 'Browser', 'Files']) {
      expect(await menu.getByRole('button', { name: new RegExp(name) }).count()).toBe(1)
    }
    expect(await menu.getByRole('button', { name: /Change history/ }).isEnabled()).toBe(true)
    expect(await page.getByRole('complementary', { name: 'Workspace files' }).count()).toBe(0)
    await menu.getByRole('button', { name: 'Files' }).click()
    await expect.poll(() => page.getByRole('complementary', { name: 'Workspace files' }).count()).toBe(1)
    await expect.poll(() => page.getByText('Loading directory...', { exact: true }).count()).toBe(0)
    const collapseRight = hero.getByRole('button', { name: 'Collapse right sidebar' })
    expect(await collapseRight.getAttribute('aria-pressed')).toBe('true')
    expect(await frame.getAttribute('data-sidebar-collapsed')).toBeNull()
    expect((await sidebar.boundingBox())?.width).toBe(sidebarBox!.width)
    await collapseRight.click()
    await expect.poll(() => frame.getAttribute('data-workbench-shown')).toBeNull()
    expect(await workbench.getAttribute('aria-hidden')).toBe('true')
    expect(await hero.getByRole('button', { name: 'Open right sidebar' }).getAttribute('aria-pressed')).toBe('false')
    expect(await frame.getAttribute('data-sidebar-collapsed')).toBeNull()
    expect(new URL(page.url()).origin).toBe(new URL(scaffold.baseUrl).origin)
    expect(await page.title()).toContain('Coding')
    expect(await page.locator('vite-error-overlay').count()).toBe(0)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  }, 60_000)

  it('窄屏右栏覆盖原对话，放宽后原地停靠，收起后恢复草稿与焦点', async () => {
    const testPage = await newEnglishPage(browser)
    const health = watchConsole(testPage)
    try {
      await testPage.setViewportSize({ width: 1280, height: 800 })
      await testPage.goto(scaffold.baseUrl)
      const open = testPage.getByRole('button', { name: 'Open right sidebar' })
      const frame = testPage.locator('[data-window-frame]')
      const navigation = testPage.locator('[data-window-shell] > nav')
      const sidebar = testPage.locator(SIDEBAR)
      const mask = frame.locator('[data-workbench-mask]')
      const center = testPage.locator('#dsh-layout-floating-conversation')
      const right = testPage.locator(WORKBENCH)
      const drawer = testPage.getByRole('dialog', { name: 'Right workbench' })
      await open.click()
      await drawer.waitFor()
      await testPage.keyboard.press('Escape')
      await expect.poll(() => open.evaluate(node => node === document.activeElement)).toBe(true)
      const draft = center.locator('textarea:enabled').last()
      await draft.fill('Keep this draft')
      const originalWidth = (await center.boundingBox())!.width
      // 直接点击遮罩下的导航按钮和会话操作所在位置，不能误开设置或切换对话。
      for (const target of [navigation.locator('button:visible').last(), sidebar.locator('button:visible').first()]) {
        await open.click()
        await drawer.waitFor()
        expect(await mask.boundingBox()).toEqual({ x: 0, y: 0, width: 1280, height: 800 })
        expect(await navigation.getAttribute('inert')).toBe('')
        expect(await sidebar.getAttribute('inert')).toBe('')
        const box = (await target.boundingBox())!
        const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
        expect(await mask.evaluate((node, p) => document.elementFromPoint(p.x, p.y) === node, point)).toBe(true)
        await testPage.mouse.click(point.x, point.y)
        await mask.waitFor({ state: 'detached' })
        expect(await navigation.getAttribute('inert')).toBeNull()
        expect(await sidebar.getAttribute('inert')).toBeNull()
        expect(await draft.inputValue()).toBe('Keep this draft')
        expect(await frame.getAttribute('data-page-open')).toBeNull()
      }
      await open.click()
      await drawer.waitFor()
      expect((await center.boundingBox())?.width).toBe(originalWidth)
      expect(await center.getAttribute('inert')).toBe('')
      expect(await center.isVisible()).toBe(true)
      await drawer.getByRole('button', { name: 'Files', exact: true }).click()
      const manager = right.getByRole('tab', { name: 'File manager' })
      const managerId = await manager.getAttribute('id')
      await testPage.setViewportSize({ width: 1680, height: 900 })
      await expect.poll(() => frame.getAttribute('data-workbench-drawer')).toBeNull()
      await expect.poll(async () => (await center.boundingBox())!.width).toBeLessThan(originalWidth)
      expect((await center.boundingBox())!.width).toBeGreaterThanOrEqual(400)
      expect(await center.getAttribute('inert')).toBeNull()
      expect(await navigation.getAttribute('inert')).toBeNull()
      expect(await sidebar.getAttribute('inert')).toBeNull()
      expect(await manager.getAttribute('id')).toBe(managerId)
      for (const width of [1024, 768, 375]) {
        await testPage.setViewportSize({ width, height: 812 })
        await drawer.waitFor()
        await expect.poll(async () => {
          const [bounds, sheet] = await Promise.all([frame.boundingBox(), drawer.boundingBox()])
          return bounds && sheet && sheet.x > bounds.x && Math.abs(sheet.x + sheet.width - bounds.x - bounds.width) < 1
        }).toBe(true)
        expect(await manager.getAttribute('aria-selected')).toBe('true')
        expect(await testPage.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
        await expect.poll(() => frame.evaluate(node =>
          node.scrollWidth === node.clientWidth && node.scrollHeight === node.clientHeight)).toBe(true)
      }
      await mask.click({ position: { x: 18, y: 80 } })
      await expect.poll(() => drawer.count()).toBe(0)
      expect(await draft.inputValue()).toBe('Keep this draft')
      expect(await center.getAttribute('inert')).toBeNull()
      expect(health.pageErrors).toEqual([])
    } finally {
      await testPage.close()
    }
  }, 60_000)
})
