import assert from 'node:assert/strict'
import test from 'node:test'
import { createSeriesHandler } from '@akariworks/reserve-recurrence'
import { createSeriesClient, ReserveApiError } from '@akariworks/reserve-sdk/series'
import { seriesOperations } from '@akariworks/reserve-contracts/series'

const root = 'https://clinic.test/v1'
const request = (name, body, type = 'application/json') => new Request(root + '/reserve/series/' + name,
  { method: 'POST', headers: { 'Content-Type': type }, body })

test('series routes enforce session, path, method and JSON before storage access', async () => {
  const handle = createSeriesHandler({ basePath: '/v1/', resolveContext: () => null })
  assert.equal((await handle(request('constructor', '{}'))).status, 404)
  assert.equal((await handle(new Request(root + '/reserve/series/get'))).status, 405)
  assert.equal((await handle(request('get', '{}', 'text/plain'))).status, 415)
  for (const { name } of seriesOperations) {
    const denied = await handle(request(name, '{}'))
    assert.equal(denied.status, 401)
    assert.equal(denied.headers.get('cache-control'), 'no-store')
  }
})

test('malformed inputs and caller-supplied identity fail before a database call', async () => {
  const handle = createSeriesHandler({ basePath: '/v1', resolveContext: () => ({}) })
  assert.equal((await handle(request('create', '{'))).status, 400)
  for (const { name } of seriesOperations) {
    for (const field of ['actor', 'scope', 'pool', 'providers', 'plugins']) {
      const response = await handle(request(name, JSON.stringify({ [field]: 'injected' })))
      assert.equal(response.status, 400)
      assert.deepEqual(await response.json(), { error: 'unknown_field' })
    }
  }
})

test('SDK forwards abort signal and never returns internal error details', async () => {
  const handle = createSeriesHandler({ basePath: '/v1', resolveContext() { throw Error('private data') } })
  const signal = new AbortController().signal
  const sdk = createSeriesClient({ baseURL: root + '/', fetch(url, init) {
    assert.equal(init.signal, signal)
    assert.equal(init.cache, 'no-store')
    return handle(new Request(url, init))
  } })
  assert.equal(Object.keys(sdk).length, 8)
  await assert.rejects(sdk.get({ seriesId: 'id' }, signal), error =>
    error instanceof ReserveApiError && error.status === 500 && error.message === 'internal_error')
})
