import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { operations } from '@akariworks/reserve-contracts'
import { seriesOperations } from '@akariworks/reserve-contracts/series'
import { waitlistOperations } from '@akariworks/reserve-contracts/waitlist'
import { createReserveClient } from '@akariworks/reserve-sdk'
import { createSeriesClient } from '@akariworks/reserve-sdk/series'
import { createWaitlistClient } from '@akariworks/reserve-sdk/waitlist'

test('REST guide covers each route and its SDK method and success status', async () => {
  const guide = readFileSync(new URL('../../docs/rest-api.md', import.meta.url), 'utf8')
  const routes = [...operations, ...seriesOperations, ...waitlistOperations]
  const calls = []
  const options = { fetch: async (url, init) => {
    calls.push([init.method, url])
    return Response.json({})
  } }
  const clients = {
    ...createReserveClient(options),
    series: createSeriesClient(options),
    waitlist: createWaitlistClient(options),
  }
  const rows = guide.matchAll(/^\| (\w+\/\w+) \| (\w+)\.(\w+) \| (\d+) \|$/gm)
  const documented = []
  for (const [, suffix, group, method, status] of rows) {
    await clients[group][method]({})
    const path = '/reserve/' + suffix
    assert.deepEqual(calls.splice(0), [['POST', '/api' + path]])
    documented.push([path, Number(status)])
  }
  assert.deepEqual(documented.sort(), routes.map(({ path, success }) => [path, success]).sort())
})
