/** Bound the duration by the service minimum and the installation maximum. */
export function flexibleWindowProblem({
  config,
  end,
  service,
  start,
}: {
  config: { maxFlexibleDuration: number }
  end: Date
  service: { duration?: null | number }
  start: Date
}): null | string {
  if (Number.isNaN(end.getTime()) || Number.isNaN(start.getTime())) {
    return 'endTime is not a valid date'
  }
  if (end <= start) {
    return 'endTime must be after startTime'
  }
  const minutes = (end.getTime() - start.getTime()) / 60_000
  const min = service.duration ?? 0
  if (min > 0 && minutes < min) {
    return `endTime must be at least ${min} minutes after startTime`
  }
  if (minutes > config.maxFlexibleDuration) {
    return `Flexible bookings cannot exceed ${config.maxFlexibleDuration} minutes`
  }
  return null
}
