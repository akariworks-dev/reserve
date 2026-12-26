import { ReservationError } from '@akariworks/reserve-contracts'

// Use the index in the original rule even after exclusions or a suffix edit.
export function withOccurrence<T>(error: T, occurrence?: number): T {
  if (error instanceof ReservationError && occurrence !== undefined) Object.assign(error, { occurrence })
  return error
}

export function occurrenceConflict(code: string, index: number | undefined) {
  return withOccurrence(new ReservationError(code, 409), index)
}
