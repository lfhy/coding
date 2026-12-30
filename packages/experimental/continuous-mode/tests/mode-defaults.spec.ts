import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { installModelSelection, type ModelSelectionRef } from 'coding-agent'
import { ReasoningEffortId } from 'coding-llm'
import { Session, SessionId } from 'coding-session'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { ContinuousModeService } from '../src/index.ts'

async function fixture() {
  const stateDir = await mkdtemp(join(tmpdir(), 'coding-mode-defaults-'))
  const stateFile = join(stateDir, 'state.json')
  const warn = vi.fn()
  const resolveModelInfo = vi.fn(async () => ({
    reasoning: { efforts: [{ id: 'low' }, { id: 'high' }, { id: 'ultra' }], defaultEffort: 'low' },
  }))
  const agents = new Map<string, { id: string; session: Session }>()
  const ctx = {
    agents: { get: (id: string) => agents.get(id), create: vi.fn() },
    llm: { resolveModelInfo },
    goals: { get: () => undefined },
    systemPrompt: { section: () => () => {} },
    tools: { register: () => () => {} },
    on: () => () => {},
  }
  const services = new Set<ContinuousModeService>()
  onTestFinished(async () => {
    for (const service of services) service.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })
  const start = async (autoEnable = false) => {
    const service = new ContinuousModeService(ctx, { stateDir, companionDir: stateDir, logger: { warn }, autoEnable })
    services.add(service)
    service.start()
    await service.status('startup')
    return service
  }
  const open = (service: ContinuousModeService, id: string, session = Session.create(SessionId(id))) => {
    const agent = { session, id }
    agents.set(id, agent)
    service.trackBlank(agent)
    return agent
  }
  return { open, start, stateFile, warn, resolveModelInfo }
}

function attachSelection(agent: { id: string }): ModelSelectionRef {
  const ctx = new Context()
  const selection: ModelSelectionRef = {
    current: { provider: 'local', model: 'demo', reasoningEffort: ReasoningEffortId('high') },
    assembled: undefined,
  }
  Object.assign(agent, { ctx })
  installModelSelection(ctx, selection)
  onTestFinished(async () => { await ctx.fiber.dispose() })
  return selection
}

describe('新会话的模式偏好', () => {
  it('手动退出恢复提档前的明确选择，用户中途调档后不再覆盖', async () => {
    const { open, start } = await fixture()
    const service = await start()
    const agent = open(service, 'effort')
    const selection = attachSelection(agent)
    await service.setEnabled(agent.id, true)
    expect(selection.current?.reasoningEffort).toBe('high')
    await service.claimModes({ agent, turn: 1, message: { source: { kind: 'user' } } })
    expect(selection.current?.reasoningEffort).toBe('ultra')
    await service.setEnabled(agent.id, false)
    expect(selection.current?.reasoningEffort).toBe('high')
    await service.setEnabled(agent.id, true)
    selection.current = { ...selection.current!, reasoningEffort: ReasoningEffortId('low') }
    await service.enqueueReconcile(agent)
    await service.setEnabled(agent.id, false)
    expect(selection.current?.reasoningEffort).toBe('low')
  })

  it('异步获取推理档位期间切换模型，旧模型的返回值不能覆盖新路由', async () => {
    const { open, start, resolveModelInfo } = await fixture()
    const service = await start()
    const agent = open(service, 'switched')
    const selection = attachSelection(agent)
    const reading = Promise.withResolvers<Awaited<ReturnType<typeof resolveModelInfo>>>()
    resolveModelInfo.mockImplementationOnce(() => reading.promise)
    await service.setEnabled(agent.id, true)
    const entering = service.claimModes({ agent, turn: 1, message: { source: { kind: 'user' } } })
    await vi.waitFor(() => { expect(resolveModelInfo).toHaveBeenCalledOnce() })
    selection.current = { provider: 'other', model: 'next' }
    reading.resolve({ reasoning: { efforts: [{ id: 'ultra' }], defaultEffort: 'ultra' } })
    await entering
    expect((await service.status(agent.id)).reasoningBoosted).toBe(false)
    await service.setEnabled(agent.id, false)
    expect(selection.current).toEqual({ provider: 'other', model: 'next' })
  })

  it('复用空白会话时沿用最近的手动选择，首条输入前不启动任务或固化闪电', async () => {
    const { open, start, stateFile } = await fixture()
    const service = await start()
    const first = open(service, 'first')
    const second = open(service, 'second')
    await service.setEnabled(first.id, false)
    await service.setEnabled(second.id, true)
    await service.setFastMode(second.id, true)
    expect(await service.status(first.id)).toMatchObject({
      enabled: true, fastMode: true, waiting: true, elapsedMs: 0, goal: null,
    })
    expect(second.session.events).toHaveLength(0)
    expect(JSON.parse(await readFile(stateFile, 'utf8'))).toMatchObject({
      sessions: {}, defaults: { fastMode: true, persistent: true },
    })
    await service.claimModes({ agent: first, turn: 1, message: { source: { kind: 'user' } } })
    expect(service.ownsSession(first.id)).toBe(true)
    expect(first.session.events).toMatchObject([{ type: 'fast-mode/change', data: { enabled: true } }])
    await service.setFastMode(first.id, false)
    await service.setEnabled(first.id, false)
    expect(await service.status(second.id)).toMatchObject({ enabled: false, fastMode: false })
    expect(second.session.events).toHaveLength(0)
  })

  it('重启时空白页的旧开关和等待记录不覆盖当前偏好，已经发送的对话仍以自身记录为准', async () => {
    const { open, start, stateFile } = await fixture()
    await writeFile(stateFile, JSON.stringify({
      version: 1, defaults: { fastMode: true, persistent: true },
      suppressed: ['blank'], lastStops: { blank: { reason: 'disabled', at: 10 } },
      sessions: { waiting: { startedAt: 1 }, active: { startedAt: 1 } },
    }))
    const service = await start()
    const blank = Session.create(SessionId('blank'))
    blank.append('fast-mode/change', { enabled: false })
    const agent = open(service, 'blank', blank)
    const waiting = Session.create(SessionId('waiting'))
    waiting.append('fast-mode/change', { enabled: true })
    const reused = open(service, 'waiting', waiting)
    const active = Session.create(SessionId('active'))
    active.append('turn/start', { turn: 1 })
    open(service, 'active', active)
    expect(await service.status(agent.id)).toMatchObject({ enabled: true, fastMode: true })
    expect(await service.status(reused.id)).toMatchObject({ enabled: true, elapsedMs: 0 })
    await service.setFastMode(agent.id, false)
    await service.setEnabled(agent.id, false)
    expect(await service.status(reused.id)).toMatchObject({ enabled: false, fastMode: false })
    await service.claimModes({ agent: reused, turn: 1, message: { source: { kind: 'user' } } })
    expect(waiting.events.at(-1)).toMatchObject({ type: 'fast-mode/change', data: { enabled: false } })
    expect(service.ownsSession(reused.id)).toBe(false)
    expect(await service.status('active')).toMatchObject({ enabled: true, fastMode: false })
  })

  it('并发保存两项偏好，重启后复用空白会话，且直到第一次输入才写入日志', async () => {
    const { open, start, stateFile } = await fixture()
    const first = await start()
    const blank = open(first, 'blank')
    expect(await first.status('blank')).toMatchObject({ enabled: false, fastMode: false })
    await Promise.all([first.persist({ fastMode: true }), first.persist({ persistent: true })])
    expect(await first.status('blank')).toMatchObject({ enabled: true, fastMode: true, waiting: true, elapsedMs: 0 })
    expect(blank.session.events).toHaveLength(0)
    expect(JSON.parse(await readFile(stateFile, 'utf8'))).toMatchObject({
      sessions: {}, defaults: { fastMode: true, persistent: true },
    })
    first.dispose()
    const second = await start()
    const agent = open(second, 'blank')
    expect(await second.status('blank')).toMatchObject({ enabled: true, fastMode: true, goal: null })
    await second.setEnabled(agent.id, false)
    await second.claimModes({ agent, turn: 1, message: { source: { kind: 'user' } } })
    expect(agent.session.events).toMatchObject([{ type: 'fast-mode/change', data: { enabled: true } }])
    second.dispose()
    const third = await start()
    open(third, 'later')
    expect(await third.status('later')).toMatchObject({ enabled: false, fastMode: true })
  })

  it('旧对话、子任务、临时会话、分支和非真人输入不继承新会话的开关', async () => {
    const { open, start } = await fixture()
    const service = await start()
    await service.persist({ fastMode: true, persistent: true })
    const logged = Session.create(SessionId('old'))
    logged.append('turn/start', { turn: 1 })
    const child = Session.create(SessionId('child'))
    const fork = Session.create(SessionId('fork'))
    const sessions = [
      logged,
      Session.create(child.id, [], { ...child.header, origin: 'subagent', delegationDepth: 1 }),
      Session.create(fork.id, [], { ...fork.header, parentSession: logged.id }),
      Session.create(SessionId('transient'), [], undefined, true),
    ]
    for (const session of sessions) {
      const agent = open(service, session.id, session)
      await service.claimModes({ agent, turn: 1, message: { source: { kind: 'user' } } })
      expect(await service.status(agent.id)).toMatchObject({ enabled: false, fastMode: false })
      expect(session.events.some(event => event.type === 'fast-mode/change')).toBe(false)
    }
    const scheduled = open(service, 'scheduled')
    await service.claimModes({ agent: scheduled, turn: 1, message: { source: { kind: 'schedule' } } })
    expect(await service.status(scheduled.id)).toMatchObject({ enabled: false, fastMode: false })
  })

  it('自然结束仅停止当前任务，手动关闭才更新新会话偏好', async () => {
    const { open, start } = await fixture()
    const service = await start()
    const agent = open(service, 'active')
    await service.setEnabled(agent.id, true)
    await service.claimModes({ agent, turn: 1, message: { source: { kind: 'user' } } })
    service.stopRecord(agent, agent.id, 'goal-complete', undefined)
    await service.persist()
    expect(await service.status(agent.id)).toMatchObject({ enabled: false })
    open(service, 'next')
    expect(await service.status('next')).toMatchObject({ enabled: true, waiting: true, goal: null, iteration: 0 })
    await service.setEnabled('next', false)
    open(service, 'other')
    expect(await service.status('other')).toMatchObject({ enabled: false })
  })

  it('旧格式和非法偏好都保持关闭，并保留原有持续任务', async () => {
    const { open, start, stateFile, warn } = await fixture()
    for (const defaults of [undefined, { fastMode: 'false', persistent: true }]) {
      await writeFile(stateFile, JSON.stringify({ version: 1, sessions: { old: {} }, defaults }))
      const service = await start()
      open(service, 'new')
      expect(await service.status('old')).toMatchObject({ enabled: true })
      expect(await service.status('new')).toMatchObject({ enabled: false, fastMode: false })
      service.dispose()
    }
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('defaults.fastMode'))
  })

  it('模型自动开启与保存失败不会改变下个会话的偏好，后续写入可重试', async () => {
    const { open, start } = await fixture()
    const service = await start(true)
    open(service, 'auto')
    await service.setEnabled('auto', true, { origin: 'auto' })
    open(service, 'other')
    expect(await service.status('other')).toMatchObject({ enabled: false, fastMode: false })
    vi.spyOn(service, 'writeNow').mockRejectedValueOnce(new Error('不可写'))
    await expect(service.persist({ fastMode: true })).rejects.toThrow('不可写')
    expect(await service.status('other')).toMatchObject({ enabled: false, fastMode: false })
    await service.persist({ fastMode: true })
    expect(await service.status('other')).toMatchObject({ enabled: false, fastMode: true })
  })
})
