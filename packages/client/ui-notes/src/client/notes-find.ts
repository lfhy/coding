/** 笔记查找与替换的纯计算：按字面匹配，不解释 Markdown 语法。 */

/** 一次命中在全文中的位置；`end` 是匹配末尾之后的下标。 */
export interface FindMatch {
  start: number
  end: number
}

/**
 * 按字面、忽略大小写找出全文中的所有命中，供查找框显示「第几项／共几项」。
 * 查找词为空时没有命中，不会把每个字符之间的空位都算成一处。
 * @param text - 当前全文。
 * @param query - 用户输入的查找词。
 * @returns 按位置升序排列的命中区间。
 */
export function findMatches(text: string, query: string): FindMatch[] {
  if (query === '') return []
  const pattern = patternOf(query)
  const matches: FindMatch[] = []
  for (let found = pattern.exec(text); found !== null; found = pattern.exec(text)) {
    matches.push({ start: found.index, end: found.index + found[0].length })
  }
  return matches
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
 * 替换全文中的所有命中，与「全部替换」一致。
 * @param text - 当前全文。
 * @param query - 查找词；为空时原样返回。
 * @param value - 替换文本，按字面写入。
 * @returns 替换后的全文。
 */
export function replaceAllMatches(text: string, query: string, value: string): string {
  if (query === '') return text
  return text.replace(patternOf(query), () => value)
}

/**
 * 构造字面匹配的正则：查找词里的 `*`、`(` 等字符不当通配符，
 * `u` 标志保证大小写折叠不改变下标，命中位置才能直接对回原文。
 * @param query - 非空查找词。
 * @returns 全局、忽略大小写的匹配表达式。
 */
function patternOf(query: string): RegExp {
  return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'giu')
}
