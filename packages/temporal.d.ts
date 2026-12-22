// Private build declarations for the subset of native Temporal used with TypeScript 5.9.
// No Temporal types cross a package boundary.
declare namespace Temporal {
  interface PlainDate {
    readonly dayOfWeek: number
    add(duration: { days: number }): PlainDate
    toPlainDateTime(time: PlainTime): PlainDateTime
  }
  interface PlainTime { readonly minute: number }
  interface PlainDateTime {
    equals(other: PlainDateTime): boolean
    toZonedDateTime(zone: string, options?: { disambiguation: 'earlier' | 'later' }): ZonedDateTime
  }
  interface Instant {
    toZonedDateTimeISO(zone: string): ZonedDateTime
    toString(options: { fractionalSecondDigits: 3 }): string
  }
  interface ZonedDateTime {
    readonly hour: number
    readonly epochMilliseconds: number
    readonly offsetNanoseconds: number
    toPlainDate(): PlainDate
    toPlainDateTime(): PlainDateTime
    toInstant(): Instant
  }
  const PlainDate: { from(value: string): PlainDate }
  const PlainTime: { from(value: string): PlainTime }
  const PlainDateTime: { from(value: string): PlainDateTime }
  const Instant: { fromEpochMilliseconds(value: number): Instant }
}
