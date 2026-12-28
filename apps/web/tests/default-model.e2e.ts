// Web e2e scenario: switching models in the composer is how this deployment's
// default is chosen. The gesture writes the shared `agent-default-model` settings section, a
// session created afterwards starts from it, and a session that already logged
// a route keeps deriving from its own log — the tier order the gateway
// resolves on every read.
// Zero model calls: the switch is settings/llm-domain traffic only, so there
// is no fixture and a stray stream would fail loud because the adapter registry is empty. Both
// routes are declared host-side (not through the UI, which has its own
// scenario) through the pi-ai adapter the shipped tree already mounts: a
// fixture-less scaffold registers no adapter at all, so the routes the
// picker offers — and the one the composer must start on — have to come from
// somewhere, and settings profiles are the product's own way to add them.
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { SessionId } from 'coding-session'
import { settingsNamespace } from 'coding-settings'
import { launchWebScaffold, watchConsole, type WebScaffold } from './scaffold.ts'
import { ZH_BROWSER_LOCALE, connectFreshWorkspaceZh, saveFailureShot } from './support.ts'

/** Points the shipped shared Agent default at this scenario's own route. */
const OVERLAY = fileURLToPath(new URL('./default-model.overlay.yml', import.meta.url))

/** The route this scenario starts on, patched over the shipped default. */
const START_ROUTE = 'origin-gateway'
const START_MODEL = 'origin-large'
/** The route the switch lands on, which then becomes the saved default. */
const ROUTE = 'acme-gateway'
const MODEL = 'acme-large'

describe('web e2e: the composer model switch is the default for later sessions', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  /** Create one session and its agent through the same wire face the browser uses. */
  const createSession = async (sessionId: string): Promise<string> => {
    const response = await scaffold.ctx.apiProxy.sessions.create({
      rpcId: `default-model-create-${sessionId}` as never,
      payload: { sessionId: SessionId(sessionId), cwd: scaffold.workspaceCwd },
    })
    if (!response.result.ok) throw new Error(`session.create failed: ${response.result.error.message}`)
    return response.result.value.sessionId
  }

  /** The route the gateway reports for one session, through the real wire face. */
  const currentOf = async (sessionId: string): Promise<unknown> => {
    const response = await scaffold.ctx.apiProxy.sessions.models({
      rpcId: `default-model-${sessionId}` as never,
      payload: { sessionId: SessionId(sessionId) },
    })
    if (!response.result.ok) throw new Error(`session.models failed: ${response.result.error.message}`)
    return response.result.value.current
  }

  beforeAll(async () => {
    scaffold = await launchWebScaffold({ extraOverlayPath: OVERLAY, localePreference: null })
    // Two routes so the picker has somewhere to start and somewhere to go.
    // Declared through the settings seam rather than the Models page: this
    // scenario is about the composer, and the declaring flow is covered by
    // models-settings.e2e.
    await scaffold.ctx.settings.update(settingsNamespace('llm-pi-ai'), {
      providers: {
        [START_ROUTE]: {
          displayName: 'Origin Gateway',
          api: 'openai-completions',
          baseURL: 'https://gateway.origin.example/v1',
          models: [{ id: START_MODEL, name: 'Origin Large' }],
        },
        [ROUTE]: {
          displayName: 'Acme Gateway',
          api: 'openai-completions',
          baseURL: 'https://gateway.acme.example/v1',
          models: [{ id: MODEL, name: 'Acme Large' }],
        },
      },
    })
    browser = await chromium.launch()
    page = await browser.newPage({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    tripwire = watchConsole(page)
    await page.goto(scaffold.baseUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    // The composer's seats only exist once a workspace is connected: without
    // one the input is the locked placeholder and no session scope is open.
    await connectFreshWorkspaceZh(page, scaffold.workspaceCwd)
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  it('writes the switched model as the default and leaves a logged session alone', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-default-model'))
    // A session that has already run a turn, spelled as the fact a turn
    // leaves behind: its own logged route.
    const loggedId = await createSession('default-model-logged')
    scaffold.ctx.sessions.get(SessionId(loggedId))?.append('request/header', {
      header: { config: { provider: START_ROUTE, model: START_MODEL } },
      reason: 'initial',
    })

    const trigger = page.getByRole('button', { name: /^选择模型/ })
    await trigger.waitFor({ timeout: 15_000 })
    await trigger.click()
    const dialog = page.getByRole('dialog', { name: '选择模型' })
    await expect.poll(() => dialog.getAttribute('aria-busy')).toBe('false')
    const providers = dialog.getByRole('group', { name: '渠道列表' })
    const origin = providers.getByRole('button', { name: 'Origin Gateway' })
    const acme = providers.getByRole('button', { name: 'Acme Gateway' })
    await expect.poll(() => origin.getAttribute('aria-pressed')).toBe('true')
    await expect.poll(() => acme.getAttribute('aria-pressed')).toBe('false')
    await expect.poll(() => dialog.getByRole('button', { name: 'Origin Large' }).getAttribute('aria-current')).toBe('true')
    await acme.click()
    await dialog.getByRole('button', { name: 'Acme Large' }).waitFor()
    await origin.click()
    await dialog.getByRole('button', { name: 'Origin Large' }).waitFor()
    await acme.click()
    await dialog.getByRole('button', { name: 'Acme Large' }).click()

    // The switch is what sets the default: the shared Agent-route settings section
    // now names it, beside the provider profiles the Models page writes.
    await expect.poll(
      async () => readFile(join(scaffold.harnessHome, 'settings.yaml'), 'utf8'),
      { timeout: 10_000 },
    ).toContain('agent-default-model:')
    const document = await readFile(join(scaffold.harnessHome, 'settings.yaml'), 'utf8')
    expect(document).toContain(`provider: ${ROUTE}`)
    expect(document).toContain(`model: ${MODEL}`)

    // A session created after the switch starts from it...
    expect(await currentOf(await createSession('default-model-after')))
      .toEqual({ provider: ROUTE, model: MODEL })
    // ...while the one holding a logged route keeps deriving from its log.
    expect(await currentOf(loggedId)).toEqual({ provider: START_ROUTE, model: START_MODEL })
    expect(tripwire.warnings).toEqual([])
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('goes inert when the route the default names stops being served', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-default-model-blocked'))
    const box = page.locator('textarea[data-input-phase], textarea').first()
    await expect.poll(async () => box.isEnabled(), { timeout: 10_000 }).toBe(true)

    // What removing the provider on the Models page leaves behind: the saved
    // default still names the route, and nothing serves it any more.
    // `replace`, not `update`: a merge patch of `{providers: {}}` leaves every
    // stored profile in place.
    await scaffold.ctx.settings.replace(settingsNamespace('llm-pi-ai'), { providers: {} })

    await expect.poll(async () => box.isEnabled(), { timeout: 15_000 }).toBe(false)
    expect(await box.getAttribute('placeholder')).toBe('当前模型不可用，请先选择模型')

    // The block is an affordance; the refusal is the Host's. A client that
    // never disabled anything still cannot start a turn on a dead route.
    const refused = await scaffold.ctx.apiProxy.sessions.prompt({
      rpcId: 'default-model-refused' as never,
      payload: {
        sessionId: SessionId(await createSession('default-model-refusal')),
        mode: 'queue' as const,
        content: [{ type: 'text' as const, text: 'hi' }],
      },
    })
    expect(refused.result).toMatchObject({ ok: false, error: { code: 'model-unavailable' } })

    // 恢复一个可用渠道后，模型入口仍可解锁输入框；空目录中不能凭空选择模型。
    await scaffold.ctx.settings.replace(settingsNamespace('llm-pi-ai'), {
      providers: {
        [START_ROUTE]: {
          displayName: 'Origin Gateway',
          api: 'openai-completions',
          baseURL: 'https://gateway.origin.example/v1',
          models: [{ id: START_MODEL, name: 'Origin Large' }],
        },
      },
    })
    const seat = page.getByRole('button', { name: /^选择模型/ })
    expect(await seat.isEnabled()).toBe(true)
    await seat.click()
    const dialog = page.getByRole('dialog', { name: '选择模型' })
    await expect.poll(() => dialog.getAttribute('aria-busy')).toBe('false')
    await dialog.getByRole('group', { name: '渠道列表' }).getByRole('button', { name: 'Origin Gateway' }).click()
    await dialog.getByRole('button', { name: 'Origin Large' }).click()
    await expect.poll(async () => box.isEnabled(), { timeout: 15_000 }).toBe(true)
    expect(tripwire.warnings).toEqual([])
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)
})

describe('内置 Free 渠道为失效的新对话默认值提供回退', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  const saved = { provider: ROUTE, model: 'kimi-k3.2-flash', reasoningEffort: 'high' }
  const renamed = 'global:kimi-k3.2-flash'

  beforeAll(async () => {
    scaffold = await launchWebScaffold({ localePreference: null })
    await scaffold.ctx.settings.update(settingsNamespace('llm-pi-ai'), { providers: {
      [ROUTE]: {
        displayName: 'Acme Gateway', api: 'openai-completions', baseURL: 'https://gateway.acme.example/v1',
        models: [{ id: saved.model, name: 'Kimi Flash', reasoningEfforts: { off: null, high: 'high' } }],
      },
    } })
    await scaffold.ctx.settings.update(settingsNamespace('agent-default-model'), saved)
    browser = await chromium.launch()
    page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: ZH_BROWSER_LOCALE })
    await page.goto(scaffold.baseUrl)
    await connectFreshWorkspaceZh(page, scaffold.workspaceCwd)
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  it('在设置中修改模型 ID 后，新对话与重载使用 Auto，恢复 ID 后沿用原选择', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-renamed-default'))
    const trigger = page.getByRole('button', { name: /^选择模型，当前/ })
    const onboarding = page.getByRole('dialog', { name: '配置模型，开始使用' })
    const fast = page.getByRole('button', { name: '快速模式' })
    const changeId = async (id: string) => {
      await page.getByRole('button', { name: '设置', exact: true }).click()
      const settings = page.getByRole('main', { name: '设置', exact: true }).first()
      await settings.getByRole('button', { name: '模型', exact: true }).click()
      await settings.getByRole('button', { name: 'Acme Gateway', exact: true }).click()
      await settings.getByRole('textbox', { name: '模型 ID 1', exact: true }).fill(id)
      await expect.poll(async () => (await scaffold.ctx.llm.listModels(ROUTE)).map(item => item.id)).toEqual([id])
      await page.keyboard.press('Escape')
      await settings.waitFor({ state: 'detached' })
    }
    const expectAuto = async () => {
      await expect.poll(() => trigger.textContent(), { timeout: 10_000 }).toBe('Auto')
      // 重载时会话目录可能先于引导的凭据和设置联接完成。
      await expect.poll(() => page.locator('#root').evaluate(root => (root as HTMLElement).inert)).toBe(false)
      expect(await onboarding.count()).toBe(0)
      expect(await page.locator('textarea:visible:enabled').count()).toBe(1)
      expect(scaffold.ctx.settings.get(settingsNamespace('agent-default-model'))).toEqual(saved)
      await trigger.click()
      await expect.poll(() => fast.getAttribute('aria-pressed')).toBe('true')
      expect(await page.getByRole('slider').count()).toBe(0)
      await page.keyboard.press('Escape')
    }
    await expect.poll(() => trigger.textContent()).toBe('Kimi FlashHigh')
    await trigger.click()
    await fast.click()
    await expect.poll(() => fast.getAttribute('aria-disabled')).toBe('false')
    await page.keyboard.press('Escape')
    await changeId(renamed)
    await page.getByRole('button', { name: '新建对话', exact: true }).first().click()
    await expectAuto()
    await Promise.all([
      page.waitForResponse(response => response.url().includes('/continuous-mode/api-v2/status?')),
      page.reload(),
    ])
    await expectAuto()
    await changeId(saved.model)
    await expect.poll(() => trigger.textContent()).toBe('Kimi FlashHigh')
    expect(await onboarding.count()).toBe(0)
  }, 60_000)
})
