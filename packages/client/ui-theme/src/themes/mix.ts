/**
 * 主题配色推导用的颜色工具：十六进制混色、亮度判断与对比色选择。
 *
 * 内置主题只记录上游给的关键色（画布两端、正文、品牌、气泡、代码底），
 * 其余中性阶与语义别名由 {@link mixHex} 在这些锚点之间插值得到，避免手工
 * 维护上百个色值。
 */

/** 把 `#RGB`／`#RRGGBB` 归一成 `#RRGGBB`；无法识别时返回 undefined。 */
export function normalizeHex(value: string): string | undefined {
  const text = value.trim()
  const short = /^#([0-9a-fA-F])([0-9a-fA-F])([0-9a-fA-F])$/.exec(text)
  if (short !== null) {
    const [, r = '', g = '', b = ''] = short
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase()
  }
  const full = /^#([0-9a-fA-F]{6})$/.exec(text)
  return full === null ? undefined : `#${(full[1] ?? '').toUpperCase()}`
}

/** 拆成三个 0–255 通道。 */
function channels(hex: string): [number, number, number] {
  const normalized = normalizeHex(hex)
  if (normalized === undefined) throw new Error(`"${hex}" is not a #RRGGBB color`)
  return [
    Number.parseInt(normalized.slice(1, 3), 16),
    Number.parseInt(normalized.slice(3, 5), 16),
    Number.parseInt(normalized.slice(5, 7), 16),
  ]
}

/** 三个通道拼回 `#RRGGBB`。 */
function toHex(rgb: readonly [number, number, number]): string {
  return `#${rgb.map(channel => Math.round(Math.max(0, Math.min(255, channel)))
    .toString(16).padStart(2, '0')).join('').toUpperCase()}`
}

/**
 * 在两个颜色之间线性插值。
 * @param from - 起点色（`t = 0`）。
 * @param to - 终点色（`t = 1`）。
 * @param t - 0–1 的插值位置；越界会被夹住。
 * @returns 插值后的 `#RRGGBB`。
 */
export function mixHex(from: string, to: string, t: number): string {
  const a = channels(from)
  const b = channels(to)
  const ratio = Math.max(0, Math.min(1, t))
  return toHex([
    a[0] + (b[0] - a[0]) * ratio,
    a[1] + (b[1] - a[1]) * ratio,
    a[2] + (b[2] - a[2]) * ratio,
  ])
}

/** 相对亮度（sRGB 近似），用于挑可读的正文色。 */
export function luminanceOf(hex: string): number {
  const [r, g, b] = channels(hex).map((channel) => {
    const value = channel / 255
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/**
 * 背景上可读的正文色：深底给浅字，浅底给深字。
 * @param background - 背景色。
 * @returns 深色或浅色的 `#RRGGBB`。
 */
export function readableOn(background: string): string {
  return luminanceOf(background) > 0.45 ? '#1B1D21' : '#F4F4F5'
}
