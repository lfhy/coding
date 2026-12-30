/** 用产品语义名称选择图标，隔离具体图标库和旋转规则。 */
import SemiSidebar from '@douyinfe/semi-icons/lib/es/icons/IconSidebar'
import SemiInfoCircle from '@douyinfe/semi-icons/lib/es/icons/IconInfoCircle'
import SemiTerminal from '@douyinfe/semi-icons/lib/es/icons/IconTerminal'
import SemiImageStroked from '@douyinfe/semi-icons/lib/es/icons/IconImageStroked'
import SemiLightningStroked from '@douyinfe/semi-icons/lib/es/icons/IconLightningStroked'
import SemiBolt from '@douyinfe/semi-icons/lib/es/icons/IconBolt'
import SemiHeartStroked from '@douyinfe/semi-icons/lib/es/icons/IconHeartStroked'
import SemiExternalOpen from '@douyinfe/semi-icons/lib/es/icons/IconExternalOpenStroked'
import SemiUndo from '@douyinfe/semi-icons/lib/es/icons/IconUndo'
import SemiRedo from '@douyinfe/semi-icons/lib/es/icons/IconRedo'
import SemiHandle from '@douyinfe/semi-icons/lib/es/icons/IconHandle'
import SemiHome from '@douyinfe/semi-icons/lib/es/icons/IconHomeStroked'
import SemiConversation from '@douyinfe/semi-icons/lib/es/icons/IconCommentStroked'
import SemiRecent from '@douyinfe/semi-icons/lib/es/icons/IconClockStroked'
import SemiFile from '@douyinfe/semi-icons/lib/es/icons/IconFile'
import SemiGallery from '@douyinfe/semi-icons/lib/es/icons/IconGallery'
import SemiBranch from '@douyinfe/semi-icons/lib/es/icons/IconBranch'
import SemiFlowChart from '@douyinfe/semi-icons/lib/es/icons/IconFlowChartStroked'
import SemiWord from '@douyinfe/semi-icons/lib/es/icons/IconWord'
import SemiExcel from '@douyinfe/semi-icons/lib/es/icons/IconExcel'
import SemiFolderOpen from '@douyinfe/semi-icons/lib/es/icons/IconFolderOpenStroked'
import SemiInbox from '@douyinfe/semi-icons/lib/es/icons/IconInbox'
import SemiTextStroked from '@douyinfe/semi-icons/lib/es/icons/IconTextStroked'
import SemiEyeOpenedStroked from '@douyinfe/semi-icons/lib/es/icons/IconEyeOpenedStroked'
import SemiEyeClosedStroked from '@douyinfe/semi-icons/lib/es/icons/IconEyeClosedStroked'
import SemiBold from '@douyinfe/semi-icons/lib/es/icons/IconBold'
import SemiItalic from '@douyinfe/semi-icons/lib/es/icons/IconItalic'
import SemiUnderline from '@douyinfe/semi-icons/lib/es/icons/IconUnderline'
import SemiStrikeThrough from '@douyinfe/semi-icons/lib/es/icons/IconStrikeThrough'
import SemiAlignLeft from '@douyinfe/semi-icons/lib/es/icons/IconAlignLeft'
import SemiAlignCenter from '@douyinfe/semi-icons/lib/es/icons/IconAlignCenter'
import SemiAlignRight from '@douyinfe/semi-icons/lib/es/icons/IconAlignRight'
import SemiAlignJustify from '@douyinfe/semi-icons/lib/es/icons/IconAlignJustify'
import SemiFont from '@douyinfe/semi-icons/lib/es/icons/IconFont'
import SemiFontColor from '@douyinfe/semi-icons/lib/es/icons/IconFontColor'
import SemiFill from '@douyinfe/semi-icons/lib/es/icons/IconFillStroked'
import SemiGridView from '@douyinfe/semi-icons/lib/es/icons/IconGridView'
import SemiGridSquare from '@douyinfe/semi-icons/lib/es/icons/IconGridSquare'
import SemiHeading from '@douyinfe/semi-icons/lib/es/icons/IconH2'
import SemiImage from '@douyinfe/semi-icons/lib/es/icons/IconImageStroked'
import SemiList from '@douyinfe/semi-icons/lib/es/icons/IconList'
import SemiQuote from '@douyinfe/semi-icons/lib/es/icons/IconQuote'
import SemiCaseSensitive from '@douyinfe/semi-icons/lib/es/icons/IconCaseSensitive'
import SemiWholeWord from '@douyinfe/semi-icons/lib/es/icons/IconWholeWord'
import SemiRegExp from '@douyinfe/semi-icons/lib/es/icons/IconRegExp'
import SemiLoopTextStroked from '@douyinfe/semi-icons/lib/es/icons/IconLoopTextStroked'
import SemiRefresh2 from '@douyinfe/semi-icons/lib/es/icons/IconRefresh2'
import { IconCloudOutline16, IconRefreshOutline16, IconTerminalOutline16, IconThinkOutline16 } from './legacy.tsx'
import { PptMark } from './PptMark.tsx'
import type { IconProps } from './props.ts'
import { workbenchIcons } from './workbench.tsx'

/** 工具栏格式按钮的语义名称；与 `formatting` 映射的键一一对应。 */
export type FormatIconName = 'format-bold' | 'format-italic' | 'format-underline' | 'format-strike' | 'format-align-left'
  | 'format-align-center' | 'format-align-right' | 'format-align-justify' | 'format-font-size' | 'format-text-color'
  | 'format-fill-color' | 'format-merge' | 'format-heading' | 'format-list' | 'format-quote' | 'format-insert-image'
  | 'format-table'

/** 消费方使用的图标含义，不暴露第三方库中的组件名。 */
export type IconName = 'sidebar' | 'files-panel' | 'bottom-panel' | 'terminal-menu' | 'remote-host' | 'info'
  | 'model-vision' | 'model-reasoning' | 'model-fast' | 'model-fast-active' | 'model-infinity' | 'model-reset'
  | 'open-window' | 'favorite' | 'ppt-workbench' | 'undo' | 'redo'
  | 'drag-handle' | 'home' | 'conversation' | 'recent' | 'file' | 'file-slides' | 'file-mindmap' | 'file-flowchart'
  | 'files' | 'file-other'
  | 'pointer-shown' | 'pointer-hidden'
  | 'file-word' | 'file-excel' | 'notes' | FormatIconName | FindIconName | keyof typeof workbenchIcons

/** 查找与替换工具条上的语义图标；与 `findIcons` 的键一一对应。 */
export type FindIconName = 'find-case' | 'find-whole-word' | 'find-regex' | 'find-replace' | 'find-replace-all'

const findIcons = {
  'find-case': SemiCaseSensitive,
  'find-whole-word': SemiWholeWord,
  'find-regex': SemiRegExp,
  'find-replace': SemiLoopTextStroked,
  'find-replace-all': SemiRefresh2,
} satisfies Record<FindIconName, unknown>

const formatting = {
  'format-bold': SemiBold,
  'format-italic': SemiItalic,
  'format-underline': SemiUnderline,
  'format-strike': SemiStrikeThrough,
  'format-align-left': SemiAlignLeft,
  'format-align-center': SemiAlignCenter,
  'format-align-right': SemiAlignRight,
  'format-align-justify': SemiAlignJustify,
  'format-font-size': SemiFont,
  'format-text-color': SemiFontColor,
  'format-fill-color': SemiFill,
  'format-merge': SemiGridView,
  'format-heading': SemiHeading,
  'format-list': SemiList,
  'format-quote': SemiQuote,
  'format-insert-image': SemiImage,
  'format-table': SemiGridSquare,
} satisfies Record<FormatIconName, unknown>

/** 产品语义名称加上共享的布局属性。 */
export interface SemanticIconProps extends IconProps {
  name: IconName
}

/**
 * 渲染产品语义图标；图标自身不提供按钮的可访问名称。
 * @param props - 语义名称、像素尺寸和布局类名。
 * @returns 隐藏于无障碍树的语义图标。
 */
export function Icon({ name, size = 16, className }: SemanticIconProps) {
  if (name === 'info') {
    return <SemiInfoCircle size="inherit" style={{ fontSize: size }} className={className} aria-hidden="true" />
  }
  if (Object.hasOwn(workbenchIcons, name)) {
    const Glyph = workbenchIcons[name as keyof typeof workbenchIcons]
    return <Glyph size={size} className={className} />
  }
  if (name in findIcons) {
    const Glyph = findIcons[name as FindIconName]
    return <Glyph size="inherit" style={{ fontSize: size }} className={className} aria-hidden="true" />
  }
  if (name in formatting) {
    const Glyph = formatting[name as FormatIconName]
    return <Glyph size="inherit" style={{ fontSize: size }} className={className} aria-hidden="true" />
  }
  if (name === 'conversation') {
    return <SemiConversation size="inherit" style={{ fontSize: size }} className={className} aria-hidden="true" />
  }
  if (name === 'recent') {
    return <SemiRecent size="inherit" style={{ fontSize: size }} className={className} aria-hidden="true" />
  }
  if (name === 'home') {
    return <SemiHome size="inherit" style={{ fontSize: size }} className={className} aria-hidden="true" />
  }
  if (name === 'ppt-workbench') return <PptMark size={size} className={className} />
  if (name === 'undo') {
    return <SemiUndo size="inherit" style={{ fontSize: size }} className={className} aria-hidden="true" />
  }
  if (name === 'redo') {
    return <SemiRedo size="inherit" style={{ fontSize: size }} className={className} aria-hidden="true" />
  }
  if (name === 'drag-handle') {
    return <SemiHandle size="inherit" style={{ fontSize: size }} className={className} aria-hidden="true" />
  }
  if (name === 'bottom-panel') {
    return <SemiTerminal size="inherit" style={{ fontSize: size }} className={className} aria-hidden="true" />
  }
  if (name === 'terminal-menu') return <IconTerminalOutline16 size={size} className={className} />
  if (name === 'remote-host') return <IconCloudOutline16 size={size} className={className} />
  if (name === 'model-vision') {
    return <SemiImageStroked size="inherit" style={{ fontSize: size }} className={className} aria-hidden="true" />
  }
  if (name === 'model-fast' || name === 'model-fast-active') {
    const Glyph = name === 'model-fast-active' ? SemiBolt : SemiLightningStroked
    return <Glyph size="inherit" style={{ fontSize: size }} className={className} aria-hidden="true" />
  }
  if (name === 'model-reset') {
    return (
      <span aria-hidden="true" className={className} style={{ display: 'inline-flex', transform: 'scaleX(-1)' }}>
        <IconRefreshOutline16 size={size} />
      </span>
    )
  }
  if (name === 'model-infinity') {
    return (
      <svg width={size} height={size} className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
        <path
          d="M12 12c-2-2.67-4-4-6-4a4 4 0 1 0 0 8c2 0 4-1.33 6-4Zm0 0c2 2.67 4 4 6 4a4 4 0 0 0 0-8c-2 0-4 1.33-6 4Z"
          stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"
        />
      </svg>
    )
  }
  if (name === 'favorite') {
    return <SemiHeartStroked size="inherit" style={{ fontSize: size }} className={className} aria-hidden="true" />
  }
  if (name === 'model-reasoning') return <IconThinkOutline16 size={size} className={className} />
  if (name === 'file') {
    return <SemiFile size="inherit" style={{ fontSize: size }} className={className} aria-hidden="true" />
  }
  if (name === 'file-slides') {
    return <SemiGallery size="inherit" style={{ fontSize: size }} className={className} aria-hidden="true" />
  }
  if (name === 'file-mindmap') {
    return <SemiBranch size="inherit" style={{ fontSize: size }} className={className} aria-hidden="true" />
  }
  if (name === 'file-flowchart') {
    return <SemiFlowChart size="inherit" style={{ fontSize: size }} className={className} aria-hidden="true" />
  }
  if (name === 'file-word' || name === 'file-excel') {
    const Glyph = name === 'file-word' ? SemiWord : SemiExcel
    return <Glyph size="inherit" style={{ fontSize: size }} className={className} aria-hidden="true" />
  }
  if (name === 'files') {
    return <SemiFolderOpen size="inherit" style={{ fontSize: size }} className={className} aria-hidden="true" />
  }
  if (name === 'file-other') {
    return <SemiInbox size="inherit" style={{ fontSize: size }} className={className} aria-hidden="true" />
  }
  if (name === 'notes') {
    return <SemiTextStroked size="inherit" style={{ fontSize: size }} className={className} aria-hidden="true" />
  }
  // Agent 浏览器里的页面指针：睁眼表示指针可见，闭眼表示已隐藏。
  if (name === 'pointer-shown') {
    return <SemiEyeOpenedStroked size="inherit" style={{ fontSize: size }} className={className} aria-hidden="true" />
  }
  if (name === 'pointer-hidden') {
    return <SemiEyeClosedStroked size="inherit" style={{ fontSize: size }} className={className} aria-hidden="true" />
  }
  if (name === 'open-window') {
    return <SemiExternalOpen size="inherit" style={{ fontSize: size }} className={className} aria-hidden="true" />
  }
  return (
    <SemiSidebar
      size="inherit"
      style={{ fontSize: size }}
      className={className}
      {...name === 'files-panel' ? { rotate: 180 } : {}}
      aria-hidden="true"
    />
  )
}
