/**
 * Add minutes to a date and return a new Date.
 */
export function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60_000)
}

/**
 * Intersect two lists of half-open [start, end) intervals.
 * Returns every non-empty overlap between an interval in `a` and one in `b`.
 * Fold over N lists to intersect more than two.
 */
export function intersectIntervals(
  a: Array<{ end: Date; start: Date }>,
  b: Array<{ end: Date; start: Date }>,
): Array<{ end: Date; start: Date }> {
  const out: Array<{ end: Date; start: Date }> = []
  for (const x of a) {
    for (const y of b) {
      const start = x.start > y.start ? x.start : y.start
      const end = x.end < y.end ? x.end : y.end
      if (start < end) {
        out.push({ end, start })
      }
    }
  }
  return out
}
