import assert from 'node:assert/strict'
import { names } from '../release.mjs'

export function assertPromotion(rc, stable) {
  const expected = structuredClone(rc)
  expected.version = stable.version
  for (const deps of [expected.dependencies, expected.peerDependencies]) {
    for (const name of Object.values(names)) {
      if (!Object.hasOwn(deps ?? {}, name)) continue
      assert.equal(deps[name], rc.version, name + ' must pin the release candidate')
      deps[name] = stable.version
    }
  }
  assert.deepEqual(stable, expected, rc.name + ' changed beyond release versions')
}
