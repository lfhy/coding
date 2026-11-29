/** IDE 左侧懒加载文件树；只消费 store 中的目录快照与用户动作。 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DragEvent, MouseEvent } from 'react'
import {
  Button, Icon, IconEditOutline16, IconTrashOutline16, Menu, SidebarRoot, type MenuEntry, type SidebarRootItem,
} from 'coding-client-ui-primitives'
import type { PropsLocale } from 'coding-client-ui-slots'
import type { IdeDirectoryState } from './ide-store.ts'
import { IdeOpenEditors, type IdeOpenEditorRow } from './IdeOpenEditors.tsx'
import { NS } from './locales.ts'
import css from './IdeFileTree.module.css'

/** 文件树里可被右键或拖拽操作的条目；`segments` 是 provider 名称链。 */
export interface IdeEntryTarget {
  path: string
  name: string
  segments: readonly string[]
  type: 'file' | 'directory'
}

/** 右键菜单的定位信息；关闭后把焦点还给触发行。 */
type TreeMenu = { target: IdeEntryTarget; x: number; y: number; trigger: HTMLButtonElement }

interface IdeFileTreeProps {
  title: string
  collapsed: boolean
  width: number
  directories: Readonly<Record<string, IdeDirectoryState>>
  expanded: readonly string[]
  activePath: string | null
  openEditors: readonly IdeOpenEditorRow[]
  onToggle: (path: string) => void
  onOpen: (path: string, name: string, segments: readonly string[]) => void
  onDragFile: (path: string, name: string, segments: readonly string[]) => void
  onDragFileEnd: () => void
  onActivateEditor: (paneId: string, path: string) => void
  onPinEditor: (paneId: string, path: string) => void
  /** 右键菜单里的重命名与删除；弹窗与最终确认由页面持有。 */
  onEditEntry: (kind: 'rename' | 'delete', target: IdeEntryTarget, trigger: HTMLButtonElement) => void
  /** 把条目拖进另一个目录；目标目录同时给出树内路径与 provider 段链。 */
  onMoveEntry: (target: IdeEntryTarget, directory: IdeEntryTarget) => void
  onRetry: () => void
  t: PropsLocale<typeof NS>['t']
}

/** 树内路径由父目录路径与条目名拼接；provider 段链可能带额外前缀，两者不能互相推导。 */
function pathOf(parent: string, name: string): string {
  return parent === '' ? name : `${parent}/${name}`
}

/**
 * 一个目录能否接收当前拖拽：不能是条目自身，也不能是它的后代。
 * @param drag - 正在拖拽的条目。
 * @param directory - 候选目标目录。
 * @returns 允许投放时为 true。
 */
function acceptsDrop(drag: IdeEntryTarget, directory: IdeEntryTarget): boolean {
  if (directory.type !== 'directory') return false
  if (directory.path === drag.path) return false
  return !directory.path.startsWith(`${drag.path}/`)
}

/** 把已加载目录拍平成 SidebarRoot 支持的树行。 */
function treeItems(
  directories: Readonly<Record<string, IdeDirectoryState>>,
  expanded: readonly string[],
  activePath: string | null,
  onToggle: (path: string) => void,
  onOpen: (path: string, name: string, segments: readonly string[]) => void,
  onDragFile: (path: string, name: string, segments: readonly string[]) => void,
  onDragFileEnd: () => void,
  onContextMenu: (target: IdeEntryTarget, event: MouseEvent<HTMLButtonElement>) => void,
  onDragEntry: (target: IdeEntryTarget | null) => void,
  onHoverEntry: (target: IdeEntryTarget | null) => void,
  onDropEntry: (target: IdeEntryTarget, directory: IdeEntryTarget) => void,
  dropPath: string | null,
): SidebarRootItem[] {
  const rows: SidebarRootItem[] = []
  const visit = (parent: string, depth: number): void => {
    const directory = directories[parent]
    if (directory === undefined) return
    const entries = [...directory.entries].sort((a, b) => {
      if (a.type !== b.type) return a.type === 'directory' ? -1 : 1
      return a.name.localeCompare(b.name)
    })
    for (const entry of entries) {
      if (entry.type === 'other') continue
      const path = pathOf(parent, entry.name)
      const target: IdeEntryTarget = { path, name: entry.name, segments: entry.segments, type: entry.type }
      if (entry.type === 'directory') {
        const open = expanded.includes(path)
        rows.push({
          id: path, label: entry.name, icon: 'files', folder: true, open, depth,
          onSelect: () => { onToggle(path) },
          draggable: true,
          onDragStart: (event) => {
            event.dataTransfer.effectAllowed = 'move'
            event.dataTransfer.setData('text/plain', path)
            onDragEntry(target)
          },
          onDragEnd: () => { onDragEntry(null); onDragFileEnd() },
          onContextMenu: (event) => { onContextMenu(target, event) },
          ...(dropPath === path ? { dropPosition: 'inside' as const } : {}),
          onDragOver: (event: DragEvent<HTMLElement>) => {
            event.preventDefault()
            event.stopPropagation()
            event.dataTransfer.dropEffect = 'move'
            onHoverEntry(target)
          },
          onDragLeave: (event: DragEvent<HTMLElement>) => {
            // 指针在同一行内移动也会触发 leave；只有真正离开该行才清理提示。
            if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
            onHoverEntry(null)
          },
          onDrop: (event: DragEvent<HTMLElement>) => {
            event.preventDefault()
            event.stopPropagation()
            onDropEntry(target, target)
          },
        })
        if (open) visit(path, depth + 1)
      } else {
        rows.push({
          id: path, label: entry.name, icon: 'file', depth, active: path === activePath,
          draggable: true,
          onSelect: () => { onOpen(path, entry.name, entry.segments) },
          onDragStart: (event) => {
            // 同一次拖拽既能落到编辑区分屏打开，也能落到目录行移动。
            event.dataTransfer.effectAllowed = 'copyMove'
            event.dataTransfer.setData('text/plain', path)
            onDragEntry(target)
            onDragFile(path, entry.name, entry.segments)
          },
          onDragEnd: () => { onDragEntry(null); onDragFileEnd() },
          onContextMenu: (event) => { onContextMenu(target, event) },
        })
      }
    }
  }
  visit('', 0)
  return rows
}

/** 文件树列；展开状态与已加载层级由页面 store 保存。 */
export function IdeFileTree({
  title, collapsed, width, directories, expanded, activePath, openEditors,
  onToggle, onOpen, onDragFile, onDragFileEnd, onActivateEditor, onPinEditor,
  onEditEntry, onMoveEntry, onRetry, t,
}: IdeFileTreeProps) {
  const [menu, setMenu] = useState<TreeMenu | null>(null)
  const [drag, setDrag] = useState<IdeEntryTarget | null>(null)
  const [dropPath, setDropPath] = useState<string | null>(null)
  /** 原生 dragstart 之后立刻到达的 dragover 不能等 React 提交，因此同时记录在 ref 里。 */
  const dragRef = useRef<IdeEntryTarget | null>(null)

  const openMenu = useCallback((target: IdeEntryTarget, event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault()
    event.stopPropagation()
    setMenu({ target, x: event.clientX, y: event.clientY, trigger: event.currentTarget })
  }, [])

  const startDrag = useCallback((target: IdeEntryTarget | null) => {
    dragRef.current = target
    setDrag(target)
    setDropPath(null)
  }, [])

  const hoverEntry = useCallback((target: IdeEntryTarget | null) => {
    const dragged = dragRef.current
    setDropPath(target !== null && dragged !== null && acceptsDrop(dragged, target) ? target.path : null)
  }, [])

  const dropOnDirectory = useCallback((_target: IdeEntryTarget, directory: IdeEntryTarget) => {
    const dragged = dragRef.current
    dragRef.current = null
    setDrag(null)
    setDropPath(null)
    if (dragged === null || !acceptsDrop(dragged, directory)) return
    onMoveEntry(dragged, directory)
  }, [onMoveEntry])

  // 拖拽可能在源行卸载后结束（移动成功后父目录重建），窗口级兜底回收拖动态。
  useEffect(() => {
    if (drag === null) return
    const clear = (): void => { dragRef.current = null; setDrag(null); setDropPath(null) }
    window.addEventListener('dragend', clear)
    window.addEventListener('drop', clear)
    return () => {
      window.removeEventListener('dragend', clear)
      window.removeEventListener('drop', clear)
    }
  }, [drag])

  const items = useMemo(
    () => treeItems(directories, expanded, activePath, onToggle, onOpen, onDragFile, onDragFileEnd,
      openMenu, startDrag, hoverEntry, dropOnDirectory, dropPath),
    [directories, expanded, activePath, onToggle, onOpen, onDragFile, onDragFileEnd,
      openMenu, startDrag, hoverEntry, dropOnDirectory, dropPath],
  )
  const root = directories['']
  const failed = root?.status === 'error'
  const menuEntries: MenuEntry[] = menu === null ? [] : [
    menu.target.type === 'file'
      ? { id: 'open', label: t('openEntry'), icon: <Icon name="file" size={16} /> }
      : {
        id: 'open',
        label: expanded.includes(menu.target.path) ? t('collapseEntry') : t('expandEntry'),
        icon: <Icon name="files" size={16} />,
      },
    { type: 'separator', id: 'edit' },
    { id: 'rename', label: t('renameEntry'), icon: <IconEditOutline16 size={16} /> },
    { id: 'delete', label: t('deleteEntry'), icon: <IconTrashOutline16 size={16} />, danger: true },
  ]

  return <>
    <SidebarRoot label={t('files')} title={title} collapsed={collapsed} width={width}
      header={<IdeOpenEditors items={openEditors} collapsed={collapsed}
        onActivate={onActivateEditor} onPin={onPinEditor} t={t} />}
      items={items} railItems={[]}
      empty={root?.status === 'loading' ? t('loading') : t('treeEmpty')}
      toolbar={failed ? <div className={css.treeError} role="alert">
        <span>{t('treeError')}</span>
        <Button size="sm" variant="outline" onClick={onRetry}>{t('retry')}</Button>
      </div> : root?.truncated === true ? <p className={css.treeNote} role="status">{t('treeTruncated')}</p> : undefined} />
    {menu !== null && <Menu open portal keyboardNavigation anchor={null} items={menuEntries}
      onSelect={(id) => {
        const { target, trigger } = menu
        setMenu(null)
        if (id === 'open') {
          if (target.type === 'file') onOpen(target.path, target.name, target.segments)
          else onToggle(target.path)
          return
        }
        if (id === 'rename' || id === 'delete') onEditEntry(id, target, trigger)
      }}
      onClose={() => { const trigger = menu.trigger; setMenu(null); trigger.focus({ preventScroll: true }) }}
      getAnchorRect={() => new DOMRect(menu.x, menu.y, 1, 1)} />}
  </>
}
