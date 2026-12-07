import { useLayoutEffect, useRef, useState } from 'react'
import { Icon, IconChevronDownOutline14, IconChevronUpOutline14, IconCloseOutline16 } from 'coding-client-ui-icons'
import { Button } from './Button.tsx'
import { Input } from './Input.tsx'
import css from './FindBar.module.css'

/** 查找选项；由调用方持有，切换后重新枚举命中。 */
export interface FindOptions {
  /** 区分大小写。 */
  matchCase: boolean
  /** 全词匹配。 */
  wholeWord: boolean
  /** 把查找词当正则表达式。 */
  regex: boolean
}

/** 查找选项的默认值：不区分大小写、按子串、按字面查找。 */
export const DEFAULT_FIND_OPTIONS: FindOptions = { matchCase: false, wholeWord: false, regex: false }

/**
 * 按选项把查找词编译成全局正则；非法正则由调用方捕获并给出提示。
 * 字面模式转义所有正则元字符，全词模式在两侧加 Unicode 词边界（中文也按词处理），
 * 大小写按开关决定。
 * @param query - 用户输入的查找词；空串返回 null。
 * @param options - 区分大小写、全词与正则开关。
 * @returns 全局匹配表达式，或空查找词时的 null。
 */
export function findPattern(query: string, options: FindOptions): RegExp | null {
  if (query === '') return null
  const source = options.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  // `\b` 只认 ASCII 词字符，中文词会被当成边界；改用 Unicode 字母／数字／下划线判定。
  const whole = options.wholeWord ? `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])` : source
  return new RegExp(whole, `${options.matchCase ? '' : 'i'}gu`)
}

export interface FindBarLabels {
  /** 查找词输入框的名称与占位，也是打开查找的按钮名。 */
  find: string
  /** 整条查找栏的组名。 */
  findReplace: string
  replace: string
  replaceWith: string
  replaceAll: string
  nextMatch: string
  previousMatch: string
  closeFind: string
  /** 展开／收起替换行的开关名称。 */
  toggleReplace: string
  matchCase: string
  wholeWord: string
  regex: string
  /** 当前没有命中时的说明。 */
  noMatch: string
  /** 计数模板，含 `{current}` 与 `{total}` 两个占位。 */
  matchCount: string
}

export interface FindBarProps {
  labels: FindBarLabels
  query: string
  replacement: string
  options: FindOptions
  /** 命中总数；0 表示当前查找词找不到。 */
  total: number
  /** 当前命中下标，从 0 起；-1 表示还没有定位过。 */
  active: number
  /** 查找词不合法（例如正则写错）时把计数换成说明，由调用方给出文案。 */
  error?: string | undefined
  /** 每次打开或再次按键打开都递增，用来把焦点送回查找词输入框。 */
  focusToken: number
  /** 宿主给浮层定位的类名；给定时浮层由宿主摆到正文右上角。 */
  className?: string | undefined
  onQueryChange: (value: string) => void
  onReplacementChange: (value: string) => void
  onOptionsChange: (options: FindOptions) => void
  /** 1 为下一处，-1 为上一处。 */
  onStep: (step: 1 | -1) => void
  onReplace: () => void
  onReplaceAll: () => void
  onClose: () => void
}

/**
 * 浮在正文右上角的查找与替换卡片，不占据正文布局。
 * 左侧箭头展开或收起替换行；查找词里嵌着区分大小写、全词与正则三个开关，
 * 右端是上下一处、关闭，替换行右端是替换当前一处与全部替换。
 * 查找词输入框里 Enter 跳到下一处、Shift+Enter 回上一处，替换词输入框里 Enter 替换当前一处；
 * 两个输入框里 Escape 都关闭查找。再次打开时焦点回到查找词并选中已有内容。
 * @param props - 查找词、替换词、选项、命中计数与调用方的动作。
 * @returns 卡片形态的查找替换控件。
 */
export function FindBar({ labels, query, replacement, options, total, active, error, focusToken, className,
  onQueryChange, onReplacementChange, onOptionsChange, onStep, onReplace, onReplaceAll, onClose }: FindBarProps) {
  const queryInput = useRef<HTMLInputElement>(null)
  const [showReplace, setShowReplace] = useState(true)

  useLayoutEffect(() => {
    queryInput.current?.focus()
    queryInput.current?.select()
  }, [focusToken])

  const counter = error ?? (query === ''
    ? ''
    : total === 0
      ? labels.noMatch
      : labels.matchCount.replace('{current}', String(Math.max(active + 1, 1))).replace('{total}', String(total)))

  const option = (key: keyof FindOptions, name: 'find-case' | 'find-whole-word' | 'find-regex') => (
    <Button size="sm" className={css.option} aria-label={labels[key]} title={labels[key]}
      aria-pressed={options[key]} icon={<Icon name={name} size={14} />}
      onClick={() => { onOptionsChange({ ...options, [key]: !options[key] }) }} />
  )

  return (
    <div className={[css.card, className].filter(Boolean).join(' ')} role="group" aria-label={labels.findReplace}>
      <Button size="sm" className={css.toggle} aria-label={labels.toggleReplace} title={labels.toggleReplace}
        aria-expanded={showReplace} icon={<IconChevronDownOutline14 className={showReplace ? undefined : css.collapsed} />}
        onClick={() => { setShowReplace(!showReplace) }} />
      <div className={css.rows}>
        <div className={css.row}>
          <Input className={css.field} inputRef={queryInput} value={query}
            aria-label={labels.find} placeholder={labels.find}
            trailing={<>
              {option('matchCase', 'find-case')}
              {option('wholeWord', 'find-whole-word')}
              {option('regex', 'find-regex')}
            </>}
            onChange={(event) => { onQueryChange(event.target.value) }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') { event.preventDefault(); onClose(); return }
              if (event.key !== 'Enter') return
              event.preventDefault()
              onStep(event.shiftKey ? -1 : 1)
            }} />
          <span className={css.count} role="status" data-error={error !== undefined || undefined}>{counter}</span>
          <Button size="sm" className={css.iconButton} aria-label={labels.previousMatch} title={labels.previousMatch}
            disabled={total === 0} icon={<IconChevronUpOutline14 />} onClick={() => { onStep(-1) }} />
          <Button size="sm" className={css.iconButton} aria-label={labels.nextMatch} title={labels.nextMatch}
            disabled={total === 0} icon={<IconChevronDownOutline14 />} onClick={() => { onStep(1) }} />
          <Button size="sm" className={css.iconButton} aria-label={labels.closeFind} title={labels.closeFind}
            icon={<IconCloseOutline16 />} onClick={onClose} />
        </div>
        {showReplace && <div className={css.row}>
          <Input className={css.field} value={replacement}
            aria-label={labels.replaceWith} placeholder={labels.replaceWith}
            onChange={(event) => { onReplacementChange(event.target.value) }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') { event.preventDefault(); onClose(); return }
              if (event.key !== 'Enter') return
              event.preventDefault()
              onReplace()
            }} />
          <Button size="sm" className={css.iconButton} aria-label={labels.replace} title={labels.replace}
            disabled={total === 0} icon={<Icon name="find-replace" size={14} />} onClick={onReplace} />
          <Button size="sm" className={css.iconButton} aria-label={labels.replaceAll} title={labels.replaceAll}
            disabled={total === 0} icon={<Icon name="find-replace-all" size={14} />} onClick={onReplaceAll} />
        </div>}
      </div>
    </div>
  )
}
