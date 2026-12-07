import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, MutableRefObject, RefObject } from 'react'
import { MarkdownTextarea } from 'coding-client-ui-primitives'
import { edgeSelection, indentAtCaret, indentSelection } from './editor-keys.ts'
import css from './NotesSource.module.css'

const MIRROR_CHAR_LIMIT = 32_768
const MIRROR_LINE_LIMIT = 1_000

/** 源码视图对外提供的定位能力；查找与替换用它把命中处滚进可视区。 */
export interface NotesSourceHandle {
  /**
   * 把含该字符下标的行滚到可视区上部三分之一处。
   * @param offset - 目标字符在全文中的下标；越界按下标两端收敛。
   */
  scrollToOffset: (offset: number) => void
}

interface NotesSourceProps {
  editor: RefObject<HTMLTextAreaElement>
  /** 查找用的定位入口；组件挂载后填入，卸载时清空。 */
  handle: MutableRefObject<NotesSourceHandle | null>
  content: string
  label: string
  placeholder: string
  onChange: (text: string) => void
  onBlur: () => void
  onScroll?: (() => void) | undefined
}

/**
 * 保留原生选区与输入法；只在普通大小的笔记上叠加不参与编辑的行号和语法提示。
 * 源码视图按编辑器语义处理 Tab、Shift+Tab 与 Home／End。
 * @param props - 文本域引用、定位入口、源码和由笔记页持有的编辑状态；`onScroll` 用于带动预览滚动。
 * @returns 共享文本域及与其滚动同步的呈现层。
 */
export function NotesSource({ editor, handle, content, label, placeholder, onChange, onBlur, onScroll }: NotesSourceProps) {
  const mirror = useRef<HTMLDivElement>(null)
  const [composing, setComposing] = useState(false)
  const lines = useMemo(() => {
    if (content.length > MIRROR_CHAR_LIMIT) return null
    const result = content.split(/\r\n?|\n/u)
    return result.length <= MIRROR_LINE_LIMIT ? result : null
  }, [content])
  const mirrored = lines !== null

  // 命中行按镜像层的行节点定位，软换行后的实际高度由浏览器量出来；
  // 镜像因正文过大而不渲染时按字符位置等比估算，长文档也仍能滚到附近。
  useLayoutEffect(() => {
    handle.current = {
      scrollToOffset: (offset) => {
        const field = editor.current
        if (field === null) return
        const limit = Math.max(field.scrollHeight - field.clientHeight, 0)
        const clamped = Math.min(Math.max(offset, 0), content.length)
        const line = content.slice(0, clamped).split(/\r\n?|\n/u).length
        const node = mirror.current?.querySelector<HTMLElement>(`[data-line="${line}"]`) ?? null
        const top = node === null ? (content.length === 0 ? 0 : (clamped / content.length) * limit) : node.offsetTop
        field.scrollTop = Math.min(Math.max(top - field.clientHeight / 3, 0), limit)
      },
    }
    return () => { handle.current = null }
  }, [handle, editor, content])

  const syncMirror = () => {
    const field = editor.current
    const renderLayer = mirror.current
    if (field === null || renderLayer === null) return
    renderLayer.style.width = `${field.clientWidth}px`
    renderLayer.scrollTop = field.scrollTop
  }
  useLayoutEffect(syncMirror)
  useLayoutEffect(() => {
    const field = editor.current
    if (field === null || !mirrored) return
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(syncMirror)
    observer.observe(field)
    return () => { observer.disconnect() }
  }, [editor, mirrored])

  /**
   * 源码视图按编辑器语义处理 Tab 与 Home／End：Tab 缩进、Shift+Tab 退格，
   * Home／End 落在逻辑行首尾而不是跳到文首文末。其余按键（含 Cmd/Ctrl+Home 等
   * 整篇跳转、方向键、翻页）保持原生行为。
   */
  const onEditorKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return
    const field = event.currentTarget
    const start = field.selectionStart
    const end = field.selectionEnd
    if (event.key === 'Tab' && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault()
      // 光标不停在选区上时 Tab 在光标处插一级缩进；有选区或按着 Shift 时按行走。
      if (start === end && !event.shiftKey) {
        const edit = indentAtCaret(field.value, start)
        field.setRangeText(edit.block, edit.from, edit.to, 'end')
        field.setSelectionRange(edit.selectionStart, edit.selectionEnd)
        onChange(edit.value)
        return
      }
      const edit = indentSelection(field.value, start, end, event.shiftKey)
      if (edit.value === field.value) return
      field.setRangeText(edit.block, edit.from, edit.to, 'end')
      field.setSelectionRange(edit.selectionStart, edit.selectionEnd)
      onChange(edit.value)
      return
    }
    if ((event.key !== 'Home' && event.key !== 'End') || event.altKey || event.ctrlKey || event.metaKey) return
    event.preventDefault()
    const edit = edgeSelection(field.value, start, end, field.selectionDirection,
      event.key === 'Home' ? 'start' : 'end', event.shiftKey)
    field.setSelectionRange(edit.selectionStart, edit.selectionEnd, edit.selectionDirection)
  }
  return (
    <div className={css.root} data-mirrored={mirrored || undefined} data-composing={composing || undefined}>
      {lines !== null && (
        <div ref={mirror} className={css.mirror} aria-hidden="true">
          {lines.map((line, index) => (
            <div key={index} className={css.line} data-line={index + 1}
              data-heading={/^ {0,3}#{1,6}(?:\s|$)/u.test(line) || undefined}>{line || '\u00a0'}</div>
          ))}
        </div>
      )}
      <MarkdownTextarea ref={editor} className={css.field} value={content} aria-label={label} placeholder={placeholder}
        onCompositionStart={() => { setComposing(true) }} onCompositionEnd={() => { setComposing(false) }}
        onKeyDown={onEditorKeyDown}
        onScroll={(event) => {
          if (mirror.current !== null) mirror.current.scrollTop = event.currentTarget.scrollTop
          onScroll?.()
        }}
        onChange={(event) => { onChange(event.target.value) }} onBlur={onBlur} />
    </div>
  )
}
