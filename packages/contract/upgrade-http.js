// Run trusted previous SDK installations against today's Payload HTTP handlers.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { operations } from '@akariworks/reserve-contracts'
import { createPayloadStorage } from '@akariworks/reserve-payload'
import { createReserveClient } from '@akariworks/reserve-sdk'
import { catalog } from './fixtures.js'
import { loopback } from './loopback.js'
import { exerciseOperations } from './operation-scenario.js'
import { pg, start } from './payload.js'

const previous = process.argv.slice(2)
assert.ok(previous.length, 'Pass trusted previous installations with previous Reserve SDK packages')
const payload = await start()
try {
  for (const dir of previous) {
    const name = existsSync(resolve(dir, 'node_modules/@akariworks/reserve-sdk/package.json')) ? '@akariworks/reserve-sdk' : '@reserve/sdk'
    const sdk = resolve(dir, 'node_modules', name)
    const pkg = JSON.parse(readFileSync(resolve(sdk, 'package.json'), 'utf8'))
    assert.equal(pkg.name, name)
    const old = await import(pathToFileURL(resolve(sdk, pkg.exports['.'].default)))
    assert.notEqual(old.createReserveClient, createReserveClient, 'Use a separate SDK installation')
    const scope = randomUUID()
    await createPayloadStorage(payload, { scope, serialize: !pg }).syncCatalog(catalog())
    await loopback(payload, scope, 'embedded', !pg, async (current, baseURL) => {
      const client = old.createReserveClient({ baseURL })
      const seen = new Set()
      let replays = 0
      await exerciseOperations(async (operation, input, action) => {
        const [group, method] = operation.split('.')
        const result = await client[group][method](input)
        if (action) {
          assert.deepEqual(await current[group][method](input), result)
          replays++
        }
        seen.add(operation)
        return result
      })
      assert.deepEqual(seen, new Set(operations.map((route) => route.operation)))
      await assert.rejects(client.bookings.get({ id: 'missing' }), {
        code: 'not_found',
        status: 404,
      })
      console.log(
        pkg.version,
        seen.size,
        'HTTP operations,',
        replays,
        'cross-client replays and 404',
      )
    })
  }
} finally {
  await payload.destroy()
}
