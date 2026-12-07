import { useLayoutEffect, useRef } from 'react'
import {
  Button, IconChevronDownOutline14, IconChevronUpOutline14, IconCloseOutline16, IconSearchOutline16, Input,
} from 'coding-client-ui-primitives'
import type { NotesLocaleKey } from './locales.ts'
import css from './NotesPage.module.css'

interface NotesFindBarProps {
  query: string
  replacement: string
  /** 命中总数；0 表示当前查找词在正文里找不到。 */
  total: number
  /** 当前命中下标，从 0 起；-1 表示还没有定位过。 */
  active: number
  /** 每次打开或再次按 Ctrl+F 都递增，用来把焦点送回查找词输入框。 */
  focusToken: number
  t: (key: NotesLocaleKey) => string
  onQueryChange: (value: string) => void
  onReplacementChange: (value: string) => void
  onStep: (step: 1 | -1) => void
  onReplace: () => void
  onReplaceAll: () => void
  onClose: () => void
}

/**
 * 正文上方的查找与替换条：按字面查找当前笔记，只改源码，不改预览。
 * 查找词输入框里 Enter 跳到下一处、Shift+Enter 回上一处，替换词输入框里 Enter 替换当前一处。
 * @param props - 当前查询、替换词、命中计数和由编辑区持有的动作。
 * @returns 一行查找替换控件，窄宽度下换行仍保持同一分组。
 */
export function NotesFindBar({ query, replacement, total, active, focusToken, t,
  onQueryChange, onReplacementChange, onStep, onReplace, onReplaceAll, onClose }: NotesFindBarProps) {
  const queryInput = useRef<HTMLInputElement>(null)
  const replacementInput = useRef<HTMLInputElement>(null)

  // 再次按 Ctrl+F 时把焦点拉回查找词并选中已有内容，省掉手动清空。
  useLayoutEffect(() => {
    queryInput.current?.focus()
    queryInput.current?.select()
  }, [focusToken])

  const counter = query === ''
    ? ''
    : total === 0 ? t('noMatch') : t('matchCount').replace('{current}', String(active + 1)).replace('{total}', String(total))

  return (
    <div className={css.findBar} role="group" aria-label={t('findReplace')}>
      <Input className={css.findField} icon={<IconSearchOutline16 />} inputRef={queryInput}
        value={query} aria-label={t('find')} placeholder={t('find')}
        onChange={(event) => { onQueryChange(event.target.value) }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') { event.preventDefault(); onClose(); return }
          if (event.key !== 'Enter') return
          event.preventDefault()
          onStep(event.shiftKey ? -1 : 1)
        }} />
      <span className={css.findCount} role="status">{counter}</span>
      <Button size="sm" className={css.iconButton} aria-label={t('previousMatch')} title={t('previousMatch')}
        disabled={total === 0} icon={<IconChevronUpOutline14 />} onClick={() => { onStep(-1) }} />
      <Button size="sm" className={css.iconButton} aria-label={t('nextMatch')} title={t('nextMatch')}
        disabled={total === 0} icon={<IconChevronDownOutline14 />} onClick={() => { onStep(1) }} />
      <Input className={css.replaceField} inputRef={replacementInput} value={replacement}
        aria-label={t('replaceWith')} placeholder={t('replaceWith')}
        onChange={(event) => { onReplacementChange(event.target.value) }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') { event.preventDefault(); onClose(); return }
          if (event.key !== 'Enter') return
          event.preventDefault()
          onReplace()
        }} />
      <Button size="sm" className={css.findAction} disabled={total === 0} onClick={onReplace}>{t('replace')}</Button>
      <Button size="sm" className={css.findAction} disabled={total === 0} onClick={onReplaceAll}>{t('replaceAll')}</Button>
      <Button size="sm" className={css.iconButton} aria-label={t('closeFind')} title={t('closeFind')}
        icon={<IconCloseOutline16 />} onClick={onClose} />
    </div>
  )
}
