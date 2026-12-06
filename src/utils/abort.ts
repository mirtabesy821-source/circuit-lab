export const getAbortReason = (signal: AbortSignal): unknown =>
  'reason' in signal ? signal.reason : new DOMException('The operation was aborted.', 'AbortError')

export const throwIfAborted = (signal?: AbortSignal): void => {
  if (signal?.aborted) {
    throw getAbortReason(signal)
  }
}

export function requestDeadline(parent: AbortSignal | undefined, ms: number, error: () => Error) {
  throwIfAborted(parent)
  const controller = new AbortController()
  const onAbort = () => controller.abort(parent?.reason)
  parent?.addEventListener('abort', onAbort, { once: true })
  let timer: ReturnType<typeof setTimeout>
  const reset = () => {
    clearTimeout(timer)
    timer = setTimeout(() => controller.abort(error()), ms)
  }
  reset()
  return {
    signal: controller.signal,
    reset,
    dispose() {
      clearTimeout(timer)
      parent?.removeEventListener('abort', onAbort)
    },
  }
}

export async function withRequestTimeout<T>(
  parent: AbortSignal | undefined,
  ms: number,
  error: () => Error,
  run: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const deadline = requestDeadline(parent, ms, error)
  // 图片解码等浏览器操作无法立即取消，调用方仍须按时解除等待。
  let rejectAbort: (reason: unknown) => void
  const aborted = new Promise<never>((_, reject) => {
    rejectAbort = reject
  })
  const onAbort = () => rejectAbort(getAbortReason(deadline.signal))
  deadline.signal.addEventListener('abort', onAbort, { once: true })
  try {
    return await Promise.race([run(deadline.signal), aborted])
  } finally {
    deadline.signal.removeEventListener('abort', onAbort)
    deadline.dispose()
  }
}
