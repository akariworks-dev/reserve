import type { Config, Payload, PayloadRequest } from 'payload'
import type { Waitlist, WaitlistOptions } from '@akariworks/reserve-waitlist/adapter'
import type { WaitlistApi } from '@akariworks/reserve-contracts/waitlist'
import type { Options } from './index.js'

import { ConfigurationError, assertRequestFields } from '@akariworks/reserve/adapter'
import { createWaitlistFactory, respond } from '@akariworks/reserve-waitlist/adapter'
import { ReservationError } from '@akariworks/reserve-contracts'
import { waitlistOperations } from '@akariworks/reserve-contracts/waitlist'
import { waitlistCollection } from './collections.js'
import { createPayloadStorage, routeStorage } from './storage.js'
import { waitlistJournal } from './waitlist-journal.js'

type Actor = { scope: string; principal: string; priority?: number } &
  Partial<Record<'policies' | 'grants' | 'timezone' | 'providers' | 'offering' | 'externalBusy', never>>
export type { Actor }

function bind(
  factory: ReturnType<typeof createWaitlistFactory>,
  scope: string,
  storage: ReturnType<typeof createPayloadStorage>,
) {
  return factory(scope, work => storage.transaction(async (tx, join) => {
    const rows = await tx.waitlist()
    return work(waitlistJournal(join(), rows))
  }))
}

function configure({ collectionPrefix, onTransaction, serialize, layout, readLocalOccupancy, ...queue }: Options & Omit<WaitlistOptions, 'scope'>) {
  return {
    settings: { collectionPrefix, onTransaction, serialize, layout, readLocalOccupancy },
    factory: createWaitlistFactory(queue),
  }
}

export function createPayloadWaitlist(payload: Payload, options: Options & WaitlistOptions): Waitlist {
  const { scope, ...config } = options
  const { settings, factory } = configure(config)
  return bind(factory, scope, createPayloadStorage(payload, { scope, ...settings }))
}

// Borrow only the transaction already active on this request. The host
// authorizes the owner, awaits each operation and rolls back on any error.
export function waitlistOwnerInTransaction(
  req: PayloadRequest,
  options: Options & Omit<WaitlistOptions, 'webhook'> & { owner: string },
): Pick<ReturnType<Waitlist['forOwner']>, 'get' | 'accept'> {
  const route = routeStorage(req)
  if (!route.joined) throw new ReservationError('transaction_lost', 503)
  const { scope, owner, ...config } = options
  const { settings, factory } = configure(config)
  const queue = bind(factory, scope, route.storage({ ...settings, scope }))
  const { get, accept } = queue.forOwner(owner)
  return { get, accept }
}

// Apply once alongside the existing booking or series plugin.
export function waitlistPlugin(options: Options & Omit<WaitlistOptions, 'scope'> & {
  authorizeWaitlist(req: PayloadRequest, operation: keyof WaitlistApi): Actor | null | Promise<Actor | null>
}): (config: Config) => Config {
  const { authorizeWaitlist, ...config } = options
  if (typeof authorizeWaitlist !== 'function') throw new TypeError('Expected authorizeWaitlist')
  const { settings, factory } = configure(config)
  return config => ({
    ...config,
    collections: [...(config.collections ?? []), waitlistCollection(settings.collectionPrefix)],
    endpoints: [...(config.endpoints ?? []), ...waitlistOperations.map(route => ({
      method: 'post' as const, path: route.path,
      handler(req: PayloadRequest) {
        const { joined, storage } = routeStorage(req)
        // respond checks the media type and maps an unreadable body to invalid_json.
        const request = { headers: req.headers, json: () => req.json?.() ?? Promise.reject(new SyntaxError()) }
        return respond(request, route, async () => {
          const actor = await authorizeWaitlist(req, route.name)
          if (!actor) return null
          assertRequestFields(actor)
          // Use one authorization result for the owner check, queue and storage.
          const { scope, principal, priority } = actor
          const owner = 'owner' in actor ? actor.owner : undefined
          if (owner !== undefined && owner !== principal) return null
          for (const key of ['policies', 'grants', 'timezone', 'providers', 'offering', 'externalBusy']) {
            if (key in actor) throw new ConfigurationError('unknown_field', key)
          }
          return bind(factory, scope, storage({ ...settings, scope })).forOwner(principal, priority)
        }, joined)
      },
    }))],
  })
}
