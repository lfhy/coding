/** 笔记查找与替换的纯计算：不解释 Markdown 语法，只看源码里的一段段文字。 */
import { findPattern, type FindOptions } from 'coding-client-ui-primitives'

/** 一次命中在全文中的位置；`end` 是匹配末尾之后的下标。 */
export interface FindMatch {
  start: number
  end: number
}

/**
 * 按查找选项找出全文中的所有命中，供查找框显示「第几项／共几项」。
 * 正则不合法时返回空结果并把错误交回调用方，不会让页面抛异常。
 * @param text - 当前全文。
 * @param query - 用户输入的查找词。
 * @param options - 大小写、全词与正则开关；省略时按默认字面、忽略大小写查找。
 * @returns 命中区间与非法正则时的错误说明。
 */
export function findMatches(text: string, query: string, options?: FindOptions): { matches: FindMatch[]; error?: string } {
  try {
    const pattern = findPattern(query, options ?? { matchCase: false, wholeWord: false, regex: false })
    if (pattern === null) return { matches: [] }
    const matches: FindMatch[] = []
    for (let found = pattern.exec(text); found !== null; found = pattern.exec(text)) {
      // 正则可能匹配空串（例如 `a*`），跳过它以免 exec 原地不动。
      if (found[0].length === 0) { pattern.lastIndex += 1; continue }
      matches.push({ start: found.index, end: found.index + found[0].length })
    }
    return { matches }
  } catch (error) {
    return { matches: [], error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * 在当前命中上前后移动，越过末尾或开头时环绕。
 * @param count - 命中总数。
 * @param current - 当前命中下标；负数表示还没有定位过。
 * @param step - 1 为下一个，-1 为上一个。
 * @returns 要定位的命中下标；没有命中时返回 -1。
 */
export function stepMatch(count: number, current: number, step: 1 | -1): number {
  if (count === 0) return -1
  if (current < 0 || current >= count) return step === 1 ? 0 : count - 1
  return (current + step + count) % count
}

/**
 * 只替换一处命中，其余位置保持原样。
 * @param text - 当前全文。
 * @param match - 要替换的命中区间。
 * @param value - 替换文本，按字面写入，`$` 不当成分组引用。
 * @returns 替换后的全文。
 */
export function replaceMatch(text: string, match: FindMatch, value: string): string {
  return text.slice(0, match.start) + value + text.slice(match.end)
}

/**
 * 替换全文中的所有命中；非法正则原样返回，避免把正文改坏。
 * @param text - 当前全文。
 * @param query - 查找词；为空时原样返回。
 * @param value - 替换文本，按字面写入。
 * @param options - 大小写、全词与正则开关。
 * @returns 替换后的全文。
 */
export function replaceAllMatches(text: string, query: string, value: string, options?: FindOptions): string {
  if (query === '') return text
  try {
    const pattern = findPattern(query, options ?? { matchCase: false, wholeWord: false, regex: false })
    if (pattern === null) return text
    return text.replace(pattern, () => value)
  } catch {
    return text
  }
}
