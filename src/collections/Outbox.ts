import type { CollectionConfig } from 'payload'

export function createOutboxCollection(slug: string): CollectionConfig {
  const deny = () => false
  return {
    slug,
    access: { create: deny, delete: deny, read: deny, update: deny },
    admin: { hidden: true },
    fields: [
      { name: 'eventId', type: 'text', required: true, unique: true },
      { name: 'event', type: 'json', required: true },
      { name: 'reservationId', type: 'text', index: true, required: true },
      { name: 'revision', type: 'number' },
      { name: 'state', type: 'text', index: true, required: true },
      { name: 'availableAt', type: 'date', index: true, required: true },
      { name: 'attempts', type: 'number', required: true },
      { name: 'lease', type: 'text' },
      { name: 'writeLock', type: 'text' },
    ],
    graphQL: false,
  }
}
