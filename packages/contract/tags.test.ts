import assert from 'node:assert/strict'
import test from 'node:test'
import { latest, notes } from '../tags.mjs'
import { names } from '../release.mjs'
import engine from '../engine/package.json' with { type: 'json' }

test('only stable engine tags participate in numeric release ordering', () => {
  const ignored = ['v9.0.0', 'legacy-v9.0.0', 'relax-v9.0.0', 'reserve-0.2.2',
    'reserve-v3.0.0-rc.1', 'reserve-v3.01.0', 'reserve-v3.0.0-extra']
  assert.throws(() => latest(ignored))
  assert.equal(latest([...ignored, 'reserve-v1.10.0', 'reserve-v1.9.9']), 'reserve-v1.10.0')
})

test('release notes cover exactly the current standalone workspaces', () => {
  const body = notes('reserve-v' + engine.version)
  assert.deepEqual(body.match(/^## .+$/gm), Object.values(names).map(name => '## ' + name))
  for (const prefix of ['v', 'legacy-v', 'reserve-']) assert.throws(() => notes(prefix + engine.version))
  assert.throws(() => notes('reserve-v9999.0.0'), /Tag mismatch/)
})
