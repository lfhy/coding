/** 已认领用户消息在持久表层中的落位规则。 */
import type { SurfaceIntent, UserMessage } from 'coding-session'

/**
 * 普通输入追加；重跑消息原位替换既有节点，保持模型可见历史不重复。
 * @param message - 本次认领的消息。
 * @returns 对应的表层落位与来源。
 */
export function claimedSurfaceIntent(message: UserMessage): SurfaceIntent {
  const { source } = message
  if (!('retry' in source)) return { surfaceOp: 'append' }
  const { replaceSeq } = source.retry
  return { surfaceOp: { op: 'replace', start: replaceSeq, end: replaceSeq }, sourceEventSeqs: [replaceSeq] }
}
