import type { CollectionConfig, Field } from 'payload'
import type { Options } from './index.js'

const deny = () => false
const text = (name: string) => ({ name, type: 'text' as const, required: true, index: true })
const json = (): Field => ({ name: 'body', type: 'json', required: true })
function collection(slug: string, fields: Field[]): CollectionConfig {
  return {
    slug, admin: { hidden: true },
    access: { create: deny, read: deny, update: deny, delete: deny },
    fields: [text('scope'), ...fields],
  }
}
const identity = () => ({ ...text('identity'), unique: true })
export function collectionNames(prefix = 'reserve') {
  if (typeof prefix !== 'string' || prefix.length > 24 || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(prefix)) {
    throw new TypeError('Invalid reservation collection prefix')
  }
  return Object.fromEntries(['resources', 'services', 'claims', 'allocations', 'commands', 'events', 'deliveries', 'series', 'waitlist']
    .map(kind => [kind, prefix + '-' + kind]))
}

export function reservationCollections(options: Pick<Options, 'collectionPrefix'> = {}): CollectionConfig[] {
  const { collectionPrefix } = options
  const names = collectionNames(collectionPrefix)
  return [
    ...['services', 'resources'].map(kind => collection(names[kind], [
      identity(), text('ref'), text('layout'), { name: 'bookingLock', type: 'text' }, json(),
    ])),
    collection(names.claims, [
      identity(), text('ref'), { name: 'ownerRef', type: 'text', index: true }, { name: 'low', type: 'number', index: true },
      { name: 'high', type: 'number', index: true }, json(),
    ]),
    collection(names.allocations, [
      text('claimRef'), text('resourceRef'),
      { name: 'low', type: 'number', required: true, index: true },
      { name: 'high', type: 'number', required: true, index: true },
      { name: 'expires', type: 'number' }, { name: 'units', type: 'number', required: true },
    ]),
    collection(names.commands, [identity(), json()]),
    collection(names.events, [identity(), json()]),
    collection(names.deliveries, [
      identity(), json(),
      { name: 'consumerRef', type: 'text', index: true },
      { name: 'queueRef', type: 'text', index: true },
      { name: 'jobRevision', type: 'number', index: true },
      { name: 'dueAt', type: 'number', index: true },
    ]),
  ]
}

export function seriesCollection(options: Pick<Options, 'collectionPrefix'> = {}): CollectionConfig {
  return collection(collectionNames(options.collectionPrefix).series, [identity(), { ...text('ref'), unique: true }, json()])
}

export function waitlistCollection(prefix?: string) {
  return collection(collectionNames(prefix).waitlist, [
    identity(), text('kind'), json(),
    { name: 'queueRef', type: 'text', index: true },
    { name: 'priority', type: 'number', index: true },
    { name: 'joinedAt', type: 'number', index: true },
    { name: 'dueAt', type: 'number', index: true },
    { name: 'entryRef', type: 'text', index: true },
  ])
}
