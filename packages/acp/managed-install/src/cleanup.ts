/** 清理失败时保留操作原始错误，并允许调用方重试未完成的本地清理。 */
export class ArchiveCleanupError extends Error {
  readonly cleanupErrors: readonly unknown[]
  readonly retryCleanup: () => Promise<void>

  constructor(cause: unknown, errors: readonly unknown[], retryCleanup: () => Promise<void>) {
    super(cause instanceof Error ? cause.message : '发行包操作失败', { cause })
    this.name = 'ArchiveCleanupError'
    this.cleanupErrors = Object.freeze([...errors])
    this.retryCleanup = retryCleanup
  }
}

/**
 * 每项只在成功后完成；并发调用共享一次尝试，失败项可再次执行。
 * @param steps - 依序尝试的清理步骤。
 * @returns 可重复调用的清理函数；失败时以 AggregateError 包含所有步骤错误。
 */
export function retryableCleanup(steps: Array<() => Promise<void>>): () => Promise<void> {
  const completed = steps.map(() => false)
  let current: Promise<void> | undefined
  return () => {
    if (current) return current
    const attempt = (async () => {
      const errors: unknown[] = []
      for (const [index, step] of steps.entries()) {
        if (completed[index]) continue
        try {
          await step()
          completed[index] = true
        } catch (error) {
          errors.push(error)
        }
      }
      if (errors.length) throw new AggregateError(errors, '暂存清理失败')
    })()
    current = attempt.finally(() => { current = undefined })
    return current
  }
}

/**
 * 收集各清理项的错误，不丢失操作失败的原因。
 * @param cleanup - 要尝试的清理操作。
 * @param errors - 追加清理错误的数组。
 * @returns 清理尝试结束后兑现。
 */
export async function collectCleanup(cleanup: () => Promise<void>, errors: unknown[]): Promise<void> {
  try {
    await cleanup()
  } catch (error) {
    if (error instanceof AggregateError) errors.push(...error.errors as unknown[])
    else errors.push(error)
  }
}

/**
 * 在调用事件处理器时立即观察拒绝，避免异步取消产生未处理的拒绝。
 * @param cancel - 发起流取消的操作。
 * @returns 原始取消操作的结果。
 */
export function beginCancellation(cancel: () => Promise<void>): Promise<void> {
  let promise: Promise<void>
  try { promise = cancel() } catch (error) {
    promise = Promise.reject(error instanceof Error ? error : new Error('取消响应流失败', { cause: error }))
  }
  void promise.catch(() => {})
  return promise
}

/**
 * 等待网络取消最多一秒；超时不宣称底层网络已经停稳。
 * @param cancellation - 已经发起的取消操作。
 * @returns 取消成功后兑现；超时或取消失败时拒绝。
 */
export async function waitForCancellation(cancellation: Promise<void>): Promise<void> {
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      cancellation,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => { reject(new Error('响应流取消超过等待时限')) }, 1000)
      }),
    ])
  } finally {
    clearTimeout(timeout)
  }
}
