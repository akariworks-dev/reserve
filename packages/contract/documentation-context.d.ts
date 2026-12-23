// Inputs supplied by the application or introduced in earlier guide sections.
// Keep Reserve APIs tied to the consumer entry points built by npm run check.
declare const createReserve: typeof import('@akariworks/reserve').createReserve
declare const reserve: ReturnType<typeof createReserve>
declare const storage: import('@akariworks/reserve').ReserveOptions['storage']
declare const settings: import('@akariworks/reserve').Settings
declare const plugins: import('@akariworks/reserve/extensions').ReservePlugin[]
declare const verifiedContext: import('@akariworks/reserve').RequestContext
declare const verifiedAdmin: Parameters<typeof reserve.forAdmin>[0]
declare const catalog: import('@akariworks/reserve/storage').Catalog
declare const validatedSchedules: import('@akariworks/reserve/storage').Schedule[]
declare const plan: import('@akariworks/reserve-contracts').BookingPlan
declare const input: { plan: typeof plan, key: string }
declare const command: { id: string, revision: number, key: string }
declare const calendarSnapshot: import('@akariworks/reserve').CalendarSnapshot
declare const roomsSnapshot: typeof calendarSnapshot, providers: (typeof calendarSnapshot)[]
declare const binding: { scope: string, code: string, bindingId: string, resource: string, maxAgeMs: number }
declare const webhooks: typeof import('@akariworks/reserve-webhooks').webhooks
declare const committedEvent: import('@akariworks/reserve/extensions').ReservationEvent
declare const pool: import('pg').Pool
declare const payload: import('payload').Payload
declare const createPayloadStorage: typeof import('@akariworks/reserve-payload').createPayloadStorage
declare const namespace: import('@akariworks/reserve-payload').Options
declare const authorizeReservation: Parameters<typeof import('@akariworks/reserve-payload').reservationPlugin>[0]['authorize']
declare function authorizeClinicMember(...args: unknown[]): typeof verifiedContext | null

declare const scope: string, principal: string, timezone: string, key: string, checkoutKey: string
declare const ownerId: string, joinKey: string, priority: number, useSQLite: boolean
declare const authorizeBooking: typeof authorizeReservation
declare function authorize(...args: unknown[]): Promise<{ tenantId: string, ownerId: string } | null>
declare const checkSeriesAccess: typeof authorize
declare const locationTimeZone: string
declare const organizationId: string, verifiedAccount: string, verifiedOwner: string
declare const canRepresentOwner: boolean, mayChangeDuration: boolean, customerAcceptsAnyDoctor: boolean
declare const range: { from: string, to: string }
declare const webhookURL: string, webhookSecret: string, signal: AbortSignal
declare const deliveryBudgetMs: number, logger: Pick<Console, 'info' | 'warn'>
declare function logDeliveryFailure(...args: unknown[]): void
declare function persistCheckout(...args: unknown[]): Promise<void>
declare function persistOrder(...args: unknown[]): Promise<void>
declare function reportCleanupPhase(phase: string): void
declare function reconcileOrder(context: typeof verifiedContext, key: string): Promise<unknown>

// The optional OpenTelemetry client is provided by the host.
declare module '@opentelemetry/api' {
  export const metrics: {
    getMeter(name: string): Parameters<typeof import('@akariworks/reserve/worker').createReserveMetrics>[0]
  }
}
