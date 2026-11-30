/**
 * 一个终端分组：xterm 画面、与 Host 的 WebSocket 会话和连接状态。
 *
 * 分组只在挂载期间持有 PTY：关闭分组或离开页面都会关闭 socket，Host 随即结束
 * 对应进程；同一主机内的多个分组各自独占一条连接。分组自己不画标题条，
 * 标签与关闭动作由外层标签栏统一承担，这里只在非连接态显示一条提示。
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import type { PropsLocale } from 'coding-client-ui-slots'
import { NS } from './locales.ts'
import { parseTerminalServerFrame, type TerminalServerFrame } from './terminal-frame.ts'
import css from './TerminalPane.module.css'

/** 终端连接状态；只影响提示与标签圆点，不改变进程生命周期。 */
type TerminalStatus =
  | { readonly phase: 'connecting' }
  | { readonly phase: 'connected' }
  | { readonly phase: 'disconnected' }
  | { readonly phase: 'exited'; readonly exitCode: number | null }
  | { readonly phase: 'error'; readonly message: string }

/** 上报给标签栏的阶段。 */
export type TerminalPhase = TerminalStatus['phase']

/** 终端分组的显示属性。 */
export interface TerminalPaneProps {
  title: string
  /** 该分组是否为当前聚焦分组；切换时把键盘焦点交还给 xterm。 */
  active: boolean
  /** 按实测列宽行数生成 Host 终端地址。 */
  terminalUrl: (cols: number, rows: number) => string
  /** 连接阶段变化时上报，供外层标签圆点显示状态。 */
  onPhase: (phase: TerminalPhase) => void
  /**
   * 自增即请求把键盘焦点交还给 xterm。拖动标签、点标签或新建分组后由外层递增：
   * 拖拽会抢走焦点，但重排不该让用户再点一次终端才能继续输入。
   */
  focusRequest?: number
  t: PropsLocale<typeof NS>['t']
}

/** 发送一帧控制消息；socket 尚未就绪时静默丢弃，与建连前的输入一致。 */
function send(socket: WebSocket | undefined, frame: unknown): void {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame))
}

/** 状态提示的本地化文案。 */
function statusText(status: TerminalStatus, t: PropsLocale<typeof NS>['t']): string {
  if (status.phase === 'connecting') return t('terminalStatusConnecting')
  if (status.phase === 'connected') return t('terminalStatusConnected')
  if (status.phase === 'disconnected') return t('terminalStatusDisconnected')
  if (status.phase === 'exited') {
    return t('terminalStatusExited', { code: status.exitCode === null ? '—' : String(status.exitCode) })
  }
  return t('terminalStatusError', { message: status.message })
}

/**
 * 渲染一个终端分组并维持它与 Host 的独占连接。
 * @param props - 分组标题、连接地址工厂与阶段上报。
 * @returns 铺满分屏格子的 xterm 画面。
 */
export function TerminalPane({ title, active, terminalUrl, onPhase, focusRequest = 0, t }: TerminalPaneProps) {
  const element = useRef<HTMLDivElement>(null)
  const terminal = useRef<Terminal>()
  const socket = useRef<WebSocket>()
  const ready = useRef(false)
  const activeRef = useRef(active)
  const tRef = useRef(t)
  // 上报回调用 ref 保存：外层每次渲染都会新建闭包，不能让重连 effect 跟着重跑。
  const phaseRef = useRef(onPhase)
  // 地址工厂引用变化不应重连；只在建立连接或重连时读取最新工厂。
  const urlRef = useRef(terminalUrl)
  urlRef.current = terminalUrl
  const initialSize = useRef<{ cols: number; rows: number }>()
  /* v8 ignore next -- React 先执行初始化 layout effect，ResizeObserver 才能调用此 ref。 */
  const resize = useRef<() => void>(() => {})
  const [generation, setGeneration] = useState(0)
  const [status, setStatus] = useState<TerminalStatus>({ phase: 'connecting' })
  activeRef.current = active
  tRef.current = t
  phaseRef.current = onPhase

  useEffect(() => {
    phaseRef.current(status.phase)
  }, [status.phase])

  useLayoutEffect(() => {
    const node = element.current
    /* v8 ignore next -- 画面容器无条件渲染，effect 执行时 ref 已设置。 */
    if (node === null) return
    const instance = new Terminal({
      cursorBlink: true,
      cursorStyle: 'block',
      cursorInactiveStyle: 'outline',
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      fontSize: 13,
      minimumContrastRatio: 4.5,
      scrollback: 5_000,
    })
    const addon = new FitAddon()
    instance.loadAddon(addon)
    instance.open(node)
    if (node.clientWidth > 0 && node.clientHeight > 0) {
      addon.fit()
      initialSize.current = { cols: instance.cols, rows: instance.rows }
    }
    const updateTheme = (): void => {
      const style = getComputedStyle(node)
      instance.options.theme = {
        background: style.backgroundColor,
        foreground: style.color,
        cursor: style.color,
        cursorAccent: style.backgroundColor,
        selectionBackground: style.color,
        selectionInactiveBackground: style.color,
        selectionForeground: style.backgroundColor,
      }
    }
    updateTheme()
    const themeObserver = new MutationObserver(updateTheme)
    themeObserver.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme', 'style'] })
    instance.textarea?.setAttribute('aria-label', tRef.current('terminalLabel'))
    terminal.current = instance

    resize.current = () => {
      if (node.clientWidth === 0 || node.clientHeight === 0) return
      addon.fit()
      // 建连前的尺寸变化只更新 xterm 几何；就绪后才同步给 PTY。
      if (ready.current && instance.cols >= 2 && instance.rows >= 1) {
        send(socket.current, { type: 'resize', cols: instance.cols, rows: instance.rows })
      }
    }
    const input = instance.onData((data) => {
      if (ready.current) send(socket.current, { type: 'input', data })
    })
    const observer = new ResizeObserver(() => { resize.current() })
    observer.observe(node)
    return () => {
      /* v8 ignore next -- 断开 observer 后的哨兵只防御浏览器已排队的晚到回调。 */
      resize.current = () => {}
      observer.disconnect()
      themeObserver.disconnect()
      input.dispose()
      instance.dispose()
      terminal.current = undefined
    }
  }, [])

  useLayoutEffect(() => {
    resize.current()
    if (active) terminal.current?.focus()
  }, [active, focusRequest])

  useEffect(() => {
    let disposed = false
    let ended = false
    let closed = false
    ready.current = false
    setStatus({ phase: 'connecting' })
    let next: WebSocket
    try {
      const size = initialSize.current ?? { cols: terminal.current?.cols ?? 80, rows: terminal.current?.rows ?? 24 }
      next = new WebSocket(urlRef.current(size.cols, size.rows))
      initialSize.current = undefined
    } catch (error) {
      setStatus({ phase: 'error', message: error instanceof Error ? error.message : String(error) })
      return
    }
    socket.current = next
    next.addEventListener('message', (event) => {
      if (disposed || closed || socket.current !== next) return
      let frame: TerminalServerFrame
      try {
        frame = parseTerminalServerFrame(event.data)
      } catch {
        ready.current = false
        setStatus({ phase: 'error', message: tRef.current('terminalProtocolError') })
        return
      }
      if (frame.type === 'ready') {
        ready.current = true
        setStatus({ phase: 'connected' })
        resize.current()
      } else if (frame.type === 'output') {
        terminal.current?.write(frame.data)
      } else if (frame.type === 'exit') {
        ready.current = false
        ended = true
        setStatus({ phase: 'exited', exitCode: frame.exitCode })
      } else {
        ready.current = false
        setStatus({ phase: 'error', message: frame.message })
      }
    })
    next.addEventListener('error', () => {
      if (disposed || closed || socket.current !== next) return
      ready.current = false
      setStatus({ phase: 'error', message: tRef.current('terminalStatusDisconnected') })
    })
    next.addEventListener('close', () => {
      if (disposed || closed || socket.current !== next) return
      closed = true
      ready.current = false
      if (!ended) setStatus({ phase: 'disconnected' })
    })
    return () => {
      disposed = true
      ready.current = false
      if (socket.current === next) socket.current = undefined
      if (next.readyState === WebSocket.CONNECTING || next.readyState === WebSocket.OPEN) next.close()
    }
  }, [generation])

  const reconnectable = status.phase !== 'connecting' && status.phase !== 'connected'
  return <section className={css.pane} data-active={active ? '' : undefined} aria-label={title}>
    <div className={css.screen} ref={element} />
    {status.phase !== 'connected' && <div className={css.notice} role="status" aria-live="polite">
      <span>{statusText(status, t)}</span>
      {reconnectable && <button type="button" className={css.action}
        onClick={() => { setGeneration(value => value + 1) }}>{t('reconnect')}</button>}
    </div>}
  </section>
}
