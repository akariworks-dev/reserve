export const timezone = 'Europe/Warsaw'
export const date = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone })
export const label = new Intl.DateTimeFormat('pl-PL', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  timeZone: timezone,
})
export const time = new Intl.DateTimeFormat('pl-PL', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: timezone,
})
