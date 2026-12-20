/** 当前编辑器实例的文档请求与轮询；不持有表单输入，也不向其他标签发布。 */
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  readFlowchart, saveFlowchart, type FlowchartDocument, type FlowchartResult, type FlowchartSnapshot,
} from './wire.ts'

const POLL_MS = 4000

interface DocumentView {
  snapshot: FlowchartSnapshot | null
  issue: 'missing' | 'failed' | null
}

type RequestKind = 'poll' | 'refresh' | 'save'
type DocumentActivity = Exclude<RequestKind, 'poll'> | null

/**
 * 管理单个已显示路径的读写。调用方在换路径或隐藏时卸载此实例。
 * @param path - 当前笔记相对路径。
 * @returns 最新快照、请求状态及可供用户触发的刷新与保存动作。
 */
export function useFlowchartDocument(path: string) {
  const [view, setView] = useState<DocumentView>({ snapshot: null, issue: null })
  const [activity, setActivity] = useState<DocumentActivity>(null)
  const pending = useRef<{ kind: RequestKind; controller: AbortController } | null>(null)

  const start = useCallback((kind: RequestKind): AbortController | undefined => {
    if (pending.current !== null) {
      if (kind === 'poll' || pending.current.kind === 'save'
        || (kind === 'refresh' && pending.current.kind === 'refresh')) return
      // 保存优先于两类读取，避免刷新期间的自动保存被静默忽略。
      pending.current.controller.abort()
    }
    const controller = new AbortController()
    pending.current = { kind, controller }
    if (kind !== 'poll') setActivity(kind)
    return controller
  }, [])

  const finish = useCallback((kind: RequestKind, result: FlowchartResult) => {
    pending.current = null
    if (kind !== 'poll') setActivity(null)
    setView((current) => {
      if (result.kind === 'ready') {
        if (current.snapshot?.revision === result.snapshot.revision) {
          return current.issue === null ? current : { snapshot: current.snapshot, issue: null }
        }
        return { snapshot: result.snapshot, issue: null }
      }
      if (result.kind === 'missing') return { snapshot: null, issue: 'missing' }
      if (kind !== 'save' && current.issue === null) return { ...current, issue: 'failed' }
      return current
    })
  }, [])

  const read = useCallback(async (kind: 'poll' | 'refresh') => {
    const controller = start(kind)
    if (controller === undefined) return
    const result = await readFlowchart(path, controller.signal)
    if (controller.signal.aborted) return
    finish(kind, result)
    return result
  }, [finish, path, start])

  useEffect(() => {
    void read('poll')
    const timer = setInterval(() => { void read('poll') }, POLL_MS)
    return () => {
      clearInterval(timer)
      pending.current?.controller.abort()
      pending.current = null
    }
  }, [read])

  const save = useCallback(async (snapshot: FlowchartSnapshot, document: FlowchartDocument) => {
    const controller = start('save')
    if (controller === undefined) return
    const result = await saveFlowchart(snapshot, document, controller.signal)
    if (controller.signal.aborted) return
    finish('save', result)
    return result
  }, [finish, start])

  return { ...view, activity, refresh: () => read('refresh'), save }
}
