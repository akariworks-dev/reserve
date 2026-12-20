import type { NormalizedStep, DefinitionRef, Receipt } from '@akariworks/reserve-contracts'
import { configure } from './plugins.js'

export { ConfigurationError } from './configuration.js'
export { PermanentDeliveryError } from './retry.js'
export { ownerQuota, cancellationWindow, rescheduleWindow, requireCalendar } from './constraints.js'

export type CalendarRequirement = Readonly<{ code: string; maxAgeMs: number }>
export type Constraints = {
  maxActivePerOwner?: number
  cancellationNoticeMinutes?: number
  rescheduleNoticeMinutes?: number
  requiredCalendars?: readonly CalendarRequirement[]
}

export type PolicyStep = Readonly<
  Omit<NormalizedStep, 'resourceIds'> & {
    resourceIds: readonly string[]
  }
>
export type PolicyAllocation = Readonly<{
  service: string
  resource: string
  startTime: string
  endTime: string
  guestCount: number
  blockedStart: number
  blockedEnd: number
  stepId?: string
  role?: string
  required?: boolean
  units: number
}>
export type BookingContext = Readonly<{
  steps: readonly PolicyStep[]
  allocations: readonly PolicyAllocation[]
  nowMs: number
  timeZone: string
}>
export type BookingPolicy = Readonly<{
  /** Unique policy code matching `^[a-z][a-z0-9_]{0,63}$`, for example `group_size`. */
  code: string
  /** Pure group qualification. Checked before planning and again on full plans. */
  allowsSelection?: (
    selection: Readonly<{
      index: number
      serviceId: string
      resourceIds: readonly string[]
    }>,
  ) => boolean
  /** Exclusive conversion cutoff for a newly held plan, in epoch milliseconds. */
  holdUntil?: (firstStartMs: number) => number
  allows: (context: BookingContext) => boolean
}>

export type Transition = 'confirm' | 'cancel' | 'release' | 'reschedule' | 'convert'
export type TransitionContext = Readonly<{
  action: Transition
  nowMs: number
  claim: Readonly<
    Receipt & {
      actor: string
      lines: readonly PolicyAllocation[]
      plan?: Readonly<{ steps: readonly PolicyStep[]; definition?: Readonly<DefinitionRef> }>
      bindings?: readonly Readonly<{ key: string; stepId: string }>[]
    }
  >
  proposed: Readonly<
    Pick<Receipt, 'status' | 'expiresAt'> & {
      lines: readonly PolicyAllocation[]
    }
  >
}>
export type TransitionPolicy = (context: TransitionContext) => boolean
export type TransitionRule = Readonly<{
  /** Unique policy code matching `^[a-z][a-z0-9_]{0,63}$`, for example `group_size`. */
  code: string
  actions?: readonly Transition[]
  allows: TransitionPolicy
}>

export type ReservationEvent = Receipt & {
  principal: string
  eventId: string
  action: string
  occurredAt: number
}
export type DeliveryContext = Readonly<{
  scope: string
  signal?: AbortSignal
  deliveryId: string
}>
export type EventConsumer = {
  name: string
  deliver(event: Readonly<ReservationEvent>, context: DeliveryContext): Promise<void> | void
}

export interface ReservePlugin {
  name: string
  constraints?: Constraints
  policies?: readonly BookingPolicy[]
  transitionPolicies?: readonly (TransitionPolicy | TransitionRule)[]
  consumers?: readonly EventConsumer[]
}

/** Validate one plugin now. The host checks collisions across plugins at registration. */
export function definePlugin(plugin: ReservePlugin): ReservePlugin {
  configure({ plugins: [plugin] })
  return plugin
}
