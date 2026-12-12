/** A single attempt. The persistent worker owns retries and lease recovery. */
export type DeliveryOutcome = 'delivered' | 'discard' | 'interrupted' | 'retry' | 'timeout'
export type DeliveryAttempt = {
  run: (signal: AbortSignal) => Promise<'discard' | void>
  signal?: AbortSignal
  timeoutMs: number
}
export type DeliveryRunner = (attempt: DeliveryAttempt) => Promise<DeliveryOutcome>

export const deliverWithPromise: DeliveryRunner = async ({ run, signal, timeoutMs }) => {
  if (signal?.aborted) {
    return 'interrupted'
  }
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const stop = () => controller.abort('interrupted')
  signal?.addEventListener('abort', stop, { once: true })
  try {
    const stopped = new Promise<DeliveryOutcome>((resolve) => {
      controller.signal.addEventListener(
        'abort',
        () => resolve(controller.signal.reason as DeliveryOutcome),
        { once: true },
      )
      timer = setTimeout(() => controller.abort('timeout'), timeoutMs)
    })
    const sent = Promise.resolve()
      .then(() => run(controller.signal))
      .then(
        (result): DeliveryOutcome => (result === 'discard' ? 'discard' : 'delivered'),
        (): DeliveryOutcome => 'retry',
      )
    return await Promise.race([sent, stopped])
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', stop)
  }
}
