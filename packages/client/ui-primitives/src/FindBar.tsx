import { useLayoutEffect, useRef } from 'react'
import { IconChevronDownOutline14, IconChevronUpOutline14, IconCloseOutline16, IconSearchOutline16 } from 'coding-client-ui-icons'
import { Button } from './Button.tsx'
import { Input } from './Input.tsx'
import css from './FindBar.module.css'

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
  /** 当前没有命中时的说明。 */
  noMatch: string
  /** 计数模板，含 `{current}` 与 `{total}` 两个占位。 */
  matchCount: string
}

export interface FindBarProps {
  labels: FindBarLabels
  query: string
  replacement: string
  /** 命中总数；0 表示当前查找词找不到。 */
  total: number
  /** 当前命中下标，从 0 起；-1 表示还没有定位过。 */
  active: number
  /** 每次打开或再次按键打开都递增，用来把焦点送回查找词输入框。 */
  focusToken: number
  onQueryChange: (value: string) => void
  onReplacementChange: (value: string) => void
  /** 1 为下一处，-1 为上一处。 */
  onStep: (step: 1 | -1) => void
  onReplace: () => void
  onReplaceAll: () => void
  onClose: () => void
}

/**
 * 正文上方的查找与替换条，由调用方持有查找范围与替换动作。
 * 查找词输入框里 Enter 跳到下一处、Shift+Enter 回上一处，替换词输入框里 Enter 替换当前一处；
 * 两个输入框里 Escape 都关闭查找。再次按打开快捷键时焦点回到查找词并选中已有内容。
 * @param props - 查找词、替换词、命中计数与调用方的动作。
 * @returns 一行查找替换控件；宽度不够时换行，查找与替换仍是两个完整的输入组。
 */
export function FindBar({ labels, query, replacement, total, active, focusToken,
  onQueryChange, onReplacementChange, onStep, onReplace, onReplaceAll, onClose }: FindBarProps) {
  const queryInput = useRef<HTMLInputElement>(null)

  useLayoutEffect(() => {
    queryInput.current?.focus()
    queryInput.current?.select()
  }, [focusToken])

  const counter = query === ''
    ? ''
    : total === 0
      ? labels.noMatch
      : labels.matchCount.replace('{current}', String(active + 1)).replace('{total}', String(total))

  return (
    <div className={css.bar} role="group" aria-label={labels.findReplace}>
      <Input className={css.field} icon={<IconSearchOutline16 />} inputRef={queryInput} value={query}
        aria-label={labels.find} placeholder={labels.find}
        onChange={(event) => { onQueryChange(event.target.value) }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') { event.preventDefault(); onClose(); return }
          if (event.key !== 'Enter') return
          event.preventDefault()
          onStep(event.shiftKey ? -1 : 1)
        }} />
      <span className={css.count} role="status">{counter}</span>
      <Button size="sm" className={css.iconButton} aria-label={labels.previousMatch} title={labels.previousMatch}
        disabled={total === 0} icon={<IconChevronUpOutline14 />} onClick={() => { onStep(-1) }} />
      <Button size="sm" className={css.iconButton} aria-label={labels.nextMatch} title={labels.nextMatch}
        disabled={total === 0} icon={<IconChevronDownOutline14 />} onClick={() => { onStep(1) }} />
      <Input className={css.field} value={replacement}
        aria-label={labels.replaceWith} placeholder={labels.replaceWith}
        onChange={(event) => { onReplacementChange(event.target.value) }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') { event.preventDefault(); onClose(); return }
          if (event.key !== 'Enter') return
          event.preventDefault()
          onReplace()
        }} />
      <Button size="sm" className={css.action} disabled={total === 0} onClick={onReplace}>{labels.replace}</Button>
      <Button size="sm" className={css.action} disabled={total === 0} onClick={onReplaceAll}>{labels.replaceAll}</Button>
      <Button size="sm" className={css.iconButton} aria-label={labels.closeFind} title={labels.closeFind}
        icon={<IconCloseOutline16 />} onClick={onClose} />
    </div>
  )
}
