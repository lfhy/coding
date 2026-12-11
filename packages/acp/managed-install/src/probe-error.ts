/** 探测进程组未能确认退出；调用方不得删除可能仍被占用的暂存或抢占锁。 */
export class ProbeStillRunningError extends Error {
  readonly processGroup: number | undefined

  constructor(processGroup: number | undefined, cause?: unknown) {
    super('无法确认探测进程组已退出，已保留探测目录', { cause })
    this.name = 'ProbeStillRunningError'
    this.processGroup = processGroup
  }
}
