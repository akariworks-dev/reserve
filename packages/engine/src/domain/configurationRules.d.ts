import type { CalendarRequirement, Constraints } from '../extensions.js'
import type { Settings } from '../types.js'

type Checks<T> = { [K in keyof T]-?: (value: unknown) => boolean }
export const settings: Checks<Settings>
export const constraints: Checks<Constraints>
export const calendar: Checks<CalendarRequirement>
