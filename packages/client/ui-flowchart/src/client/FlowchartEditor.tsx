/** 笔记正文中的同源 draw.io 编辑器。Host 持有文件，画布按实际加载的版本保存。 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button, IconRefreshOutline16 } from 'coding-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from 'coding-client-ui-slots'
import type { NS } from './locales.ts'
import { useFlowchartDocument } from './useFlowchartDocument.ts'
import type { FlowchartSnapshot } from './wire.ts'
import css from './FlowchartEditor.module.css'

type EditorSlotProps = PropsRuntime<'notes.document.flowchart'> & PropsLocale<typeof NS>
type DocumentEditorProps = Pick<EditorSlotProps, 'path' | 't'>
type FrameState = 'opening' | 'loading' | 'ready' | 'failed'
type SaveState = 'idle' | 'saving' | 'failed' | 'conflict'

const DRAWIO_URL = '/drawio/index.html?embed=1&proto=json&ui=atlas&spin=1&modified=unsavedChanges&libraries=1'
  + '&noExitBtn=1&offline=1&stealth=1&local=1&plugins=0&pwa=0'
const OPEN_TIMEOUT_MS = 15_000

function readMessage(data: unknown): { event?: unknown; xml?: unknown; error?: unknown } | undefined {
  if (typeof data !== 'string') return undefined
  try {
    const value: unknown = JSON.parse(data)
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : undefined
  } catch { return undefined }
}

function post(frame: HTMLIFrameElement, message: Record<string, unknown>): void {
  frame.contentWindow?.postMessage(JSON.stringify(message), window.location.origin)
}

/**
 * 换路径或隐藏时卸载旧画布，避免迟到的消息写入其他文档。
 * @param props 笔记内容插槽提供的路径、显隐和文案。
 * @returns 当前路径的 draw.io 编辑器，隐藏时不挂载。
 */
export function FlowchartEditor({ path, shown, t }: EditorSlotProps) {
  return shown ? <DocumentEditor key={path} path={path} t={t} /> : null
}

function DocumentEditor({ path, t }: DocumentEditorProps) {
  const doc = useFlowchartDocument(path)
  if (doc.snapshot === null) {
    return <div className={css.editor} data-drawio-editor>
      {doc.issue === null
        ? <div className={css.empty} role="status">{t('loading')}</div>
        : <div className={css.empty} role="alert">
          <span>{t(doc.issue === 'missing' ? 'missing' : 'loadFailed')}</span>
          <Button size="sm" variant="outline" disabled={doc.activity !== null}
            onClick={() => { void doc.refresh() }}>{t('refresh')}</Button>
        </div>}
    </div>
  }
  return <DrawioFrame {...doc} snapshot={doc.snapshot} t={t} />
}

type FrameProps = ReturnType<typeof useFlowchartDocument> & { snapshot: FlowchartSnapshot } & PropsLocale<typeof NS>

function DrawioFrame({ snapshot, issue, activity, refresh, save, t }: FrameProps) {
  const [state, setState] = useState<FrameState>('opening')
  const [status, setStatus] = useState<SaveState>('idle')
  const [language] = useState(() => document.documentElement.lang.toLowerCase().startsWith('zh') ? 'zh' : 'en')
  const frameRef = useRef<HTMLIFrameElement>(null)
  // 轮询可先看到他人的写入，只有画布加载或本地保存成功时才能推进写入基准。
  const base = useRef<FlowchartSnapshot | null>(null)
  const pending = useRef<string | null>(null)
  const saving = useRef(false)

  const load = useCallback((next: FlowchartSnapshot) => {
    const frame = frameRef.current
    if (frame === null) return
    base.current = next
    setState('loading')
    post(frame, { action: 'load', xml: pending.current ?? next.document, autosave: 1, modified: 'unsavedChanges' })
  }, [])

  const flush = useCallback(async () => {
    if (saving.current || !base.current || !pending.current) return
    saving.current = true
    setStatus('saving')
    try {
      while (pending.current !== null) {
        const xml: string = pending.current
        const result = await save(base.current, xml)
        if (result === undefined || result.kind === 'missing') return
        if (result.kind !== 'ready') {
          setStatus(result.kind === 'conflict' ? 'conflict' : 'failed')
          return
        }
        base.current = result.snapshot
        if (pending.current === xml) pending.current = null
      }
      // 重新 load 会清空撤销栈、选区和滚动位置。只在最新修改落盘后确认保存。
      setStatus('idle')
      if (frameRef.current) post(frameRef.current, { action: 'status', modified: false, message: '' })
    } finally {
      saving.current = false
    }
  }, [save])

  useLayoutEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frame = frameRef.current
      if (!frame || event.source !== frame.contentWindow || event.origin !== window.location.origin) return
      const message = readMessage(event.data)
      if (!message) return
      if (message.event === 'init') {
        load(pending.current && base.current ? base.current : snapshot)
      } else if (message.event === 'load' && state === 'loading') {
        setState(message.error == null ? 'ready' : 'failed')
      } else if (message.event === 'exit') {
        setState('failed')
      } else if (state === 'ready' && (message.event === 'autosave' || message.event === 'save')) {
        if (typeof message.xml !== 'string' || !message.xml.startsWith('<mxfile')) return
        pending.current = message.xml
        if (status !== 'conflict' && status !== 'failed') void flush()
      }
    }
    window.addEventListener('message', onMessage)
    return () => { window.removeEventListener('message', onMessage) }
  }, [flush, load, snapshot, state, status])

  useEffect(() => {
    if (state !== 'opening' && state !== 'loading') return
    const timeout = setTimeout(() => { setState('failed') }, OPEN_TIMEOUT_MS)
    return () => { clearTimeout(timeout) }
  }, [state])

  useEffect(() => {
    if (state !== 'ready' || base.current?.revision === snapshot.revision || saving.current) return
    if (pending.current !== null) setStatus('conflict')
    else load(snapshot)
  }, [load, snapshot, state])

  const reload = async () => {
    const result = await refresh()
    if (result?.kind !== 'ready') return
    pending.current = null
    setStatus('idle')
    load(result.snapshot)
  }

  const visibleStatus = status === 'saving' ? t('saving') : status === 'failed' ? t('saveFailed')
    : state === 'failed' ? t('editorFailed') : state === 'ready' ? t('ready') : t('loading')
  return <div className={css.editor} data-drawio-editor>
    <div className={css.toolbar} aria-label={t('controls')}>
      <span className={css.title}>{t('title')}</span>
      <span className={css.status} role="status">{visibleStatus}</span>
      <Button className={css.refreshButton} size="sm" icon={<IconRefreshOutline16 />} title={t('refresh')}
        aria-label={t('refresh')} disabled={activity !== null} onClick={() => { void refresh() }} />
    </div>
    {issue === 'failed' && <div className={css.banner} role="alert">{t('loadFailed')}</div>}
    {status === 'conflict' && <div className={css.banner} role="alert">
      <span>{t('conflict')}</span>
      <Button size="sm" variant="outline" disabled={activity !== null} onClick={() => { void reload() }}>{t('reload')}</Button>
    </div>}
    {status === 'failed' && <div className={css.banner} role="alert">
      <span>{t('saveFailed')}</span>
      <Button size="sm" variant="outline" onClick={() => { void flush() }}>{t('retry')}</Button>
    </div>}
    {state === 'failed'
      ? <div className={css.empty} role="alert">
        <span>{t('editorFailed')}</span>
        <Button size="sm" variant="outline" onClick={() => { setState('opening') }}>{t('retryOpen')}</Button>
      </div>
      : <iframe ref={frameRef} className={css.frame} src={`${DRAWIO_URL}&lang=${language}`} title={t('canvas')}
        referrerPolicy="no-referrer" onError={() => { setState('failed') }} />}
  </div>
}
