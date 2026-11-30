/** 读命令识别的纯解析测试：只判断「这条命令把哪些文件交给了模型」，不涉及上下文与文件系统。 */

import { describe, expect, it } from 'vitest'
import { parseReadCommandPaths } from '../src/shell-reads.ts'

describe('识别的读命令', () => {
  it('识别单个文件的 cat', () => {
    expect(parseReadCommandPaths('cat README.md')).toEqual(['README.md'])
  })

  it('识别绝对路径与前后空白', () => {
    expect(parseReadCommandPaths('  cat  /tmp/a.md \n')).toEqual(['/tmp/a.md'])
  })

  it('保留引号里的空格', () => {
    expect(parseReadCommandPaths('cat "docs/a b.md"')).toEqual(['docs/a b.md'])
    expect(parseReadCommandPaths("cat 'docs/a b.md'")).toEqual(['docs/a b.md'])
  })

  it('识别多个文件与只影响显示的选项', () => {
    expect(parseReadCommandPaths('cat -n a.md -A b.md')).toEqual(['a.md', 'b.md'])
  })

  it('识别 head 的行数/字节数选项', () => {
    expect(parseReadCommandPaths('head -n 20 a.md')).toEqual(['a.md'])
    expect(parseReadCommandPaths('head -n20 a.md')).toEqual(['a.md'])
    expect(parseReadCommandPaths('head -20 a.md')).toEqual(['a.md'])
    expect(parseReadCommandPaths('head -c 128 a.md')).toEqual(['a.md'])
  })

  it('识别 tail 的相对起点与无参选项', () => {
    expect(parseReadCommandPaths('tail -n 5 a.md')).toEqual(['a.md'])
    expect(parseReadCommandPaths('tail -n +3 a.md')).toEqual(['a.md'])
    expect(parseReadCommandPaths('tail -q a.md')).toEqual(['a.md'])
  })
})

describe('放弃识别的形式（fail-closed）', () => {
  it('没有文件参数', () => {
    expect(parseReadCommandPaths('cat')).toEqual([])
    expect(parseReadCommandPaths('cat -')).toEqual([])
  })

  it('管道、重定向与命令连接', () => {
    expect(parseReadCommandPaths('cat a.md | head -3')).toEqual([])
    expect(parseReadCommandPaths('cat a.md > out.txt')).toEqual([])
    expect(parseReadCommandPaths('cat a.md >> out.txt')).toEqual([])
    expect(parseReadCommandPaths('cat < a.md')).toEqual([])
    expect(parseReadCommandPaths('cat a.md && rm a.md')).toEqual([])
    expect(parseReadCommandPaths('cd docs; cat a.md')).toEqual([])
    expect(parseReadCommandPaths('cat a.md\nls')).toEqual([])
  })

  it('命令替换、变量与通配符', () => {
    expect(parseReadCommandPaths('cat $(ls)')).toEqual([])
    expect(parseReadCommandPaths('cat `ls`')).toEqual([])
    expect(parseReadCommandPaths('cat $FILE')).toEqual([])
    expect(parseReadCommandPaths('cat *.md')).toEqual([])
    expect(parseReadCommandPaths('cat ~/a.md')).toEqual([])
    expect(parseReadCommandPaths('cat a.md # comment')).toEqual([])
  })

  it('别的命令与未知选项', () => {
    expect(parseReadCommandPaths('sed -n 1,10p a.md')).toEqual([])
    expect(parseReadCommandPaths('rg TODO a.md')).toEqual([])
    expect(parseReadCommandPaths('/bin/cat a.md')).toEqual([])
    expect(parseReadCommandPaths('cat --help')).toEqual([])
    expect(parseReadCommandPaths('head --lines=20 a.md')).toEqual([])
    expect(parseReadCommandPaths('head -f a.md')).toEqual([])
  })

  it('没有打印任何内容的零计数', () => {
    expect(parseReadCommandPaths('head -n 0 a.md')).toEqual([])
    expect(parseReadCommandPaths('tail -c 0 a.md')).toEqual([])
    expect(parseReadCommandPaths('head -0 a.md')).toEqual([])
  })

  it('引号不闭合', () => {
    expect(parseReadCommandPaths('cat "a.md')).toEqual([])
  })
})
