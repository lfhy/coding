/**
 * 侧栏首行的新建入口：图标 + 文案的整行按钮，与对话侧栏的「新建对话」同一套几何。
 *
 * 页面自己决定图标与文案，收起态传 `compact` 退化成 36×36 圆形图标按钮，因此
 * 侧栏折叠时不必再写第二种行样式。
 */
import type { ReactNode } from 'react'
import clsx from 'clsx'
import css from './SidebarCreateButton.module.css'

/** 侧栏新建行的属性。 */
export interface SidebarCreateButtonProps {
  /** 用户可见文案，同时是收起态的可访问名称。 */
  label: string
  /** 行首图标；颜色由样式统一成业务蓝。 */
  icon: ReactNode
  onClick: () => void
  /** 收起态只显示图标。 */
  compact?: boolean
  disabled?: boolean
  className?: string
}

/**
 * 渲染侧栏首行的新建按钮。
 * @param props - 文案、图标、点击动作与折叠形态。
 * @returns 整行按钮或收起态的图标按钮。
 */
export function SidebarCreateButton({
  label, icon, onClick, compact = false, disabled = false, className,
}: SidebarCreateButtonProps) {
  return <button
    type="button"
    className={clsx(css.create, compact && css.compact, className)}
    aria-label={label}
    title={compact ? label : undefined}
    disabled={disabled}
    onClick={onClick}
  >
    {icon}
    {!compact && <span className={css.label}>{label}</span>}
  </button>
}
