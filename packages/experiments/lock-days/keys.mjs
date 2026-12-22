import assert from 'node:assert/strict'
import { dayKeys } from '../../postgres/queries.js'

export function verifyKeys() {
  const size = 86400000
  const line = (resource, blockedStart, blockedEnd) => ({ resource, blockedStart, blockedEnd })
  assert.deepEqual(dayKeys([line('a', -1, 0)]), ['["a",-1]'])
  assert.deepEqual(dayKeys([line('a', 0, size)]), ['["a",0]'])
  assert.deepEqual(dayKeys([line('b', 0, 1), line('a', size - 1, size + 1), line('b', 0, size)]), [
    '["a",0]',
    '["a",1]',
    '["b",0]',
  ])
  assert.equal(dayKeys([line('a', 0, size * 65)]), undefined)
  assert.equal(dayKeys([line('a', 1, 1)]), undefined)
}
