/** 真实 Web 预设中的录制结果，验证模型请求及持久会话能重建同一张图片。 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { CallId, createUserMessage } from 'coding-llm'
import { Session, SessionId } from 'coding-session'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { MockAdapter, textResponse, toolCallResponse } from '../../../packages/core/agent-loop/tests/mock-adapter.ts'
import { bootBrowserPresets } from './fixtures/browser-presets.ts'

let ctx: Context
let root: string
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'coding-recording-'))
  ctx = await bootBrowserPresets(root)
})
afterAll(async () => {
  await ctx?.fiber.dispose()
  if (root) await rm(root, { recursive: true, force: true })
})

describe('browser_record', () => {
  it.each(['native', 'code'] as const)('replays one recording image in the next model request via %s', async (form) => {
    const provider = `recording-${form}`
    const handle = await ctx.agents.create({
      sessionId: SessionId(provider), meta: { cwd: root }, agentOptions: { provider, model: 'mock' },
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'standard').then(() => undefined),
    })
    const { agent: owner } = handle
    if (form === 'native') owner.ctx.tools.presentAs('native')
    ctx.permissionPresets.set(owner.session, 'danger-full-access')
    const args = { durationMs: 200, frames: 2 }
    const adapter = new MockAdapter([
      form === 'native' ? toolCallResponse('record', 'tool_call', { name: 'browser_record', arguments: args })
        : toolCallResponse('code', 'run_code', {
          code: `return (await tools.browser_record(${JSON.stringify(args)})).timestampsMs`,
          description: 'Inspect motion',
        }),
      textResponse('已检查动效'),
    ])
    const release = ctx.llm.registerAdapter([provider], adapter)
    // 用固定 JPEG 替代浏览器输入，附件准入、请求组装与会话回放都走实际服务。
    const data = Buffer.from(
      '/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKS'
      + 'j/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/'
      + 'wAARCAAQABADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAP/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQ'
      + 'AAAAAAAAAAAAAAAAAABgf/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCYAKoL/9k=', 'base64')
    const record = vi.spyOn(ctx.egoBrowser, 'recordViewport').mockResolvedValue({
      data, columns: 1, rows: 2, timestampsMs: [0, 205],
    })
    const save = vi.spyOn(ctx.attachments, 'saveImage')
    try {
      owner.followup(createUserMessage({ content: [{ type: 'text', text: '观察网页动效' }], source: { kind: 'user' } }))
      await owner.whenIdle()
      expect(record).toHaveBeenCalledOnce()
      expect(record.mock.calls[0]?.[0]).toMatchObject({ sessionId: owner.session.id, input: args })
      expect(record.mock.calls[0]?.[0].signal).toBeInstanceOf(AbortSignal)
      expect(save).toHaveBeenCalledExactlyOnceWith({ data, mediaType: 'image/jpeg', name: 'browser-recording.jpg' })
      expect(adapter.requests).toHaveLength(2)
      const messages = adapter.requests[1]!.messages
      const blocks = messages.flatMap(msg => msg.content.flatMap(block => block.type === 'tool-result' ? block.content : [block]))
      const images = blocks.filter(block => block.type === 'image')
      expect(images).toHaveLength(1)
      expect((await ctx.attachments.readImage(images[0]!.attachment)).data).toEqual(new Uint8Array(data))
      const timing = blocks.find(block => block.type === 'text' && block.text.includes('timestampsMs'))
      expect({ timing, images }).toMatchSnapshot()
      if (form === 'native') {
        expect(adapter.requests[0]!.tools?.some(tool => tool.name === 'browser_record')).toBe(false)
        const search = await ctx.tools.execute({
          name: 'tool_search', arguments: { query: 'browser_record' }, agent: owner,
          callId: CallId('find-record'), signal: new AbortController().signal,
        })
        expect(search.value).toMatchSnapshot('schema')
      }
      const next = owner.session.events.find(event => event.type === 'assistant/chunk' && event.data.step === 2)!
      const replay = Session.create(SessionId('record-replay'), structuredClone(owner.session.events.slice(0, next.seq)))
      expect(replay.deriveMessages()).toEqual(structuredClone(messages))
      expect(JSON.stringify(owner.session.events)).not.toContain(data.toString('base64'))
    } finally {
      save.mockRestore()
      record.mockRestore()
      release()
      await handle.dispose()
    }
  }, 30_000)
})
