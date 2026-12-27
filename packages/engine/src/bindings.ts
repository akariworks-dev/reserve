import { fields, id, requireThat } from '@akariworks/reserve-contracts'
import { createAdmin, importClaims } from './admin.js'
import { bindOperations } from './execution.js'
import { assertRequestFields } from './constraints.js'
import { compile } from './factory.js'
import { outboxManagement } from './outbox.js'
import type { BookingStorage, RequestContext, Reserve, ReserveOptions } from './types.js'

export function compileHost(config: Omit<ReserveOptions, 'storage'>) {
  const { request, series, clock, observe, bindDelivery, catalog, settings } = compile(config)
  function booking(storage: (scope: string) => BookingStorage, context: RequestContext) {
    requireThat(typeof storage === 'function', 'invalid_storage_factory')
    assertRequestFields(context)
    const { scope, principal, owner = principal, grants = {}, externalBusy } = context
    requireThat(externalBusy === undefined, 'use_calendar_snapshots')
    id(principal)
    id(owner)
    requireThat(grants !== null && (principal === owner || grants.actForOwner === true), 'forbidden', 403)
    id(scope)
    const options = request({ scope, principal, owner, grants }, context)
    return bindOperations(storage(scope), options, observe)
  }
  function bind(storage: ReserveOptions['storage']): Reserve {
    requireThat(typeof storage === 'function', 'invalid_storage_factory')
    return {
      outbox: {
        ...outboxManagement(storage, clock),
        ...bindDelivery?.(storage),
      },
      async importClaims(input) {
        requireThat(input?.grants?.importClaims === true, 'forbidden', 403)
        fields(input, ['scope', 'grants', 'claims', 'dryRun'])
        return importClaims(storage(id(input.scope)), {
          claims: input.claims,
          dryRun: input.dryRun,
          clock,
          pendingUntil: settings.pendingUntil,
          maxActivePerOwner: settings.maxActivePerOwner,
        })
      },
      forRequest: context => booking(storage, context),
      forAdmin({ scope, grants }) {
        requireThat(grants?.manageCatalog === true, 'forbidden', 403)
        return createAdmin(storage(id(scope)), {
          clock,
          offerings: catalog,
          maxFlexibleDuration: settings.maxFlexibleDuration,
        })
      },
    }
  }
  return { bind, booking, series }
}
