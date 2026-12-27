import { readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'

// Each file has one primary suite. Backend-specific reruns are explicit.
const suites = {
  core: [
    'assignment', 'capacity', 'engine', 'extensions', 'lifecycle-model', 'parity', 'pending',
    'plan-selection', 'planner', 'planning-equivalence', 'plugins', 'recurrence-availability',
    'recurrence-overlay', 'recurrence-preview', 'search', 'timezone',
  ],
  contracts: [
    'architecture', 'calendar', 'calendar-export', 'calendar-live', 'checkout', 'configuration',
    'configuration-parity', 'definitions', 'delivery', 'execution', 'google', 'intent', 'microsoft',
    'observability', 'outbox', 'payload3-import', 'pg-benchmark', 'protocol', 'recurrence-http', 'retry', 'same-day', 'scale-budget',
    'schema', 'validation', 'waitlist', 'waitlist-diagnostics', 'waitlist-dispatch', 'waitlist-host', 'write-instances', 'write-mixed',
  ],
  integration: [
    'clinic', 'integration', 'payload', 'postgres', 'postgres-lock', 'postgres-transaction',
    'recurrence-postgres', 'waitlist-postgres', 'waitlist-diagnostics-postgres',
  ],
  architecture: ['boundaries'],
  release: [
    'audit-release', 'configuration-docs', 'documentation', 'publication', 'registry', 'tags', 'version',
  ],
}
const files = readdirSync(import.meta.dirname).filter(file => /\.test\.[jt]s$/.test(file))
const names = files.map(file => file.split('.test.')[0])
assert.deepEqual(Object.values(suites).flat().sort(), [...new Set(names)].sort(), 'Assign each test to one group')
assert.equal(names.length, new Set(names).size, 'Duplicate test filename')
const group = process.argv[2]
if (group === 'check') process.exit(0)
assert(Object.hasOwn(suites, group), 'Unknown test suite')
assert(process.argv.length === 3 || (process.argv.length === 4 && process.argv[3] === '--sqlite'), 'Unexpected test arguments')
const options = []
if (process.argv[3] === '--sqlite') {
  assert(group === 'integration' && !process.env.RESERVE_TEST_PG, 'SQLite requires an unset RESERVE_TEST_PG')
} else if (group === 'integration') {
  assert(process.env.RESERVE_TEST_PG, 'Set RESERVE_TEST_PG to a disposable local reserve_contract database')
  options.push('--test-concurrency=1')
}
const paths = files.filter((_, i) => suites[group].includes(names[i])).map(file => 'contract/' + file)
const result = spawnSync(process.execPath, ['--test', ...options, ...paths], { stdio: 'inherit' })
if (result.error) throw result.error
process.exitCode = result.status ?? 1
