/** 笔记正文中的流程图编辑器；工具栏、检查器与保存队列在这里协调。 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Button, IconBranchOutline16, IconLinkOutline16, IconPlusOutline16, IconRefreshOutline16, IconTrashOutline16,
  Input, Menu, type MenuEntry,
} from 'coding-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from 'coding-client-ui-slots'
import type { NS } from './locales.ts'
import { FlowchartCanvas, type FlowchartSelection } from './FlowchartCanvas.tsx'
import {
  addEdge, addNode, autoLayout, deleteEdge, deleteNode, findEdge, findNode, hasEdge, newEdgeId, newNodeId, updateEdge,
  updateNode,
} from './flowchart-edits.ts'
import { layoutFlowchart } from './flowchart-graph.ts'
import { useFlowchartDocument } from './useFlowchartDocument.ts'
import type { FlowchartDocument, FlowchartNodeId, FlowchartShape, FlowchartSnapshot } from './wire.ts'
import css from './FlowchartEditor.module.css'

type EditorSlotProps = PropsRuntime<'notes.document.flowchart'> & PropsLocale<typeof NS>
type DocumentEditorProps = Pick<EditorSlotProps, 'path' | 't'>

/** 停止输入后多久写入磁盘；拖动节点时也不会每个指针事件都发请求。 */
const SAVE_DELAY_MS = 600
const SHAPES: readonly FlowchartShape[] = ['process', 'decision', 'terminator', 'io']
const SHAPE_KEYS = {
  process: 'shapeProcess', decision: 'shapeDecision', terminator: 'shapeTerminator', io: 'shapeIo',
} as const
const ADD_KEYS = {
  process: 'addProcess', decision: 'addDecision', terminator: 'addTerminator', io: 'addIo',
} as const
const EMPTY: FlowchartDocument = { version: 1, nodes: [], edges: [] }

type SaveStatus = 'idle' | 'saving' | 'failed'

/**
 * 为笔记页的可见流程图挂接编辑器。换路径或隐藏均结束旧实例的读写。
 * @param props - 笔记内容插槽提供的路径、显隐和文案。
 * @returns 当前路径的可视化编辑器，或隐藏时的空内容。
 */
export function FlowchartEditor({ path, shown, t }: EditorSlotProps) {
  return shown ? <DocumentEditor key={path} path={path} t={t} /> : null
}

function DocumentEditor({ path, t }: DocumentEditorProps) {
  const { snapshot, issue, activity, refresh, save } = useFlowchartDocument(path)
  const [document, setDocument] = useState<FlowchartDocument | null>(null)
  const [base, setBase] = useState<FlowchartSnapshot | null>(null)
  const [dirty, setDirty] = useState(false)
  const [savedOnce, setSavedOnce] = useState(false)
  const [status, setStatus] = useState<SaveStatus>('idle')
  const [tick, setTick] = useState(0)
  const [external, setExternal] = useState(false)
  const [selection, setSelection] = useState<FlowchartSelection>(null)
  const [connecting, setConnecting] = useState<FlowchartNodeId | null>(null)
  const [connectMode, setConnectMode] = useState(false)
  const [notice, setNotice] = useState<'duplicateEdge' | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [shapeOpen, setShapeOpen] = useState(false)
  const documentRef = useRef<FlowchartDocument | null>(null)
  const baseRef = useRef<FlowchartSnapshot | null>(null)
  const dirtyRef = useRef(false)
  const savingRef = useRef(false)
  const saveRef = useRef(save)
  const textInput = useRef<HTMLInputElement>(null)
  const focusText = useRef(false)

  useEffect(() => { saveRef.current = save }, [save])

  const adopt = useCallback((next: FlowchartSnapshot) => {
    documentRef.current = next.document
    baseRef.current = next
    dirtyRef.current = false
    setDocument(next.document)
    setBase(next)
    setDirty(false)
    setStatus('idle')
    setExternal(false)
  }, [])

  // 轮询拿到外部改动：没有未保存内容就直接接管，否则提示重新加载。
  useEffect(() => {
    if (snapshot === null) return
    if (base === null || document === null) {
      adopt(snapshot)
      return
    }
    if (snapshot.revision === base.revision) return
    if (!dirtyRef.current && !savingRef.current) adopt(snapshot)
    else setExternal(true)
  }, [adopt, base, document, snapshot])

  // 文件被移走或删除后不再展示旧画布，也不允许把旧内容写回新路径。
  useEffect(() => {
    if (issue !== 'missing') return
    documentRef.current = null
    baseRef.current = null
    dirtyRef.current = false
    setDocument(null)
    setBase(null)
    setDirty(false)
    setStatus('idle')
    setSelection(null)
  }, [issue])

  const persist = useCallback(async (source: FlowchartSnapshot, next: FlowchartDocument) => {
    if (savingRef.current) return
    savingRef.current = true
    setStatus('saving')
    try {
      const result = await save(source, next)
      /* v8 ignore next -- 只有组件卸载取消了这次写入时没有结果，此时界面已经不在。 */
      if (result === undefined) return
      if (result.kind === 'conflict') {
        setExternal(true)
        setStatus('idle')
        return
      }
      if (result.kind !== 'ready') {
        setStatus('failed')
        return
      }
      baseRef.current = result.snapshot
      setBase(result.snapshot)
      setSavedOnce(true)
      if (documentRef.current === next) {
        documentRef.current = result.snapshot.document
        dirtyRef.current = false
        setDocument(result.snapshot.document)
        setDirty(false)
        setStatus('idle')
      }
    } finally {
      savingRef.current = false
      if (dirtyRef.current) setTick(value => value + 1)
    }
  }, [save])

  // 将本地改动合并成一次写入：期间继续编辑会重排计时器。
  useEffect(() => {
    if (!dirty || document === null || base === null) return
    const timer = window.setTimeout(() => { void persist(base, document) }, SAVE_DELAY_MS)
    return () => { window.clearTimeout(timer) }
  }, [base, dirty, document, persist, tick])

  // 切标签或隐藏时补一次立即保存，避免丢掉最后几秒的拖动。
  useEffect(() => () => {
    const pending = documentRef.current
    const source = baseRef.current
    if (dirtyRef.current && pending !== null && source !== null) void saveRef.current(source, pending)
  }, [])

  useEffect(() => {
    if (!focusText.current) return
    focusText.current = false
    textInput.current?.focus()
  })

  const commit = (next: FlowchartDocument) => {
    documentRef.current = next
    dirtyRef.current = true
    setDocument(next)
    setDirty(true)
    setStatus('saving')
    setNotice(null)
  }

  const layout = useMemo(() => layoutFlowchart(document ?? EMPTY), [document])
  const selectedNode = document === null || selection?.type !== 'node' ? undefined : findNode(document, selection.id)
  const selectedEdge = document === null || selection?.type !== 'edge' ? undefined : findEdge(document, selection.id)
  const busy = activity !== null
  const ready = document !== null && base !== null

  const add = (shape: FlowchartShape) => {
    /* v8 ignore next -- 添加菜单在没有文档时禁用，点击只会在文档就绪后发生。 */
    if (document === null) return
    const id = newNodeId()
    commit(addNode(document, id, shape))
    setSelection({ type: 'node', id })
    setConnecting(null)
    focusText.current = true
  }

  const remove = () => {
    /* v8 ignore next -- 删除按钮只在有选中对象时渲染。 */
    if (document === null || selection === null) return
    commit(selection.type === 'node' ? deleteNode(document, selection.id) : deleteEdge(document, selection.id))
    setSelection(null)
  }

  const activate = (id: FlowchartNodeId) => {
    setSelection({ type: 'node', id })
    setNotice(null)
    if (document === null || !connectMode) return
    if (connecting === null) {
      setConnecting(id)
      return
    }
    if (connecting === id) {
      setConnecting(null)
      return
    }
    if (hasEdge(document, connecting, id)) {
      setNotice('duplicateEdge')
      setConnecting(null)
      return
    }
    const edge = newEdgeId()
    commit(addEdge(document, edge, connecting, id))
    setSelection({ type: 'edge', id: edge })
    setConnecting(null)
  }

  const reload = async () => {
    const result = await refresh()
    if (result?.kind === 'ready') adopt(result.snapshot)
  }

  const addEntries: readonly MenuEntry[] = SHAPES.map(shape => ({ id: shape, label: t(ADD_KEYS[shape]) }))
  const shapeEntries: readonly MenuEntry[] = SHAPES.map(shape => ({ id: shape, label: t(SHAPE_KEYS[shape]) }))

  return <div className={css.editor} data-flowchart-editor>
    <div className={css.toolbar} role="group" aria-label={t('controls')}>
      <Menu open={addOpen} portal keyboardNavigation onClose={() => { setAddOpen(false) }}
        anchor={<Button size="sm" variant="primary" icon={<IconPlusOutline16 />} aria-haspopup="menu"
          aria-expanded={addOpen} disabled={!ready || busy}
          onClick={() => { setAddOpen(open => !open) }}>{t('add')}</Button>}
        items={addEntries}
        onSelect={(id) => {
          setAddOpen(false)
          const shape = SHAPES.find(candidate => candidate === id)
          /* v8 ignore next -- 菜单只会回传 addEntries 里的形状标识。 */
          if (shape !== undefined) add(shape)
        }} />
      <Button size="sm" icon={<IconLinkOutline16 />} aria-pressed={connectMode} title={t('connectHint')}
        disabled={!ready || busy} onClick={() => {
          setConnectMode(mode => !mode)
          setConnecting(null)
          setNotice(null)
        }}>{t('connect')}</Button>
      <Button size="sm" icon={<IconBranchOutline16 />} title={t('layoutHint')} disabled={!ready || busy}
        onClick={() => {
          /* v8 ignore next -- 没有文档时按钮禁用，点击只会在画布就绪后发生。 */
          if (document !== null) commit(autoLayout(document))
        }}>{t('layout')}</Button>
      <span className={css.status} role="status">
        {activity === 'refresh' ? t('refreshing')
          : status === 'saving' ? t('saving') : status === 'idle' && savedOnce && !dirty ? t('saved') : ''}
      </span>
      <Button size="sm" className={css.refreshButton} icon={<IconRefreshOutline16 />} title={t('refresh')}
        aria-label={t('refresh')} disabled={busy} onClick={() => { void reload() }} />
    </div>
    {issue === 'failed' && <p className={css.hint} role="status">{t('pollFailed')}</p>}
    {status === 'failed' && <div className={css.banner} role="alert">
      <span>{t('saveFailed')}</span>
      <Button size="sm" variant="outline" disabled={busy}
        onClick={() => { setTick(value => value + 1) }}>{t('retry')}</Button>
    </div>}
    {external && <div className={css.banner} role="alert">
      <span>{t('conflict')}</span>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => { void reload() }}>{t('reload')}</Button>
    </div>}
    {connectMode && <p className={css.hint} role="status">{t('connectHint')}</p>}
    {notice !== null && <p className={css.hint} role="status">{t(notice)}</p>}
    {selectedNode !== undefined && document !== null && <div className={css.inspector}>
      <label className={css.field}>
        <span className={css.fieldLabel}>{t('text')}</span>
        <Input inputRef={textInput} className={css.input} maxLength={200} value={selectedNode.text}
          placeholder={t('textPlaceholder')}
          onChange={(event) => { commit(updateNode(document, selectedNode.id, { text: event.target.value })) }} />
      </label>
      <Menu open={shapeOpen} portal keyboardNavigation selectedId={selectedNode.shape}
        onClose={() => { setShapeOpen(false) }}
        anchor={<Button size="sm" variant="outline" aria-haspopup="menu" aria-expanded={shapeOpen}
          title={t('shape')} onClick={() => { setShapeOpen(open => !open) }}>
          {t(SHAPE_KEYS[selectedNode.shape])}
        </Button>}
        items={shapeEntries}
        onSelect={(id) => {
          setShapeOpen(false)
          const shape = SHAPES.find(candidate => candidate === id)
          /* v8 ignore next -- 菜单只会回传 shapeEntries 里的形状标识。 */
          if (shape !== undefined) commit(updateNode(document, selectedNode.id, { shape }))
        }} />
      <Button size="sm" className={css.danger} icon={<IconTrashOutline16 />} title={t('deleteNode')}
        aria-label={t('deleteNode')} onClick={remove} />
    </div>}
    {selectedEdge !== undefined && document !== null && <div className={css.inspector}>
      <label className={css.field}>
        <span className={css.fieldLabel}>{t('edgeText')}</span>
        <Input className={css.input} maxLength={200} value={selectedEdge.text}
          placeholder={t('edgeTextPlaceholder')}
          onChange={(event) => { commit(updateEdge(document, selectedEdge.id, event.target.value)) }} />
      </label>
      <Button size="sm" className={css.danger} icon={<IconTrashOutline16 />} title={t('deleteEdge')}
        aria-label={t('deleteEdge')} onClick={remove} />
    </div>}
    {document === null || base === null
      ? <div className={css.empty} role={issue === null ? 'status' : 'alert'}>
        {t(issue === 'missing' ? 'missing' : issue === 'failed' ? 'loadFailed' : 'loading')}
      </div>
      : <>
        {document.nodes.length === 0 && <p className={css.hint} role="status">{t('empty')}</p>}
        <FlowchartCanvas document={document} layout={layout} selected={selection}
          connectMode={connectMode} connecting={connecting}
          onSelect={(next) => { setSelection(next); setNotice(null) }}
          onMoveNode={(id, position) => { commit(updateNode(document, id, position)) }}
          onActivate={activate} t={t} />
        <p className={css.hint}>{t('hint')}</p>
      </>}
  </div>
}
