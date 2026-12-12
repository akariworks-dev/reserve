// --- Duration & Capacity models ---

export type DurationType = 'fixed' | 'flexible' | 'full-day'

export type CapacityMode = 'per-guest' | 'per-reservation'

// --- Configurable status machine ---

export type StatusMachineConfig = {
  blockingStatuses: string[]
  /** Status treated as "cancelled" — fires beforeBookingCancel/afterBookingCancel, the cancellation notice period, and the cancellationReason field. */
  cancelStatus: string
  /** Status treated as "confirmed" — fires beforeBookingConfirm/afterBookingConfirm. */
  confirmStatus: string
  defaultStatus: string
  statuses: string[]
  terminalStatuses: string[]
  transitions: Record<string, string[]>
}

export type DayOfWeek = 'fri' | 'mon' | 'sat' | 'sun' | 'thu' | 'tue' | 'wed'

export type ResolvedItem = {
  endTime: string
  /** True when this item was synthesised from the top-level resource/startTime. */
  fromParent?: boolean
  guestCount: number
  resource: number | string
  service?: number | string
  startTime: string
}
