import type { CollectionSlug, Config, Field, PayloadRequest } from 'payload'

import { flattenAllFields, getFieldByPath } from 'payload'
import { deepMergeSimple } from 'payload/shared'

import type { ReservationPluginConfig } from './types.js'

import { PolicyDenied, PolicyUnavailable } from './adapters/payload/bookingPolicies.js'
import { createBookingCommandsCollection } from './collections/BookingCommands.js'
import { createCustomersCollection } from './collections/Customers.js'
import { createHoldsCollection } from './collections/Holds.js'
import { createOutboxCollection } from './collections/Outbox.js'
import { createReservationsCollection } from './collections/Reservations.js'
import { createResourcesCollection } from './collections/Resources.js'
import { createSchedulesCollection } from './collections/Schedules.js'
import { createServicesCollection } from './collections/Services.js'
import { resolveConfig } from './defaults.js'
import { PolicyFailure } from './domain/bookingPolicies.js'
import { createBookingCommandEndpoint } from './endpoints/bookingCommand.js'
import { createCancelBookingEndpoint } from './endpoints/cancelBooking.js'
import { createCapabilitiesEndpoint } from './endpoints/capabilities.js'
import { createCheckAvailabilityEndpoint } from './endpoints/checkAvailability.js'
import { createBookingEndpoint } from './endpoints/createBooking.js'
import { createCustomerSearchEndpoint } from './endpoints/customerSearch.js'
import { createEffectiveTimezoneEndpoint } from './endpoints/effectiveTimezone.js'
import { createGetSlotsEndpoint } from './endpoints/getSlots.js'
import { createHoldSlotEndpoint } from './endpoints/holdSlot.js'
import { createReleaseSlotEndpoint } from './endpoints/releaseSlot.js'
import { createResourceAvailabilityEndpoint } from './endpoints/resourceAvailability.js'
import { provisionStaffResource } from './hooks/users/provisionStaffResource.js'
import { CalendarUnavailable } from './integrations/externalBusy.js'
import { measure } from './integrations/telemetry.js'
import { translations } from './translations/index.js'
import { applyCollectionOverride } from './utilities/collectionOverrides.js'
import { makeDisabledWriteAccess } from './utilities/ownerAccess.js'
import { collectionHasTenantField } from './utilities/tenantFilter.js'
import { ReservationTransactionRequired, supportsTransactions } from './utilities/transactionSupport.js'
import { hasStaffRule } from './utilities/userRoles.js'

/**
 * The array field `@payloadcms/plugin-multi-tenant` pushes onto the admin users
 * collection to hold a user's tenant memberships. Its own default
 * (`plugin-multi-tenant/dist/defaults.js`); consumers can rename it, which is
 * one of the blind spots the boot diagnostic's comment calls out.
 */
const MT_TENANTS_ARRAY_FIELD = 'tenants'

/** True if the collection has a top-level `array` field named `fieldName`. */
function collectionHasArrayField(
  collection: { fields?: unknown[] } | null | undefined,
  fieldName: string,
): boolean {
  if (!collection || !Array.isArray(collection.fields)) {
    return false
  }
  return collection.fields.some((f) => {
    if (typeof f !== 'object' || f === null) {
      return false
    }
    const field = f as { name?: string; type?: string }
    return field.name === fieldName && field.type === 'array'
  })
}

/**
 * All named field paths reachable from a field list, descending through
 * presentational containers (tabs, rows, collapsibles, unnamed groups) that
 * don't create their own data nesting — so dedup catches a field declared
 * inside one of them. Named groups/arrays DO nest data, so we don't recurse
 * into them (a `name` inside a named group is a different path).
 */
function collectFieldNames(fields: Field[]): Set<string> {
  const names = new Set<string>()
  const walk = (list: Field[]): void => {
    for (const field of list) {
      if ('name' in field && field.name) {
        names.add(field.name)
      } else if ('tabs' in field && Array.isArray(field.tabs)) {
        for (const tab of field.tabs) {
          if ('name' in tab && tab.name) {
            names.add(tab.name)
          } else if (Array.isArray(tab.fields)) {
            walk(tab.fields)
          }
        }
      } else if ('fields' in field && Array.isArray(field.fields)) {
        // row / collapsible / unnamed group
        walk(field.fields)
      }
    }
  }
  walk(fields)
  return names
}

export const payloadReserve =
  (pluginOptions: ReservationPluginConfig = {}) =>
  (config: Config): Config => {
    const resolved = resolveConfig(pluginOptions)

    // Detect localization from the Payload config
    if (config.localization) {
      resolved.localized = true
    }

    if (!config.collections) {
      config.collections = []
    }

    if (resolved.userCollection) {
      // Extend the existing auth collection with customer fields
      const targetCollection = config.collections.find(
        (col) => col.slug === resolved.userCollection,
      )

      if (!targetCollection) {
        // Fail loudly rather than silently skipping field injection and pointing
        // the customers slug at a collection that doesn't exist (review C2).
        throw new Error(
          `reservation-engine: userCollection "${resolved.userCollection}" was not found in config.collections. ` +
            `Define it before payloadReserve() runs, or correct the slug.`,
        )
      }

      {
        // Collect existing field names — descend into presentational containers
        // (tabs/rows/collapsibles/groups) so a field nested there isn't
        // re-injected at the top level (review C4).
        const existingFieldNames = collectFieldNames(targetCollection.fields)

        // Fields to inject if not already present. `name` is added so that
        // admin.useAsTitle: 'name' works out of the box on the extended user
        // collection (matches the v1.0.0 behaviour documented in README/SKILL).
        // It is NOT required — an existing users collection may have rows
        // without a name, and forcing required would fail their next update (C4).
        const fieldsToAdd: Field[] = [
          {
            name: 'name',
            type: 'text',
            maxLength: 200,
          },
          {
            name: 'phone',
            type: 'text',
            maxLength: 50,
          },
          {
            name: 'notes',
            type: 'textarea',
          },
          {
            name: 'bookings',
            type: 'join',
            collection: resolved.slugs.reservations as unknown as CollectionSlug,
            on: 'customer',
          },
        ]

        for (const field of fieldsToAdd) {
          const fieldName = 'name' in field ? field.name : undefined
          if (fieldName && !existingFieldNames.has(fieldName)) {
            targetCollection.fields.push(field)
          }
        }
      }

      // Point the customers slug at the user collection so other parts of the
      // plugin (endpoints, hooks) reference the correct collection
      resolved.slugs.customers = resolved.userCollection
    }

    // The slugs this plugin is about to register (Customers only in standalone mode)
    const slugsToRegister = [
      resolved.slugs.services,
      resolved.slugs.resources,
      resolved.slugs.schedules,
      resolved.slugs.reservations,
      ...(resolved.userCollection ? [] : [resolved.slugs.customers]),
    ]

    const outbox = resolved.outbox
    if (
      outbox &&
      (!outbox.slug.trim() ||
        [
          'reservation-customer-search',
          'reserve',
          resolved.bookingCommands?.slug,
          resolved.slugs.holds,
          ...slugsToRegister,
        ].includes(outbox.slug) ||
        config.collections.some((col) => col.slug === outbox.slug))
    ) {
      throw new Error('outbox.slug must be a distinct collection slug')
    }
    const commands = resolved.bookingCommands
    if (
      commands &&
      (!commands.slug ||
        [
          'reservation-customer-search',
          'reserve',
          resolved.slugs.holds,
          ...slugsToRegister,
        ].includes(commands.slug) ||
        config.collections.some((collection) => collection.slug === commands.slug))
    ) {
      throw new Error('bookingCommands.slug must be a distinct collection slug')
    }

    // C11: fail with a clear, actionable error on slug collision instead of
    // Payload's generic DuplicateCollection throw.
    for (const slug of slugsToRegister) {
      if (config.collections.some((col) => col.slug === slug)) {
        throw new Error(
          `reservation-engine: a collection with slug "${slug}" already exists. ` +
            `Override the plugin's slug via the \`slugs\` option.`,
        )
      }
    }
    // Payload's router treats the first path segment as a collection slug when
    // one matches, so a host collection named `reserve` (or
    // `reservation-customer-search`) silently 404s every plugin endpoint.
    for (const reserved of ['reserve', 'reservation-customer-search']) {
      if (config.collections.some((col) => col.slug === reserved)) {
        throw new Error(
          `reservation-engine: a collection with slug "${reserved}" would shadow the plugin's ` +
            `/api/${reserved}/* endpoints. Rename that collection.`,
        )
      }
    }

    // Image upload fields are added only when the media collection actually
    // exists, so installs without one don't hit an opaque init error (C8).
    resolved.hasMediaCollection = config.collections.some(
      (col) => col.slug === resolved.slugs.media,
    )

    const ov = resolved.collectionOverrides
    const resourcesCollection = applyCollectionOverride(
      createResourcesCollection(resolved),
      ov.resources,
    )
    // The join's `on: 'services'` only resolves when Payload's own
    // sanitizeJoinField can resolve it — mirror that resolution exactly
    // (flattenAllFields + getFieldByPath) rather than re-implementing the
    // traversal, so this can't drift from Payload's behavior on upgrade.
    // Unnamed containers (row/collapsible/unnamed group/unnamed tabs) are
    // hoisted by flattenAllFields and still resolve; only removal, renaming,
    // or nesting inside a NAMED group/tab breaks it — that's the case this
    // gate exists to catch instead of crashing init with InvalidFieldJoin.
    const resourceServicesTarget = getFieldByPath({
      // A throwaway copy: flattenAllFields caches by array identity even when
      // `cache` isn't passed, and sanitizeFields mutates-and-returns the same
      // array instance. Flattening resourcesCollection.fields directly would
      // seed that cache with a pre-sanitization snapshot under a key Payload's
      // own sanitizeJoinField (cache: true) could later be served from.
      fields: flattenAllFields({ fields: [...resourcesCollection.fields] }),
      path: 'services',
    })
    resolved.hasResourceServicesField =
      resourceServicesTarget !== null &&
      (resourceServicesTarget.field.type === 'relationship' ||
        resourceServicesTarget.field.type === 'upload')

    config.collections.push(
      applyCollectionOverride(createServicesCollection(resolved), ov.services),
      resourcesCollection,
      applyCollectionOverride(createSchedulesCollection(resolved), ov.schedules),
      applyCollectionOverride(
        createReservationsCollection(resolved),
        ov.reservations && {
          ...ov.reservations,
          // The collection runs transformations before its final validation.
          hooks: { ...ov.reservations.hooks, beforeChange: [] },
        },
      ),
      // The customers override applies only in standalone mode; in userCollection
      // mode the host owns that collection and can edit it directly.
      ...(resolved.userCollection
        ? []
        : [applyCollectionOverride(createCustomersCollection(resolved), ov.customers)]),
      // Only when slot holds are enabled — an install that never opts in gets no
      // extra collection and no schema change.
      ...(resolved.slotHolds.enabled ? [createHoldsCollection(resolved)] : []),
      ...(commands ? [createBookingCommandsCollection(commands.slug)] : []),
      ...(outbox ? [createOutboxCollection(outbox.slug)] : []),
    )

    // C3: collections are registered (above) even when disabled so the DB schema
    // stays stable; behavior (hooks, endpoints, admin, provisioning) is inert.
    if (resolved.disabled) {
      const lockedWrites = makeDisabledWriteAccess(resolved)
      for (const slug of slugsToRegister) {
        const col = config.collections.find((c) => c.slug === slug)
        if (col) {
          delete col.hooks
          // Hooks are what validate customer writes; with them gone, only staff
          // may write until the plugin is re-enabled. The customers collection
          // keeps its own (self-scoped) rules so customers can still log in
          // and edit their profile.
          if (slug !== resolved.slugs.customers) {
            col.access = { ...(col.access ?? {}), ...lockedWrites }
          }
        }
      }
      return config
    }

    // Boot diagnostics. ONE wrapper for all of them so a second condition can
    // never double-wrap onInit. Each check is evaluated at init, not here:
    // payloadReserve runs BEFORE multi-tenant, so at plugin time no tenant
    // field exists on anything yet.
    const hostOnInit = config.onInit
    config.onInit = async (payload) => {
      await hostOnInit?.(payload)
      try {
        // The Services `resources` join is omitted when a collectionOverrides.resources
        // override removed, renamed, or nested `services` inside a NAMED group/tab.
        // hasResourceServicesField is only ever false because of such an override —
        // the default Resources collection always carries the field — so this cannot
        // fire spuriously. Warn rather than throw: restructuring your own collection
        // is a supported customization, not invalid config.
        if (!resolved.hasResourceServicesField) {
          payload.logger.warn(
            `reservation-engine: the "${resolved.slugs.services}" collection's read-only "resources" join was skipped because "${resolved.slugs.resources}.services" is not a top-level relationship field. A collectionOverrides.resources override removed, renamed, or nested it inside a named group or tab.`,
          )
        }

        // Multi-tenant only scopes collections listed in ITS OWN `collections`
        // option, and stays silent about slugs you never listed. So a consumer
        // can enable multi-tenant, forget these collections, and get no signal
        // while every booking stays globally readable.
        //
        // Detecting "multi-tenant is enabled" is a HEURISTIC — the plugin
        // exposes nothing at init to check directly — so we look for two
        // independent traces of it and warn if EITHER shows up. Each covers the
        // other's blind spot:
        //   1. some collection carries a top-level `tenantField`. Misses the
        //      consumer who scoped ONLY this plugin's collections and forgot
        //      every one of them, leaving nothing else with the field.
        //   2. an auth collection carries multi-tenant's `tenants` membership
        //      array. Misses installs that set
        //      `tenantsArrayField.includeDefaultField: false` or renamed it.
        // Neither is exact, and the union can still fire on a config that
        // merely looks tenant-shaped — hence a warning, never a throw.
        const tenantField = resolved.multiTenant.tenantField
        const all = (payload.config.collections ?? []) as Array<{
          auth?: unknown
          fields?: unknown[]
          slug: string
        }>
        const scoped = all.filter((c) => collectionHasTenantField(c, tenantField))
        const hasMembershipArray = all.some(
          (c) => Boolean(c.auth) && collectionHasArrayField(c, MT_TENANTS_ARRAY_FIELD),
        )
        if (scoped.length > 0 || hasMembershipArray) {
          const candidates = [
            resolved.slugs.reservations,
            resolved.slugs.resources,
            resolved.slugs.schedules,
            resolved.slugs.services,
          ]
          // Standalone mode only. `customers` is then a plugin-generated auth
          // collection holding the PII that customer-search reads, so leaving it
          // unscoped leaks every tenant's customers — the case most worth
          // catching. Under `userCollection` that slug points at the HOST's auth
          // collection, which multi-tenant scopes via the `tenants` membership
          // array rather than a flat field, so checking it would always
          // false-positive.
          if (!resolved.userCollection) {
            candidates.push(resolved.slugs.customers)
          }
          // Only exists when slot holds are opted in. A hold row carries a
          // bearer `token`: unscoped, a tenant-A staff account with Local-API
          // reach (or any consumer code that reads holds) sees tenant B's
          // tokens, and a token is enough to release B's hold or book its slot.
          if (resolved.slotHolds.enabled) {
            candidates.push(resolved.slugs.holds)
          }
          const unscoped = candidates.filter((slug) => {
            const collection = all.find((c) => c.slug === slug)
            return collection && !collectionHasTenantField(collection, tenantField)
          })
          if (unscoped.length > 0) {
            payload.logger.warn(
              `reservation-engine: these collections are NOT tenant-scoped: ${unscoped.join(', ')}. This config looks like it enables multi-tenancy (another collection carries a "${tenantField}" field, or an auth collection carries a "${MT_TENANTS_ARRAY_FIELD}" membership array) — detection is a heuristic, so disregard this if you are not using multi-tenancy. Otherwise add these slugs to the multi-tenant plugin's "collections" option, or their documents stay readable across tenants.`,
            )
          }

          // createBooking's tenant-membership probe (callerMayUseTenant, in
          // src/utilities/tenantTimezone.ts) is a real membership check only
          // when the caller authenticates against the SAME collection
          // multi-tenant wraps as its admin/tenant-owning collection —
          // `withTenantAccess` only applies its membership constraint under
          // that condition. In standalone mode a customer authenticates
          // against `slugs.customers`, a collection multi-tenant never wraps,
          // so the probe's tenants-collection read passes for ANY tenant id
          // for a logged-in customer: this is detectable (unlike a host
          // setting multi-tenant's own `useTenantsCollectionAccess: false`,
          // which is not observable from here), so warn about it.
          if (!resolved.userCollection) {
            payload.logger.warn(
              `reservation-engine: in standalone mode (no "userCollection"), /reserve/book's tenant-membership check may not actually verify a logged-in customer's membership — customers authenticate against "${resolved.slugs.customers}", a collection multi-tenant never wraps, so its probe read passes for any tenant id. Detection is the same heuristic as the warning above (a top-level "${tenantField}" field is matched by NAME, not by type or relationship target, and the check cannot see whether "${resolved.slugs.customers}" is itself multi-tenant's admin/tenant-owning collection), so disregard this if you are not using multi-tenancy. Otherwise a malicious customer could supply an explicit foreign tenant: set "userCollection" to point at multi-tenant's own admin auth collection, or add your own tenant-membership check in front of /reserve/book.`,
            )
          }

          // userCollection mode: the host's auth collection is where customer PII
          // lives, and customerSearch reads it. Multi-tenant scopes it via the
          // `tenants` membership ARRAY, so the flat-field check above deliberately
          // skips it — but an install with neither the array nor the flat field is
          // genuinely unscoped and would otherwise get no signal whatsoever.
          if (resolved.userCollection) {
            const userCollection = all.find((c) => c.slug === resolved.slugs.customers)
            const scopedByArray =
              userCollection && collectionHasArrayField(userCollection, MT_TENANTS_ARRAY_FIELD)
            const scopedByField =
              userCollection && collectionHasTenantField(userCollection, tenantField)

            if (userCollection && !scopedByArray && !scopedByField) {
              // The remedy is NOT "add it to multi-tenant's collections option" —
              // confirmed against @payloadcms/plugin-multi-tenant's own source
              // (index.ts): it resolves ONE "admin users" collection (config.admin.user,
              // else the first auth-enabled collection) and pushes the tenants ARRAY
              // onto that one automatically; listing THAT SAME collection in
              // `collections` is actively rejected — multi-tenant logs its own
              // console.warn and skips tenant-field processing for it entirely. Only a
              // SEPARATE auth collection from the admin one can be scoped via
              // `collections` (it gets an ordinary flat tenant field there). This
              // plugin cannot tell which case applies from here, so the message
              // explains both rather than asserting the wrong one.
              payload.logger.warn(
                `reservation-engine: the "${resolved.slugs.customers}" collection backs userCollection mode and holds the customer PII that /api/reservation-customer-search reads, but it carries neither a "${tenantField}" field nor a "${MT_TENANTS_ARRAY_FIELD}" membership array. Detection is a heuristic, so disregard this if you are not using multi-tenancy, or if you renamed the tenants array field, or set "tenantsArrayField.includeDefaultField: false" — both are supported multi-tenant configurations this check cannot see. Otherwise: multi-tenant does NOT scope an auth collection by listing it in its "collections" option — it rejects that with its own warning and skips the collection entirely. If this is the collection multi-tenant treats as its admin/tenant-owning collection ("admin.user" in your Payload config, or your only auth-enabled collection), it needs the "${MT_TENANTS_ARRAY_FIELD}" array instead, which multi-tenant adds automatically unless disabled. Only a SEPARATE auth collection from that one belongs in the "collections" option, where it gets an ordinary "${tenantField}" field.`,
              )
            }
          }
        }

        // Keep startup and reads available during migrations. Each write
        // separately verifies the transaction on its own request.
        if (!resolved.disabled && !(await supportsTransactions(payload))) {
          payload.logger.warn(
            'reservation-engine: this database does not support transactions or the transaction probe failed. Reservation, hold and schedule writes require a transaction. Use a MongoDB replica set, transactional PostgreSQL or SQLite with transactionOptions: {}.',
          )
        }

        // D8: in userCollection mode staff and customers share one collection, so
        // only a configured rule tells them apart. With none, admins are
        // customers to every plugin check (status changes, schedule, notice).
        if (!resolved.disabled && resolved.userCollection && !hasStaffRule(resolved)) {
          payload.logger.warn(
            `reservation-engine: "userCollection" is set but no staff rule is configured, so every user of "${resolved.slugs.customers}" — admins included — is treated as a customer: they cannot change a reservation's status, are held to the schedule and the cancellation notice, bookings they make for someone else are reassigned to themselves, and the staff endpoints (customer search, resource availability) answer 403. Set "staff: { roleField, roles }" or "staff.isStaff" — see docs/configuration.md, "userCollection mode — telling staff from customers".`,
          )
        }

        // D6: userCollection mode keeps Payload's default access on Reservations
        // (`Boolean(user)` for read/update/delete) because staff and customers
        // share one collection there and, without configured roles, the plugin
        // cannot tell them apart — locking reads to `customer equals self` would
        // blank the admin calendar for every host without roles. Standalone mode
        // gets customer-scoped defaults (makeStandaloneReservationAccess); a
        // userCollection host that lets customers log in has to supply its own
        // `access.reservations`, or every user can read, rewrite and delete every
        // other user's reservation through /api/<reservations>. Warn when nothing
        // narrows `read` — a host whose users are all staff can ignore it.
        if (
          resolved.userCollection &&
          !resolved.resourceOwnerMode &&
          !resolved.access.reservations?.read
        ) {
          payload.logger.warn(
            `reservation-engine: "userCollection" is set but no "access.reservations" rule narrows reads, so every user of "${resolved.slugs.customers}" can read, update and delete every reservation through the collection REST API (Payload's default is any authenticated user). Fine if only staff can log in; if customers can, supply "access.reservations" that scopes non-staff users to "customer equals req.user.id" — see docs/configuration.md, "Access control for customers".`,
          )
        }
        // D6b: same gap on the catalog collections. In standalone mode their
        // writes are staff-only (makeStandaloneCatalogAccess); under
        // userCollection the plugin cannot tell staff from customers, so a host
        // whose customers log in there must close create/update/delete itself.
        if (resolved.userCollection && !resolved.resourceOwnerMode) {
          const openCatalog = (
            [
              ['services', resolved.access.services],
              ['resources', resolved.access.resources],
              ['schedules', resolved.access.schedules],
            ] as const
          )
            .filter(([, a]) => !a?.update || !a?.delete || !a?.create)
            .map(([name]) => name)
          if (openCatalog.length > 0) {
            payload.logger.warn(
              `reservation-engine: "userCollection" is set but ${openCatalog.join(', ')} have no create/update/delete rule in "access", so every user of "${resolved.slugs.customers}" can create, edit and delete them (deactivate a resource, rewrite buffers, post a years-long exception) through the collection REST API. Fine if only staff can log in; otherwise restrict those operations to staff — see docs/configuration.md, "Access control for customers".`,
            )
          }
        }
        // D7: an `access.reservations.create` that admits anonymous callers lets
        // an unauthenticated POST /api/<reservations> name ANY customer —
        // enforceCustomerOwnership only pins the customer when there is a
        // user, and the guest gate exits once a customer is present. Only
        // /reserve/book refuses that. Probe the rule with a userless request.
        const createRule = resolved.access.reservations?.create
        if (typeof createRule === 'function') {
          let anonymousCreate = false
          try {
            anonymousCreate =
              (await createRule({
                req: { payload, user: null } as unknown as PayloadRequest,
              })) === true
          } catch {
            // A rule that throws for a userless probe refuses anonymous callers.
          }
          if (anonymousCreate) {
            payload.logger.warn(
              `reservation-engine: "access.reservations.create" allows anonymous callers, so an unauthenticated POST /api/${resolved.slugs.reservations} can create a reservation on any customer's account. Public booking should go through POST /api/reserve/book, which refuses an anonymous "customer"; restrict the collection rule to authenticated users.`,
            )
          }
        }
      } catch {
        // A diagnostic must never break boot — that is the whole reason these
        // are warnings and not throws. The host onInit await stays OUTSIDE.
      }
    }

    // Register custom endpoints
    if (!config.endpoints) {
      config.endpoints = []
    }
    const reserveEndpoints = [
      createCapabilitiesEndpoint(resolved),
      createCancelBookingEndpoint(resolved),
      createCheckAvailabilityEndpoint(resolved),
      createBookingEndpoint(resolved),
      ...(commands ? [createBookingCommandEndpoint(resolved)] : []),
      createCustomerSearchEndpoint(resolved),
      createEffectiveTimezoneEndpoint(resolved),
      createGetSlotsEndpoint(resolved),
      createResourceAvailabilityEndpoint(resolved),
      // Only when slot holds are enabled — an install that never opts in gets
      // no new routes.
      ...(resolved.slotHolds.enabled
        ? [createHoldSlotEndpoint(resolved), createReleaseSlotEndpoint(resolved)]
        : []),
    ]
    for (const endpoint of reserveEndpoints) {
      config.endpoints.push({
        ...endpoint,
        handler: async (req) => {
          const done = measure(resolved.telemetry, endpoint.path)
          try {
            const response = await endpoint.handler(req)
            done(response.status)
            return response
          } catch (error) {
            if (error instanceof PolicyFailure || error instanceof PolicyUnavailable) {
              done(503)
              req.payload.logger.error({ msg: 'Booking policy failed', policy: error.policy })
              return Response.json({ error: 'policy_unavailable', retryable: false }, { status: 503 })
            }
            const status = (error as { status?: unknown } | null)?.status
            done(typeof status === 'number' ? status : 500)
            if (error instanceof PolicyDenied) {
              return Response.json(
                { error: 'policy_denied', policy: error.policy, retryable: false },
                { status: 422 },
              )
            }
            if (error instanceof ReservationTransactionRequired) {
              return Response.json({ error: 'transaction_required', retryable: false }, { status: 503 })
            }
            if (error instanceof CalendarUnavailable) {
              return Response.json(
                { error: 'calendar_unavailable', retryable: true },
                { status: 503 },
              )
            }
            throw error
          }
        },
      })
    }

    // Wire staff auto-provisioning onto the staff user collection
    if (resolved.staffProvisioning) {
      const staffUserSlug = resolved.staffProvisioning.userCollection
      const staffCollection = config.collections.find((col) => col.slug === staffUserSlug)
      if (!staffCollection) {
        throw new Error(
          `staffProvisioning.userCollection "${staffUserSlug}" was not found in config.collections`,
        )
      }
      staffCollection.hooks = {
        ...staffCollection.hooks,
        afterChange: [
          ...(staffCollection.hooks?.afterChange ?? []),
          provisionStaffResource(resolved),
        ],
      }
    }

    // Merge plugin translations (user translations take precedence)
    config.i18n = {
      ...(config.i18n ?? {}),
      translations: deepMergeSimple(
        translations,
        (config.i18n?.translations as Record<string, Record<string, unknown>>) ?? {},
      ),
    }

    return config
  }
