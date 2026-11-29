import { useState } from 'react'
import { IconTerminalOutline16, Toast, Tooltip } from 'coding-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from 'coding-client-ui-slots'
import type { ObservableSnapshot } from 'coding-client-runtime/client'
import type { PageRoute } from 'coding-client-ui-layout/client'
import { NS } from './locales.ts'
import css from './TerminalNavigationEntry.module.css'

export interface TerminalNavigationEntryFace {
  hooks: { terminalPage: ObservableSnapshot<PageRoute | null> }
  openTerminal: () => Promise<void>
}

type TerminalNavigationEntryProps = PropsRuntime<'shell.navigation.entry'> & PropsLocale<typeof NS>
  & InjectFace<TerminalNavigationEntryFace>

/** 外层导航中的终端入口；重复点击同一会话时返回原界面。 */
export function TerminalNavigationEntry({ useTerminalPage, openTerminal, t }: TerminalNavigationEntryProps) {
  const active = useTerminalPage(page => page?.kind === 'terminal')
  const [pending, setPending] = useState(false)
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null)
  const label = t('nav')
  return <>
    <Tooltip label={label} delayMs={500}>
      <button type="button" className={css.entry} title={label} aria-label={label}
        aria-current={active ? 'page' : undefined} disabled={pending} onClick={() => {
          setPending(true)
          void openTerminal().catch(() => {
            setToast(previous => ({ id: (previous?.id ?? 0) + 1, text: t('entryError') }))
          }).finally(() => { setPending(false) })
        }}>
        <IconTerminalOutline16 size={18} />
      </button>
    </Tooltip>
    {toast !== null && <Toast key={toast.id} text={toast.text} onDone={() => { setToast(null) }} />}
  </>
}
