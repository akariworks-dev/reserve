import type { DeliveryOutcome, DeliveryRunner } from '../../src/integrations/delivery.js'

import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'

/** One delivery only. The durable dispatcher owns all retries. */
export const deliverWithEffect: DeliveryRunner = async ({ run, signal, timeoutMs }) => {
  if (signal?.aborted) return 'interrupted'
  const attempt = Effect.tryPromise({
    try: (innerSignal) => run(innerSignal),
    catch: () => 'retry' as const,
  }).pipe(
    Effect.match({
      onFailure: (result): DeliveryOutcome => result,
      onSuccess: (result): DeliveryOutcome => (result === 'discard' ? 'discard' : 'delivered'),
    }),
    Effect.timeoutOption(timeoutMs),
  )
  try {
    const result = await Effect.runPromise(attempt, { signal })
    return Option.isSome(result) ? result.value : 'timeout'
  } catch (error) {
    if (signal?.aborted) return 'interrupted'
    throw error
  }
}
