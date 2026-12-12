import type { CollectionConfig } from 'payload'

/** One unique claim per scope, actor, operation and client key. A row is
 * visible to other transactions only once its receipt is complete. */
export function createBookingCommandsCollection(slug: string): CollectionConfig {
  const deny = () => false
  return {
    slug,
    access: { create: deny, delete: deny, read: deny, update: deny },
    admin: { hidden: true },
    fields: [
      { name: 'keyDigest', type: 'text', required: true, unique: true },
      { name: 'intentDigest', type: 'text', required: true },
      { name: 'receipt', type: 'json' },
    ],
    graphQL: false,
  }
}
