import { useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { Button, SidebarRoot, Toast, type SidebarRootItem } from 'coding-client-ui-primitives'
import { Icon, IconEditOutline16 } from 'coding-client-ui-icons'
import type { WorkspaceId } from 'coding-client-runtime/client'
import type { InjectFace, PropsLocale, PropsRuntime } from 'coding-client-ui-slots'
import { NS } from './locales.ts'
import css from './VideoPage.module.css'

type VideoView = 'project' | 'assets' | 'render'

export interface VideoPageFace {
  startVideo: () => Promise<void>
  openWorkspace: (workspaceId: WorkspaceId) => Promise<void>
}

export type VideoPageProps = PropsRuntime<'shell.page'> & PropsLocale<typeof NS> & InjectFace<VideoPageFace>

const VIEW_ICONS: Readonly<Record<VideoView, SidebarRootItem['icon']>> = {
  project: 'files',
  assets: 'file-other',
  render: 'model-reasoning',
}

/**
 * 剪辑主页面：页面只承载工作区入口和交付提示，实际工程由视频会话在工作区内创建。
 * @param props - 页面动作、工作区投影、布局状态与文案。
 * @returns 固定一屏的剪辑页面。
 */
export function VideoPage({
  closePage, sidebarCollapsed, sidebarWidth, t, startVideo, openWorkspace, useWorkspaces,
}: VideoPageProps) {
  const [view, setView] = useState<VideoView>('project')
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const workspaces = useWorkspaces(state => state.items)
  const recent = useMemo(
    () => [...workspaces].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, 6),
    [workspaces],
  )
  const items: readonly SidebarRootItem[] = [
    { id: 'project', label: t('project'), icon: VIEW_ICONS.project, iconTone: 'blue', active: view === 'project', onSelect: () => { setView('project') } },
    { id: 'assets', label: t('assets'), icon: VIEW_ICONS.assets, iconTone: 'amber', active: view === 'assets', onSelect: () => { setView('assets') } },
    { id: 'render', label: t('render'), icon: VIEW_ICONS.render, iconTone: 'violet', active: view === 'render', onSelect: () => { setView('render') } },
  ]

  useEffect(() => {
    titleRef.current?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (document.querySelector('[role="dialog"][aria-modal="true"], [role="menu"], [role="listbox"]')) return
      closePage()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [closePage])

  const run = (action: () => Promise<void>): void => {
    if (busy) return
    setBusy(true)
    void action().catch(() => {
      setToast(previous => ({ id: (previous?.id ?? 0) + 1, text: t('error') }))
    }).finally(() => { setBusy(false) })
  }

  const renderProject = () => (
    <>
      <section className={css.statusBand} aria-labelledby="video-project-status">
        <div className={css.statusCopy}>
          <div className={css.statusLabel} id="video-project-status">
            <span className={css.statusDot} aria-hidden="true" />
            {t('statusWaiting')}
          </div>
          <p className={css.statusText}>{t('projectWaiting')}</p>
          <p className={css.statusText}>{t('projectHint')}</p>
        </div>
        <div className={css.actionRow}>
          <Button variant="primary" disabled={busy} onClick={() => { run(startVideo) }}>
            {t('continueInChat')}
          </Button>
        </div>
      </section>
      <section className={css.section} aria-labelledby="video-recent-workspaces">
        <div className={css.sectionHeading}>
          <h2 className={css.sectionTitle} id="video-recent-workspaces">{t('recentWorkspaces')}</h2>
          <p className={css.sectionHint}>{t('workspacePath')}</p>
        </div>
        {recent.length === 0 ? <p className={css.empty}>{t('workspaceEmpty')}</p> : (
          <ul className={css.fileList}>
            {recent.map(workspace => (
              <li key={workspace.workspaceId}>
                <Button variant="ghost" className={css.workspaceRow} disabled={busy}
                  title={workspace.title} onClick={() => { run(() => openWorkspace(workspace.workspaceId)) }}>
                  <span className={css.fileIcon} aria-hidden="true"><Icon name="files" size={16} /></span>
                  <span className={css.fileName}>{workspace.title}</span>
                  <span className={css.fileMeta}>{workspace.path}</span>
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  )

  const renderReference = (text: string) => (
    <section className={css.statusBand} aria-live="polite">
      <div className={css.statusCopy}>
        <div className={css.statusLabel}>
          <span className={css.statusDot} data-ready="true" aria-hidden="true" />
          {t('statusReady')}
        </div>
        <p className={css.statusText}>{text}</p>
      </div>
    </section>
  )

  return (
    <main className={css.page} style={{ '--page-sidebar-width': `${sidebarWidth}px` } as CSSProperties}
      aria-labelledby="video-editor-title">
      <SidebarRoot label={t('title')} title={t('title')} collapsed={sidebarCollapsed} width={sidebarWidth} items={items} />
      <section className={css.content}>
        <header className={css.header}>
          <div className={css.heading}>
            <span className={css.headerIcon} aria-hidden="true"><IconEditOutline16 size={18} /></span>
            <div>
              <h1 ref={titleRef} id="video-editor-title" className={css.title} tabIndex={-1}>{t('title')}</h1>
              <p className={css.intro}>{t('intro')}</p>
            </div>
          </div>
          <Button variant="outline" onClick={closePage}>{t('close')}</Button>
        </header>
        <div className={css.body}>
          <div className={css.main}>
            {view === 'project' && renderProject()}
            {view === 'assets' && renderReference(t('assetHint'))}
            {view === 'render' && renderReference(t('renderHint'))}
          </div>
        </div>
      </section>
      {toast !== null && <Toast key={toast.id} text={toast.text} onDone={() => { setToast(null) }} />}
    </main>
  )
}
