type Busy = { start: string; end: string }
type Time = { dateTime: string; timeZone: 'UTC' }
type Event =
  | { status: 'free' }
  | { status: 'busy' | 'tentative' | 'oof' | 'workingElsewhere'; start: Time; end: Time }
type Schedule = { scheduleId: string; error?: unknown; scheduleItems: readonly Event[] }

export function graph(input: unknown): input is {
  error?: unknown
  '@odata.nextLink'?: unknown
  value: readonly Schedule[]
}
export function google(input: unknown): input is {
  error?: unknown
  timeMin: string
  timeMax: string
  calendars: Record<string, unknown>
}
export function googleCalendar(
  input: unknown,
): input is { errors?: readonly unknown[]; busy?: unknown }
export function freeBusy(input: unknown): input is readonly Busy[]
