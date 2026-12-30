/**
 * 工作台使用 dsh 0.4.0-rc.1 的 Regular 字形，保留各自的 viewBox 与非缩放线宽。
 * 来源包括 ui-primitives 的 artwork.ts、DockKit 的 TabPanel 和 ui-sidebar-right 的 SidebarRight。
 * Copyright (c) 2026 DeepSeek，MIT（见根目录 LICENSE）。
 */
import type { IconProps } from './props.ts'

export const workbenchIcons = {
  'browser-back': ({ size = 14, className }: IconProps) => (
    <svg width={size} height={size} viewBox="1 1 14 14" fill="none" strokeWidth="1" aria-hidden="true" className={className}>
      <path vectorEffect="non-scaling-stroke" d="M10 4L6.70711 7.29289C6.31658 7.68342 6.31658 8.31658 6.70711 8.70711L10 12" stroke="currentColor" />
    </svg>
  ),
  'browser-forward': ({ size = 14, className }: IconProps) => (
    <svg width={size} height={size} viewBox="1 1 14 14" fill="none" strokeWidth="1" aria-hidden="true" className={className}>
      <path vectorEffect="non-scaling-stroke" d="M6 12L9.29289 8.70711C9.68342 8.31658 9.68342 7.68342 9.29289 7.29289L6 4" stroke="currentColor" />
    </svg>
  ),
  'browser-reload': ({ size = 16, className }: IconProps) => (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" strokeWidth="1" aria-hidden="true" className={className}>
      <path vectorEffect="non-scaling-stroke" d="M14.5001 8C14.5 9.28552 14.1188 10.5422 13.4045 11.611C12.6903 12.6799 11.6752 13.5129 10.4875 14.0049C9.29982 14.4968 7.99295 14.6255 6.73212 14.3747C5.4713 14.124 4.31314 13.505 3.4041 12.596C2.49514 11.687 1.87614 10.5288 1.62537 9.26798C1.37459 8.00716 1.50331 6.70028 1.99525 5.51261C2.48719 4.32494 3.32025 3.30981 4.3891 2.59557C5.45795 1.88134 6.71458 1.50008 8.0001 1.5C9.9001 1.5 11.7001 2.3 13.0001 3.6L14.5001 5.1" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M14.4999 1.5V5.1H10.8999" stroke="currentColor" />
    </svg>
  ),
  'browser-go': ({ size = 16, className }: IconProps) => (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" strokeWidth="1" aria-hidden="true" className={className}>
      <path vectorEffect="non-scaling-stroke" d="M6.59961 9.40051C6.82779 9.6334 7.10015 9.81842 7.40074 9.94472C7.70132 10.071 8.02409 10.1361 8.35013 10.1361C8.67618 10.1361 8.99894 10.071 9.29953 9.94472C9.60011 9.81842 9.87247 9.6334 10.1007 9.40051L12.9015 6.59967C13.3658 6.13541 13.6266 5.50572 13.6266 4.84915C13.6266 4.19258 13.3658 3.56289 12.9015 3.09863C12.4372 2.63436 11.8075 2.37354 11.151 2.37354C10.4944 2.37354 9.86472 2.63436 9.40045 3.09863L9.05034 3.44873" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M9.40051 6.59959C9.17233 6.3667 8.89997 6.18169 8.59939 6.05538C8.2988 5.92907 7.97603 5.86401 7.64999 5.86401C7.32395 5.86401 7.00118 5.92907 6.70059 6.05538C6.40001 6.18169 6.12765 6.3667 5.89946 6.59959L3.09863 9.40043C2.63436 9.8647 2.37354 10.4944 2.37354 11.151C2.37354 11.8075 2.63436 12.4372 3.09863 12.9015C3.56289 13.3657 4.19258 13.6266 4.84915 13.6266C5.50572 13.6266 6.13541 13.3657 6.59967 12.9015L6.94978 12.5514" stroke="currentColor" />
    </svg>
  ),
  'browser-external': ({ size = 16, className }: IconProps) => (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" strokeWidth="1" aria-hidden="true" className={className}>
      <path d="M11.7256 2.77441C12.5538 2.77469 13.2256 3.44616 13.2256 4.27441V10.1416H12.2256V4.27441C12.2256 3.99844 12.0015 3.77469 11.7256 3.77441H5.7207V2.77441H11.7256Z" fill="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M2.77441 13.2255L12.3756 3.62427" stroke="currentColor" />
    </svg>
  ),
  'browser-pointer': ({ size = 16, className }: IconProps) => (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" strokeWidth="1" aria-hidden="true" className={className}>
      <path vectorEffect="non-scaling-stroke" d="M1.5 8C3.36 4.41 5.52 2.63 8 2.63C10.48 2.63 12.64 4.41 14.5 8C12.64 11.59 10.48 13.37 8 13.37C5.52 13.37 3.36 11.59 1.5 8Z" stroke="currentColor" />
      <circle vectorEffect="non-scaling-stroke" cx="8" cy="8" r="2.25" stroke="currentColor" />
    </svg>
  ),
  'browser-pointer-hidden': ({ size = 16, className }: IconProps) => (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" strokeWidth="1" aria-hidden="true" className={className}>
      <path vectorEffect="non-scaling-stroke" d="M2.25 2.25L13.75 13.75" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M6.35 3.03C6.88 2.76 7.42 2.63 8 2.63C10.48 2.63 12.64 4.41 14.5 8C13.75 9.48 12.95 10.6 12.08 11.36" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M10.28 12.81C9.54 13.19 8.78 13.37 8 13.37C5.52 13.37 3.36 11.59 1.5 8C2.26 6.49 3.08 5.36 3.97 4.6" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M6.55 6.55A2.05 2.05 0 0 0 9.45 9.45" stroke="currentColor" />
    </svg>
  ),
  'browser-download': ({ size = 16, className }: IconProps) => (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" strokeWidth="1" aria-hidden="true" className={className}>
      <path vectorEffect="non-scaling-stroke" d="M8 1.95317V10.0469" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M4.25 6.29688L8 10.0469L11.75 6.29688" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M1.5 10.0469V13.158C1.5 13.3937 1.60536 13.6198 1.79289 13.7865C1.98043 13.9532 2.23478 14.0469 2.5 14.0469H13.5C13.7652 14.0469 14.0196 13.9532 14.2071 13.7865C14.3946 13.6198 14.5 13.3937 14.5 13.158V10.0469" stroke="currentColor" />
    </svg>
  ),
  'browser-viewport': ({ size = 16, className }: IconProps) => (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" strokeWidth="1" aria-hidden="true" className={className}>
      <path vectorEffect="non-scaling-stroke" d="M3 2.5H13C13.8284 2.5 14.5 3.17157 14.5 4V12C14.5 12.8284 13.8284 13.5 13 13.5H3C2.17157 13.5 1.5 12.8284 1.5 12V4C1.5 3.17157 2.17157 2.5 3 2.5Z" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M1.5 6.5H14.5" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M3.5 4.5H6.5" stroke="currentColor" />
    </svg>
  ),
  'browser-rotate': ({ size = 16, className }: IconProps) => (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" strokeWidth="1"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
      <path stroke="currentColor" vectorEffect="non-scaling-stroke" d="M6.25 14H4a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 4 2h5.25a1.5 1.5 0 0 1 1.5 1.5V6M6 4h1.25" />
      <path stroke="currentColor" vectorEffect="non-scaling-stroke" d="M9.5 8.5h2a2.75 2.75 0 1 1 0 5.5H10M9.5 6.5l-2 2 2 2" />
    </svg>
  ),
  'browser-more': ({ size = 16, className }: IconProps) => (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" strokeWidth="1" aria-hidden="true" className={className}>
      <path d="M3 9C3.55228 9 4 8.55228 4 8C4 7.44772 3.55228 7 3 7C2.44772 7 2 7.44772 2 8C2 8.55228 2.44772 9 3 9Z" fill="currentColor" />
      <path d="M8 9C8.55228 9 9 8.55228 9 8C9 7.44772 8.55228 7 8 7C7.44772 7 7 7.44772 7 8C7 8.55228 7.44772 9 8 9Z" fill="currentColor" />
      <path d="M13 9C13.5523 9 14 8.55228 14 8C14 7.44772 13.5523 7 13 7C12.4477 7 12 7.44772 12 8C12 8.55228 12.4477 9 13 9Z" fill="currentColor" />
    </svg>
  ),
  'browser-tab': ({ size = 16, className }: IconProps) => (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" strokeWidth="1" aria-hidden="true" className={className}>
      <path vectorEffect="non-scaling-stroke" d="M4.9375 5.90295H11.0625" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M4.9375 9.02991H8.27841" stroke="currentColor" />
      <path d="M12.5 1.32617C13.3039 1.32617 14 1.95171 14 2.77637V13.2246C13.9996 14.0489 13.3036 14.6738 12.5 14.6738H3.5C2.69637 14.6738 2.00042 14.0489 2 13.2246V2.77637C2 1.95171 2.69613 1.32617 3.5 1.32617H12.5ZM3.5 2.32617C3.1993 2.32617 3 2.55186 3 2.77637V13.2246C3.00044 13.4489 3.19963 13.6738 3.5 13.6738H12.5C12.8004 13.6738 12.9996 13.4489 13 13.2246V2.77637C13 2.55186 12.8007 2.32617 12.5 2.32617H3.5Z" fill="currentColor" />
    </svg>
  ),
  'workbench-chevron': ({ size = 14, className }: IconProps) => (
    <svg width={size} height={size} viewBox="1 1 14 14" fill="none" strokeWidth="1" aria-hidden="true" className={className}>
      <path vectorEffect="non-scaling-stroke" d="M4 6L7.29289 9.29289C7.68342 9.68342 8.31658 9.68342 8.70711 9.29289L12 6" stroke="currentColor" />
    </svg>
  ),
  'workbench-close': ({ size = 16, className }: IconProps) => (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" strokeWidth="1" aria-hidden="true" className={className}>
      <path vectorEffect="non-scaling-stroke" d="M2.5 2.5L13.5 13.5" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M13.5 2.5L2.5 13.5" stroke="currentColor" />
    </svg>
  ),
  'workbench-tab-close': ({ size = 14, className }: IconProps) => (
    <svg width={size} height={size} viewBox="1 1 14 14" fill="none" strokeWidth="1" aria-hidden="true" className={className}>
      <path vectorEffect="non-scaling-stroke" d="M3.5 3.5L12.5 12.5M12.5 3.5L3.5 12.5" stroke="currentColor" />
    </svg>
  ),
  'terminal-tab': ({ size = 14, className }: IconProps) => (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" strokeWidth="1" aria-hidden="true" className={className}>
      <path vectorEffect="non-scaling-stroke" d="M2 3L7 8L2 13" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M9 13H14" stroke="currentColor" />
    </svg>
  ),
  'terminal-new': ({ size = 16, className }: IconProps) => (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" strokeWidth="1" aria-hidden="true" className={className}>
      <path vectorEffect="non-scaling-stroke" d="M8 2V14" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M2 8H14" stroke="currentColor" />
    </svg>
  ),
  'workbench-split': ({ size = 16, className }: IconProps) => (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" strokeWidth="1" aria-hidden="true" className={className}>
      <path d="M13.5 1.5H2.5C1.94772 1.5 1.5 1.94772 1.5 2.5V13.5C1.5 14.0523 1.94772 14.5 2.5 14.5H13.5C14.0523 14.5 14.5 14.0523 14.5 13.5V2.5C14.5 1.94772 14.0523 1.5 13.5 1.5Z" stroke="currentColor" />
      <path d="M8 1.5V14.5" stroke="currentColor" />
    </svg>
  ),
  'workbench-dock': ({ size = 16, className }: IconProps) => (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" strokeWidth="1" aria-hidden="true" className={className}>
      <path vectorEffect="non-scaling-stroke" d="M13.5 1.5H2.5C1.94772 1.5 1.5 1.94772 1.5 2.5V13.5C1.5 14.0523 1.94772 14.5 2.5 14.5H13.5C14.0523 14.5 14.5 14.0523 14.5 13.5V2.5C14.5 1.94772 14.0523 1.5 13.5 1.5Z" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M10.5 1.5V14.5" stroke="currentColor" />
    </svg>
  ),
  'workbench-globe': ({ size = 14, className }: IconProps) => (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" strokeWidth="1" aria-hidden="true" className={className}>
      <path vectorEffect="non-scaling-stroke" d="M7.99986 14.0887C11.3626 14.0887 14.0886 11.3627 14.0886 7.99998C14.0886 4.63727 11.3626 1.91125 7.99986 1.91125C4.63715 1.91125 1.91113 4.63727 1.91113 7.99998C1.91113 11.3627 4.63715 14.0887 7.99986 14.0887Z" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M2.34619 8H13.6538" stroke="currentColor" strokeLinecap="square" />
      <path vectorEffect="non-scaling-stroke" d="M7.99976 14.0889C9.23509 14.0889 10.1743 11.3629 10.1743 8.00006C10.1743 4.63739 9.23509 1.91138 7.99976 1.91138" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M7.99973 14.0889C6.76445 14.0889 5.8252 11.3629 5.8252 8.00006C5.8252 4.63739 6.76445 1.91138 7.99973 1.91138" stroke="currentColor" />
    </svg>
  ),
  'workbench-fullscreen': ({ size = 16, className }: IconProps) => (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" className={className}>
      <path d="M2.33203 10.4054V13.1681C2.33229 13.444 2.55605 13.6681 2.83203 13.6681H5.49512V14.6681H2.83203C2.00376 14.6681 1.33229 13.9963 1.33203 13.1681V10.4054H2.33203ZM14.6689 13.1681C14.6687 13.996 13.9968 14.6676 13.1689 14.6681H10.4951V13.6681H13.1689C13.4445 13.6676 13.6687 13.4437 13.6689 13.1681V10.4054H14.6689V13.1681ZM13.1689 1.33118C13.9969 1.33163 14.6688 2.00315 14.6689 2.83118V5.4054H13.6689V2.83118C13.6688 2.55544 13.4446 2.33162 13.1689 2.33118H10.4951V1.33118H13.1689ZM5.49512 2.33118H2.83203C2.55598 2.33118 2.33218 2.55516 2.33203 2.83118V5.4054H1.33203V2.83118C1.33218 2.00288 2.00369 1.33118 2.83203 1.33118H5.49512V2.33118Z" fill="currentColor" />
    </svg>
  ),
  'workbench-exit-fullscreen': ({ size = 16, className }: IconProps) => (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" className={className}>
      <path d="M9 2.5V6C9 6.26522 9.10536 6.51957 9.29289 6.70711C9.48043 6.89464 9.73478 7 10 7H13.5" stroke="currentColor" />
      <path d="M7 13.5V10C7 9.73478 6.89464 9.48043 6.70711 9.29289C6.51957 9.10536 6.26522 9 6 9H2.5" stroke="currentColor" />
    </svg>
  ),
  'workbench-compass': ({ size = 16, className }: IconProps) => (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" className={className}>
      <path d="M8 14C11.3137 14 14 11.3137 14 8C14 4.68629 11.3137 2 8 2C4.68629 2 2 4.68629 2 8C2 11.3137 4.68629 14 8 14Z" stroke="currentColor" />
      <path d="M10.6101 5.39014L8.99014 8.99014L5.39014 10.6101L7.01014 7.01014L10.6101 5.39014Z" fill="currentColor" />
    </svg>
  ),
}

/** 供工作台入口与标签复用的浏览器图标。 */
export const IconBrowserTab = workbenchIcons['browser-tab']

/** dsh 发布的右栏插件通过这些具名导出读取相同的工作台图标。 */
export const IconChevronLeftOutlineRegular = workbenchIcons['browser-back']
export const IconChevronRightOutlineRegular = workbenchIcons['browser-forward']
export const IconRefreshOutlineRegular = workbenchIcons['browser-reload']
export const IconRightUpOutlineRegular = workbenchIcons['browser-external']
export const IconLinkOutlineRegular = workbenchIcons['browser-go']
export const IconGlobeOutlineRegular = workbenchIcons['workbench-globe']
export const IconApiOutlineRegular = workbenchIcons['terminal-tab']
export const IconCloseOutlineRegular = workbenchIcons['workbench-close']
export const IconPlusOutlineRegular = workbenchIcons['terminal-new']
export const ICON_REGULAR_STROKE = 1
export const SHIELD_OUTLINE_PATH = 'M6.80132 2.14853C7.70663 1.80917 8.70422 1.80919 9.60952 2.14859L14.1296 3.84317V7.11961C14.1296 11.6089 10.7615 13.5975 8.20543 14.5779C5.64931 13.5975 2.28052 11.6089 2.28052 7.11961V3.84317L6.80132 2.14853Z'

/** dsh 右栏引导页使用的浏览器图标。
 * @param props 引导页给出的图标尺寸和样式。
 * @returns 装饰性图标。
 */
export function GuideArtworkBrowser({ size = 36, className }: IconProps) {
  return (
    <svg width={size} height={size} className={className} aria-hidden="true" viewBox="0 0 36 36" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path d="M17.9995 28.1465C23.6034 28.1465 28.1461 23.6038 28.1461 18C28.1461 12.3963 23.6034 7.85352 17.9995 7.85352C12.3958 7.85352 7.85303 12.3963 7.85303 18C7.85303 23.6038 12.3958 28.1465 17.9995 28.1465Z" stroke="#539CFA" strokeWidth="2" />
      <path d="M8.57764 18H27.4211" stroke="#539CFA" strokeWidth="2" strokeLinecap="square" />
      <path d="M17.999 28.1467C20.0576 28.1467 21.6228 23.6039 21.6228 18C21.6228 12.3963 20.0576 7.85352 17.999 7.85352" stroke="#539CFA" strokeWidth="2" />
      <path d="M17.9992 28.1467C15.9407 28.1467 14.3755 23.6039 14.3755 18C14.3755 12.3963 15.9407 7.85352 17.9992 7.85352" stroke="#539CFA" strokeWidth="2" />
    </svg>
  )
}

/** dsh 右栏引导页使用的文件图标。
 * @param props 引导页给出的图标尺寸和样式。
 * @returns 装饰性图标。
 */
export function GuideArtworkFiles({ size = 36, className }: IconProps) {
  return (
    <svg width={size} height={size} className={className} aria-hidden="true" viewBox="0 0 36 36" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path d="M10.7603 27.922H24.6817C26.3441 27.922 27.1753 27.922 27.8102 27.5984C28.3687 27.3139 28.8228 26.8598 29.1074 26.3012C29.4309 25.6663 29.4309 24.8351 29.4309 23.1727V15.4936" stroke="#FFCD78" strokeWidth="1.97886" />
      <path d="M13.1597 8.07812C13.4182 8.07818 13.6727 8.14336 13.8989 8.26855L16.7554 9.84961C16.9817 9.97485 17.2369 10.041 17.4956 10.041H26.106C26.9492 10.0412 27.6323 10.7251 27.6323 11.5684V24.5371C27.6323 25.3805 26.9483 26.0645 26.105 26.0645H8.09619C7.25281 26.0645 6.56884 25.3805 6.56885 24.5371V9.60449C6.56909 8.76133 7.25297 8.07812 8.09619 8.07812H13.1597ZM9.81592 14.5508V16.5293H24.3999V14.5508H9.81592Z" fill="#FFBC4D" />
    </svg>
  )
}

/** 官方右栏引导页的终端图标。
 * @param props 引导页给出的图标尺寸和样式。
 * @returns 装饰性终端图标。
 */
export const PluginArtworkTerminal = ({ size = 36, className }: IconProps) => (
  <svg width={size} height={size} className={className} viewBox="0 0 36 36" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M10 11L16.606 17.606C16.6841 17.6841 16.6841 17.8107 16.606 17.8888L10 24.4948" stroke="#679EFE" strokeWidth="3.5" />
    <path d="M20.1211 24.4946H26.8685" stroke="#679EFE" strokeWidth="3.5" />
  </svg>
)
