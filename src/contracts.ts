export type DayAvailability = {
  date: string
  shiftWindows: Array<{ end: string; start: string }>
  timeOff: Array<{ end: string; reason?: string; start: string; type?: string }>
}

export type Busy = Array<{ end: string; start: string; units: number }>

export type ResourceAvailability = {
  busy: Busy
  capacityMode: 'per-guest' | 'per-reservation'
  days: DayAvailability[]
  /** External busy intervals (calendar sync etc.) from getExternalBusy — display-only here; enforcement lives in checkAvailability. */
  external: Array<{ end: string; label?: string; start: string }>
  quantity: number
  /** Capacity of resources this resource's services also require (e.g. a chair pool). */
  requiredPools: Array<{ busy: Busy; quantity: number }>
  /** IANA zone the day windows were resolved in (selected tenant's zone, else global). */
  timeZone: string
}

export type EmptyReason =
  | 'all_slots_taken'
  | 'empty_intersection'
  | 'no_resource_ids'
  | 'no_windows'
  | 'past'
  | 'policy_denied'
  | 'resource_inactive'
  | 'service_inactive'
  | 'service_not_offered'
  | 'window_too_short'

export type ResourceID = number | string

export type ReservationStage = {
  endTime?: string
  guestCount?: number
  resource: ResourceID
  service: ResourceID
  startTime: string
}

export type HoldRequest = {
  items?: Array<{ resource: ResourceID } & Partial<ReservationStage>>
} & ReservationStage

/** Explicit fields supported by the versioned booking command. */
export type BookingCommand = {
  customer?: ResourceID
  guest?: { email?: string; name: string; phone?: string }
  holdToken?: string
  items?: Array<{ resource: ResourceID } & Partial<ReservationStage>>
  notes?: string
} & ReservationStage

/** Immutable result at creation time. No guest data, credentials or relations. */
export type BookingReceipt = {
  endTime: string
  id: ResourceID
  revision?: number
  startTime: string
  status: string
}

/** Version of the headless adapter contract, independent of npm and of
 * the existing /reserve/v2/book command URL. */
export const RESERVE_API_VERSION = 1

export type ReserveCapabilities = {
  apiVersion: typeof RESERVE_API_VERSION
  bookingCommands: boolean
  holds: {
    includeRequiredResources: boolean
    multiStage: boolean
    requireAuth: boolean
    ttlMinutes: number
  } | false
  maxPublicItems: number
  reservationsSlug: string
  reservationVersioning: 'optional' | 'required' | false
}
