/**
 * 将 coding-agent 的 UserMessage 映射为 ACP 提示词。
 *
 * 持久日志保留图片引用，远端请求使用 Host owner 注入的内联图片；
 * 任何未明确支持的内容块都失败，不通过过滤静默丢失。
 * @module coding-acp-execution/content
 */

import type { AcpPromptBlock } from 'coding-acp-client'
import type { AcpPromptContent } from 'coding-agent'
import type { UserMessage } from 'coding-llm'
import type { ResolveAcpImage } from './types.ts'

/** 一组同时用于日志和远端请求的有序提示词内容。 */
export interface MappedAcpPrompt {
  readonly content: AcpPromptContent[]
  readonly blocks: AcpPromptBlock[]
}

function fail(message: string): never {
  throw new Error(`ACP 提示词内容无效：${message}`)
}

function assertText(value: string): void {
  if (!value.isWellFormed()) fail('文本不是完整 Unicode')
}

function ensureActive(signal: AbortSignal): void {
  if (signal.aborted) throw new Error('ACP 外部请求已取消')
}

function assertInlineImage(value: unknown): asserts value is Extract<AcpPromptBlock, { type: 'image' }> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail('图片解析器返回了无效结果')
  const image = value as Record<string, unknown>
  if (image.type !== 'image' || typeof image.data !== 'string' || image.data.length === 0
    || typeof image.mimeType !== 'string' || image.mimeType.length === 0
    || !image.data.isWellFormed() || !image.mimeType.isWellFormed()) {
    fail('图片解析器必须返回 ACP 内联图片')
  }
}

/**
 * 按原消息和内容块顺序生成 ACP 内容。
 *
 * @param messages - 已由 Agent 记录并冻结的用户消息。
 * @param resolveImage - Host owner 注入的图片解析器。
 * @param signal - 当前提示词的取消信号。
 * @returns 持久化引用内容和远端内联内容。
 * @throws 图片解析失败、取消或出现未知内容块时抛出。
 */
export async function mapAcpPrompt(
  messages: readonly UserMessage[],
  resolveImage: ResolveAcpImage,
  signal: AbortSignal,
): Promise<MappedAcpPrompt> {
  const content: AcpPromptContent[] = []
  const blocks: AcpPromptBlock[] = []
  for (const message of messages) {
    for (const block of message.content) {
      if (block.type === 'text') {
        assertText(block.text)
        const text = { type: 'text' as const, text: block.text }
        content.push(text)
        blocks.push(text)
        continue
      }
      if (block.type === 'image') {
        ensureActive(signal)
        let resolved: unknown
        try {
          resolved = await resolveImage(block.attachment, signal)
        } catch {
          throw new Error('ACP 图片无法解析，远端请求未发送')
        }
        ensureActive(signal)
        assertInlineImage(resolved)
        content.push({ type: 'image', attachment: block.attachment })
        // 只取 ACP 内联图片的必要字段，避免把解析器附带的未知元数据送入远端。
        blocks.push({ type: 'image', data: resolved.data, mimeType: resolved.mimeType })
        continue
      }
      fail('包含不支持的内容块')
    }
  }
  if (content.length === 0) fail('不包含文本或图片')
  return { content, blocks }
}
