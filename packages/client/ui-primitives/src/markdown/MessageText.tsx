// MessageText is the literal-text primitive for user and steering content; assistant output uses MarkdownText.

import css from './MessageText.module.css'

/**
 * 原样呈现一段用户文本，不按 Markdown 解释。
 * @param props.text - 已发送的文本。
 * @param props.inline - 为 true 时渲染行内 `span`。同一条消息被引用 chip 切成多片时，
 *   每片都必须是行内元素，否则每片各占一块，气泡被拆成多行。
 * @returns 保留换行与空格的文本节点。
 */
export function MessageText({ text, inline = false }: { text: string; inline?: boolean }) {
  return inline
    ? <span className={css.text}>{text}</span>
    : <div className={css.text}>{text}</div>
}
