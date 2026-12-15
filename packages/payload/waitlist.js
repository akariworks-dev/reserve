import { bindWaitlist, respond } from '@akariworks/reserve-waitlist/adapter'
import { waitlistOperations } from '@akariworks/reserve-contracts/waitlist'
import { waitlistCollection } from './collections.js'
import { createPayloadStorage } from './storage.js'
import { waitlistJournal } from './waitlist-journal.js'

function bind(payload, options, req) {
  const storage = createPayloadStorage(payload, { ...options, req })
  return bindWaitlist(options, work => storage.transaction(async tx => {
    await tx.lockKey('waitlist', 'journal')
    const store = { ...tx, joined: true, transaction: callback => callback(tx) }
    return work(waitlistJournal(store, await tx.waitlist()))
  }))
}

export function createPayloadWaitlist(payload, options) {
  return bind(payload, options)
}

// Apply once alongside the existing booking or series plugin.
export function waitlistPlugin({ authorizeWaitlist, ...options }) {
  if (typeof authorizeWaitlist !== 'function') throw new TypeError('Expected authorizeWaitlist')
  return config => ({
    ...config,
    collections: [...(config.collections ?? []), waitlistCollection(options.collectionPrefix)],
    endpoints: [...(config.endpoints ?? []), ...waitlistOperations.map(route => ({
      method: 'post', path: route.path,
      handler(req) {
        const joined = req.transactionID != null
        return respond(req, route, async () => {
          const actor = await authorizeWaitlist(req, route.name)
          if (!actor || (actor.owner !== undefined && actor.owner !== actor.principal)) return null
          return bind(req.payload, { ...options, scope: actor.scope }, joined ? req : undefined)
            .forOwner(actor.principal, actor.priority)
        }, joined)
      },
    }))],
  })
}
