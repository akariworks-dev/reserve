import type { CollectionConfig, Field, PayloadRequest } from 'payload'

import type { BookingCommand, ResourceID } from './contracts.js'
import type { BookingPolicy } from './domain/bookingPolicies.js'
import type { StatusMachineConfig } from './domain/model.js'
import type {ReservationTelemetry} from './integrations/telemetry.js'

export type BookingScope = {
  /** Stable, server-verified session identity required for guests. */
  guestSession?: string
  /** Stable host namespace, for example a store identifier. */
  scope: string
  /** Supplied by trusted host code when the reservation collection is tenant scoped. */
  tenant?: ResourceID | ResourceID[]
}

export type BookingCommandsConfig = {
  /** Called on every request, including replay. Return null to deny access. */
  authorize: (args: {
    booking: Readonly<BookingCommand>
    req: PayloadRequest
  }) => BookingScope | null | Promise<BookingScope | null>
  /** Private collection with a unique command index. */
  slug?: string
}

export type { CapacityMode, DayOfWeek, DurationType, StatusMachineConfig } from './domain/model.js'

export const DEFAULT_STATUS_MACHINE: StatusMachineConfig = {
  blockingStatuses: ['pending', 'confirmed'],
  cancelStatus: 'cancelled',
  confirmStatus: 'confirmed',
  defaultStatus: 'pending',
  statuses: ['pending', 'confirmed', 'completed', 'cancelled', 'no-show'],
  terminalStatuses: ['completed', 'cancelled', 'no-show'],
  transitions: {
    cancelled: [],
    completed: [],
    confirmed: ['completed', 'cancelled', 'no-show'],
    'no-show': [],
    pending: ['confirmed', 'cancelled'],
  },
}

// --- Reservation item (for multi-resource bookings, Phase 3) ---

export type ReservationItemConfig = {
  endTime?: string
  guestCount?: number
  resource: string
  service?: string
  startTime?: string
}

// --- Plugin hooks for external integrations ---

export type ReservationPluginHooks = {
  afterBookingCancel?: Array<
    (args: { doc: Record<string, unknown>; req: PayloadRequest }) => Promise<void> | void
  >
  afterBookingConfirm?: Array<
    (args: { doc: Record<string, unknown>; req: PayloadRequest }) => Promise<void> | void
  >
  afterBookingCreate?: Array<
    (args: { doc: Record<string, unknown>; req: PayloadRequest }) => Promise<void> | void
  >
  afterStatusChange?: Array<
    (args: {
      doc: Record<string, unknown>
      newStatus: string
      previousStatus: string
      req: PayloadRequest
    }) => Promise<void> | void
  >
  beforeBookingCancel?: Array<
    (args: {
      doc: Record<string, unknown>
      reason?: string
      req: PayloadRequest
    }) => Promise<void> | void
  >
  beforeBookingConfirm?: Array<
    (args: {
      doc: Record<string, unknown>
      newStatus: string
      req: PayloadRequest
    }) => Promise<void> | void
  >
  beforeBookingCreate?: Array<
    (args: {
      data: Record<string, unknown>
      req: PayloadRequest
    }) => Promise<Record<string, unknown>> | Record<string, unknown>
  >
}

// --- Resource owner mode ---

export type ResourceOwnerModeConfig = {
  /**
   * Roles that bypass ownership scoping (see all records, admin-only mutations).
   * Default `[]`, which FAILS CLOSED: with no admin roles nobody is an admin,
   * so reservation create/update/delete are refused for everyone. Set it.
   */
  adminRoles?: string[]
  /** Whether Services also get an owner field (default: false — Services are platform-managed) */
  ownedServices?: boolean
  /**
   * Collection the owner field relates to (where owners/staff live). Defaults to
   * `staffProvisioning.userCollection` when set, otherwise `slugs.customers`. Set
   * this when owners live in a different collection than your customers (e.g.
   * separate `users` and `customers` collections).
   */
  ownerCollection?: string
  /** Field name for the owner relationship on Resources (default: 'owner') */
  ownerField?: string
  /** User field holding the role that `adminRoles` is matched against (default: staffProvisioning.roleField or 'role') */
  roleField?: string
}

export type ResolvedResourceOwnerModeConfig = {
  adminRoles: string[]
  ownedServices: boolean
  ownerCollection?: string
  ownerField: string
  roleField: string
}

// --- Staff provisioning ---

export type StaffProvisioningConfig = {
  /** Stamp tenant / custom fields onto the provisioned Resource before create. */
  beforeCreate?: (args: {
    data: Record<string, unknown>
    req: PayloadRequest
    user: Record<string, unknown>
  }) => Promise<Record<string, unknown>> | Record<string, unknown>
  /** User field copied into Resource `name` (default 'name', falls back to email). */
  nameFrom?: string
  /** resourceType to stamp (default 'staff'). Must be a valid resourceType. */
  resourceType?: string
  /** Field on the user holding the role (default 'role'). */
  roleField?: string
  /** Role value(s) marking a user as staff. Required, non-empty. */
  staffRoles: string[]
  /** Auth collection holding staff users. Defaults to top-level `userCollection`. */
  userCollection?: string
}

export type ResolvedStaffProvisioningConfig = {
  beforeCreate?: StaffProvisioningConfig['beforeCreate']
  nameFrom: string
  resourceType: string
  roleField: string
  staffRoles: string[]
  userCollection: string
}

// --- Staff detection (userCollection mode) ---

/**
 * How to tell staff/admins from customers when both log in to the same auth
 * collection (`userCollection`). A user there is staff when ANY rule matches:
 * these `roles`, `isStaff`, `resourceOwnerMode.adminRoles` or
 * `staffProvisioning.staffRoles` — each list read from its own `roleField`.
 */
export type StaffConfig = {
  /** Custom test, for when the role is not a plain field value. */
  isStaff?: (user: Record<string, unknown>) => boolean
  /** User field holding the role — a string or an array of strings (default 'role'). */
  roleField?: string
  /** Role values that mark a user as staff. */
  roles?: string[]
}

export type ResolvedStaffConfig = {
  isStaff?: StaffConfig['isStaff']
  roleField: string
  roles: string[]
}

// --- Plugin configuration ---

/**
 * Per-collection override applied to a generated collection. `fields` is a
 * function receiving the plugin's default fields so you can append/reorder/
 * replace them; supplied `hooks` are merged with (not replacing) the plugin's;
 * `access` composes per operation; `slug` is ignored (use the `slugs` option).
 */
export type CollectionOverride = {
  fields?: (args: { defaultFields: Field[] }) => Field[]
} & Omit<Partial<CollectionConfig>, 'fields' | 'slug'>

/** One external busy interval returned by `getExternalBusy` (ISO date strings). */
export type ExternalBusyInterval = { end: string; label?: string; start: string }

export type ExternalBusyPolicy = {
  /** Ignore integration failures by default. Reject returns HTTP 503. */
  failureMode?: 'ignore' | 'reject'
  /** Require a snapshot with an ISO timestamp when configured. */
  maxAgeMs?: number
  timeoutMs?: number
}

/**
 * Return whole-resource busy intervals for [start, end). This can run under
 * a booking lock. Read a local snapshot and honor cancellation. Supply the
 * last successful sync time when the host sets externalBusyPolicy.maxAgeMs.
 */
export type GetExternalBusy = (args: {
  end: Date
  req: PayloadRequest
  resourceId: number | string
  signal?: AbortSignal
  start: Date
}) => Promise<{ intervals: ExternalBusyInterval[]; syncedAt: string } | ExternalBusyInterval[]>

export type OutboxConfig = { slug?: string }
export type ReservationVersioning = 'optional' | 'required'

export type ReservationPluginConfig = {
  /** Override access control per collection */
  access?: {
    customers?: CollectionConfig['access']
    reservations?: CollectionConfig['access']
    resources?: CollectionConfig['access']
    schedules?: CollectionConfig['access']
    services?: CollectionConfig['access']
  }
  /** Admin group name for all reservation collections */
  adminGroup?: string
  /** Allow bookings without a customer account by default (per-service override available) */
  allowGuestBooking?: boolean
  /** Opt in to POST /reserve/v2/book and its transactional command ledger. */
  bookingCommands?: BookingCommandsConfig
  /** Ordered vetoes for offers, holds, booking and rescheduling. */
  bookingPolicies?: readonly BookingPolicy[]
  /** Hours of notice required before cancellation */
  cancellationNoticePeriod?: number
  /** Per-collection overrides applied to the generated collections (issue #4) */
  collectionOverrides?: {
    customers?: CollectionOverride
    reservations?: CollectionOverride
    resources?: CollectionOverride
    schedules?: CollectionOverride
    services?: CollectionOverride
  }
  /** Emit info-level `reserve_debug` traces for slot generation and conflict detection (default false) */
  debug?: boolean
  /** Default buffer time in minutes between reservations */
  defaultBufferTime?: number
  /** Disable the plugin entirely */
  disabled?: boolean
  /**
   * Reject bookings against an inactive service or resource, and omit them from
   * availability. Default `true`. Set `false` to restore the previous behaviour
   * where `active` was advisory and only filtered in the admin UI.
   */
  enforceActive?: boolean
  /**
   * Reject a booking whose window falls outside the resource's schedule (or on an
   * exception day), or that starts in the past, when it is made by a PUBLIC actor —
   * an anonymous `/reserve/book` call or an authenticated customer, via the endpoint
   * or the collection REST API. Staff and Local API calls with no user are exempt,
   * so imports, seeds and walk-ins keep working. Default `true`.
   */
  enforceSchedule?: boolean
  /**
   * For PUBLIC actors (same definition as `enforceSchedule`) and slot holds: when
   * a resource lists `services`, a booking on it must use one of them. A resource
   * with an empty `services` list is unconstrained, and the pools a service names
   * in `requiredResources` are exempt. Default `true`.
   */
  enforceServiceMatch?: boolean
  /** Set a timeout, freshness check and failure policy for getExternalBusy. */
  externalBusyPolicy?: ExternalBusyPolicy
  /** @deprecated Use `collectionOverrides.reservations.fields` instead. Extra fields appended to Reservations. */
  extraReservationFields?: Field[]
  /** Resolve external busy intervals (calendar sync etc.) folded into availability + calendar display. */
  getExternalBusy?: GetExternalBusy
  /** Plugin hooks for external integrations */
  hooks?: ReservationPluginHooks
  /** Configurable leave/exception type vocabulary (default: vacation/sick/personal/closure/other) */
  leaveTypes?: string[]
  /**
   * Upper bound, in minutes, on the window of a `flexible`-duration booking or
   * slot hold (the service `duration` is the lower bound). Default 1440 (24h).
   * Without a bound one request could occupy a resource for decades.
   */
  maxFlexibleDuration?: number
  /**
   * Most `items[]` entries a PUBLIC actor may send in one booking (staff and
   * userless Local API calls are not limited). Default 10.
   */
  maxPublicItems?: number
  /** Tenant scoping for staff availability and customer lookup. Applied only when the scoped collection has the tenant field AND the tenant cookie is set. */
  multiTenant?: {
    /** Cookie written by the tenant-selector (default 'payload-tenant'). */
    cookieName?: string
    /** Tenant field name on scoped collections (default 'tenant'). */
    tenantField?: string
    /**
     * Field on the tenant document holding its IANA timezone (default 'timezone').
     * When set and the selected tenant has a valid value, the admin views resolve
     * day-boundaries in that tenant's zone instead of the global `timezone`.
     */
    timezoneField?: string
  }
  /** Persist minimal events in the reservation transaction for a separate worker. */
  outbox?: OutboxConfig
  /** Server-owned revision with optional or mandatory optimistic checks on update. */
  reservationVersioning?: ReservationVersioning
  /** Enable resource-owner multi-tenancy (opt-in) */
  resourceOwnerMode?: ResourceOwnerModeConfig
  /** Configurable resourceType vocabulary (default: staff/equipment/room) */
  resourceTypes?: string[]
  /**
   * Short-lived slot claims taken while a customer completes checkout.
   *
   * Opt-in: when absent, no holds collection is created and availability
   * behaviour is byte-identical to before. Enabling it makes unexpired holds
   * occupy their resource in every availability check.
   */
  slotHolds?: {
    enabled?: boolean
    /** Snapshot and claim the service's required resources for the same interval. */
    includeRequiredResources?: boolean
    /**
     * Ceiling on the unexpired holds one customer may have at once (default 5).
     * Counted for authenticated non-staff callers only — an anonymous caller
     * has no identity to count against, so this does nothing for them; see
     * `requireAuth`. `false` disables the cap.
     */
    maxActivePerCustomer?: false | number
    /** Allow one token for multiple services, windows and their required pools. */
    multiStage?: boolean
    /**
     * Refuse `/reserve/hold` to anonymous callers (401 `authentication_required`).
     * Default `false`: holds exist so a customer can claim a slot before an
     * account exists. Leaving it off means the endpoint must be rate-limited at
     * the edge — the plugin has no reliable client identity to throttle on.
     */
    requireAuth?: boolean
    /** Minutes a hold survives before it stops occupying its slot. Default 10. */
    ttlMinutes?: number
  }
  /** Override collection slugs */
  slugs?: {
    customers?: string
    /** Slug for the slot-holds collection (only created when `slotHolds.enabled`). */
    holds?: string
    media?: string
    reservations?: string
    resources?: string
    schedules?: string
    services?: string
  }
  /** Who counts as staff when staff and customers share `userCollection` (see StaffConfig) */
  staff?: StaffConfig
  /** Auto-provision a Resource from staff-role users (opt-in; requires resourceOwnerMode) */
  staffProvisioning?: StaffProvisioningConfig
  /** Configurable status machine (defaults to current behavior) */
  statusMachine?: Partial<StatusMachineConfig>
  telemetry?: ReservationTelemetry
  /** IANA business timezone governing schedules and day boundaries (default 'UTC') */
  timezone?: string
  /** Which existing auth collection to extend with customer fields */
  userCollection?: string
}

export type ResolvedReservationPluginConfig = {
  access: {
    customers?: CollectionConfig['access']
    reservations?: CollectionConfig['access']
    resources?: CollectionConfig['access']
    schedules?: CollectionConfig['access']
    services?: CollectionConfig['access']
  }
  adminGroup: string
  allowGuestBooking: boolean
  bookingCommands?: Required<BookingCommandsConfig>
  bookingPolicies: readonly BookingPolicy[]
  cancellationNoticePeriod: number
  collectionOverrides: {
    customers?: CollectionOverride
    reservations?: CollectionOverride
    resources?: CollectionOverride
    schedules?: CollectionOverride
    services?: CollectionOverride
  }
  debug: boolean
  defaultBufferTime: number
  disabled: boolean
  enforceActive: boolean
  enforceSchedule: boolean
  enforceServiceMatch: boolean
  externalBusyPolicy?: ExternalBusyPolicy
  extraReservationFields: Field[]
  getExternalBusy: GetExternalBusy | undefined
  /** Whether the media collection (`slugs.media`) exists — set by the plugin; gates the image upload fields. */
  hasMediaCollection: boolean
  /** Set by the plugin once Resources is built: does it still expose a
   *  top-level `services` relationship for the Services join to target? */
  hasResourceServicesField: boolean
  hooks: ReservationPluginHooks
  leaveTypes: string[]
  localized: boolean
  maxFlexibleDuration: number
  maxPublicItems: number
  multiTenant: {
    cookieName: string
    tenantField: string
    timezoneField: string
  }
  outbox?: Required<OutboxConfig>
  reservationVersioning?: ReservationVersioning
  resourceOwnerMode: ResolvedResourceOwnerModeConfig | undefined
  resourceTypes: string[]
  slotHolds: {
    enabled: boolean
    includeRequiredResources: boolean
    /** `Infinity` when the cap is disabled. */
    maxActivePerCustomer: number
    multiStage: boolean
    requireAuth: boolean
    ttlMinutes: number
  }
  slugs: {
    customers: string
    holds: string
    media: string
    reservations: string
    resources: string
    schedules: string
    services: string
  }
  staff: ResolvedStaffConfig | undefined
  staffProvisioning: ResolvedStaffProvisioningConfig | undefined
  statusMachine: StatusMachineConfig
  telemetry?: ReservationTelemetry
  timezone: string
  userCollection: string | undefined
}

export type ReservationStatus = 'cancelled' | 'completed' | 'confirmed' | 'no-show' | 'pending'

export type ScheduleType = 'manual' | 'recurring'

/** @deprecated Use DEFAULT_STATUS_MACHINE.transitions instead */
export const VALID_STATUS_TRANSITIONS: Record<ReservationStatus, ReservationStatus[]> =
  DEFAULT_STATUS_MACHINE.transitions as Record<ReservationStatus, ReservationStatus[]>
