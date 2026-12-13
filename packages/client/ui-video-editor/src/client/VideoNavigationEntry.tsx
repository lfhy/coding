import { useState } from 'react'
import { Button, Toast, Tooltip } from 'coding-client-ui-primitives'
import type { ObservableSnapshot } from 'coding-client-runtime/client'
import type { InjectFace, PropsLocale, PropsRuntime } from 'coding-client-ui-slots'
import type { PageRoute } from 'coding-client-ui-layout/client'
import { IconEditOutline16 } from 'coding-client-ui-icons'
import { NS } from './locales.ts'
import css from './VideoNavigationEntry.module.css'

export interface VideoNavigationEntryFace {
  hooks: { videoPage: ObservableSnapshot<PageRoute | null> }
  openVideo: () => Promise<void>
}

type VideoNavigationEntryProps = PropsRuntime<'shell.navigation.entry'> & PropsLocale<typeof NS>
  & InjectFace<VideoNavigationEntryFace>

/** 外侧导航的剪辑入口；打开失败只提示用户，不把异常泄露到页面文案。 */
export function VideoNavigationEntry({ useVideoPage, openVideo, t }: VideoNavigationEntryProps) {
  const active = useVideoPage(page => page?.kind === 'video-editor')
  const [pending, setPending] = useState(false)
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null)
  return <>
    <Tooltip label={t('nav')} delayMs={500}>
      <Button className={css.entry} aria-label={t('nav')} title={t('nav')}
        aria-current={active ? 'page' : undefined} disabled={pending}
        onClick={() => {
          setPending(true)
          void openVideo().catch(() => {
            setToast(previous => ({ id: (previous?.id ?? 0) + 1, text: t('error') }))
          }).finally(() => { setPending(false) })
        }}>
        <IconEditOutline16 size={18} />
      </Button>
    </Tooltip>
    {toast !== null && <Toast key={toast.id} text={toast.text} onDone={() => { setToast(null) }} />}
  </>
}
