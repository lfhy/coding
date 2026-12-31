/** 从真实滑轨进入持续模式。仅模型输出由本地脚本提供，目标、调度、子会话和权限均走正式组合。 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Page } from 'playwright'
import { expect, it } from 'vitest'
import { CallId, LlmAdapter, LlmError, ReasoningEffortId, type GenerateOptions, type StreamChunk } from 'coding-llm'
import { SessionId, type Session } from 'coding-session'
import type { GoalView } from 'coding-goal'
import { foldSubagentDescriptor } from 'coding-subagent'
import { assertFixtureInventory, compareOrRefreshGolden, launchWebScaffold, watchConsole, webSnapshotMode } from './scaffold.ts'
import { connectFreshWorkspaceZh, setMeasuredViewport } from './support.ts'

const snapshots = fileURLToPath(new URL('./snapshots/persistent-mode', import.meta.url))
const mode = webSnapshotMode()
const route = { provider: 'persistent-fixture', model: 'review-model' }

function* text(value: string): Generator<StreamChunk> {
  yield { type: 'block-start', index: 0, blockType: 'text' }
  yield { type: 'block-end', index: 0, block: { type: 'text', text: value } }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

function* call(number: number, name: string, args: object): Generator<StreamChunk> {
  const id = CallId(`persistent-${number}`)
  const payload = JSON.stringify(args)
  yield { type: 'block-start', index: 0, blockType: 'tool-call' }
  yield { type: 'tool-call-delta', index: 0, name, id, argumentsDelta: payload }
  yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: payload } }
  yield { type: 'finish', reason: { kind: 'tool-calls' } }
}

class PersistentAdapter extends LlmAdapter {
  readonly main: GenerateOptions[] = []
  readonly reviews: GenerateOptions[] = []
  readonly inspections: string[] = []
  readonly greeting = Promise.withResolvers<undefined>()
  readonly review = Promise.withResolvers<undefined>()
  readonly rework = Promise.withResolvers<undefined>()
  currentGoal: () => GoalView | undefined = () => undefined

  constructor(readonly sample: string) { super() }

  override providerInfo(provider: string) { return { id: provider, name: '本地验收' } }
  override listModels(provider: string) { return Promise.resolve([{ provider, id: route.model, name: '验收模型' }]) }
  override resolveModel(provider: string, model: string) {
    return Promise.resolve({
      provider, id: model, name: '验收模型',
      reasoning: {
        efforts: ['low', 'high', 'ultra'].map(id => ({ id: ReasoningEffortId(id), name: id })),
        defaultEffort: ReasoningEffortId('low'),
      },
    })
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const review = options.messages.some(message => message.source.kind === 'plugin'
      && message.source.plugin === 'coding-continuous-mode' && message.source.form === 'notice'
      && message.source.summary === '独立质量复核')
    if (review) {
      const read = options.messages.find(message => message.source.kind === 'tool')
      if (!read) {
        this.reviews.push(options)
        if (this.reviews.length === 1) await this.review.promise
        yield* call(this.reviews.length, 'read', { file_path: this.sample })
        return
      }
      this.inspections.push(JSON.stringify(read.content))
      const revise = this.reviews.length === 1
      yield* text(JSON.stringify({
        verdict: revise ? 'revise' : 'pass', summary: '核对测试记录', issues: revise ? ['补查第二行'] : [],
        evidence: ['已核对样本'], improvements: [], innovations: [],
      }))
      return
    }
    const step = this.main.push(options)
    if (step === 1) await this.greeting.promise
    if (step === 7) await this.rework.promise
    if (step === 1) yield* text('简短回答')
    else if (step === 2) yield* call(step, 'create_goal', { objective: '核验两行样本，给出完整报告', max_goal_rounds: 4 })
    else if (step === 3) throw new LlmError('本地额度测试', 'QUOTA')
    else if (step === 4 || step === 7) yield* call(step, 'get_goal', {})
    else if (step === 5 || step === 8) {
      const goal = this.currentGoal()
      if (!goal) throw new Error('找不到待完成目标')
      yield* call(step, 'update_goal', { goal_id: goal.id, revision: goal.revision, action: 'complete' })
    } else if (step === 6 || step === 9) yield* text(step === 6 ? '初次交付说明' : '整改交付说明')
    else if (step === 10) yield* text('最终复核已收到')
    else throw new Error('验收流程发生意外续跑')
  }
}

/** 三块面板同时展开时，滚动面板不能带动计时、聊天记录或输入框。 */
async function checkPanelScroll(page: Page) {
  const panels = page.locator('[data-composer-panels]')
  const measure = () => panels.evaluate((area) => {
    const chat = area.closest('[data-conversation-scroll]')!
    const timer = chat.querySelector('[data-persistent-timer]')!.getBoundingClientRect()
    const card = chat.querySelector('[data-composer-card]')!.getBoundingClientRect()
    const region = area.getBoundingClientRect()
    const body = chat.getBoundingClientRect()
    return {
      fixed: [timer.top, card.top, card.bottom, chat.scrollTop],
      reading: timer.top - body.top, height: body.height, bottom: body.bottom,
      panelHeight: area.clientHeight, start: area.scrollTop,
      end: area.scrollHeight - area.clientHeight - area.scrollTop,
      attached: region.bottom - card.top, timerGap: region.top - timer.bottom,
      nested: [...area.querySelectorAll('ul')].some(list => list.scrollHeight > list.clientHeight + 1),
    }
  })
  const initial = await measure()
  expect(initial.reading).toBeGreaterThanOrEqual(initial.height / 3 - 1)
  expect(initial.panelHeight).toBeGreaterThanOrEqual(40)
  expect(initial.start + initial.end).toBeGreaterThan(0)
  expect(initial.attached).toBeCloseTo(3)
  expect(initial.timerGap).toBeCloseTo(8)
  expect(initial.fixed[2]).toBeLessThanOrEqual(initial.bottom)
  expect(initial.nested).toBe(false)
  await panels.hover()
  await page.mouse.wheel(0, -2000)
  await expect.poll(async () => (await measure()).start).toBeLessThan(1)
  expect((await measure()).fixed).toEqual(initial.fixed)
  await page.mouse.wheel(0, 2000)
  await expect.poll(async () => (await measure()).end).toBeLessThan(1)
  expect((await measure()).fixed).toEqual(initial.fixed)
}

it.skipIf(mode === 'record')('持续模式额度中断后可恢复原目标，复核整改后还原推理档位，快速模式只保留在主会话', async () => {
  const scaffold = await launchWebScaffold({ defaultModel: route, localePreference: 'zh' })
  const browser = await chromium.launch()
  const adapter = new PersistentAdapter(join(scaffold.workspaceCwd, 'workspace', 'sample.txt'))
  try {
    const ctx = scaffold.ctx
    ctx.effect(() => ctx.llm.registerAdapter([route.provider], adapter), '持续模式本地验收')
    const policies = new Set<string>()
    ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
      const result = await next()
      const policy = result.contexts.find(section => section.name === 'continuous-mode:policy')?.text
      if (policy) policies.add(policy)
      return result
    })
    const children: Session[] = []
    ctx.on('session/event', (session, event) => {
      if (event.type === 'turn/start' && session.header.origin === 'subagent') children.push(session)
    })
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
    const consoleLog = watchConsole(page)
    await page.goto(scaffold.baseUrl)
    await connectFreshWorkspaceZh(page, scaffold.workspaceCwd)
    await writeFile(adapter.sample, 'sample-A: 136\nsample-B: 208\n')
    const trigger = page.getByRole('button', { name: /^选择模型，当前 验收模型/ })
    await trigger.click()
    const slider = page.getByRole('slider', { name: '调整推理等级' })
    await expect.poll(() => slider.getAttribute('aria-valuetext')).toBe('low')
    const toggle = page.waitForResponse(r => r.url().endsWith('/continuous-mode/api-v2/toggle'))
    await slider.press('End')
    const state = (await (await toggle).json() as { state: { sessionId: string } }).state
    expect(state).toMatchObject({ enabled: true, waiting: true, elapsedMs: 0, goal: null })
    await expect.poll(() => slider.getAttribute('title')).toContain('等待创建目标')
    const id = SessionId(state.sessionId)
    const agent = ctx.agents.get(id)
    if (!agent) throw new Error('当前会话尚未加载')
    adapter.currentGoal = () => ctx.goals.get(agent)
    const status = async () => {
      const response = await page.request.get(`${scaffold.baseUrl}/continuous-mode/api-v2/status?sessionId=${encodeURIComponent(id)}`)
      return (await response.json() as { state: unknown }).state
    }

    await page.keyboard.press('Escape')
    const timer = page.getByRole('timer', { name: '持续模式计时' })
    expect(await timer.count()).toBe(0)
    const input = page.locator('textarea:visible:enabled').first()
    await input.fill('简单问好')
    await input.press('Enter')
    await timer.getByText('处理中', { exact: true }).waitFor()
    const seconds = async () => Number((await timer.innerText()).match(/(\d+)秒/u)?.[1])
    await expect.poll(seconds).toBeGreaterThanOrEqual(1)
    const pill = await timer.boundingBox()
    const composer = page.locator('[data-composer-card]:visible')
    const card = await composer.boundingBox()
    expect(pill!.height).toBe(34)
    expect(card!.y - pill!.y - pill!.height).toBeCloseTo(8)
    expect(pill!.x + pill!.width / 2).toBeCloseTo(card!.x + card!.width / 2)
    const highlight = timer.locator('svg').last()
    const clip = () => highlight.evaluate(icon => getComputedStyle(icon).clipPath)
    const initial = await clip()
    await expect.poll(clip).not.toBe(initial)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect.poll(() => highlight.evaluate(icon => getComputedStyle(icon).animationName)).toBe('none')
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    adapter.greeting.resolve(undefined)
    await page.getByText('简短回答', { exact: true }).waitFor()
    await agent.whenIdle()
    await timer.waitFor({ state: 'hidden' })
    expect(adapter.main[0]?.system).not.toContain('Persistent quality mode')
    expect(JSON.stringify(adapter.main[0]?.messages)).toContain('autonomous objective setup')
    expect(adapter.main[0]?.tools?.some(tool => tool.name === 'create_goal')).toBe(true)
    expect(adapter.main[0]?.reasoningEffort).toBe('ultra')
    expect(await status()).toMatchObject({ enabled: true, waiting: true, goal: null, reasoningBoosted: true })

    const fastFixture = new URL('./snapshots/declared-reasoning/fast-mode.expected.md', import.meta.url)
    const fastPrompt = (await readFile(fastFixture, 'utf8')).trim()
    expect(adapter.main[0]?.system).not.toContain(fastPrompt)
    await trigger.click()
    const fast = page.getByRole('button', { name: '快速模式' })
    const change = page.waitForResponse(r => r.url().endsWith('/continuous-mode/api-v2/fast-mode'))
    await fast.click()
    expect(await (await change).json()).toMatchObject({ ok: true, state: { enabled: true, fastMode: true } })
    await page.keyboard.press('Escape')

    await input.fill('检查两行样本，按复核意见整改并重新验收')
    await input.press('Enter')
    const resume = page.getByRole('button', { name: '恢复目标' })
    await resume.waitFor({ timeout: 15_000 })
    await agent.whenIdle()
    await expect.poll(status).toMatchObject({ enabled: true, paused: true, goal: { phase: 'paused' } })
    await timer.waitFor({ state: 'hidden' })
    await trigger.click()
    await expect.poll(() => slider.getAttribute('title')).toContain('目标已暂停')
    expect(await slider.getAttribute('aria-valuetext')).toBe('Persistent')
    await page.keyboard.press('Escape')
    expect(adapter.main).toHaveLength(3)
    await resume.click()

    // 主会话暂时空闲时，复核仍在运行。整改目标发起新轮次，沿用同一累计时间。
    await expect.poll(() => adapter.reviews.length, { timeout: 15_000 }).toBe(1)
    expect(await status()).toMatchObject({ enabled: true, reviewing: true })
    await timer.waitFor()
    const reviewStart = await seconds()
    expect(reviewStart).toBeGreaterThanOrEqual(1)
    await expect.poll(seconds).toBeGreaterThan(reviewStart)
    adapter.review.resolve(undefined)
    await expect.poll(() => adapter.main.length, { timeout: 15_000 }).toBe(7)
    expect(await seconds()).toBeGreaterThan(reviewStart)
    // 整改目标与排队消息同时出现时，计时胶囊应在面板上方，队列下沿仍贴入输入卡片。
    const goal = page.locator('[data-goal-bar]')
    const queue = page.locator('[data-queue-dock]')
    await goal.waitFor()
    for (const message of ['补充第一项', '补充第二项']) {
      await input.fill(message)
      await input.press('Enter')
    }
    const header = queue.getByRole('button', { name: '2 条排队消息' })
    await header.waitFor()
    const checkStack = async () => {
      const [clock, target, pending, box] = await Promise.all([timer, goal, queue, composer].map(item => item.boundingBox()))
      expect(clock!.y + clock!.height).toBeLessThan(target!.y)
      expect(target!.y + target!.height).toBeLessThan(pending!.y)
      expect(pending!.y + pending!.height - box!.y).toBeCloseTo(3)
      expect(box!.y).toBeCloseTo(card!.y)
    }
    await checkStack()
    await header.click()
    const remove = queue.getByRole('button', { name: '删除排队消息' })
    await expect.poll(() => remove.count()).toBe(2)
    await checkStack()
    agent.session.append('todo/write', {
      todos: Array.from({ length: 10 }, (_, index) => ({
        content: `核验样本第 ${String(index + 1)} 项`, status: index === 0 ? 'in_progress' : 'pending',
      })),
    })
    const tasks = page.getByTestId('todo-panel').getByRole('button')
    await setMeasuredViewport(page, { width: 375, height: 812 }, true)
    await tasks.click()
    await goal.getByRole('button', { name: '展开目标' }).click()
    await goal.getByRole('button', { name: '收起目标' }).waitFor()
    expect(await tasks.getAttribute('aria-expanded')).toBe('true')
    expect(await header.getAttribute('aria-expanded')).toBe('true')
    await checkPanelScroll(page)
    await header.click()
    await header.click()
    await expect.poll(() => remove.count()).toBe(2)
    await expect.poll(() => queue.evaluate((element) => {
      const parent = element.closest('[data-composer-panels]')!
      return element.getBoundingClientRect().bottom - parent.getBoundingClientRect().bottom
    })).toBeLessThan(1)
    await input.fill('多行草稿\n'.repeat(15))
    await setMeasuredViewport(page, { width: 812, height: 375 }, true)
    await checkPanelScroll(page)
    await queue.getByRole('button', { name: '编辑排队消息' }).last().click()
    await queue.getByRole('textbox', { name: '编辑排队消息' }).press('Escape')
    expect(await input.inputValue()).toBe('多行草稿\n'.repeat(15))
    // 手机横屏叠加终端时仍要能读到对话、操作面板和输入框。
    const sessionHeader = page.getByRole('banner')
    await sessionHeader.getByRole('button', { name: '显示终端底栏' }).click()
    const body = page.locator('[data-conversation-scroll]')
    await expect.poll(() => body.evaluate((el) => {
      const room = el.getBoundingClientRect()
      const timer = el.querySelector('[data-persistent-timer]')!.getBoundingClientRect()
      const panels = el.querySelector('[data-composer-panels]')!.getBoundingClientRect()
      const box = el.querySelector('[data-composer-card]')!.getBoundingClientRect()
      const frame = el.closest('[data-window-frame]')!
      const terminal = frame.querySelector('#dsh-layout-workbench-bottom')!.getBoundingClientRect()
      const target = Number.parseFloat(getComputedStyle(frame).getPropertyValue('--layout-bottom-height'))
      return target > 0 && Math.abs(terminal.height - target) < 1 && Math.abs(room.bottom - terminal.top) < 1
        && timer.top - room.top >= 63 && panels.height >= 40 && box.bottom <= room.bottom
    })).toBe(true)
    await sessionHeader.getByRole('button', { name: '隐藏终端底栏' }).click()
    await input.fill('')
    await setMeasuredViewport(page, { width: 1440, height: 900 }, false)
    await remove.first().click()
    await expect.poll(() => remove.count()).toBe(1)
    await remove.click()
    await queue.waitFor({ state: 'hidden' })
    adapter.rework.resolve(undefined)
    await page.getByText('最终复核已收到', { exact: true }).waitFor({ timeout: 20_000 })
    await agent.whenIdle()
    expect(await status()).toMatchObject({ enabled: false, fastMode: true, waiting: false, lastStop: { reason: 'verified-pass' } })
    await timer.waitFor({ state: 'hidden' })
    for (const request of adapter.main.slice(1)) expect(request.system).toContain(fastPrompt)
    const events = agent.session.events
    expect(events.filter(e => e.type === 'goal/change').map(e => e.data.operation))
      .toEqual(['create', 'pause', 'resume', 'complete', 'create', 'complete'])
    const rounds = events.flatMap(e => e.type === 'user/message' && e.data.source.kind === 'goal' ? [e.data.source] : [])
    expect(rounds.map(r => r.round)).toEqual([1, 1])
    expect(rounds[0]?.goalId).not.toBe(rounds[1]?.goalId)
    expect(events.filter(e => e.type === 'user/message' && e.data.source.kind === 'user')).toHaveLength(2)
    expect(events.some(e => e.type === 'user/message' && e.data.source.kind === 'plugin'
      && e.data.source.plugin === 'coding-continuous-mode' && e.data.source.form === 'notice')).toBe(true)
    expect(JSON.stringify(adapter.main[6]?.messages)).toContain('补查第二行')
    expect(adapter.reviews).toHaveLength(2)
    expect(adapter.inspections).toHaveLength(2)
    for (const result of adapter.inspections) {
      expect(result).toContain('sample-A: 136')
      expect(result).toContain('sample-B: 208')
    }
    expect(JSON.stringify(adapter.reviews[0]?.messages)).toContain('初次交付说明')
    expect(JSON.stringify(adapter.reviews[1]?.messages)).toContain('整改交付说明')
    expect(children).toHaveLength(2)
    expect(children[0]?.id).not.toBe(children[1]?.id)
    for (const child of children) {
      expect(foldSubagentDescriptor(child.events)).toMatchObject({ mode: 'one-shot', provider: 'continuous-mode' })
      expect(child.header.parentSession).toBe(id)
      expect(child.events.some(e => e.type === 'sandbox/mode' && e.data.mode === 'read-only')).toBe(true)
      expect(child.events.some(e => e.type === 'approval/policy' && e.data.policy === 'never')).toBe(true)
    }
    for (const request of adapter.reviews) {
      expect(request.reasoningEffort).toBe('ultra')
      expect(request.tools?.map(tool => tool.name).sort()).toEqual(['bash', 'glob', 'grep', 'read', 'read_image'])
      expect(request.system).not.toContain('Persistent quality mode')
      expect(request.system).not.toContain(fastPrompt)
    }
    expect(adapter.main.at(-1)?.reasoningEffort).toBe('low')
    expect(adapter.main.at(-1)?.system).not.toContain('Persistent quality mode')
    await expect.poll(() => trigger.textContent(), { timeout: 10_000 }).toContain('low')
    await trigger.click()
    await expect.poll(() => fast.getAttribute('aria-pressed')).toBe('true')
    expect(consoleLog.pageErrors).toEqual([])
    // 快速模式由用户在第二轮前打开。建目标、恢复、复核和整改只追加上下文。
    for (const [index, request] of adapter.main.entries()) {
      expect(request.system).toBe(adapter.main[index === 0 ? 0 : 1]!.system)
      expect(request.tools).toEqual(adapter.main[0]!.tools)
      if (index === 0) continue
      const previous = adapter.main[index - 1]!.messages
      expect(request.messages.slice(0, previous.length)).toEqual(previous)
    }
    const phaseAt = (request: GenerateOptions) => request.messages.findLast(message =>
      message.source.kind === 'plugin' && message.source.plugin === 'coding-system-prompt')
    const contextText = (request: GenerateOptions) => phaseAt(request)?.content.flatMap(block =>
      block.type === 'text' ? [block.text] : []).join('\n')
    expect(policies.size).toBe(3)
    for (const policy of policies) expect(adapter.main.some(request => contextText(request)?.includes(policy))).toBe(true)
    expect(contextText(adapter.main.at(-1)!)).not.toContain('Persistent quality mode')
    if (mode === 'refresh') await mkdir(snapshots, { recursive: true })
    await compareOrRefreshGolden(join(snapshots, 'system-prompt.expected.md'), [...policies].join('\n\n'), mode)
    await assertFixtureInventory(snapshots, ['system-prompt.expected.md'])
  } finally {
    adapter.greeting.resolve(undefined)
    adapter.review.resolve(undefined)
    adapter.rework.resolve(undefined)
    await browser.close()
    await scaffold.close()
  }
}, 90_000)
