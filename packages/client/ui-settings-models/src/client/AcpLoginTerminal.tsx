/** 当前配置专用的登录交互，关闭弹窗即释放登录连接。 */
import { useEffect, useRef } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { parseAcpLoginFrame, type AcpLoginResult } from './acp-protocol.ts'
import styles from './AcpConnectDialog.module.css'

interface Props {
  selection: string
  label: string
  cancelling: boolean
  onReady: () => void
  onFinish: (result: AcpLoginResult) => void
}

/**
 * 将所选程序的登录提示与输入留在当前对话框内。
 * @param props 已确认的配置选择、取消请求及登录结果回调。
 * @returns 仅在登录期间存在的交互终端。
 */
export function AcpLoginTerminal({ selection, label, cancelling, onReady, onFinish }: Props) {
  const screen = useRef<HTMLDivElement>(null)
  const cancel = useRef<() => void>()
  const callbacks = useRef({ onReady, onFinish })
  callbacks.current = { onReady, onFinish }

  useEffect(() => {
    const node = screen.current
    if (!node) return
    let disposed = false
    let finished = false
    let ready = false
    let socket: WebSocket | undefined
    let observer: ResizeObserver | undefined
    let themeObserver: MutationObserver | undefined
    const terminal = new Terminal({ cursorBlink: true, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      fontSize: 13, minimumContrastRatio: 4.5, scrollback: 500, screenReaderMode: true })
    const fit = new FitAddon()
    const finish = (result: AcpLoginResult): void => {
      if (disposed || finished) return
      finished = true
      ready = false
      callbacks.current.onFinish(result)
    }
    const send = (frame: unknown): void => {
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame))
    }
    const resize = (): void => {
      if (!node.clientWidth || !node.clientHeight) return
      fit.fit()
      if (ready) send({ type: 'resize', cols: terminal.cols, rows: terminal.rows })
    }
    const input = terminal.onData((data) => { if (ready) send({ type: 'input', data }) })
    try {
      terminal.loadAddon(fit)
      terminal.open(node)
      terminal.textarea?.setAttribute('aria-label', label)
      terminal.attachCustomKeyEventHandler(event => event.key !== 'Tab')
      const updateTheme = (): void => {
        const style = getComputedStyle(node)
        terminal.options.theme = { background: style.backgroundColor, foreground: style.color, cursor: style.color,
          cursorAccent: style.backgroundColor, selectionBackground: style.color, selectionForeground: style.backgroundColor }
      }
      updateTheme()
      themeObserver = new MutationObserver(updateTheme)
      themeObserver.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme', 'style'] })
      resize()
      observer = new ResizeObserver(resize)
      observer.observe(node)
      const url = new URL('/api/acp/login', window.location.href)
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
      url.search = new URLSearchParams({ selection, cols: String(terminal.cols), rows: String(terminal.rows) }).toString()
      socket = new WebSocket(url)
      socket.addEventListener('message', (event) => {
        if (disposed || finished) return
        const frame = parseAcpLoginFrame(event.data)
        if (!frame) { finish('failed'); return }
        if (frame.type === 'ready') {
          ready = true
          resize()
          terminal.focus()
          callbacks.current.onReady()
        } else if (frame.type === 'output') terminal.write(frame.data)
        else finish(frame.state)
      })
      socket.addEventListener('error', () => { finish('failed') })
      socket.addEventListener('close', () => { finish('failed') })
      cancel.current = () => {
        ready = false
        if (socket?.readyState === WebSocket.OPEN) send({ type: 'cancel' })
        else finish('cancelled')
      }
    } catch { finish('failed') }
    return () => {
      disposed = true
      cancel.current = undefined
      observer?.disconnect()
      themeObserver?.disconnect()
      input.dispose()
      terminal.dispose()
      if (socket?.readyState === WebSocket.CONNECTING || socket?.readyState === WebSocket.OPEN) socket.close()
    }
  }, [label, selection])

  useEffect(() => { if (cancelling) cancel.current?.() }, [cancelling])

  return <div className={styles.loginTerminal} ref={screen} onKeyDown={(event) => {
    // Escape 交给程序的提供方选择器处理，关闭弹窗使用显式关闭按钮。
    if (event.key === 'Escape') event.stopPropagation()
  }} />
}
