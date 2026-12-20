/**
 * Add minutes to a date and return a new Date.
 */
export function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60_000)
}

export type Interval = { start: Date; end: Date }

// Resource days are already merged and sorted. Once a window ends it
// cannot overlap any later window on the opposite side.
export function intersectIntervals(a: Interval[], b: Interval[]): Interval[] {
  const out: Interval[] = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    const x = a[i]
    const y = b[j]
    const start = x.start > y.start ? x.start : y.start
    const end = x.end < y.end ? x.end : y.end
    if (start < end) out.push({ start, end })
    if (x.end <= y.end) i++
    if (y.end <= x.end) j++
  }
  return out
}
