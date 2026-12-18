/** 笔记正文中的 draw.io 嵌入编辑器；Host 负责版本化保存，iframe 只负责绘图交互。 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, IconRefreshOutline16 } from 'coding-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from 'coding-client-ui-slots'
import type { NS } from './locales.ts'
import { useFlowchartDocument } from './useFlowchartDocument.ts'
import type { FlowchartDocument, FlowchartSnapshot } from './wire.ts'
import css from './FlowchartEditor.module.css'

type EditorSlotProps = PropsRuntime<'notes.document.flowchart'> & PropsLocale<typeof NS>
type DocumentEditorProps = Pick<EditorSlotProps, 'path' | 't'>

type DrawioMessage = {
  event?: unknown
  action?: unknown
  xml?: unknown
  modified?: unknown
}

const DRAWIO_URL = 'https://embed.diagrams.net/?embed=1&proto=json&ui=atlas&spin=1&modified=unsavedChanges&libraries=1&noExitBtn=1'
const DRAWIO_ORIGIN = 'https://embed.diagrams.net'

type SaveStatus = 'idle' | 'saving' | 'failed'

function readMessage(data: unknown): DrawioMessage | undefined {
  if (typeof data !== 'string') return undefined
  try {
    const value: unknown = JSON.parse(data)
    return typeof value === 'object' && value !== null ? value : undefined
  } catch { return undefined }
}

function post(frame: HTMLIFrameElement, message: Record<string, unknown>): void {
  frame.contentWindow?.postMessage(JSON.stringify(message), DRAWIO_ORIGIN)
}

function hasPendingXml(ref: { current: FlowchartDocument | null }): boolean {
  return ref.current !== null
}

/**
 * 为笔记页的可见流程图挂接真实 draw.io 编辑器。换路径或隐藏时卸载旧 iframe，避免迟到消息写入新文档。
 * @param props - 笔记内容插槽提供的路径、显隐和文案。
 * @returns 当前路径的 draw.io 编辑器，或隐藏时的空内容。
 */
export function FlowchartEditor({ path, shown, t }: EditorSlotProps) {
  return shown ? <DocumentEditor key={path} path={path} t={t} /> : null
}

function DocumentEditor({ path, t }: DocumentEditorProps) {
  const { snapshot, issue, activity, refresh, save } = useFlowchartDocument(path)
  const [frameReady, setFrameReady] = useState(false)
  const [, setDirty] = useState(false)
  const [external, setExternal] = useState(false)
  const [status, setStatus] = useState<SaveStatus>('idle')
  const [queued, setQueued] = useState(false)
  const frameRef = useRef<HTMLIFrameElement>(null)
  const snapshotRef = useRef<FlowchartSnapshot | null>(null)
  const dirtyRef = useRef(false)
  const loadedRevisionRef = useRef<string | null>(null)
  const loadedXmlRef = useRef<FlowchartDocument | null>(null)
  const pendingXmlRef = useRef<FlowchartDocument | null>(null)
  const failedXmlRef = useRef<FlowchartDocument | null>(null)
  const savingRef = useRef(false)
  const saveRef = useRef(save)
  const refreshRef = useRef(refresh)

  useEffect(() => { snapshotRef.current = snapshot }, [snapshot])
  useEffect(() => { saveRef.current = save }, [save])
  useEffect(() => { refreshRef.current = refresh }, [refresh])

  const markDirty = useCallback((value: boolean) => {
    dirtyRef.current = value
    setDirty(value)
  }, [])

  const load = useCallback((next: FlowchartSnapshot) => {
    const frame = frameRef.current
    if (frame === null || !frameReady) return
    post(frame, { action: 'load', xml: next.document, autosave: 1, modified: 'unsavedChanges' })
    loadedRevisionRef.current = next.revision
    loadedXmlRef.current = next.document
    setExternal(false)
    markDirty(false)
  }, [frameReady, markDirty])

  const drainSaves = useCallback(async () => {
    if (savingRef.current) return
    savingRef.current = true
    setStatus('saving')
    try {
      while (pendingXmlRef.current !== null) {
        const next = pendingXmlRef.current
        pendingXmlRef.current = null
        const base = snapshotRef.current
        if (base === null) continue
        const result = await saveRef.current(base, next)
        if (result?.kind === 'ready') {
          snapshotRef.current = result.snapshot
          loadedRevisionRef.current = result.snapshot.revision
          loadedXmlRef.current = result.snapshot.document
          setExternal(false)
          markDirty(hasPendingXml(pendingXmlRef))
          const frame = frameRef.current
          if (frame !== null && !hasPendingXml(pendingXmlRef)) {
            post(frame, { action: 'load', xml: result.snapshot.document, autosave: 1, modified: 'unsavedChanges' })
            post(frame, { action: 'status', modified: false })
          }
        } else if (result?.kind === 'conflict') {
          pendingXmlRef.current = null
          setExternal(true)
          markDirty(true)
        } else if (result !== undefined) {
          failedXmlRef.current = next
          pendingXmlRef.current = null
          markDirty(true)
          setStatus('failed')
        }
      }
    } finally {
      savingRef.current = false
      setStatus(current => current === 'failed' ? current : 'idle')
      setQueued(false)
    }
  }, [markDirty])

  const persist = useCallback((xml: FlowchartDocument) => {
    pendingXmlRef.current = xml
    markDirty(true)
    setQueued(true)
    void drainSaves()
  }, [drainSaves, markDirty])

  useEffect(() => {
    if (snapshot === null || !frameReady) return
    if (loadedRevisionRef.current === null) {
      load(snapshot)
      return
    }
    if (snapshot.revision === loadedRevisionRef.current) return
    if (dirtyRef.current || pendingXmlRef.current !== null) {
      setExternal(true)
      return
    }
    load(snapshot)
  }, [frameReady, load, snapshot])

  useEffect(() => {
    const frame = frameRef.current
    const onMessage = (event: MessageEvent) => {
      if (frame === null || event.source !== frame.contentWindow || event.origin !== DRAWIO_ORIGIN) return
      const message = readMessage(event.data)
      if (message?.event === 'init') {
        setFrameReady(true)
        const current = snapshotRef.current
        if (current !== null) load(current)
      } else if (message?.event === 'autosave' || message?.event === 'save') {
        if (typeof message.xml === 'string' && message.xml.startsWith('<mxfile')) persist(message.xml)
      } else if (message?.event === 'exit') {
        // noExitBtn=1 隐藏了编辑器自己的退出按钮；外部退出事件不关闭笔记标签。
        setFrameReady(false)
      }
    }
    window.addEventListener('message', onMessage)
    return () => { window.removeEventListener('message', onMessage) }
  }, [load, persist])

  const retrySave = () => {
    const xml = failedXmlRef.current ?? loadedXmlRef.current
    if (xml !== null) {
      failedXmlRef.current = null
      persist(xml)
    }
  }

  const reload = () => {
    pendingXmlRef.current = null
    failedXmlRef.current = null
    loadedRevisionRef.current = null
    markDirty(false)
    setExternal(false)
    void refreshRef.current()
  }

  const problem = issue === 'missing' ? 'missing' : issue === 'failed' ? 'loadFailed' : null
  const visibleStatus = status === 'saving' || queued || activity === 'save' ? t('saving')
    : status === 'failed' ? t('saveFailed') : frameReady ? t('ready') : t('loading')

  return (
    <div className={css.editor} data-drawio-editor>
      <div className={css.toolbar} aria-label={t('controls')}>
        <span className={css.title}>{t('title')}</span>
        <span className={css.status} role="status">{visibleStatus}</span>
        <Button className={css.refreshButton} size="sm" icon={<IconRefreshOutline16 />} title={t('refresh')}
          aria-label={t('refresh')} disabled={activity === 'refresh'} onClick={() => { void refreshRef.current() }} />
      </div>
      {external && <div className={css.banner} role="alert">
        <span>{t('conflict')}</span>
        <Button size="sm" variant="outline" onClick={reload}>{t('reload')}</Button>
      </div>}
      {status === 'failed' && <div className={css.banner} role="alert">
        <span>{t('saveFailed')}</span>
        <Button size="sm" variant="outline" onClick={retrySave}>{t('retry')}</Button>
      </div>}
      {problem !== null
        ? <div className={css.empty} role="alert">{t(problem)}</div>
        : <iframe ref={frameRef} className={css.frame} src={DRAWIO_URL} title={t('canvas')}
          referrerPolicy="no-referrer" allow="clipboard-read; clipboard-write" />}
    </div>
  )
}
