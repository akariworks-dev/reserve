import type { BookingCommand, HoldRequest, ResourceID } from '../contracts.js'

import { isValidDayKey } from '../utilities/timezoneUtils.js'

type RecordInput = Record<string, unknown>

export class InvalidBookingCommand extends Error {}

function requireValid(value: unknown): asserts value {
  if (!value) {
    throw new InvalidBookingCommand('Invalid booking command')
  }
}

function fields(value: unknown, allowed: string[]): asserts value is RecordInput {
  requireValid(value && typeof value === 'object' && !Array.isArray(value))
  requireValid(Object.keys(value).every((key) => allowed.includes(key)))
}

function text(value: unknown, max: number): string {
  requireValid(typeof value === 'string' && value.trim() && value.length <= max)
  return value
}

function id(value: unknown): ResourceID {
  if (typeof value === 'number' && Number.isSafeInteger(value)) {
    return value
  }
  return text(value, 128)
}

function instant(value: unknown): string {
  const iso = text(value, 40)
  requireValid(
    /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:[0-5]\d)$/.test(
      iso,
    ),
  )
  requireValid(isValidDayKey(iso.slice(0, 10)) && Number.isFinite(Date.parse(iso)))
  return new Date(iso).toISOString()
}

function guests(value: unknown) {
  requireValid(typeof value === 'number' && Number.isSafeInteger(value) && value > 0)
  return value
}

const lineFields = ['resource', 'service', 'guestCount', 'startTime', 'endTime']

function line(value: RecordInput, parent?: HoldRequest): HoldRequest {
  return {
    ...(value.endTime !== undefined && { endTime: instant(value.endTime) }),
    guestCount:
      value.guestCount === undefined ? (parent?.guestCount ?? 1) : guests(value.guestCount),
    resource: id(value.resource),
    service: value.service === undefined && parent ? parent.service : id(value.service),
    startTime:
      value.startTime === undefined && parent ? parent.startTime : instant(value.startTime),
  }
}

/** Rebuild in a fixed order so JSON field order, equivalent offsets and
 * omitted defaults cannot change the intent digest. Item order is significant. */
export function decodeBookingCommand(value: unknown, maxItems: number): BookingCommand {
  fields(value, [...lineFields, 'guest', 'customer', 'items', 'holdToken', 'notes'])
  const booking: BookingCommand = line(value)
  if (value.customer !== undefined) {
    booking.customer = id(value.customer)
  }
  if (value.guest !== undefined) {
    const guest = value.guest
    fields(guest, ['name', 'phone', 'email'])
    booking.guest = {
      ...(guest.email !== undefined && { email: text(guest.email, 320) }),
      name: text(guest.name, 200),
      ...(guest.phone !== undefined && { phone: text(guest.phone, 50) }),
    }
  }
  if (value.items !== undefined) {
    requireValid(Array.isArray(value.items) && value.items.length <= maxItems)
    if (value.items.length) {
      booking.items = value.items.map((item) => {
        fields(item, lineFields)
        return line(item, booking)
      })
    }
  }
  if (value.holdToken !== undefined) {
    booking.holdToken = text(value.holdToken, 256)
  }
  if (value.notes !== undefined) {
    booking.notes = text(value.notes, 4096)
  }
  return booking
}

export function receiptFor(value: RecordInput) {
  // Project stored receipts on replay too. Never pass a raw record to a caller.
  return {
    id: id(value.id),
    endTime: instant(value.endTime),
    startTime: instant(value.startTime),
    ...(typeof value.revision === 'number' && { revision: value.revision }),
    status: text(value.status, 256),
  }
}
