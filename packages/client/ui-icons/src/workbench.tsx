/**
 * 工作台使用 dsh 0.4.0-rc.1 的 Regular 字形，保留各自的 viewBox 与非缩放线宽。
 * 来源 packages/client/ui-primitives/src/client/icons/artwork.ts，Copyright (c) 2026 DeepSeek，MIT（见根目录 LICENSE）。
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
}

/** 供工作台入口与标签复用的浏览器图标。 */
export const IconBrowserTab = workbenchIcons['browser-tab']
