import type { Config, Payload, PayloadRequest } from 'payload'
import type { Waitlist, WaitlistOptions } from '@akariworks/reserve-waitlist/adapter'
import type { WaitlistApi } from '@akariworks/reserve-contracts/waitlist'
import type { Options } from './index.js'

import { joinedStorage, readJson } from './request.js'
import { bindWaitlist, respond } from '@akariworks/reserve-waitlist/adapter'
import { waitlistOperations } from '@akariworks/reserve-contracts/waitlist'
import { waitlistCollection } from './collections.js'
import { createPayloadStorage, routeStorage } from './storage.js'
import { waitlistJournal } from './waitlist-journal.js'

type Actor = { scope: string; principal: string; priority?: number }
export type { Actor }

function bind(storage: ReturnType<typeof createPayloadStorage>, options: WaitlistOptions) {
  return bindWaitlist(options, work => storage.transaction(async tx => {
    const rows = await tx.waitlist()
    return work(waitlistJournal(joinedStorage(tx), rows))
  }))
}

export function createPayloadWaitlist(payload: Payload, options: Options & WaitlistOptions): Waitlist {
  return bind(createPayloadStorage(payload, options), options)
}

// Apply once alongside the existing booking or series plugin.
export function waitlistPlugin(options: Options & Omit<WaitlistOptions, 'scope'> & {
  authorizeWaitlist(req: PayloadRequest, operation: keyof WaitlistApi): Actor | null | Promise<Actor | null>
}): (config: Config) => Config {
  const { authorizeWaitlist, ...settings } = options
  if (typeof authorizeWaitlist !== 'function') throw new TypeError('Expected authorizeWaitlist')
  return config => ({
    ...config,
    collections: [...(config.collections ?? []), waitlistCollection(settings.collectionPrefix)],
    endpoints: [...(config.endpoints ?? []), ...waitlistOperations.map(route => ({
      method: 'post' as const, path: route.path,
      handler(req: PayloadRequest) {
        const { joined, storage } = routeStorage(req)
        return respond({ headers: req.headers, json: () => readJson(req) }, route, async () => {
          const actor = await authorizeWaitlist(req, route.name)
          if (!actor || ('owner' in actor && actor.owner !== undefined && actor.owner !== actor.principal)) return null
          const options = { ...settings, scope: actor.scope }
          return bind(storage(options), options)
            .forOwner(actor.principal, actor.priority)
        }, joined)
      },
    }))],
  })
}
