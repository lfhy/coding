/** 文件页与预览标签共用官方文件图标，只公开文件名和文件夹两种输入。 */
import { FileTypeIcon as DshFileTypeIcon } from '@deepseek-ai/dsh-client-ui-primitives/src/client/FileTypeIcon.tsx'
import type { ComponentType } from 'react'
import type { IconProps } from './props.ts'

/** 按名称识别代码文件和文档，也可显式指定文件夹。 */
export const FileTypeIcon: ComponentType<IconProps & ({ path: string } | { kind: 'folder' })> = DshFileTypeIcon
