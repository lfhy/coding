/**
 * 透明浮层页面的唯一执行环境。
 *
 * 页面本身没有脚本权限；这里把调用方递来的 HTML/CSS 放进文档，并把点击命令、
 * Escape 与失焦原因回传主进程。内容中的 `<script>` 与内联事件处理器由页面 CSP
 * 阻止，业务事件只通过 `data-overlay-command` 传递。
 */
import { ipcRenderer } from 'electron'

const RENDER_CHANNEL = 'coding:desktop-overlay-render'
const COMMAND_CHANNEL = 'coding:desktop-overlay-command'
const COMMAND = /^[a-zA-Z0-9._~:-]{1,128}$/u
const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href]'

function overlayRoot(): HTMLElement {
  const node = document.getElementById('root')
  if (node === null) throw new Error('overlay page has no root')
  return node
}

function send(value: { type: 'command'; command: string } | { type: 'dismiss' }): void {
  ipcRenderer.send(COMMAND_CHANNEL, value)
}

function cycleFocus(direction: 1 | -1, selector = FOCUSABLE): void {
  const items = [...overlayRoot().querySelectorAll<HTMLElement>(selector)]
  if (items.length === 0) return
  const current = items.findIndex(item => item === document.activeElement)
  const next = current < 0 ? 0 : (current + direction + items.length) % items.length
  items[next]?.focus({ preventScroll: true })
}

ipcRenderer.on(RENDER_CHANNEL, (_event, payload: unknown) => {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return
  const { html, css } = payload as { html?: unknown; css?: unknown }
  if (typeof html !== 'string' || typeof css !== 'string') return
  let style = document.getElementById('overlay-style')
  if (style === null) {
    style = document.createElement('style')
    style.id = 'overlay-style'
    document.head.append(style)
  }
  style.textContent = css
  const root = overlayRoot()
  root.innerHTML = html
  const focus = root.querySelector<HTMLElement>('[data-overlay-focus]')
    ?? root.querySelector<HTMLElement>(FOCUSABLE)
  focus?.focus({ preventScroll: true })
})

document.addEventListener('click', (event) => {
  const target = event.target
  if (!(target instanceof Element)) return
  const command = target.closest<HTMLElement>('[data-overlay-command]')?.dataset.overlayCommand
  if (command !== undefined && COMMAND.test(command)) {
    event.preventDefault()
    send({ type: 'command', command })
    return
  }
  if (target.closest('[data-overlay-dismiss]') !== null) {
    event.preventDefault()
    send({ type: 'dismiss' })
  }
})

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    event.preventDefault()
    send({ type: 'dismiss' })
    return
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    cycleFocus(event.key === 'ArrowDown' ? 1 : -1, 'button[data-overlay-command]:not(:disabled)')
  }
  if (event.key === 'Tab') {
    event.preventDefault()
    cycleFocus(event.shiftKey ? -1 : 1)
  }
})

window.addEventListener('blur', () => { send({ type: 'dismiss' }) })
