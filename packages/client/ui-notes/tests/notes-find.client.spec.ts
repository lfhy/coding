import { describe, expect, it } from 'vitest'
import { findMatches, replaceAllMatches, replaceMatch, stepMatch } from '../src/client/notes-find.ts'

describe('笔记查找命中', () => {
  it('默认按字面找出全部命中，忽略大小写并保留原文下标', () => {
    expect(findMatches('Note note NOTE', 'note').matches).toEqual([
      { start: 0, end: 4 }, { start: 5, end: 9 }, { start: 10, end: 14 },
    ])
  })

  it('查找词里的正则元字符不当通配符', () => {
    expect(findMatches('a*b a.b (x)', '*').matches).toEqual([{ start: 1, end: 2 }])
    expect(findMatches('a*b a.b (x)', '(x)').matches).toEqual([{ start: 8, end: 11 }])
  })

  it('区分大小写、全词与正则按开关生效', () => {
    expect(findMatches('Note note', 'note', { matchCase: true, wholeWord: false, regex: false }).matches)
      .toEqual([{ start: 5, end: 9 }])
    expect(findMatches('note notes', 'note', { matchCase: false, wholeWord: true, regex: false }).matches)
      .toEqual([{ start: 0, end: 4 }])
    expect(findMatches('a1b a2b', 'a\\db', { matchCase: false, wholeWord: false, regex: true }).matches)
      .toEqual([{ start: 0, end: 3 }, { start: 4, end: 7 }])
  })

  it('非法正则返回错误说明而不是抛异常', () => {
    const found = findMatches('abc', '(', { matchCase: false, wholeWord: false, regex: true })
    expect(found.matches).toEqual([])
    expect(found.error).toBeTruthy()
  })

  it('空查找词没有命中，不会把每个字符之间的空位算成一处', () => {
    expect(findMatches('abc', '').matches).toEqual([])
  })

  it('大小写折叠不改变下标，命中能直接对回原文', () => {
    const text = 'ÄÖÜ äöü'
    expect(findMatches(text, 'äöü').matches).toEqual([{ start: 0, end: 3 }, { start: 4, end: 7 }])
  })
})

describe('笔记查找定位', () => {
  it('从没有定位过的地方起步，向后取第一处、向前取最后一处', () => {
    expect(stepMatch(3, -1, 1)).toBe(0)
    expect(stepMatch(3, -1, -1)).toBe(2)
  })

  it('越过末尾或开头时环绕', () => {
    expect(stepMatch(3, 2, 1)).toBe(0)
    expect(stepMatch(3, 0, -1)).toBe(2)
    expect(stepMatch(3, 1, 1)).toBe(2)
  })

  it('没有命中时返回 -1', () => {
    expect(stepMatch(0, -1, 1)).toBe(-1)
    expect(stepMatch(0, 0, -1)).toBe(-1)
  })
})

describe('笔记替换', () => {
  it('只替换一处命中，其余位置不动', () => {
    expect(replaceMatch('a b a', { start: 4, end: 5 }, 'c')).toBe('a b c')
  })

  it('替换文本里的美元符按字面写入，不当分组引用', () => {
    expect(replaceMatch('x', { start: 0, end: 1 }, '$&$1')).toBe('$&$1')
  })

  it('全部替换保留其余文本，找不到时原样返回', () => {
    expect(replaceAllMatches('a b a', 'a', 'c')).toBe('c b c')
    expect(replaceAllMatches('a b a', 'z', 'c')).toBe('a b a')
    expect(replaceAllMatches('a b a', '', 'c')).toBe('a b a')
  })

  it('正则替换按选项生效，非法正则不改正文', () => {
    const options = { matchCase: false, wholeWord: false, regex: true }
    expect(replaceAllMatches('a1b a2b', 'a\\db', 'X', options)).toBe('X X')
    expect(replaceAllMatches('abc', '(', 'X', options)).toBe('abc')
  })
})
