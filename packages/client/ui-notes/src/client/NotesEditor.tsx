import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  Button, DEFAULT_FIND_OPTIONS, FindBar, Icon, IconChecklistOutline14, IconCodeOutline16, IconLinkOutline16,
  IconSearchOutline16, MarkdownText,
} from 'coding-client-ui-primitives'
import type { FindBarLabels, FindOptions } from 'coding-client-ui-primitives'
import type { NotesLocaleKey } from './locales.ts'
import { NotesSource, type NotesSourceHandle } from './NotesSource.tsx'
import { findMatches, replaceAllMatches, replaceMatch, stepMatch, type FindMatch } from './notes-find.ts'
import { insertTable } from './markdown-table.ts'
import type { TableTemplate } from './markdown-table.ts'
import { createScrollFollower } from './preview-scroll.ts'
import type { ScrollSide } from './preview-scroll.ts'
import css from './NotesPage.module.css'

/** 为并排的两个正文区域各留出约 320px；助手与目录的占用计入测量。 */
const SPLIT_MIN_WIDTH = 640
const VIEWS = ['edit', 'split', 'preview'] as const
type View = typeof VIEWS[number]
const LINE_PREFIX = { heading: '## ', bullets: '- ', list: '- [ ] ', quote: '> ' } as const
type Format = keyof typeof LINE_PREFIX | 'bold' | 'italic' | 'inlineCode' | 'link' | 'table'

/** 工具栏插入的表格模板列数与数据行数；表头占位文字按语言生成。 */
const TABLE_COLUMNS = 3
const TABLE_ROWS = 2

const FORMATS: readonly [Format, ReactNode][] = [
  ['heading', <Icon name="format-heading" />], ['bold', <Icon name="format-bold" />],
  ['italic', <Icon name="format-italic" />], ['inlineCode', <IconCodeOutline16 />],
  ['link', <IconLinkOutline16 />], ['quote', <Icon name="format-quote" />],
  ['bullets', <Icon name="format-list" />], ['list', <IconChecklistOutline14 />],
  ['table', <Icon name="format-table" />],
]

interface NotesEditorProps {
  content: string
  onChange: (content: string) => void
  onBlur: () => void
  t: (key: NotesLocaleKey) => string
}

/**
 * 渲染共享标题下的视图切换、Markdown 格式工具与原文／预览正文。
 * @param props - 正文、编辑动作和本地化文案；调用方负责持久化。
 * @returns 根据中央正文实际宽度选择可用视图的编辑区。
 */
export function NotesEditor({ content, onChange, onBlur, t }: NotesEditorProps) {
  const viewId = useId()
  const workspace = useRef<HTMLDivElement>(null)
  const source = useRef<HTMLTextAreaElement>(null)
  const preview = useRef<HTMLElement>(null)
  const follower = useRef(createScrollFollower())
  const [canSplit, setCanSplit] = useState(true)
  const [view, setView] = useState<View>('split')
  const activeView = !canSplit && view === 'split' ? 'edit' : view
  const sourceApi = useRef<NotesSourceHandle | null>(null)
  const [find, setFind] = useState({
    open: false, query: '', replacement: '', options: DEFAULT_FIND_OPTIONS, focusToken: 0,
  })
  /** 已定位的命中区间；只在查找动作里写入，编辑正文不会把选区拽回旧位置。 */
  const [active, setActive] = useState<FindMatch | null>(null)
  const found = useMemo(() => findMatches(content, find.query, find.options), [content, find.query, find.options])
  const matches = found.matches
  const activeIndex = active === null ? -1 : matches.findIndex(match => match.start === active.start)

  /** 打开或关闭查找框：已有单行选区时拿它当查找词，预览视图先露出源码一侧才能看到选区。 */
  const toggleFind = useCallback(() => {
    setFind((current) => {
      if (current.open) return { ...current, open: false }
      const editor = source.current
      const selected = editor === null ? '' : editor.value.slice(editor.selectionStart, editor.selectionEnd)
      const picked = selected !== '' && selected.length <= 200 && !selected.includes('\n') ? selected : undefined
      return { ...current, query: picked ?? current.query, open: true, focusToken: current.focusToken + 1 }
    })
    setView(current => (current === 'preview' ? 'split' : current))
  }, [])

  // Ctrl/⌘+F 在笔记页接管浏览器自带的页内查找：打开查找，再按一次关闭。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== 'f') return
      event.preventDefault()
      toggleFind()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => { window.removeEventListener('keydown', onKeyDown, true) }
  }, [toggleFind])

  // 命中的段落要在源码里看到才算数：选区写回文本域，再让文本域滚到该行。
  useLayoutEffect(() => {
    const editor = source.current
    if (!find.open || active === null || editor === null || activeView === 'preview') return
    editor.setSelectionRange(active.start, active.end)
    sourceApi.current?.scrollToOffset(active.start)
  }, [activeView, active, find.open])

  const closeFind = (): void => {
    setFind(current => ({ ...current, open: false }))
    setActive(null)
    source.current?.focus({ preventScroll: true })
  }

  /** 按查找框里输入的内容重新定位第一处命中。 */
  const retarget = (query: string): void => {
    setFind(current => ({ ...current, query }))
    setActive(findMatches(content, query, find.options).matches[0] ?? null)
  }

  /** 切换查找选项后重新定位第一处命中。 */
  const retargetOptions = (options: FindOptions): void => {
    setFind(current => ({ ...current, options }))
    setActive(findMatches(content, find.query, options).matches[0] ?? null)
  }

  const stepFind = (direction: 1 | -1): void => {
    const index = stepMatch(matches.length, activeIndex, direction)
    const match = matches[index]
    if (match !== undefined) setActive(match)
  }

  /** 替换当前一处，并把定位挪到替换文本之后的下一处；没有命中时先定位第一处。 */
  const replaceCurrent = (): void => {
    const match = matches[activeIndex < 0 ? stepMatch(matches.length, -1, 1) : activeIndex]
    if (match === undefined) return
    const next = replaceMatch(content, match, find.replacement)
    onChange(next)
    const rest = findMatches(next, find.query, find.options).matches
    const following = rest.find(candidate => candidate.start >= match.start + find.replacement.length) ?? rest[0]
    setActive(following ?? null)
  }

  const replaceEvery = (): void => {
    if (matches.length === 0) return
    onChange(replaceAllMatches(content, find.query, find.replacement, find.options))
    setActive(null)
  }

  // 并排时源码与预览互相带动：按两侧可滚动余量等比换算，写入引发的回声由 follower 丢弃。
  const followScroll = (side: ScrollSide) => {
    // 单栏视图下另一侧是隐藏的，没有可对齐的位置。
    if (activeView !== 'split') return
    const editor = source.current
    const pane = preview.current
    /* v8 ignore if -- scroll 只可能来自已挂载并可见的这一侧，两侧引用必然就绪。 */
    if (editor === null || pane === null) return
    const write = follower.current.follow(side, { source: editor, preview: pane })
    if (write === null) return
    if (write.side === 'source') editor.scrollTop = write.offset
    else pane.scrollTop = write.offset
  }

  useLayoutEffect(() => {
    const element = workspace.current
    /* v8 ignore next -- 布局 effect 只会在正文节点挂载后执行。 */
    if (element === null) return
    const measure = (width: number) => {
      const wide = width >= SPLIT_MIN_WIDTH
      const splitButton = element.querySelector('[data-view-option="split"]')
      if (!wide && (splitButton === document.activeElement
        || splitButton?.getAttribute('aria-pressed') === 'true' && preview.current?.contains(document.activeElement))) {
        element.querySelector<HTMLButtonElement>('[data-view-option="edit"]')?.focus({ preventScroll: true })
      }
      setCanSplit(wide)
    }
    if (typeof ResizeObserver === 'undefined') return
    measure(element.getBoundingClientRect().width)
    const observer = new ResizeObserver(([entry]) => {
      /* v8 ignore next -- 回调只观察一个元素，通知至少包含该元素的条目。 */
      if (entry !== undefined) measure(entry.contentRect.width)
    })
    observer.observe(element)
    return () => { observer.disconnect() }
  }, [])

  const applyFormat = (kind: Format) => {
    const editor = source.current
    /* v8 ignore next -- 工具仅在原文可见时挂载，使用同一编辑器的当前选区。 */
    if (editor === null) return
    const { value, selectionStart, selectionEnd } = editor
    const text = value.slice(selectionStart, selectionEnd)
    if (kind === 'table') {
      const [first, ...rest] = Array.from({ length: TABLE_COLUMNS },
        (_, index) => t('tableColumn').replace('{index}', String(index + 1)))
      const template: TableTemplate = { headers: [first ?? '', ...rest], rows: TABLE_ROWS }
      const edit = insertTable(value, selectionStart, template)
      editor.setRangeText(edit.block, edit.from, edit.to, 'end')
      editor.setSelectionRange(edit.selectionStart, edit.selectionEnd)
    } else if (kind === 'bold' || kind === 'italic') {
      const token = kind === 'bold' ? '**' : '*'
      editor.setRangeText(token + text + token, selectionStart, selectionEnd, 'select')
      editor.setSelectionRange(selectionStart + token.length, selectionEnd + token.length)
    } else if (kind === 'link') {
      editor.setRangeText(`[${text}]()`, selectionStart, selectionEnd, 'select')
      const caret = text === '' ? selectionStart + 1 : selectionEnd + 3
      editor.setSelectionRange(caret, caret)
    } else if (kind === 'inlineCode') {
      let longestRun = 0
      for (const match of text.matchAll(/`+/gu)) longestRun = Math.max(longestRun, match[0].length)
      const fence = '`'.repeat(longestRun + 1)
      const pad = /^`|`$|^ .+ $/su.test(text) ? ' ' : ''
      const prefix = fence + pad
      editor.setRangeText(prefix + text + pad + fence, selectionStart, selectionEnd, 'select')
      editor.setSelectionRange(selectionStart + prefix.length, selectionEnd + prefix.length)
    } else {
      const start = selectionStart === 0 ? 0 : value.lastIndexOf('\n', selectionStart - 1) + 1
      const prefix = LINE_PREFIX[kind]
      const lines = value.slice(start, selectionEnd).replace(/(^|\n)(?!$)/gu, `$1${prefix}`) || prefix
      editor.setRangeText(lines, start, selectionEnd, 'select')
      editor.setSelectionRange(selectionStart + prefix.length, start + lines.length)
    }
    onChange(editor.value)
    editor.focus({ preventScroll: true })
  }

  const findLabels: FindBarLabels = {
    find: t('find'), findReplace: t('findReplace'), replace: t('replace'), replaceWith: t('replaceWith'),
    replaceAll: t('replaceAll'), nextMatch: t('nextMatch'), previousMatch: t('previousMatch'),
    closeFind: t('closeFind'), noMatch: t('noMatch'), matchCount: t('matchCount'),
    toggleReplace: t('toggleReplace'), matchCase: t('matchCase'), wholeWord: t('wholeWord'), regex: t('regex'),
  }

  return (
    <div ref={workspace} className={css.workspace}>
      <div className={css.toolbar}>
        {activeView !== 'preview' && (
          <div className={css.formats} role="group" aria-label={t('format')}>
            {FORMATS.map(([format, icon]) => (
              <Button key={format} size="sm" className={css.iconButton} icon={icon}
                aria-label={t(format)} title={t(format)}
                onPointerDown={(event) => { if (event.pointerType === 'mouse') event.preventDefault() }}
                onClick={() => { applyFormat(format) }} />
            ))}
          </div>
        )}
        <div className={css.toolbarEnd}>
          <Button size="sm" className={css.iconButton} icon={<IconSearchOutline16 />}
            aria-label={t('find')} title={t('find')} aria-expanded={find.open}
            onClick={toggleFind} />
          <div className={css.views} role="group" aria-label={t('view')}>
            {VIEWS.filter(mode => mode !== 'split' || canSplit).map(mode => (
              <Button key={mode} size="sm" className={css.viewButton}
                data-view-option={mode}
                aria-controls={viewId} aria-pressed={mode === activeView} onClick={() => { setView(mode) }}>
                {t(mode)}
              </Button>
            ))}
          </div>
        </div>
      </div>
      <div className={css.surface}>
        <div id={viewId} className={css.panes} data-view={activeView}>
          <div className={css.source} hidden={activeView === 'preview'}>
            <NotesSource editor={source} handle={sourceApi} content={content} label={t('source')} placeholder={t('placeholder')}
              onChange={onChange} onBlur={onBlur} onScroll={() => { followScroll('source') }} />
          </div>
          <section ref={preview} className={css.preview} aria-label={t('preview')} hidden={activeView === 'edit'} tabIndex={0}
            onScroll={() => { followScroll('preview') }}>
            <div className={css.previewBody}>
              <MarkdownText text={content} codeLabels={{ copyLabel: t('copy'), copiedLabel: t('copied') }}
                onOpenUrl={(href) => { window.open(href, '_blank', 'noopener,noreferrer') }} />
            </div>
          </section>
        </div>
        {find.open && <FindBar className={css.findBar} labels={findLabels} query={find.query}
          replacement={find.replacement} options={find.options} total={matches.length} active={activeIndex}
          error={found.error === undefined ? undefined : t('invalidRegex')} focusToken={find.focusToken}
          onQueryChange={retarget} onOptionsChange={retargetOptions}
          onReplacementChange={(value) => { setFind(current => ({ ...current, replacement: value })) }}
          onStep={stepFind} onReplace={replaceCurrent} onReplaceAll={replaceEvery} onClose={closeFind} />}
      </div>
    </div>
  )
}
