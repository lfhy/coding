/**
 * 每个渠道卡片结尾的统一操作区：左侧是可选的低频危险操作，右侧是取消与提交。
 *
 * 取消只在该次提交进行中拒绝输入，不因卡片整体禁用而失效：部署不可写时卡片仍必须能关闭。
 *
 * @module dsh-client-ui-settings-models/client/EditorFooter
 */

import type { ReactNode } from 'react'
import type { en } from './locales.ts'
import styles from './ModelsSection.module.css'

/** Props of {@link EditorFooter}. */
export interface EditorFooterProps {
  /** Localizer for the row's own labels. */
  t: (key: keyof typeof en) => string
  /** Whether a commit is in flight; holds Cancel and swaps the commit label. */
  busy: boolean
  /** Whether the commit is refused, as judged by the owning card. */
  submitDisabled: boolean
  /** Commit label while idle. */
  submitLabel: keyof typeof en
  /** Commit label while a commit is in flight. */
  submitBusyLabel: keyof typeof en
  /** Dismiss label; defaults to the settings editor copy. */
  cancelLabel?: keyof typeof en
  /** 低频危险操作；由拥有该卡片的页面提供，渲染在操作区最左侧。 */
  danger?: {
    /** 危险操作文案。 */
    label: keyof typeof en
    /** 提交进行中或部署不可写时禁用。 */
    disabled: boolean
    /** 触发该操作。 */
    onClick: () => void
  }
  /** Dismiss the card without committing. */
  onCancel: () => void
  /** Run the card's commit. */
  onSubmit: () => void
}

/**
 * Render one provider card's action row.
 * @param props - the labels, commit gating, and handlers the owning card supplies.
 * @returns the action row.
 */
export function EditorFooter(props: EditorFooterProps): ReactNode {
  const { t } = props
  return (
    <div className={styles['editorActions']}>
      {props.danger === undefined ? null : (
        <button
          type="button"
          className={styles['dangerButton']}
          disabled={props.busy || props.danger.disabled}
          onClick={props.danger.onClick}
        >
          {t(props.danger.label)}
        </button>
      )}
      <span className={styles['editorActionsMain']}>
        <button
          type="button"
          className={styles['secondaryButton']}
          disabled={props.busy}
          onClick={props.onCancel}
        >
          {t(props.cancelLabel ?? 'cancel')}
        </button>
        <button
          type="button"
          className={styles['primaryButton']}
          disabled={props.submitDisabled}
          onClick={props.onSubmit}
        >
          {props.busy ? t(props.submitBusyLabel) : t(props.submitLabel)}
        </button>
      </span>
    </div>
  )
}
