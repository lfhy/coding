/**
 * 识别「一条 shell 命令把哪些文件内容打印给了模型」的保守解析器。
 *
 * 只认「整条命令就是一条读命令」的形式（`cat a.md`、`head -n 20 a.md`、
 * `tail -100 a.md`）。一旦出现管道、重定向、命令替换、逻辑连接符、通配符、
 * 变量或其它 shell 语法就放弃识别：这类命令的输出未必是这些文件的完整内容，
 * 误判会把模型没真正看到的文件记成已观测。漏判只多花一次 `read`，
 * 因此解析器一律 fail-closed——看不懂就当作没读过。
 * @module coding-fs-observation-policy/shell-reads
 */

/**
 * 引号外出现即放弃识别的字符：控制符、重定向、替换、通配、变量与注释。
 * 让 `cat "a b.md"` 这类带空格的路径照常工作，而 `cat *.md`、`cat a | head` 不参与识别。
 */
const SHELL_CONTROL = new Set([
  '|', '&', ';', '<', '>', '$', '`', '(', ')', '{', '}', '\\', '!', '#',
  '*', '?', '[', ']', '~', '=', '\n', '\r',
])

/** 支持的读命令；其它命令（`sed`、`bat`、`less` 等）不识别。 */
const READ_PROGRAMS = new Set(['cat', 'head', 'tail'])

/** `cat` 只影响编号与显示格式的短选项；它们任何一个都不会吞掉内容。 */
const CAT_FLAGS = new Set(['-n', '-b', '-s', '-E', '-T', '-A', '-e', '-t', '-u', '-v'])

/** `head`/`tail` 接受的无参选项（`-q`/`-v` 只影响文件名与统计行）。 */
const COUNTLESS_FLAGS = new Set(['-q', '-v'])

/** `-n`/`-c` 的取值：十进制数，允许 `+` 前缀（tail 的「从第 N 行起」）。 */
const COUNT_VALUE = /^\+?\d+$/

/** `head -20`／`tail -20` 的隐式行数。 */
const IMPLICIT_COUNT = /^-\d+$/

/**
 * 把一行命令切成词，保留引号内的空格。
 * @param command - 模型给出的原始命令。
 * @returns 词序列；引号不闭合、或引号外出现 {@link SHELL_CONTROL} 中的字符时返回 undefined。
 */
function tokenize(command: string): string[] | undefined {
  const words: string[] = []
  let current = ''
  let quote: '"' | "'" | undefined
  let quoted = false
  for (const character of command) {
    if (quote !== undefined) {
      if (character === quote) {
        quote = undefined
        continue
      }
      if (character === '\n' || character === '\r') return undefined
      current += character
      continue
    }
    if (character === '"' || character === "'") {
      quote = character
      quoted = true
      continue
    }
    if (character === ' ' || character === '\t') {
      if (quoted || current !== '') words.push(current)
      current = ''
      quoted = false
      continue
    }
    if (SHELL_CONTROL.has(character)) return undefined
    current += character
  }
  if (quote !== undefined) return undefined
  if (quoted || current !== '') words.push(current)
  return words
}

/**
 * 校验一个计数选项的取值：`0` 表示什么都没打印，不能算作看到过内容。
 * @param value - 计数文本。
 * @returns 大于 0 时为 true。
 */
function isPositiveCount(value: string): boolean {
  return COUNT_VALUE.test(value) && Number(value.replace('+', '')) > 0
}

/**
 * 解析 `cat` 之后的参数，返回其中的路径。
 * @param args - 命令名之后的词。
 * @returns 路径列表；出现未知选项时返回 undefined。
 */
function catPaths(args: readonly string[]): string[] | undefined {
  const paths: string[] = []
  for (const arg of args) {
    if (arg.startsWith('-')) {
      if (!CAT_FLAGS.has(arg)) return undefined
      continue
    }
    paths.push(arg)
  }
  return paths
}

/**
 * 解析 `head`/`tail` 之后的参数，返回其中的路径。
 *
 * 认识的选项只有无参的 `-q`/`-v`、带值的 `-n`/`-c`（可写成 `-n20`）、
 * 以及 `-20` 这种隐式行数；取值必须为正数，否则（例如 `head -n 0 a.md`）
 * 命令并没有打印内容，不能算作已观测。
 * @param args - 命令名之后的词。
 * @returns 路径列表；出现未知选项或零计数时返回 undefined。
 */
function countReaderPaths(args: readonly string[]): string[] | undefined {
  const paths: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === undefined) return undefined
    if (IMPLICIT_COUNT.test(arg)) {
      if (!isPositiveCount(arg.slice(1))) return undefined
      continue
    }
    if (arg === '-n' || arg === '-c') {
      const value = args[index + 1]
      if (value === undefined || !isPositiveCount(value)) return undefined
      index += 1
      continue
    }
    if (/^-[nc].+$/u.test(arg)) {
      if (!isPositiveCount(arg.slice(2))) return undefined
      continue
    }
    if (arg.startsWith('-')) {
      if (!COUNTLESS_FLAGS.has(arg)) return undefined
      continue
    }
    paths.push(arg)
  }
  return paths
}

/**
 * 解析一条命令里被读命令指名打开的文件。
 *
 * 返回的路径尚未解析成目标：调用方要按会话工作区把它们解析成本执行世界的目标，
 * 再读取版本。命令不是单条读命令、或没有任何文件参数时返回空数组。
 * @param command - shell 工具收到的命令原文。
 * @returns 命令读取的文件路径；无法确定时为空数组。
 */
export function parseReadCommandPaths(command: string): string[] {
  const words = tokenize(command.trim())
  if (words === undefined || words.length < 2) return []
  const program = words[0]
  if (program === undefined || !READ_PROGRAMS.has(program)) return []
  const paths = program === 'cat' ? catPaths(words.slice(1)) : countReaderPaths(words.slice(1))
  return paths === undefined ? [] : paths.filter(path => path !== '')
}
