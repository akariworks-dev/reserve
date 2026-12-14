export function withinWindow(startMs: number, nowMs: number, minimum: number, maximum?: number) {
  const minutes = (startMs - nowMs) / 60_000
  return minutes >= minimum && (maximum === undefined || minutes <= maximum)
}
