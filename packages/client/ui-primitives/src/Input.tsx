// Input：单行文本输入原子（搜索框、行内表单）；对话页的输入区不是这个原子，
// 它随对话包一起维护。

import type { InputHTMLAttributes, ReactNode, Ref } from 'react'
import clsx from 'clsx'
import css from './Input.module.css'

/**
 * 渲染带可选前置／后缀内容的单行文本输入，用于搜索框与行内表单。
 * @param props - 原生 input 属性，另有前置图标、后缀控件与输入框自身的引用
 *   （外层是包裹节点，取不到原生输入时用它聚焦）。
 * @returns 包含原生输入框的包裹节点。
 */
export function Input({ icon, trailing, className, inputRef, ...rest }: {
  icon?: ReactNode
  /** 输入框右端的紧凑控件，例如查找选项开关；由调用方提供可访问名称。 */
  trailing?: ReactNode
  className?: string | undefined
  /** 原生 input 的引用；需要主动聚焦时由调用方提供。 */
  inputRef?: Ref<HTMLInputElement> | undefined
} & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <span className={clsx(css.wrap, className)}>
      {icon != null && <span className={css.icon}>{icon}</span>}
      <input ref={inputRef} className={css.input} {...rest} />
      {trailing != null && <span className={css.trailing}>{trailing}</span>}
    </span>
  )
}
