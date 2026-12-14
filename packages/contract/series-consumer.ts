import { createSeriesClient, type SeriesInput } from '@akariworks/reserve-sdk/series'
import { createSeriesHandler, type SeriesContext, createSeries } from '@akariworks/reserve-recurrence'

export function serve(ctx: SeriesContext) {
  return createSeriesHandler({ resolveContext: async () => ctx })
}

export async function visit(input: SeriesInput, ctx: SeriesContext, signal: AbortSignal) {
  const client = createSeriesClient()
  const { seriesId } = await createSeries(ctx, { ...input, key: 'course' })
  const { revision, occurrences } = await client.get({ seriesId }, signal)
  const { index, booking } = occurrences[0]
  await client.changeOccurrence({ seriesId, index, revision, bookingRevision: booking.revision,
    key: 'skip', action: 'cancel' })
  const move = await client.previewMove({ seriesId, shift: { time: '10:00' } })
  if (move.available) await client.reschedule({ ...move.command, key: 'move' })
  const cancel = await client.previewCancellation({ seriesId })
  if (cancel.command.targets.length) await client.cancel({ ...cancel.command, key: 'stop' })
  // @ts-expect-error The authenticated actor must never come from the HTTP body.
  await client.get({ seriesId, actor: 'someone' })
  // @ts-expect-error A time-only reschedule requires a new start.
  await client.changeOccurrence({ seriesId, index, revision, bookingRevision: 1, key: 'x', action: 'reschedule' })
}
