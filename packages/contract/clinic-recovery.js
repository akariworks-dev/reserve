import assert from 'node:assert/strict'
import { postgresClinic, provisionClinic } from '../examples/clinic/postgres.js'
import { checkClinic } from '../examples/clinic/operations.js'
import { scope } from '../examples/clinic/model.js'
import { clinicClock, listen, offer } from './clinic-http.js'
import { preparePatients } from './clinic-patients.js'

async function counts(pool) {
  const result = {}
  for (const table of ['claims', 'commands', 'events', 'allocations', 'deliveries']) {
    const { rows } = await pool.query(
      'SELECT count(*)::int AS n FROM reserve_core.' + table + ' WHERE scope=$1',
      [scope],
    )
    result[table] = rows[0].n
  }
  return result
}
async function hostState(pool) {
  const state = {}
  for (const name of ['sessions', 'orders', 'inbox']) {
    state[name] = (
      await pool.query('SELECT * FROM clinic.' + name + ' AS t ORDER BY to_jsonb(t)')
    ).rows
  }
  return state
}

export async function prepareClinic(pool) {
  const {
    rows: [{ empty }],
  } = await pool.query("SELECT to_regnamespace('clinic') IS NULL AS empty")
  assert.ok(empty, 'Use a fresh disposable database for the clinic restore')
  await assert.rejects(checkClinic(pool))
  await provisionClinic(pool)
  await checkClinic(pool)
  const app = postgresClinic(pool, clinicClock)
  // The host rejects the order after all three engine commands succeeded.
  // PostgreSQL's CHECK constraint aborts the real joined transaction.
  const broken = await listen({
    ...app,
    write: (context, run) =>
      app.write(context, async (api) => ({
        ...(await run(api)),
        status: 'invalid',
      })),
  })
  let customer, other, choice, competing
  try {
    customer = await broken.request('/')
    other = await broken.request('/')
    choice = offer(customer.html)
    competing = offer(other.html)
    assert.equal((await broken.request(choice, customer.cookie, 'POST')).status, 500)
    assert.deepEqual(await counts(pool), {
      claims: 0,
      commands: 0,
      events: 0,
      allocations: 0,
      deliveries: 0,
    })
    assert.equal((await hostState(pool)).orders.length, 0)
    const stats = await app.diagnostics()
    assert.deepEqual(stats.writes, { committed: 0, failed: 1 })
    assert.ok(stats.planner.candidates > 0)
    assert.ok(stats.planner.evaluations > 0)
    assert.equal(stats.planner.budgetExceeded, 0)
    assert.equal(stats.outcomes['bookings.confirm.success'].count, 1)
  } finally {
    await broken.close()
  }

  const http = await listen(app)
  let location, move
  try {
    assert.equal((await http.request(choice, other.cookie, 'POST')).status, 404)
    const responses = await Promise.all(
      [0, 1].map(() => http.request(choice, customer.cookie, 'POST')),
    )
    location = responses[0].location
    for (const response of responses) {
      assert.equal(response.status, 303)
      assert.equal(response.location, location)
    }
    assert.equal((await http.request(competing, other.cookie, 'POST')).status, 409)
    assert.deepEqual(await counts(pool), {
      claims: 1,
      commands: 3,
      events: 3,
      allocations: 4,
      deliveries: 3,
    })
    const calendar = await http.request(location.replace('/visit/', '/change/'), customer.cookie)
    move = offer(calendar.html, '10:30', 'move')
    const stats = await app.diagnostics()
    assert.equal(stats.outcomes['bookings.confirm.replay'].count, 1)
    assert.equal(stats.outcomes['holds.create.conflict'].count, 1)
    assert.equal(JSON.stringify(stats).includes(customer.cookie.slice(7)), false)
    assert.equal(JSON.stringify(stats).includes(location.split('/')[2]), false)
  } finally {
    await http.close()
  }

  // Lose the receiver response after its INSERT has committed. The backup
  // must retain the side effect, retry deadline and two blocked successors.
  const lost = Error('receiver acknowledgment lost')
  const fault = postgresClinic(
    {
      connect: pool.connect.bind(pool),
      async query(sql, ...args) {
        const result = await pool.query(sql, ...args)
        if (sql.includes('INSERT INTO clinic.inbox')) throw lost
        return result
      },
    },
    clinicClock,
  )
  const report = await fault.drain()
  assert.equal(report.failures[0].error, lost)
  const recoverPatients = await preparePatients(pool)
  const state = await hostState(pool)
  assert.equal(state.inbox.length, 1)
  assert.equal(state.orders[0].status, 'confirmed')
  assert.equal(state.sessions.length, 2)
  assert.equal(JSON.stringify(state).includes(customer.cookie.slice(7)), false)
  const { queue } = await app.diagnostics()
  assert.equal(queue.pending, 3)
  assert.equal(queue.retrying, 1)
  assert.equal(queue.blocked, 2)
  // The receiving application can use a different installation after a migration.
  return async (destination, target = { checkClinic, postgresClinic, listen }) => {
    await target.checkClinic(destination)
    assert.deepEqual(await hostState(destination), state)
    let now = clinicClock()
    const clock = () => now
    const recovered = target.postgresClinic(destination, clock)
    const server = await target.listen(recovered, clock)
    try {
      assert.deepEqual((await recovered.diagnostics()).queue, queue)
      assert.equal((await recovered.drain()).delivered, 0)
      const replay = () => server.request(choice, customer.cookie, 'POST')
      assert.equal((await replay()).location, location)
      assert.equal((await server.request(location, other.cookie)).status, 404)
      assert.equal((await server.request(competing, other.cookie, 'POST')).status, 409)
      const view = await server.request(location, customer.cookie)
      assert.match(view.html, /Rezerwacja potwierdzona/)
      now += 10000
      const reschedule = () => server.request(move, customer.cookie, 'POST')
      assert.equal((await reschedule()).location, location)
      const moved = await server.request(location, customer.cookie)
      assert.match(moved.html, /10:30 · Konsultacja/)
      assert.match(moved.html, /11:00 · Badanie USG/)
      const order = (await hostState(destination)).orders[0]
      assert.equal(Number(order.revision), 4)
      assert.equal(order.status, 'confirmed')
      const cancel = moved.html.match(/action="(\/cancel\/[^"]+)"/)[1]
      assert.equal((await server.request(cancel, customer.cookie, 'POST')).location, location)
      assert.equal((await replay()).location, location)
      assert.equal((await reschedule()).location, location)
      assert.match((await server.request(location, customer.cookie)).html, /Rezerwacja anulowana/)
      assert.deepEqual(await counts(destination), {
        claims: 1,
        commands: 5,
        events: 5,
        allocations: 0,
        deliveries: 5,
      })
      for (const revision of [1, 2, 3, 4, 5]) {
        const batch = await recovered.drain()
        assert.deepEqual(batch.failures, [])
        assert.equal(batch.delivered, 1)
        assert.equal((await hostState(destination)).inbox.length, revision)
      }
      const restored = await hostState(destination)
      assert.equal(restored.orders[0].status, 'cancelled')
      assert.equal(Number(restored.orders[0].revision), 5)
      assert.deepEqual(restored.inbox.map((row) => Number(row.revision)).sort(), [1, 2, 3, 4, 5])
      assert.equal((await recovered.diagnostics()).queue.pending, 0)
      assert.equal((await server.request(competing, other.cookie, 'POST')).status, 303)
      now += 1800000
      assert.equal((await server.request(location, customer.cookie)).status, 404)
      assert.equal((await replay()).status, 404)
      assert.deepEqual(await hostState(pool), state)
    } finally {
      await server.close()
    }
    await recoverPatients(destination, target)
  }
}
