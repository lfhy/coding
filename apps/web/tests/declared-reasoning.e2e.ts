// 通过真实模型菜单、会话与请求组装验证推理档位和模式。仅用本地适配器接收模型请求。
import { mkdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import type { Browser, Locator, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { LlmAdapter, ReasoningEffortId, type GenerateOptions, type StreamChunk } from 'coding-llm'
import { foldRequestHeader, SessionId } from 'coding-session'
import { settingsNamespace } from 'coding-settings'
import {
  assertFixtureInventory, captureStableAria, compareOrRefreshGolden,
  launchWebScaffold, watchConsole, webSnapshotMode, type WebScaffold,
} from './scaffold.ts'
import { ZH_BROWSER_LOCALE, connectFreshWorkspaceZh, saveFailureShot } from './support.ts'

/** 将初始默认路由指向本场景声明的模型。 */
const OVERLAY = fileURLToPath(new URL('./declared-reasoning.overlay.yml', import.meta.url))
const SNAPSHOT_DIR = fileURLToPath(new URL('./snapshots/declared-reasoning', import.meta.url))
const UI_EXPECTED = fileURLToPath(new URL('./snapshots/declared-reasoning/ui.expected.md', import.meta.url))
const MODE = webSnapshotMode()
const VISUAL_PROVIDER = 'reference-efforts'
const VISUAL_MODEL = 'astra'

function starFill(effort: Locator) {
  return effort.locator('[class*="sliderFill"]')
}

/** 根据 28px 滑块的有效行程定位档位，保留浏览器真实的指针命中和拖动行为。 */
async function railStops(slider: Locator) {
  const bounds = await slider.boundingBox()
  if (!bounds) throw new Error('推理滑轨不可见')
  const max = Number(await slider.getAttribute('max'))
  return (index: number): [number, number] => [
    bounds.x + 14 + (bounds.width - 28) * index / max, bounds.y + bounds.height / 2,
  ]
}

function starLayers(effort: Locator) {
  return starFill(effort).evaluate(fill =>
    ['::before', '::after'].map((pseudo) => {
      const style = getComputedStyle(fill, pseudo)
      return { stars: style.backgroundImage.includes('radial-gradient'), transform: style.transform }
    }))
}

async function expectMovingStars(effort: Locator) {
  const initial = await starLayers(effort)
  expect(initial.every(layer => layer.stars)).toBe(true)
  await expect.poll(async () => (await starLayers(effort)).every((layer, index) =>
    layer.transform !== initial[index]?.transform)).toBe(true)
}

async function expectStaticStars(page: Page, effort: Locator) {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    expect(await starLayers(effort)).toEqual([
      { stars: true, transform: 'none' },
      { stars: true, transform: 'none' },
    ])
  } finally {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  }
}

/** 为两种主题的强度面板提供含 Max 与 Ultra 的确切模型目录，不执行网络请求。 */
class ReferenceEffortAdapter extends LlmAdapter {
  readonly prompts: string[] = []
  readonly history: GenerateOptions['messages'][] = []

  override providerInfo(provider: string) { return { id: provider, name: 'Reference' } }

  override listModels(provider: string) {
    return Promise.resolve([{ provider, id: VISUAL_MODEL, name: '6 Astra' }])
  }

  override resolveModel(provider: string, model: string) {
    return Promise.resolve({
      provider, id: model, name: '6 Astra',
      reasoning: {
        efforts: ['off', 'minimal', 'low', 'medium', 'max', 'ultra'].map(id => ({
          id: ReasoningEffortId(id), name: id === 'ultra' ? 'Ultra' : id === 'max' ? 'Max' : id,
        })),
        defaultEffort: ReasoningEffortId('ultra'),
      },
    })
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.prompts.push(options.system ?? '')
    this.history.push(options.messages)
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: '已收到' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

describe.skipIf(MODE === 'record')('web e2e: declared reasoning efforts reach the composer', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>
  let effortSnapshot: string
  const adapter = new ReferenceEffortAdapter()
  const selections: Array<Record<string, unknown>> = []
  const modes: boolean[] = []

  beforeAll(async () => {
    scaffold = await launchWebScaffold({ extraOverlayPath: OVERLAY, localePreference: null })
    // 可选等级完全由模型声明；max 的底层 wire 值是 ultra，off 不发送推理参数。
    // 路由没有部署默认强度；适配器对具备推理能力的模型选择最高档 Max。
    await scaffold.ctx.settings.update(settingsNamespace('llm-pi-ai'), {
      providers: {
        'acme-gateway': {
          displayName: 'Acme Gateway',
          api: 'openai-completions',
          baseURL: 'https://gateway.acme.example/v1',
          models: [{
            id: 'acme-think',
            name: 'Acme Think',
            reasoningEfforts: { off: null, high: 'high', max: 'ultra' },
          }],
        },
      },
    })
    scaffold.ctx.effect(
      () => scaffold.ctx.llm.registerAdapter([VISUAL_PROVIDER], adapter),
      'declared reasoning visual adapter',
    )
    browser = await chromium.launch()
    page = await browser.newPage({
      viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE, colorScheme: 'dark', reducedMotion: 'no-preference',
    })
    tripwire = watchConsole(page)
    page.on('request', (request) => {
      if (request.url().endsWith('/continuous-mode/api-v2/toggle')) {
        modes.push((request.postDataJSON() as { enabled: boolean }).enabled)
      }
      if (!request.url().endsWith('/api/session.selectModel')) return
      const envelope = request.postDataJSON() as { payload: Record<string, unknown> }
      selections.push(envelope.payload)
    })
    await page.goto(scaffold.baseUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    await connectFreshWorkspaceZh(page, scaffold.workspaceCwd)
    expect(new URL(page.url()).origin).toBe(scaffold.baseUrl)
    expect(await page.title()).toContain('Coding')
    expect(await page.locator('vite-error-overlay').count()).toBe(0)
    expect(await page.evaluate(() => document.body.hasAttribute('data-ds-dark-theme'))).toBe(true)
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  it('模型面板在原位置淡入淡出，减少动态效果时直接关闭', async () => {
    const trigger = page.getByRole('button', { name: /^选择模型，当前/ })
    const effort = page.getByRole('dialog', { name: '推理等级与当前模型' })
    const events = await trigger.evaluateHandle((button) => {
      const parent = button.parentElement!
      const samples: { closing: boolean; left: number; pointer: string }[] = []
      const record = (event: TransitionEvent) => {
        const panel = event.target
        if (!(panel instanceof HTMLElement) || panel.parentElement !== parent || panel === button
          || event.propertyName !== 'opacity') return
        samples.push({ closing: panel.inert, left: panel.getBoundingClientRect().left, pointer: getComputedStyle(panel).pointerEvents })
      }
      parent.addEventListener('transitionrun', record)
      return { samples, stop: () => { parent.removeEventListener('transitionrun', record) } }
    })
    try {
      await trigger.click()
      await expect.poll(() => effort.evaluate(node => getComputedStyle(node).opacity)).toBe('1')
      await trigger.click()
      await expect.poll(() => events.evaluate(trace => trace.samples.length)).toBe(2)
      const [enter, exit] = await events.evaluate(trace => trace.samples)
      expect(enter?.closing).toBe(false)
      expect(exit).toEqual({ closing: true, left: enter?.left, pointer: 'none' })
      await expect.poll(() => page.locator('[aria-label="推理等级与当前模型"]').count()).toBe(0)

      await page.emulateMedia({ reducedMotion: 'reduce' })
      await trigger.click()
      expect(await effort.evaluate(node => getComputedStyle(node).transitionDuration)).toBe('0s')
      await trigger.click()
      expect(await page.locator('[aria-label="推理等级与当前模型"]').count()).toBe(0)
      expect(await events.evaluate(trace => trace.samples.length)).toBe(2)
    } finally {
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      await events.evaluate((trace) => { trace.stop() })
      await events.dispose()
    }
  })

  it('在模型公布的推理档位后追加持续模式，原生档位仍提交模型声明的值', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-declared-reasoning'))
    const trigger = page.getByRole('button', { name: /^选择模型/ })
    await trigger.waitFor({ timeout: 15_000 })
    expect(await trigger.textContent()).toBe('Acme ThinkMax')
    await trigger.click()
    const effort = page.getByRole('dialog', { name: '推理等级与当前模型' })
    await expect.poll(() => effort.getAttribute('aria-busy'), { timeout: 10_000 }).toBe('false')
    const slider = effort.getByRole('slider', { name: '调整推理等级' })
    await slider.waitFor()
    // 关闭推理、High、Max 和 ∞ 共用一个滑块。
    expect(await trigger.textContent()).toBe('Acme Think')
    expect(await effort.getByRole('slider').count()).toBe(1)
    expect(await effort.getByRole('switch').count()).toBe(0)
    expect(await effort.locator('[data-continuous-stop]').isVisible()).toBe(true)
    expect(await slider.getAttribute('min')).toBe('0')
    expect(await slider.getAttribute('max')).toBe('3')
    expect(await slider.getAttribute('step')).toBe('1')
    expect(await slider.getAttribute('aria-valuetext')).toBe('Max')
    await expectMovingStars(effort)
    await expectStaticStars(page, effort)
    expect(await effort.getByText('Max', { exact: true }).count()).toBe(1)
    expect(await effort.getByText('none', { exact: true }).count()).toBe(0)
    expect(await effort.getByRole('button', { name: /当前模型\s*Acme Think/ }).count()).toBe(1)
    effortSnapshot = await captureStableAria(page, '[role="dialog"][aria-label="推理等级与当前模型"]', scaffold.workspaceCwd)
    if (process.env.DSH_SCREENSHOT_DIR !== undefined) {
      await page.screenshot({ path: join(process.env.DSH_SCREENSHOT_DIR, 'reasoning-strength-desktop.png'), fullPage: false })
    }

    // 从适配器默认 Max 向左经过 High、off，再选回 High；档位映射不跳过关闭推理。
    await slider.focus()
    await slider.press('ArrowLeft')
    await expect.poll(() => slider.getAttribute('aria-valuetext')).toBe('High')
    expect((await starLayers(effort)).some(layer => layer.stars)).toBe(false)
    await expect.poll(() => selections.at(-1), { timeout: 10_000 }).toMatchObject({
      provider: 'acme-gateway', model: 'acme-think', reasoningEffort: 'high',
    })
    await expect.poll(() => effort.getAttribute('aria-busy')).toBe('false')
    await slider.press('ArrowLeft')
    await expect.poll(() => slider.getAttribute('aria-valuetext')).toBe('none')
    await effort.getByText('none', { exact: true }).waitFor()
    await expect.poll(() => selections.at(-1), { timeout: 10_000 }).toMatchObject({
      provider: 'acme-gateway', model: 'acme-think', reasoningEffort: 'off',
    })
    await expect.poll(() => effort.getAttribute('aria-busy')).toBe('false')
    await slider.press('ArrowRight')
    await expect.poll(() => slider.getAttribute('aria-valuetext')).toBe('High')
    await effort.getByText('High', { exact: true }).waitFor()
    await expect.poll(() => selections.at(-1), { timeout: 10_000 }).toMatchObject({
      provider: 'acme-gateway', model: 'acme-think', reasoningEffort: 'high',
    })
    expect(typeof selections.at(-1)?.sessionId).toBe('string')
    await expect.poll(
      async () => readFile(join(scaffold.harnessHome, 'settings.yaml'), 'utf8'),
      { timeout: 10_000 },
    ).toContain('reasoningEffort: high')
    await expect.poll(() => trigger.getAttribute('aria-label'), { timeout: 10_000 })
      .toBe('选择模型，当前 Acme Think，推理等级 High')
    expect(await effort.isVisible()).toBe(true)
    expect(tripwire.warnings).toEqual([])
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('opens the two-column model browser from the current-model link and filters its rows', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-declared-reasoning-models'))
    const effort = page.getByRole('dialog', { name: '推理等级与当前模型' })
    await effort.getByRole('button', { name: /当前模型\s*Acme Think/ }).click()
    const models = page.getByRole('dialog', { name: '选择模型' })
    expect(await page.getByRole('button', { name: /^选择模型，当前/ }).textContent()).toBe('Acme Think')
    await expect.poll(() => models.getAttribute('aria-busy')).toBe('false')
    const providers = models.locator('[aria-label="渠道列表"]')
    const channel = providers.getByRole('button', { name: 'Acme Gateway' })
    await channel.waitFor()
    expect(await channel.getAttribute('aria-pressed')).toBe('true')
    const model = models.getByRole('button', { name: 'Acme Think' })
    await model.waitFor()
    expect(await model.getAttribute('aria-current')).toBe('true')
    const providerBounds = await providers.boundingBox()
    const modelBounds = await model.boundingBox()
    expect(providerBounds).not.toBeNull()
    expect(modelBounds).not.toBeNull()
    expect(providerBounds!.x + providerBounds!.width).toBeLessThanOrEqual(modelBounds!.x)
    if (process.env.DSH_SCREENSHOT_DIR !== undefined) {
      await page.screenshot({ path: join(process.env.DSH_SCREENSHOT_DIR, 'reasoning-model-browser-desktop.png'), fullPage: false })
    }

    const search = models.getByRole('searchbox', { name: '搜索模型' })
    await search.fill('not-a-declared-model')
    await models.getByText('没有匹配的模型。').waitFor()
    expect(await model.count()).toBe(0)
    await search.fill('think')
    await model.waitFor()
    expect(await models.getByRole('button', { name: 'Acme Think' }).count()).toBe(1)
    await models.getByRole('button', { name: '返回推理等级' }).click()
    await effort.waitFor()
    expect(await effort.getByRole('slider').getAttribute('aria-valuetext')).toBe('High')
    await page.keyboard.press('Escape')
    await effort.waitFor({ state: 'detached' })
    expect(await page.getByRole('button', { name: /^选择模型/ }).evaluate(node => node === document.activeElement)).toBe(true)
    expect(await page.getByRole('button', { name: /^选择模型/ }).textContent()).toBe('Acme ThinkHigh')
    expect(tripwire.warnings).toEqual([])
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('∞ 是最后一档，点按和拖动不收起面板，向左一档选中 Max', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-persistent-effort'))
    const trigger = page.getByRole('button', { name: /^选择模型/ })
    const effort = page.getByRole('dialog', { name: '推理等级与当前模型' })
    await trigger.click()
    const slider = effort.getByRole('slider')
    const infinity = effort.locator('[data-continuous-stop]')
    const settled = async (name: string) => {
      await expect.poll(() => slider.getAttribute('aria-valuetext')).toBe(name)
      await expect.poll(() => effort.getAttribute('aria-busy')).toBe('false')
      expect(await effort.locator('strong').textContent()).toBe(name)
    }
    await settled('High')
    const bounds = await effort.boundingBox()
    if (!bounds) throw new Error('未找到推理面板')
    const stop = await railStops(slider)
    const control = await slider.elementHandle()
    if (!control) throw new Error('未找到推理滑块')
    await page.mouse.click(...stop(3))
    await settled('Persistent')
    expect(await effort.boundingBox()).toEqual(bounds)
    await expect.poll(() => control.evaluate(node => node === document.activeElement)).toBe(true)
    expect(await trigger.textContent()).toBe('Acme ThinkPersistent')
    expect(await slider.count()).toBe(1)
    expect(await effort.locator('canvas').count()).toBe(0)
    const track = await starFill(effort).boundingBox()
    const knob = await infinity.boundingBox()
    expect(track).not.toBeNull()
    expect(knob).not.toBeNull()
    expect(Math.abs(track!.x + track!.width - (knob!.x + knob!.width / 2))).toBeLessThan(1)
    expect(await slider.evaluate((node) => {
      const rect = node.getBoundingClientRect()
      return document.elementFromPoint(rect.right - 14, rect.y + rect.height / 2) === node
    })).toBe(true)

    await expectMovingStars(effort)
    await expectStaticStars(page, effort)
    await expectMovingStars(effort)
    const previous = selections.length
    await page.mouse.click(...stop(3))
    await settled('Persistent')
    await page.mouse.move(...stop(3))
    await page.mouse.down()
    await page.mouse.move(...stop(2), { steps: 8 })
    await expect.poll(() => effort.locator('strong').textContent()).toBe('Max')
    expect(modes).toEqual([true])
    expect(selections).toHaveLength(previous)
    await page.mouse.up()
    await settled('Max')
    expect(modes).toEqual([true, false])
    expect(selections.at(-1)?.reasoningEffort).toBe('max')
    expect(await control.evaluate(node => node.isConnected)).toBe(true)
    expect(await effort.boundingBox()).toEqual(bounds)

    await page.mouse.move(...stop(2))
    await page.mouse.down()
    await page.mouse.move(...stop(3), { steps: 8 })
    await page.mouse.up()
    await settled('Persistent')
    await effort.locator('strong').click()
    await page.mouse.move(bounds.x - 12, bounds.y + 18)
    await page.mouse.down()
    await page.mouse.move(bounds.x + 60, bounds.y + 18, { steps: 5 })
    await page.mouse.up()
    expect(await effort.isVisible()).toBe(true)
    await page.mouse.move(8, 8)
    await page.mouse.down()
    expect(await effort.isVisible()).toBe(true)
    await page.mouse.up()
    await effort.waitFor({ state: 'detached' })
    expect(await trigger.textContent()).toBe('Acme ThinkPersistent')
    await trigger.click()
    await settled('Persistent')
    await slider.press('ArrowLeft')
    await settled('Max')
    await slider.press('End')
    await settled('Persistent')
    await page.mouse.move(...stop(3))
    await page.mouse.down()
    const [highX, y] = stop(1)
    await page.mouse.move(highX, y - 150, { steps: 10 })
    await page.mouse.up()
    await settled('High')
    expect(selections.at(-1)?.reasoningEffort).toBe('high')
    expect(modes).toEqual([true, false, true, false, true, false])
    await effort.locator('strong').click()
    await page.keyboard.press('Escape')
    await expect.poll(() => trigger.textContent()).toBe('Acme ThinkHigh')
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('keeps both panels operable after narrowing and on a fresh narrow page', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-declared-reasoning-narrow'))
    await page.setViewportSize({ width: 375, height: 812 })
    await expect.poll(() => page.locator('[data-sidebar-collapsed]').getAttribute('data-sidebar-collapsed')).toBe('true')
    await expect.poll(async () => (await page.locator('#dsh-layout-sidebar').boundingBox())?.width ?? 375)
      .toBeLessThanOrEqual(56)
    const trigger = page.getByRole('button', { name: /^选择模型/ })
    expect(await trigger.textContent()).toBe('Acme ThinkHigh')
    await trigger.click()
    const effort = page.getByRole('dialog', { name: '推理等级与当前模型' })
    await effort.waitFor()
    await expect.poll(() => effort.getAttribute('aria-busy')).toBe('false')
    const bounds = await effort.boundingBox()
    expect(bounds).not.toBeNull()
    expect(bounds!.x).toBeGreaterThanOrEqual(0)
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(375)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
    const slider = effort.getByRole('slider', { name: '调整推理等级' })
    expect(await slider.evaluate((node) => {
      const bounds = node.getBoundingClientRect()
      return node.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2))
    })).toBe(true)
    if (process.env.DSH_SCREENSHOT_DIR !== undefined) {
      await page.screenshot({ path: join(process.env.DSH_SCREENSHOT_DIR, 'reasoning-strength-375.png'), fullPage: false })
    }
    await effort.getByRole('button', { name: /当前模型\s*Acme Think/ }).click()
    const models = page.getByRole('dialog', { name: '选择模型' })
    await models.waitFor()
    const modelBounds = await models.boundingBox()
    expect(modelBounds).not.toBeNull()
    expect(modelBounds!.x).toBeGreaterThanOrEqual(0)
    expect(modelBounds!.x + modelBounds!.width).toBeLessThanOrEqual(375)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
    expect(await models.getByRole('button', { name: 'Acme Think' }).isVisible()).toBe(true)
    if (process.env.DSH_SCREENSHOT_DIR !== undefined) {
      await page.screenshot({ path: join(process.env.DSH_SCREENSHOT_DIR, 'reasoning-model-browser-375.png'), fullPage: false })
    }
    await page.keyboard.press('Escape')
    await effort.waitFor()
    await page.keyboard.press('Escape')
    await effort.waitFor({ state: 'detached' })
    expect(await trigger.evaluate(node => node === document.activeElement)).toBe(true)
    expect(tripwire.warnings).toEqual([])
    expect(tripwire.pageErrors).toEqual([])

    const fresh = await browser.newPage({ viewport: { width: 375, height: 812 }, locale: ZH_BROWSER_LOCALE, colorScheme: 'dark' })
    const freshTripwire = watchConsole(fresh)
    try {
      await fresh.goto(scaffold.baseUrl, { waitUntil: 'load' })
      await fresh.waitForSelector('[class*="frame"]', { timeout: 30_000 })
      await expect.poll(() => fresh.locator('[data-sidebar-collapsed]').getAttribute('data-sidebar-collapsed'))
        .toBe('true')
      const freshTrigger = fresh.getByRole('button', { name: /^选择模型/ })
      await freshTrigger.waitFor({ timeout: 15_000 })
      await freshTrigger.click()
      const freshMenu = fresh.getByRole('dialog', { name: '推理等级与当前模型' })
      await expect.poll(() => freshMenu.getAttribute('aria-busy')).toBe('false')
      const first = freshMenu.getByRole('slider', { name: '调整推理等级' })
      expect(await first.evaluate((node) => {
        const bounds = node.getBoundingClientRect()
        return node.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2))
      })).toBe(true)
      if (process.env.DSH_SCREENSHOT_DIR !== undefined) {
        await fresh.screenshot({ path: join(process.env.DSH_SCREENSHOT_DIR, 'model-menu-fresh-375.png'), fullPage: false })
      }
      expect(await fresh.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
      expect(freshTripwire.warnings).toEqual([])
      expect(freshTripwire.pageErrors).toEqual([])
    } finally {
      await fresh.close()
    }
  }, 60_000)

  it('previews the Ultra and Max palettes for an exact model without sending a prompt', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-reference-effort-colors'))
    await page.setViewportSize({ width: 1680, height: 1000 })
    const trigger = page.getByRole('button', { name: /^选择模型/ })
    await trigger.click()
    await page.getByRole('dialog', { name: '推理等级与当前模型' })
      .getByRole('button', { name: /当前模型/ }).click()
    const models = page.getByRole('dialog', { name: '选择模型' })
    await models.getByRole('group', { name: '渠道列表' }).getByRole('button', { name: 'Reference' }).click()
    await models.getByRole('button', { name: '6 Astra' }).click()
    await expect.poll(() => trigger.getAttribute('aria-label')).toContain('推理等级 Ultra')
    expect(await trigger.textContent()).toBe('6 AstraUltra')
    await trigger.click()
    expect(await trigger.textContent()).toBe('6 Astra')
    const effort = page.getByRole('dialog', { name: '推理等级与当前模型' })
    const title = effort.locator('strong')
    const slider = effort.getByRole('slider', { name: '调整推理等级' })
    await expect.poll(() => effort.getAttribute('aria-busy')).toBe('false')
    expect(await effort.getByRole('status').count()).toBe(0)
    await expect.poll(() => title.textContent()).toBe('Ultra')
    await expectMovingStars(effort)
    expect(await title.evaluate(node => getComputedStyle(node).color)).toBe('rgb(179, 86, 249)')
    expect(await starFill(effort).evaluate(node => getComputedStyle(node).backgroundImage))
      .toContain('linear-gradient')
    expect(await effort.getByRole('button', { name: '当前模型 6 Astra' }).textContent()).toBe('6 Astra')
    if (process.env.DSH_SCREENSHOT_DIR !== undefined) {
      await page.screenshot({ path: join(process.env.DSH_SCREENSHOT_DIR, 'reasoning-ultra-reference.png'), fullPage: false })
    }

    const stop = await railStops(slider)
    await page.mouse.move(...stop(5))
    await page.mouse.down()
    await page.mouse.move(...stop(4), { steps: 5 })
    await expect.poll(() => title.textContent()).toBe('Max')
    await expectMovingStars(effort)
    await expect.poll(() => title.evaluate(node => getComputedStyle(node).color)).toBe('rgb(24, 119, 238)')
    expect(selections.at(-1)?.reasoningEffort).toBe('ultra')
    await page.mouse.up()
    await expect.poll(() => selections.at(-1)?.reasoningEffort).toBe('max')
    if (process.env.DSH_SCREENSHOT_DIR !== undefined) {
      await page.screenshot({ path: join(process.env.DSH_SCREENSHOT_DIR, 'reasoning-max-reference.png'), fullPage: false })
    }
    await page.emulateMedia({ colorScheme: 'light' })
    await expect.poll(() => page.evaluate(() => document.body.hasAttribute('data-ds-dark-theme'))).toBe(false)
    const rail = slider.locator('..')
    expect(await effort.evaluate(node => getComputedStyle(node).backgroundColor)).toBe('rgb(255, 255, 255)')
    expect(await title.evaluate(node => getComputedStyle(node).color)).toBe('rgb(59, 130, 246)')
    expect(await rail.evaluate(node => getComputedStyle(node).backgroundColor)).toBe('rgb(229, 229, 229)')
    expect(await starFill(effort).evaluate(node => getComputedStyle(node).backgroundColor))
      .toBe('rgb(59, 130, 246)')
    expect(await trigger.evaluate(node => getComputedStyle(node).backgroundColor)).toBe('rgb(241, 243, 245)')
    if (process.env.DSH_SCREENSHOT_DIR !== undefined) {
      await page.screenshot({ path: join(process.env.DSH_SCREENSHOT_DIR, 'reasoning-max-light.png'), fullPage: false })
    }
    await page.setViewportSize({ width: 375, height: 812 })
    await expect.poll(() => page.locator('[data-sidebar-collapsed]').getAttribute('data-sidebar-collapsed')).toBe('true')
    await expect.poll(async () => (await page.locator('#dsh-layout-sidebar').boundingBox())?.width ?? 375)
      .toBeLessThanOrEqual(56)
    await expect.poll(async () => (await effort.boundingBox())?.x ?? -1).toBeGreaterThanOrEqual(0)
    // 375px 下菜单铺满对话列：窗口外壳两侧共 76px、收起的侧栏图标轨 56px，
    // 再留 12px 安全边距，面板至少占到剩余的全部宽度。
    await expect.poll(async () => (await effort.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(375 - 76 - 56 - 12)
    await expect.poll(async () => {
      const bounds = await effort.boundingBox()
      return bounds === null ? 376 : bounds.x + bounds.width
    }).toBeLessThanOrEqual(375)
    if (process.env.DSH_SCREENSHOT_DIR !== undefined) {
      await page.screenshot({ path: join(process.env.DSH_SCREENSHOT_DIR, 'reasoning-max-light-375.png'), fullPage: false })
    }
    await page.setViewportSize({ width: 1680, height: 1000 })
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect.poll(() => page.evaluate(() => document.body.hasAttribute('data-ds-dark-theme'))).toBe(true)
    expect(await effort.evaluate(node => getComputedStyle(node).backgroundColor)).toBe('rgb(35, 35, 36)')
    await page.keyboard.press('Escape')
    await effort.waitFor({ state: 'detached' })
    expect(await trigger.textContent()).toBe('6 AstraMax')
    if (process.env.DSH_SCREENSHOT_DIR !== undefined) {
      await trigger.evaluate((node) => { (node as HTMLElement).blur() })
      await page.screenshot({ path: join(process.env.DSH_SCREENSHOT_DIR, 'reasoning-collapsed-reference.png'), fullPage: false })
    }
    expect(tripwire.warnings).toEqual([])
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('悬停重置按钮时在上方显示提示，点击后保持弹层并回到模型默认的 Ultra', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-reset-effort'))
    const trigger = page.getByRole('button', { name: /^选择模型/ })
    const effort = page.getByRole('dialog', { name: '推理等级与当前模型' })
    const reset = effort.getByRole('button', { name: '重置为默认' })
    const slider = effort.getByRole('slider')
    await trigger.click()
    await reset.hover()
    const tip = page.getByRole('tooltip')
    await tip.waitFor({ timeout: 3000 })
    expect(await tip.textContent()).toBe('重置为默认')
    const bubble = await tip.boundingBox()
    const button = await reset.boundingBox()
    expect(button!.y - bubble!.y - bubble!.height).toBeCloseTo(4)
    await reset.click()
    await tip.waitFor({ state: 'hidden' })
    await expect.poll(() => slider.getAttribute('aria-valuetext')).toBe('Ultra')
    expect(await reset.isDisabled()).toBe(true)
    expect(selections.at(-1)).not.toHaveProperty('reasoningEffort')
    await slider.press('ArrowLeft')
    await expect.poll(() => trigger.textContent()).toBe('6 Astra')
    await expect.poll(() => reset.isEnabled()).toBe(true)
    await page.keyboard.press('Escape')
    await expect.poll(() => trigger.textContent()).toBe('6 AstraMax')
  }, 60_000)

  it('闪电跟随 Max 和 Persistent 的颜色，按会话开关控制实际请求，并可从日志重建', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-fast-mode'))
    const id = selections.at(-1)?.sessionId
    if (typeof id !== 'string') throw new Error('缺少模型选择所属会话')
    const agent = scaffold.ctx.agents.get(SessionId(id))
    if (!agent) throw new Error('当前会话尚未加载')
    const trigger = page.getByRole('button', { name: /^选择模型/ })
    const effort = page.getByRole('dialog', { name: '推理等级与当前模型' })
    const fast = effort.getByRole('button', { name: '快速模式' })
    const slider = effort.getByRole('slider')
    const color = (control: Locator) => control.evaluate(element => getComputedStyle(element).color)
    const settled = () => expect.poll(() => effort.getAttribute('aria-busy')).toBe('false')
    const send = async (index: number) => {
      await page.keyboard.press('Escape')
      const input = page.locator('textarea:visible:enabled').first()
      await input.fill(`验证快速模式 ${String(index)}`)
      await input.press('Enter')
      await expect.poll(() => adapter.prompts.length, { timeout: 15_000 }).toBe(index)
      await agent.whenIdle()
      const prompt = adapter.prompts[index - 1]
      if (prompt === undefined) throw new Error('本地适配器未收到预期的请求')
      expect(foldRequestHeader(agent.session.events)?.system).toBe(prompt)
      return prompt
    }
    await page.emulateMedia({ colorScheme: 'light' })
    await trigger.click()
    await settled()
    expect(await fast.getAttribute('aria-pressed')).toBe('false')
    await fast.click()
    await settled()
    expect(await fast.getAttribute('aria-pressed')).toBe('true')
    expect(await color(fast)).toBe(await color(effort.locator('strong')))
    await page.mouse.move(0, 0)
    await fast.hover()
    const tip = page.getByRole('tooltip')
    await tip.waitFor({ timeout: 3000 })
    expect(await tip.innerText()).toBe('1.5 倍速度\n用量更多')
    const bubble = await tip.boundingBox()
    const bolt = await fast.boundingBox()
    expect(bolt!.y - bubble!.y - bubble!.height).toBeCloseTo(4)
    const blue = await color(fast)
    await expectMovingStars(effort)
    const stop = await railStops(slider)
    await page.mouse.click(...stop(6))
    await settled()
    expect(await slider.getAttribute('aria-valuetext')).toBe('Persistent')
    expect(await fast.getAttribute('aria-pressed')).toBe('true')
    expect(await color(fast)).not.toBe(blue)
    expect(await color(fast)).toBe(await color(effort.locator('strong')))
    await page.mouse.click(...stop(4))
    await settled()
    expect(await slider.getAttribute('aria-valuetext')).toBe('Max')
    expect(await color(fast)).toBe(blue)
    await slider.press('End')
    await settled()
    await effort.getByRole('button', { name: '重置为默认' }).click()
    await expect.poll(() => effort.getByRole('slider').getAttribute('aria-valuetext')).toBe('Ultra')
    expect(await fast.getAttribute('aria-pressed')).toBe('true')
    const on = await send(1)
    await trigger.click()
    await settled()
    expect(await fast.getAttribute('aria-pressed')).toBe('true')
    await fast.click()
    await settled()
    expect(await fast.getAttribute('aria-pressed')).toBe('false')
    const off = await send(2)
    const extra = on.split('\n\n').filter(section => !off.includes(section))
    expect(extra).toHaveLength(1)
    await compareOrRefreshGolden(join(SNAPSHOT_DIR, 'fast-mode.expected.md'), extra.join('\n\n'), MODE)
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('新对话分别继承闪电与 ∞，首条请求生效，原对话不受后续选择影响', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-mode-defaults'))
    const trigger = page.getByRole('button', { name: /^选择模型，当前/ })
    const effort = page.getByRole('dialog', { name: '推理等级与当前模型' })
    const fast = effort.getByRole('button', { name: '快速模式' })
    const slider = effort.getByRole('slider')
    const settled = () => expect.poll(() => effort.getAttribute('aria-busy')).toBe('false')
    const flash = (await readFile(join(SNAPSHOT_DIR, 'fast-mode.expected.md'), 'utf8')).trim()
    const setup = '## Persistent quality mode — autonomous objective setup'
    const seen = new Set(selections.map(item => String(item.sessionId)))
    const original = selections.at(-1)?.sessionId
    if (typeof original !== 'string') throw new Error('缺少原会话标识')
    const sendInNew = async (persistent: boolean, fastMode: boolean) => {
      const firstStatus = page.waitForResponse((response) => {
        const url = new URL(response.url())
        return url.pathname === '/continuous-mode/api-v2/status' && !seen.has(url.searchParams.get('sessionId') ?? '')
      }, { timeout: 15_000 })
      await page.getByRole('button', { name: '新建对话', exact: true }).first().click()
      const id = new URL((await firstStatus).url()).searchParams.get('sessionId')
      if (!id) throw new Error('新会话缺少会话标识')
      seen.add(id)
      const agent = scaffold.ctx.agents.get(SessionId(id))
      if (!agent) throw new Error('新会话尚未加载')
      await trigger.click()
      await settled()
      await expect.poll(() => fast.getAttribute('aria-pressed')).toBe(String(fastMode))
      await expect.poll(async () => await slider.getAttribute('aria-valuetext') === 'Persistent').toBe(persistent)
      expect(scaffold.ctx.goals.get(agent)).toBeUndefined()
      await page.keyboard.press('Escape')
      const index = adapter.prompts.length
      const input = page.locator('textarea:visible:enabled').first()
      await input.fill(`验证新对话 ${String(index)}`)
      await input.press('Enter')
      await expect.poll(() => adapter.prompts.length, { timeout: 15_000 }).toBe(index + 1)
      await agent.whenIdle()
      const prompt = adapter.prompts[index]
      expect(prompt?.includes(flash)).toBe(fastMode)
      expect(prompt).not.toContain(setup)
      expect(JSON.stringify(adapter.history[index]).includes(setup)).toBe(persistent)
      expect(foldRequestHeader(agent.session.events)?.system).toBe(prompt)
      expect(agent.session.events.filter(event => event.type === 'fast-mode/change')).toHaveLength(fastMode ? 1 : 0)
      await trigger.click()
      await settled()
      return agent
    }
    await trigger.click()
    await settled()
    await fast.click()
    await settled()
    await slider.press('End')
    await settled()
    const first = await sendInNew(true, true)
    await fast.click()
    await settled()
    await sendInNew(true, false)
    await effort.getByRole('button', { name: '重置为默认' }).click()
    await settled()
    await fast.click()
    await settled()
    await sendInNew(false, true)
    await fast.click()
    await settled()
    await sendInNew(false, false)
    await page.keyboard.press('Escape')
    for (const [id, fastMode] of [[original, true], [first.id, false]] as const) {
      const old = await page.request.get(`${scaffold.baseUrl}/continuous-mode/api-v2/status?sessionId=${encodeURIComponent(id)}`)
      expect(await old.json()).toMatchObject({ ok: true, state: { enabled: true, fastMode } })
    }
    expect(tripwire.pageErrors).toEqual([])
  }, 90_000)

  it('跨工作区复用关闭过闪电和 ∞ 的空白页，预览和首条请求都使用最新偏好', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-mode-reuse'))
    const sidebar = page.locator('#dsh-layout-sidebar')
    await sidebar.getByRole('tab', { name: '工作', exact: true }).click()
    const trigger = page.getByRole('button', { name: /^选择模型，当前/ })
    const effort = page.getByRole('dialog', { name: '推理等级与当前模型' })
    const fast = effort.getByRole('button', { name: '快速模式' })
    const slider = effort.getByRole('slider')
    const settled = () => expect.poll(() => effort.getAttribute('aria-busy')).toBe('false')
    const openBlank = async (title: string) => {
      await sidebar.getByRole('treeitem', { name: title, exact: true }).hover()
      await sidebar.getByRole('button', { name: `在“${title}”中新建会话` }).click()
      await expect.poll(() => page.getByRole('button', { name: '选择工作区', exact: true }).textContent()).toContain(title)
      await trigger.click()
      await settled()
    }
    const toggleBoth = async (enabled: boolean) => {
      await fast.click()
      await settled()
      await slider.press(enabled ? 'End' : 'ArrowLeft')
      await settled()
      expect(await fast.getAttribute('aria-pressed')).toBe(String(enabled))
      expect(await slider.getAttribute('aria-valuetext') === 'Persistent').toBe(enabled)
    }
    const workspaces = await Promise.all(['draft-a', 'draft-b'].map(async (title) => {
      const path = join(scaffold.workspaceCwd, title)
      await mkdir(path)
      return scaffold.ctx.workspaceRegistry.create(path, title)
    }))
    await openBlank('draft-a')
    await toggleBoth(true)
    await toggleBoth(false)
    await page.keyboard.press('Escape')
    const original = workspaces[0]!.sessionIds[0]!
    const agent = scaffold.ctx.agents.get(original)!
    expect(agent.session.events.some(event => event.type === 'fast-mode/change')).toBe(false)
    await openBlank('draft-b')
    await toggleBoth(true)
    await page.keyboard.press('Escape')
    await openBlank('draft-a')
    expect(workspaces[0]!.sessionIds).toEqual([original])
    await expect.poll(() => fast.getAttribute('aria-pressed')).toBe('true')
    await expect.poll(() => slider.getAttribute('aria-valuetext')).toBe('Persistent')
    await page.keyboard.press('Escape')
    await sidebar.getByRole('button', { name: '新建对话', exact: true }).click()
    await expect.poll(() => trigger.textContent()).toContain('Persistent')
    const before = adapter.prompts.length
    const input = page.locator('textarea:visible:enabled').first()
    await input.fill('验证复用空白会话')
    await input.press('Enter')
    await expect.poll(() => adapter.prompts.length, { timeout: 15_000 }).toBe(before + 1)
    await agent.whenIdle()
    const prompt = foldRequestHeader(agent.session.events)?.system
    expect(prompt).toContain((await readFile(join(SNAPSHOT_DIR, 'fast-mode.expected.md'), 'utf8')).trim())
    expect(prompt).not.toContain('## Persistent quality mode')
    expect(JSON.stringify(adapter.history[before])).toContain('## Persistent quality mode — autonomous objective setup')
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('matches the refreshed accessible snapshot', async () => {
    await compareOrRefreshGolden(UI_EXPECTED, effortSnapshot, MODE)
  })

  it('keeps its snapshot inventory closed', async () => {
    await assertFixtureInventory(SNAPSHOT_DIR, ['ui.expected.md', 'fast-mode.expected.md'])
  })
})
