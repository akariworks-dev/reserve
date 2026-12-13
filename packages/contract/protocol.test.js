import assert from 'node:assert/strict'
import test from 'node:test'
import { operations } from '@akariworks/reserve-contracts'
import { createReserveClient } from '@akariworks/reserve-sdk'

// Independent of the registry shared by the SDK, engine and Payload.
const protocol = {
  'availability.findPlans': [200, 'steps range notBefore constraints limit excludeReservationId projection'],
  'availability.search': [
    200,
    'serviceId guestCount durationMinutes excludeReservationId range resources alternatives projection notBefore',
  ],
  'availability.check': [
    200,
    'serviceId guestCount durationMinutes excludeReservationId resourceIds startTime endTime',
  ],
  'availability.evaluate': [200, 'plan excludeReservationId'],
  'bookings.get': [200, 'id'],
  'bookings.create': [201, 'key plan autoAssign'],
  'bookings.confirm': [200, 'id revision key'],
  'bookings.cancel': [200, 'id revision key'],
  'bookings.previewReschedule': [200, 'id revision plan startTime'],
  'bookings.reschedule': [200, 'id revision key plan startTime'],
  'holds.create': [201, 'key plan autoAssign'],
  'holds.convert': [200, 'id revision key plan'],
  'holds.release': [200, 'id revision key'],
}

test('the 13 POST routes keep their success codes, input fields and SDK paths', async () => {
  assert.deepEqual(operations.map((r) => r.operation).sort(), Object.keys(protocol).sort())
  const fields = new Set(Object.values(protocol).flatMap(([, keys]) => keys.split(' ')))
  fields.add('principal')
  fields.add('scope')
  for (const { operation, path, success, validate } of operations) {
    const [group, method] = operation.split('.')
    const [status, keys] = protocol[operation]
    const expectedPath = '/reserve/' + group + '/' + method
    assert.equal(path, expectedPath)
    assert.equal(success, status, operation)
    // This layer checks field names only. Domain checks run after authorization.
    const allowed = keys.split(' ')
    const input = Object.fromEntries(allowed.map((field) => [field, null]))
    validate(input)
    for (const field of fields) {
      if (!allowed.includes(field))
        assert.throws(
          () => validate({ [field]: null }),
          { code: 'unknown_field', status: 400 },
          operation + ' ' + field,
        )
    }
    const sdk = createReserveClient({
      fetch: async (url, init) => {
        assert.equal(url, '/api' + expectedPath)
        assert.equal(init.method, 'POST')
        assert.deepEqual(JSON.parse(init.body), input)
        return Response.json({ operation }, { status })
      },
    })
    assert.deepEqual(await sdk[group][method](input), { operation })
  }
})
