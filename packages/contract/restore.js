import { prepareWaitlist } from './waitlist-recovery.js'
// Logical backup rehearsal for the native adapter. Use a disposable local cluster.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { createReserve } from '@akariworks/reserve'
import { createPostgresStorage, installPostgres } from '@akariworks/reserve-postgres'
import { prepareSeries } from './series-recovery.js'
import { prepareClinic } from './clinic-recovery.js'
import { checkClinicSeries } from './clinic-series.ts'
import { postgresClinic } from '../examples/clinic/postgres.js'
import { catalog, clock, stage, visits } from './fixtures.ts'

function localSettings(value) {
  const url = new URL(value || 'about:blank')
  assert.ok(
    ['postgres:', 'postgresql:'].includes(url.protocol) &&
      url.hostname === '127.0.0.1' && url.pathname === '/reserve_contract' && !url.search && url.username,
    'Use a disposable local reserve_contract database with a PostgreSQL user',
  )
  return {
    host: url.hostname, port: Number(url.port || 5432),
    user: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
  }
}

const settings = localSettings(process.env.RESERVE_TEST_PG)
const target = process.env.RESERVE_RESTORE_PG ? localSettings(process.env.RESERVE_RESTORE_PG) : settings
const source = new Pool({ ...settings, database: 'reserve_contract' })
const admin = target === settings ? source : new Pool({ ...target, database: 'reserve_contract' })
const database = 'reserve_restore_' + randomUUID().replaceAll('-', '')
const scope = randomUUID()
const request = { scope, principal: 'customer' }
const deliveries = []
function bind(pool) {
  return createReserve({
    storage: (scope) => createPostgresStorage(pool, { scope }),
    clock,
    outbox: ['mail'],
    plugins: [
      {
        name: 'notifications',
        consumers: [
          {
            name: 'mail',
            deliver(event) {
              deliveries.push(event.revision)
            },
          },
        ],
      },
    ],
  })
}

// In Actions use the PostgreSQL service's matching client tools.
function run(tool, args, input) {
  const separate = tool === 'pg_restore' && target !== settings
  const connection = separate ? target : settings
  const container = separate ? process.env.RESERVE_RESTORE_CONTAINER : process.env.RESERVE_PG_CONTAINER
  const port = container && separate ? 5432 : (container && process.env.RESERVE_PG_CONTAINER_PORT) || connection.port
  const flags = [
    '-h',
    connection.host,
    '-p',
    String(port),
    '-U',
    connection.user,
    '-w',
    ...args,
  ]
  const options = {
    env: { PATH: process.env.PATH, PGPASSWORD: connection.password },
    input,
    maxBuffer: 32 * 1024 * 1024,
  }
  return container
    ? execFileSync('docker', ['exec', '-i', '-e', 'PGPASSWORD', container, tool, ...flags], options)
    : execFileSync(tool, flags, options)
}

async function snapshot(pool, tenant = scope) {
  const state = {}
  for (const table of ['catalog', 'claims', 'commands', 'events', 'allocations', 'deliveries']) {
    state[table] = (
      await pool.query(
        'SELECT * FROM reserve_core.' + table + ' AS r WHERE scope=$1 ORDER BY to_jsonb(r)',
        [tenant],
      )
    ).rows
    assert.ok(state[table].length, table)
  }
  return state
}
async function rehearse() {
  await installPostgres(source)
  const reserve = bind(source)
  await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
  const { bookings } = reserve.forRequest(request)
  const input = { key: 'order', plan: visits([stage]) }
  const first = await bookings.create(input)
  const confirmation = { key: 'paid', id: first.id, revision: first.revision }
  const confirmed = await bookings.confirm(confirmation)
  const original = await snapshot(source)
  const recoverClinic = await prepareClinic(source)
  const recoverSeries = await prepareSeries(source, snapshot)
  const recoverWaitlist = await prepareWaitlist(source)
  const backup = run('pg_dump', [
    '-Fc',
    '--schema=reserve_core',
    '--schema=reserve_series',
    '--schema=reserve_waitlist',
    '--schema=clinic',
    'reserve_contract',
  ])
  await admin.query('CREATE DATABASE ' + database)
  const destination = new Pool({ ...target, database })
  try {
    run('pg_restore', ['--single-transaction', '--no-owner', '--no-acl', '-d', database], backup)
    assert.deepEqual(await snapshot(destination), original)
    await recoverWaitlist(destination)
    console.log('Recovered waitlist holds, receipts, pending webhooks and promotion after expiry.')
    await recoverSeries(destination)
    console.log('Recovered series history, exceptions, receipts, capacity and ordered outbox retries.')
    await recoverClinic(destination)
    console.log('Recovered clinic sessions, orders, capacity and pending deliveries through HTTP.')
    const restored = bind(destination)
    const api = restored.forRequest(request)
    assert.deepEqual(await api.bookings.create(input), first)
    assert.deepEqual(await api.bookings.confirm(confirmation), confirmed)
    assert.equal((await api.bookings.get({ id: first.id })).status, 'confirmed')
    await assert.rejects(api.bookings.create({ ...input, key: 'competing' }), {
      code: 'slot_taken',
    })
    assert.deepEqual(await snapshot(destination), original)
    for (const expected of [1, 1, 0]) {
      const report = await restored.outbox.drainOutbox({ scope })
      assert.deepEqual(report.failures, [])
      assert.equal(report.delivered, expected)
    }
    assert.deepEqual(deliveries, [1, 2])
    assert.equal((await restored.outbox.inspectOutbox({ scope, consumer: 'mail' })).pending, 0)
    assert.deepEqual(await snapshot(source), original)
    console.log(
      'Restored six tables, replayed two receipts, protected capacity and delivered both revisions in order.',
    )
    await checkClinicSeries(clock => postgresClinic(destination, clock))
    console.log('Verified recurring clinic bookings over HTTP on the restored database.')
  } finally {
    await destination.end()
    // Drop only the database created above with this run's generated name.
    await admin.query('DROP DATABASE ' + database)
  }
}
try {
  await rehearse()
} finally {
  if (admin !== source) await admin.end()
  await source.end()
}
