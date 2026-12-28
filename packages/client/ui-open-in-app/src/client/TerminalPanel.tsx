import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { isTerminalResumeId, TERMINAL_RESUME_PROTOCOL } from 'coding-host-open-in-app/shared'
import type { SessionId } from 'coding-session/types'
import type { PropsLocale } from 'coding-client-ui-slots'
import type { TerminalClientFrame, TerminalServerFrame } from './wire.ts'
import { NS } from './locales.ts'
import css from './TerminalPanel.module.css'

/** 单个 Session 终端的 Host URL 与布局隐藏动作。 */
export interface TerminalPanelInjected {
  terminalUrl: (cols: number, rows: number) => string
  closeBottom: () => void
}

/** 单个 Session 终端的显示状态与本地化词典。 */
export type TerminalPanelProps = {
  sessionId: SessionId
  shown: boolean
} & PropsLocale<typeof NS> & TerminalPanelInjected

type TerminalStatus =
  | { readonly phase: 'connecting' }
  | { readonly phase: 'connected' }
  | { readonly phase: 'disconnected' }
  | { readonly phase: 'exited'; readonly exitCode: number | null }
  | { readonly phase: 'error'; readonly message: string }

function terminalRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('invalid terminal frame')
  }
  return value as Record<string, unknown>
}

/**
 * 校验 Host 终端帧；未知 discriminant 不会进入渲染或 xterm。
 * @param raw - WebSocket 的文本 data。
 * @returns 封闭的 Host→浏览器帧。
 */
export function parseTerminalServerFrame(raw: unknown): TerminalServerFrame {
  if (typeof raw !== 'string') throw new Error('invalid terminal frame')
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    throw new Error('invalid terminal frame')
  }
  const frame = terminalRecord(value)
  if (frame.type === 'ready') {
    const shell = terminalRecord(frame.shell)
    if (Object.keys(frame).some(key => !['type', 'pid', 'shell', 'cwd', 'cols', 'rows', 'resumeId'].includes(key))
      || (frame.resumeId !== undefined && !isTerminalResumeId(frame.resumeId))
      || typeof frame.pid !== 'number' || !Number.isSafeInteger(frame.pid) || frame.pid <= 0
      || typeof shell.name !== 'string' || typeof shell.path !== 'string'
      || Object.keys(shell).some(key => key !== 'name' && key !== 'path')
      || typeof frame.cwd !== 'string'
      || typeof frame.cols !== 'number' || !Number.isSafeInteger(frame.cols)
      || typeof frame.rows !== 'number' || !Number.isSafeInteger(frame.rows)) throw new Error('invalid terminal frame')
    return {
      ...frame.resumeId === undefined ? {} : { resumeId: frame.resumeId },
      type: 'ready', pid: frame.pid, shell: { name: shell.name, path: shell.path }, cwd: frame.cwd,
      cols: frame.cols, rows: frame.rows,
    }
  }
  if (frame.type === 'output' && Object.keys(frame).every(key => key === 'type' || key === 'data')
    && typeof frame.data === 'string') return { type: 'output', data: frame.data }
  if (frame.type === 'exit'
    && Object.keys(frame).every(key => key === 'type' || key === 'exitCode' || key === 'signal')
    && (frame.exitCode === null || (typeof frame.exitCode === 'number' && Number.isInteger(frame.exitCode)))
    && (frame.signal === null || typeof frame.signal === 'string')) {
    return { type: 'exit', exitCode: frame.exitCode, signal: frame.signal }
  }
  if (frame.type === 'error'
    && Object.keys(frame).every(key => key === 'type' || key === 'code' || key === 'message')
    && (frame.code === 'bad-frame' || frame.code === 'terminal-unavailable' || frame.code === 'terminal-failed')
    && typeof frame.message === 'string') return { type: 'error', code: frame.code, message: frame.message }
  throw new Error('invalid terminal frame')
}

function send(socket: WebSocket | undefined, frame: TerminalClientFrame): void {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame))
}

function statusText(status: TerminalStatus, t: TerminalPanelProps['t']): string {
  if (status.phase === 'connecting') return t('terminal.connecting')
  if (status.phase === 'connected') return t('terminal.connected')
  if (status.phase === 'disconnected') return t('terminal.disconnected')
  if (status.phase === 'exited') {
    return t('terminal.exited', { code: status.exitCode === null ? '—' : String(status.exitCode) })
  }
  return t('terminal.error', { message: status.message })
}

/**
 * 单个终端标签。shown 只控制展示，因此切换标签、会话或隐藏面板不会断开进程。
 * 卸载关闭 WebSocket，Host 负责等待对应 PTY 停稳。
 * @param props - 布局可见状态、Host URL 和本地化文案。
 * @returns xterm 终端及连接状态。
 */
export function TerminalPanel({ shown, terminalUrl, t, panelId, tabId, focusRequest, onCompleted, restoreFirst }: Pick<TerminalPanelProps, 'shown' | 'terminalUrl' | 't'> & {
  /** 首个底栏终端有固定位置，刷新页面后可在原会话重新打开。 */
  restoreFirst?: boolean
  panelId?: string
  tabId?: string
  focusRequest?: number | null
  onCompleted?: () => void
}): React.JSX.Element {
  const element = useRef<HTMLDivElement>(null)
  const terminal = useRef<Terminal>()
  const socket = useRef<WebSocket>()
  const ready = useRef(false)
  const resume = useRef<{ session: string; id: string }>()
  const shownRef = useRef(shown)
  const tRef = useRef(t)
  const onCompletedRef = useRef(onCompleted)
  // URL 工厂来自父级注入，引用变化不应关闭已有 PTY；仅重连时读取最新工厂。
  const terminalUrlRef = useRef(terminalUrl)
  terminalUrlRef.current = terminalUrl
  /* v8 ignore next -- React 先执行初始化 layout effect，WebSocket／ResizeObserver 才能调用此 ref。 */
  const resize = useRef<() => void>(() => {})
  // 初次挂载要在 WebSocket effect 前同步 fit；显示后的 resize 保持同一个终端实例。
  const initialSize = useRef<{ cols: number; rows: number }>()
  const [generation, setGeneration] = useState(0)
  const [status, setStatus] = useState<TerminalStatus>({ phase: 'connecting' })
  shownRef.current = shown
  tRef.current = t
  onCompletedRef.current = onCompleted

  useLayoutEffect(() => {
    const node = element.current
    /* v8 ignore next -- 终端容器在此组件中无条件渲染，effect 执行时 ref 已设置。 */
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
    if (shownRef.current && node.clientWidth > 0 && node.clientHeight > 0) {
      addon.fit()
      initialSize.current = { cols: instance.cols, rows: instance.rows }
    }
    const updateTheme = () => {
      const style = getComputedStyle(node)
      instance.options.theme = {
        background: style.backgroundColor,
        foreground: style.color,
        cursor: style.color,
        cursorAccent: style.backgroundColor,
        // xterm 用不透明背景盖住选区，选中字符依靠样式中的顶层规则保持可见。
        selectionBackground: style.color,
        selectionInactiveBackground: style.color,
        selectionForeground: style.backgroundColor,
      }
    }
    updateTheme()
    const themeObserver = new MutationObserver(updateTheme)
    themeObserver.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme', 'style'] })
    instance.textarea?.setAttribute('aria-label', t('terminal.label'))
    terminal.current = instance

    resize.current = () => {
      if (!shownRef.current || node.clientWidth === 0 || node.clientHeight === 0) return
      addon.fit()
      // 首帧前只更新 xterm 几何；ready 时再把建连期间的尺寸变化交给 PTY。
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

  useEffect(() => {
    terminal.current?.textarea?.setAttribute('aria-label', t('terminal.label'))
  }, [t])

  useLayoutEffect(() => {
    if (shown) {
      resize.current()
      if (focusRequest !== null) terminal.current?.focus()
    }
  }, [shown, focusRequest])

  useEffect(() => {
    let disposed = false
    let ended = false
    let closed = false
    let completed = false
    ready.current = false
    setStatus({ phase: 'connecting' })
    let next: WebSocket
    let session: string
    let storageKey: string | undefined
    try {
      const size = initialSize.current ?? { cols: terminal.current?.cols ?? 80, rows: terminal.current?.rows ?? 24 }
      const url = new URL(terminalUrlRef.current(size.cols, size.rows))
      session = url.searchParams.get('sessionId') ?? ''
      if (restoreFirst && session) storageKey = 'coding.terminal.first.' + session
      let id = resume.current?.session === session ? resume.current.id : undefined
      if (storageKey !== undefined && id === undefined) {
        try {
          const stored = sessionStorage.getItem(storageKey)
          if (isTerminalResumeId(stored)) id = stored
        } catch { /* 禁止站点存储时仍能在当前标签内重连。 */ }
      }
      if (id !== undefined) url.searchParams.set('resumeId', id)
      next = new WebSocket(url.toString(), TERMINAL_RESUME_PROTOCOL)
      initialSize.current = undefined
    } catch (error) {
      setStatus({ phase: 'error', message: error instanceof Error ? error.message : String(error) })
      return
    }
    socket.current = next
    next.addEventListener('message', (event) => {
      if (disposed || closed || socket.current !== next) return
      try {
        const frame = parseTerminalServerFrame(event.data)
        if (frame.type === 'ready') {
          resume.current = frame.resumeId === undefined ? undefined : { session, id: frame.resumeId }
          if (storageKey !== undefined) {
            try {
              if (frame.resumeId === undefined) sessionStorage.removeItem(storageKey)
              else sessionStorage.setItem(storageKey, frame.resumeId)
            } catch { /* 浏览器拦截存储时仅保留内存状态。 */ }
          }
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
      } catch {
        ready.current = false
        setStatus({ phase: 'error', message: tRef.current('terminal.protocolError') })
      }
    })
    next.addEventListener('error', () => {
      if (disposed || closed || socket.current !== next) return
      ready.current = false
      setStatus({ phase: 'error', message: tRef.current('terminal.disconnected') })
    })
    next.addEventListener('close', () => {
      if (disposed || closed || socket.current !== next) return
      closed = true
      ready.current = false
      if (ended) {
        if (!completed) {
          completed = true
          onCompletedRef.current?.()
        }
      } else {
        setStatus({ phase: 'disconnected' })
      }
    })
    return () => {
      disposed = true
      ready.current = false
      if (socket.current === next) socket.current = undefined
      if (resume.current !== undefined) {
        // 主动关闭标签立即回收进程；页面刷新由浏览器直接断开底层连接。
        send(next, { type: 'close' })
        if (storageKey !== undefined) {
          try { sessionStorage.removeItem(storageKey) } catch { /* 存储不可用。 */ }
        }
      }
      if (next.readyState === WebSocket.CONNECTING || next.readyState === WebSocket.OPEN) next.close(1000)
    }
  }, [generation])

  const reconnectable = status.phase === 'disconnected' || status.phase === 'error' || status.phase === 'exited'
  return (
    <section className={css.terminal} hidden={!shown} id={panelId} data-connected={status.phase === 'connected'}
      role={tabId ? 'tabpanel' : undefined}
      aria-labelledby={tabId} aria-label={tabId ? undefined : t('terminal.label')}>
      <div className={css.connection} data-connected={status.phase === 'connected'}>
        <span className={css.status} role="status" aria-live="polite">{statusText(status, t)}</span>
        {reconnectable && (
          <button type="button" className={css.reconnect} onClick={() => { setGeneration(value => value + 1) }}>
            {t('terminal.reconnect')}
          </button>
        )}
      </div>
      <div className={css.screen} ref={element} />
    </section>
  )
}
