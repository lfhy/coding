/** 官方的单行路径控件在宽度不足时优先显示末尾名称，保留完整悬停提示。 */
import { PathLabel as DshPathLabel } from '@deepseek-ai/dsh-client-ui-primitives/src/client/PathLabel.tsx'
import type { ComponentType, HTMLAttributes } from 'react'

/** 传入 provider 提供的展示路径。 */
export const PathLabel: ComponentType<{ path: string } & Omit<HTMLAttributes<HTMLSpanElement>, 'children' | 'title'>> = DshPathLabel
