import type { NormalizedStep, DefinitionRef, Receipt } from '@akariworks/reserve-contracts'
import { configure } from './plugins.js'
import { configurationFields } from './configuration.js'
import { bookingWindowPolicy as windowPolicy } from './domain/bookingWindow.js'

export function bookingWindowPolicy(options: Parameters<typeof windowPolicy>[0]): BookingPolicy {
  configurationFields(options, 'bookingWindowPolicy', ['minimumNoticeMinutes', 'maximumAdvanceMinutes'])
  return windowPolicy(options)
}
export { ConfigurationError } from './configuration.js'
export { PermanentDeliveryError } from './retry.js'

// A final HTTP status settles delivery even if stream cancellation stalls or fails.
export async function discardResponseBody(response: Response) {
  try {
    await response.body?.cancel()
  } catch {
    // Cleanup cannot change the receiver's HTTP status.
  }
}

export type CalendarRequirement = Readonly<{ code: string; maxAgeMs: number }>
export type Constraints = {
  maxActivePerOwner?: number
  cancellationNoticeMinutes?: number
  rescheduleNoticeMinutes?: number
  requiredCalendars?: readonly CalendarRequirement[]
}

type IntentStep = Readonly<
  Omit<NormalizedStep, 'resourceIds'> & {
    resourceIds: readonly string[]
  }
>
// Resolved visit times exclude setup and cleanup buffers.
type VisitTimes = Readonly<{ startMs: number; endMs: number }>
export type PolicyStep = IntentStep & VisitTimes & Readonly<{ endTime: string }>
export type PolicyAllocation = VisitTimes & Readonly<{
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
  timeZone: string
  claim: Readonly<
    Receipt & {
      actor: string
      lines: readonly PolicyAllocation[]
      plan?: Readonly<{ steps: readonly IntentStep[]; definition?: Readonly<DefinitionRef> }>
      bindings?: readonly Readonly<{ key: string; stepId: string }>[]
    }
  >
  proposed: Readonly<
    Pick<Receipt, 'status' | 'expiresAt'> & {
      lines: readonly PolicyAllocation[]
    }
  >
}>
export type TransitionPolicy = Readonly<{
  /** Unique policy code matching `^[a-z][a-z0-9_]{0,63}$`, for example `group_size`. */
  code: string
  actions?: readonly Transition[]
  allows: (context: TransitionContext) => boolean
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

export interface PolicySet {
  booking?: readonly BookingPolicy[]
  transition?: readonly TransitionPolicy[]
}

export interface RuleSet {
  constraints?: Constraints
  policies?: PolicySet
}

export interface ReservePlugin extends RuleSet {
  name: string
  consumers?: readonly EventConsumer[]
}

/** Validate one plugin now. The host checks collisions across plugins at registration. */
export function definePlugin(plugin: ReservePlugin): ReservePlugin {
  configure({ plugins: [plugin] })
  return plugin
}
