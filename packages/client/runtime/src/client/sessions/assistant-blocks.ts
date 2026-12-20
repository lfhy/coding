/** 最终消息与流式分块在此共用同一套助手内容分类规则。 */
import type { ContentBlock } from 'coding-llm/types'
import type { AssistantBlock } from '../contract/snapshot.ts'

/**
 * 将已完成的助手内容按原顺序映射到界面展示类型。
 * @param content 模型回复的内容块。
 * @returns 逐块映射的展示数据。
 */
export function toAssistantBlocks(content: readonly ContentBlock[]): AssistantBlock[] {
  return content.map(toAssistantBlock)
}

/**
 * 为单个内容块生成展示数据，工具调用保留传入的调用标识和原始参数。
 * @param block 原始内容块。
 * @returns 对应的助手内容分类。
 */
export function toAssistantBlock(block: ContentBlock): AssistantBlock {
  switch (block.type) {
    case 'text': return { kind: 'text', text: block.text }
    case 'reasoning': return { kind: 'reasoning', text: block.text }
    case 'image': return { kind: 'image', attachment: block.attachment }
    case 'tool-call': return { kind: 'tool-call', callId: String(block.id), name: block.name, argsRaw: block.arguments }
    default: return { kind: 'other', block }
  }
}
