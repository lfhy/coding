import type { TargetSessions } from './capture-cdp.ts'

/** 面板要求的目标视口：CSS 宽高与设备像素比共同决定采集画面的清晰度。 */
export interface PanelViewport {
  width: number
  height: number
  /** 面板所在显示器的设备像素比；HiDPI 按 2 采集，画面才不会被放大后发虚。 */
  pixelRatio: number
  /** 预览需要移动端语义时启用；普通面板采集始终为 false。 */
  mobile?: boolean
}

/** 设备像素比按浮点比较，避免 1.5、1.25 这类比例的抖动反复重建视口。 */
function samePixelRatio(left: number, right: number): boolean {
  return Math.abs(left - right) < 0.01
}

/** 在页面所在的持久采集会话上设置面板视口；关闭页面后的失败由调用方处理。 */
export async function matchPanelViewport(
  sessions: Pick<TargetSessions, 'call'>,
  targetId: string,
  desired: PanelViewport,
  measure: () => Promise<PanelViewport | null>,
): Promise<PanelViewport | null> {
  const current = await measure()
  if (current !== null && current.width === desired.width && current.height === desired.height
    && samePixelRatio(current.pixelRatio, desired.pixelRatio)) return current
  await sessions.call(targetId, 'Emulation.setDeviceMetricsOverride', {
    width: desired.width, height: desired.height, deviceScaleFactor: desired.pixelRatio, mobile: desired.mobile === true,
  })
  const actual = await measure()
  return actual !== null && actual.width === desired.width && actual.height === desired.height ? actual : null
}

/**
 * 预览退出后交还采集会话：先清除设备度量，再设置桌面语义的面板原尺寸。
 * @param sessions - 持有目标页面的持久采集会话。
 * @param targetId - 已核验归属的页面。
 * @param panel - 面板原始尺寸与像素比。
 * @param measure - 从页面读取实际尺寸的方法。
 * @returns 恢复后的面板视口，失败时为 null。
 */
export async function restorePanelViewport(
  sessions: Pick<TargetSessions, 'call'>,
  targetId: string,
  panel: PanelViewport,
  measure: () => Promise<PanelViewport | null>,
): Promise<PanelViewport | null> {
  await sessions.call(targetId, 'Emulation.clearDeviceMetricsOverride')
  return matchPanelViewport(sessions, targetId, panel, measure)
}
