import { Effect, Schedule } from 'effect'
import type { DrainOptions, OutboxReport, ReserveOutbox } from '@akariworks/reserve/worker'

type Drain = NonNullable<ReserveOutbox['drainOutbox']>
type Batch = Omit<DrainOptions, 'signal'>

export const poll = Effect.fn('reserve.outbox.poll')(function* (drain: Drain, batch: Batch) {
  const report = yield* Effect.callback<OutboxReport, unknown>((resume, signal) => {
    const settled = Promise.resolve().then(() => drain({ ...batch, signal })).then(
      result => resume(Effect.succeed(result)),
      cause => resume(Effect.fail(cause)),
    )
    // Effect aborts the signal before cleanup. Wait for Reserve to finish its lease.
    return Effect.promise(() => settled)
  })
  yield* Effect.annotateCurrentSpan({
    'outbox.delivered': report.delivered,
    'outbox.skipped': report.skipped,
    'outbox.failures': report.failures.length,
  })
  return report
})

export function worker(drain: Drain, batch: Batch, intervalMs: number) {
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 1) throw new RangeError('Invalid poll interval')
  // Only successful polls repeat. Reserve owns the durable retry schedule for each delivery.
  return poll(drain, batch).pipe(Effect.repeat(Schedule.spaced(intervalMs)))
}
