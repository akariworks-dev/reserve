import { requireThat } from '@akariworks/reserve-contracts'
import { isEpochMs } from './units.js'

export function clockTime(value: number) {
  requireThat(isEpochMs(value), 'invalid_clock')
  return value
}
