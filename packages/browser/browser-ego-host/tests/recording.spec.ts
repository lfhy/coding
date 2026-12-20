/** 用可控时钟和移动色块执行生产采样脚本，实际编解码成图，不启动浏览器。 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { SessionId } from 'coding-session/types'
import type { SubprocessSpawnSpec } from 'coding-subprocess'
import sharp from 'sharp'
import { afterEach, describe, expect, it, vi } from 'vitest'
import EgoBrowserHost, { recordingRequest } from '../src/index.ts'
import { recordingSheet } from '../src/recording.ts'
import { recentActions } from '../src/activity.ts'
import { spaceNameForSession } from '../src/session-space.ts'

type Script = (...args: unknown[]) => Promise<void>
const AsyncFunction = (async function () {}).constructor as new (...args: string[]) => Script

const owner = { id: SessionId('recording-owner') }
const space = spaceNameForSession(owner.id)
const tabs = [{ targetId: 'background', active: false }, { targetId: 'current', active: true }]
let ctx: Context | undefined
let root: string | undefined

afterEach(async () => {
  await ctx?.fiber.dispose()
  if (root) await rm(root, { recursive: true, force: true })
  ctx = undefined
  root = undefined
  vi.unstubAllEnvs()
})

async function frame(index: number, portrait: boolean): Promise<string> {
  const width = portrait ? 240 : 480
  const height = portrait ? 480 : 240
  const data = await sharp({ create: { width, height, channels: 3, background: '#223344' } })
    .composite([{ input: { create: { width: 20, height: 20, channels: 3, background: 'red' } },
      left: 10 + index * 30, top: 10 }]).jpeg().toBuffer()
  return data.toString('base64')
}

async function fixture(portrait = false) {
  root = await mkdtemp(join(tmpdir(), 'ego-recording-'))
  vi.stubEnv('EGO_LINUX_STATE_DIR', root)
  const state = join(root, 'task-spaces.json')
  const assign = (targetIds: string[]) => writeFile(state, JSON.stringify({ spaces: [{ name: space, targetIds }] }))
  await assign(tabs.map(tab => tab.targetId))

  let clock = 0
  let live = true
  const events: string[] = []
  const action = vi.fn((name: string, target: string | number) => { events.push(`${name} ${target}`) })
  const capture = vi.fn(async (index: number) => {
    events.push('capture')
    clock += 35
    return frame(index, portrait)
  })
  const cdp = vi.fn(async (method: string, args: Record<string, unknown>, sessionId?: string) => {
    if (method === 'Target.attachToTarget') return { sessionId: `session-${String(args.targetId)}` }
    if (method === 'Page.enable') return {}
    if (method !== 'Page.captureScreenshot') throw new Error(method)
    return { data: await capture(capture.mock.calls.length), sessionId }
  })
  const listTabsForSpace = vi.fn(async (name: string) => ({ tabs: name === space ? tabs : [] }))
  const pick = vi.fn()
  const switchTab = vi.fn()
  const page = {
    waitForTimeout: (delay: number) => { clock += delay },
    mouse: { wheel: (_x: number, y: number) => { action('scroll', y) } },
    locator: (selector: string) => ({
      hover: () => { action('hover', selector) }, click: () => { action('click', selector) },
    }),
  }
  const spawn = vi.fn((spec: SubprocessSpawnSpec) => {
    let text = ''
    const script = typeof spec.stdio.stdin === 'string' ? '' : spec.stdio.stdin.data
    const run = new AsyncFunction('ego', 'taskSpaces', 'browser', 'page', 'cdp', 'performance', 'console', script)
    const done = run(
      { listTabsForSpace }, { switch: pick },
      { switchTab, currentTab: () => tabs[1] }, page, cdp,
      { now: () => clock }, { log: (line: string) => { text = line } },
    ).then(() => ({ exitCode: 0 }))
    return { done, collected: { stdout: { readFrom: () => ({ text }) } } }
  })
  ctx = new Context()
  ctx.provide('sessions', { get: (id: string) => live && id === owner.id ? owner : undefined } as never)
  ctx.provide('subprocess', { spawn } as never)
  await ctx.plugin(EgoBrowserHost).await()
  const controller = new AbortController()
  const record = (input: Record<string, unknown> = {}) =>
    ctx!.egoBrowser.recordViewport({ sessionId: owner.id, input, signal: controller.signal })
  return { record, spawn, listTabsForSpace, pick, switchTab, cdp, capture, action, events,
    controller, assign, endSession: () => { live = false } }
}

describe('网页动效采样', () => {
  it('缺省在同一标签内按绝对时间取六帧，拼图按行保留运动顺序与独立标注', async () => {
    const host = await fixture()
    const sheet = await host.record()
    expect(host.spawn).toHaveBeenCalledOnce()
    expect(host.listTabsForSpace.mock.calls).toEqual([[space], [space]])
    expect(host.switchTab).not.toHaveBeenCalled()
    expect(host.action).not.toHaveBeenCalled()
    expect(host.cdp.mock.calls[0]).toEqual(['Target.attachToTarget', { targetId: 'current', flatten: true }])
    for (const call of host.cdp.mock.calls.slice(1)) {
      expect(call).toEqual(['Page.captureScreenshot', { format: 'jpeg', quality: 90, captureBeyondViewport: false }, 'session-current'])
    }
    expect(sheet).toMatchObject({ columns: 2, rows: 3, timestampsMs: [0, 400, 800, 1200, 1600, 2000] })
    expect(recentActions(owner.id).at(-1)?.tool).toBe('browser_record')
    const { data, info } = await sharp(sheet.data).raw().toBuffer({ resolveWithObject: true })
    expect(info).toMatchObject({ width: 984, height: 872, channels: 3 })
    for (let i = 0; i < 6; i++) {
      const x = 8 + i % 2 * 488
      const y = 8 + Math.floor(i / 2) * 288
      const red = (xx: number, yy: number) => data[((y + yy) * info.width + x + xx) * 3]!
      expect(red(20 + i * 30, 60)).toBeGreaterThan(220)
      expect(red(20 + ((i + 1) % 6) * 30, 60)).toBeLessThan(60)
      // 时间标签必须出现在画面上方，不能只靠模型文字推断先后。
      expect(data.subarray((y + 10) * info.width * 3, (y + 30) * info.width * 3).some(v => v > 210)).toBe(true)
    }
  })

  it('竖屏按宽高比多排几列，指定标签没有匹配时不会改用活动页', async () => {
    const host = await fixture(true)
    const result = await host.record({ tab: 'background', durationMs: 500 })
    expect(result).toMatchObject({ columns: 3, rows: 2, timestampsMs: [0, 100, 200, 300, 400, 500] })
    expect(host.cdp.mock.calls[0]?.[1]).toMatchObject({ targetId: 'background' })
    host.listTabsForSpace.mockResolvedValueOnce({ tabs: tabs.slice(1) })
    await expect(host.record({ tab: 'background' })).rejects.toThrow('no matching page')
    expect(host.capture).toHaveBeenCalledTimes(6)
  })

  it.each([
    { action: 'click', selector: 'ref=5' },
    { action: 'hover', selector: 'a[data-name="x\'y"]' },
    { action: 'scroll', deltaY: -300 },
  ])('首帧后只触发一次 $action，取帧较慢时报告实测时刻', async (trigger) => {
    const host = await fixture()
    const sheet = await host.record({ durationMs: 200, frames: 8, trigger })
    expect(host.pick).toHaveBeenCalledExactlyOnceWith(space)
    expect(host.switchTab).toHaveBeenCalledExactlyOnceWith('current')
    expect(host.action).toHaveBeenCalledExactlyOnceWith(trigger.action, trigger.selector ?? trigger.deltaY)
    expect(host.events[0]).toBe('capture')
    expect(host.events[1]).toContain(trigger.action)
    expect(sheet.timestampsMs).toEqual([0, 35, 70, 105, 140, 175, 210, 245])
  })

  it('拒绝参数越界、外部页面和未登记的会话，不启动采样进程', async () => {
    const host = await fixture()
    for (const input of [
      { durationMs: 199 }, { durationMs: 10001 }, { durationMs: 300.5 }, { frames: 1 }, { frames: 13 },
      { frames: 3.1 }, { frames: '6' }, { tab: '../elsewhere' }, { tab: 'foreign' }, { space: 'other' },
      { trigger: { action: 'click', selector: '' } }, { trigger: { action: 'hover', selector: '.card', deltaY: 5 } },
      { trigger: { action: 'scroll', deltaY: 0 } }, { trigger: { action: 'scroll', deltaY: 10001 } },
      { trigger: { action: 'script', script: 'no' } },
    ]) await expect(host.record(input)).rejects.toThrow()
    host.endSession()
    await expect(host.record()).rejects.toThrow('session is no longer open')
    expect(host.spawn).not.toHaveBeenCalled()
  })

  it('触发失败不重复输入，也不返回部分帧或网页报错原文', async () => {
    const host = await fixture()
    host.action.mockImplementationOnce(() => { throw new Error('sensitive page text') })
    await expect(host.record({ trigger: { action: 'click', selector: 'button' } }))
      .rejects.toThrow('the action could not be confirmed; check the page before repeating it')
    expect(host.action).toHaveBeenCalledOnce()
    expect(host.capture).toHaveBeenCalledOnce()
  })

  it('终止采样子进程后即使收到尾帧也不合成', async () => {
    const host = await fixture()
    host.capture.mockImplementationOnce(() => {
      host.controller.abort(new Error('stop recording'))
      return frame(0, false)
    })
    await expect(host.record({ frames: 2 })).rejects.toThrow('stop recording')
    expect(host.spawn.mock.calls[0]?.[0].signal).toBe(host.controller.signal)
  })

  it('页面归属改变后丢弃整段结果', async () => {
    const host = await fixture()
    host.capture.mockImplementationOnce(async () => {
      await host.assign(['background'])
      return frame(0, false)
    })
    await expect(host.record({ frames: 2 })).rejects.toThrow('no longer available in this session')
  })

  it('跨进程结果须有足数、有效且时间递增的图像', async () => {
    const input = recordingRequest({ frames: 2 })
    const shot = { at: 0, data: await frame(0, false) }
    const build = (samples: unknown[]) => recordingSheet(
      { ok: true, targetId: 'current', samples }, input, new Set(['current']), new AbortController().signal,
    )
    await expect(build([shot])).rejects.toThrow('incomplete recording')
    await expect(build([shot, shot])).rejects.toThrow('invalid recording frame or timestamp')
    await expect(build([shot, { at: 2000, data: 'not-an-image' }])).rejects.toThrow('invalid recording frame')
    await expect(build([shot, { at: 2000, data: shot.data + '!' }])).rejects.toThrow('encoding')
  })
})
