const deny = () => false
const text = name => ({ name, type: 'text', required: true, index: true })
const json = () => ({ name: 'body', type: 'json', required: true })
function collection(slug, fields) {
  return {
    slug, admin: { hidden: true },
    access: { create: deny, read: deny, update: deny, delete: deny },
    fields: [text('scope'), ...fields],
  }
}
const identity = () => ({ ...text('identity'), unique: true })
export function reservationCollections() {
  return [
    ...['services', 'resources'].map(kind => collection('reserve-' + kind, [
      identity(), text('ref'), text('layout'), { name: 'bookingLock', type: 'text' }, json(),
    ])),
    collection('reserve-claims', [
      identity(), text('ref'), { name: 'low', type: 'number', index: true },
      { name: 'high', type: 'number', index: true }, json(),
    ]),
    collection('reserve-allocations', [
      text('claimRef'), text('resourceRef'),
      { name: 'low', type: 'number', required: true, index: true },
      { name: 'high', type: 'number', required: true, index: true },
      { name: 'expires', type: 'number' }, { name: 'units', type: 'number', required: true },
    ]),
    collection('reserve-commands', [identity(), json()]),
    collection('reserve-events', [identity(), json()]),
  ]
}
