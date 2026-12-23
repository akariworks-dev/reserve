// Run from packages after building the workspaces. Independent empty stores per sample.
import assert from 'node:assert/strict'
import { createReserve } from '@akariworks/reserve'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, historical } from './fixtures.ts'

const seed = catalog()
for (const resource of seed.resources) resource.quantity = 500
for (const owners of [1, 50, 500]) {
  const claims = Array.from({ length: 500 }, (_, i) => ({
    ...historical(String(i)), actor: String(i % owners),
  }))
  const samples = []
  for (let i = -10; i < 51; i++) {
    const store = memoryStorage(seed)
    let locks = 0, reads = 0
    const host = createReserve({
      clock, constraints: { maxActivePerOwner: 500 / owners },
      storage: () => ({
        ...store,
        transaction: run => store.transaction(tx => run({
          ...tx,
          lockKey: (kind, key) => {
            if (kind === 'owner') locks++
            return tx.lockKey(kind, key)
          },
          ownerClaims: (...args) => {
            reads++
            return tx.ownerClaims(...args)
          },
        })),
      }),
    })
    const start = performance.now()
    const result = await host.importClaims({
      scope: 'bench', grants: { importClaims: true }, claims, dryRun: false,
    })
    if (i >= 0) samples.push(performance.now() - start)
    assert.equal(result.inserted, 500)
    assert.equal(locks, owners)
    assert.equal(reads, owners)
  }
  samples.sort((a, b) => a - b)
  console.log(JSON.stringify({ owners, locks: owners, reads: owners, medianMs: samples[25], p95Ms: samples[48] }))
}
