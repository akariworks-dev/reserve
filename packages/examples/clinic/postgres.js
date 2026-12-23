import { Pool } from 'pg'
import { createPostgresStorage, installPostgres, withPostgresTransaction } from '@akariworks/reserve-postgres'
import { createSeriesHandler, installSeries } from '@akariworks/reserve-recurrence'
import { createSeriesClient } from '@akariworks/reserve-sdk/series'
import { catalog, clinicFactory, clinicOptions, scope } from './model.js'
import { checkClinic, operationsServer } from './operations.js'
import { newPatient, patientPortal, patientTLS, provisionPatients } from './patients.js'
import { clinicServer } from './server.js'

const consumerName = 'clinic-inbox'

export async function provisionClinic(pool) {
  await installPostgres(pool)
  await installSeries(pool)
  await pool.query(`
    CREATE SCHEMA IF NOT EXISTS clinic;
    CREATE TABLE IF NOT EXISTS clinic.sessions (
      actor text PRIMARY KEY, expires bigint NOT NULL, offers jsonb NOT NULL DEFAULT '[]'
    );
    CREATE INDEX IF NOT EXISTS session_expiry ON clinic.sessions(expires);
    CREATE TABLE IF NOT EXISTS clinic.orders (
      visit text PRIMARY KEY, actor text NOT NULL, revision bigint NOT NULL,
      status text NOT NULL CHECK (status IN ('confirmed','cancelled'))
    );
    CREATE TABLE IF NOT EXISTS clinic.inbox (
      delivery text PRIMARY KEY, visit text NOT NULL, revision bigint NOT NULL,
      action text NOT NULL, UNIQUE(visit, revision)
    );
  `)
  const reserve = clinicFactory(Date.now)((scope) => createPostgresStorage(pool, { scope }))
  await reserve.forAdmin({ scope, grants: { manageCatalog: true } }).catalog.apply(catalog())
}

export function postgresClinic(pool, clock = Date.now) {
  const outcomes = {}
  const planner = { candidates: 0, evaluations: 0, budgetExceeded: 0 }
  const writes = { committed: 0, failed: 0 }
  const options = {
    observe(event) {
      // Engine labels only. A joined operation can succeed before host commit fails.
      if (event.query?.kind === 'planner') {
        planner.candidates += event.query.candidates
        planner.evaluations += event.query.evaluations
        if (event.query.stop === 'budget') planner.budgetExceeded++
      }
      const key = event.kind === 'delivery' ? 'delivery' : event.operation
      const label = key + '.' + event.outcome
      const stats = (outcomes[label] ??= { count: 0, totalMs: 0, maxMs: 0 })
      stats.count++
      stats.totalMs += event.durationMs
      stats.maxMs = Math.max(stats.maxMs, event.durationMs)
    },
    consumer: {
      name: consumerName,
      async deliver(event, { deliveryId }) {
        await pool.query(
          `INSERT INTO clinic.inbox(delivery,visit,revision,action) VALUES ($1,$2,$3,$4)
          ON CONFLICT (delivery) DO NOTHING`,
          [deliveryId, event.id, event.revision, event.action],
        )
      },
    },
  }
  const bind = clinicFactory(clock, options)
  const reserve = bind((scope) => createPostgresStorage(pool, { scope }))
  return {
    reserve,
    series({ principal: actor, timezone, offering }) {
      const handle = createSeriesHandler({
        resolveContext: () => ({ ...clinicOptions(clock, options), pool, scope, actor, timezone, offering }),
      })
      const sdk = createSeriesClient({
        baseURL: 'http://localhost/api',
        fetch: (url, init) => handle(new Request(url, init)),
      })
      return {
        run: (operation, input) => sdk[operation](input),
        async list() {
          const { rows } = await pool.query(`
            SELECT series_id AS "seriesId", intent->'rule' AS rule FROM reserve_series.creations
            WHERE scope=$1 AND principal=$2 AND intent->>'offering'=$3
            ORDER BY intent->'rule'->>'first', series_id`, [scope, actor, offering])
          return rows
        },
      }
    },
    async open(actor, now, create, authenticated = false) {
      let patient
      if (create) {
        await pool.query('DELETE FROM clinic.sessions WHERE expires <= $1', [now])
        await pool.query('INSERT INTO clinic.sessions(actor,expires) VALUES($1,$2)', [
          actor,
          now + 1800000,
        ])
      } else {
        const { rows } = await pool.query(
          authenticated
            ? 'SELECT patient FROM clinic.sessions WHERE actor=$1 AND expires>$2 AND patient IS NOT NULL'
            : 'SELECT 1 FROM clinic.sessions WHERE actor=$1 AND expires>$2',
          [actor, now],
        )
        if (!rows.length) return
        patient = rows[0].patient
      }
      return {
        patient,
        async save(batch) {
          // A single row update retains offers from concurrent browser tabs.
          await pool.query(
            `UPDATE clinic.sessions SET offers = (
            SELECT coalesce(jsonb_agg(item ORDER BY n),'[]') FROM (
              SELECT item,n FROM jsonb_array_elements(offers || $2::jsonb) WITH ORDINALITY AS a(item,n)
              ORDER BY n DESC LIMIT 256
            ) recent
          ) WHERE actor=$1`,
            [actor, JSON.stringify(batch)],
          )
        },
        async get(key) {
          const { rows } = await pool.query(
            `SELECT item->1 AS plan FROM clinic.sessions,
            jsonb_array_elements(offers) AS item WHERE actor=$1 AND expires>$2 AND item->>0=$3`,
            [actor, clock(), key],
          )
          return rows[0]?.plan
        },
      }
    },
    async write(context, run) {
      try {
        const result = await withPostgresTransaction(pool, async ({ client, storage }) => {
          const receipt = await run(bind(storage).forRequest(context))
          // Replaying the original checkout after cancellation must not reopen an order.
          await client.query(
            `INSERT INTO clinic.orders(visit,actor,revision,status) VALUES($1,$2,$3,$4)
            ON CONFLICT (visit) DO UPDATE SET revision=excluded.revision,status=excluded.status
            WHERE clinic.orders.revision < excluded.revision`,
            [receipt.id, context.principal, receipt.revision, receipt.status],
          )
          return receipt
        })
        writes.committed++
        return result
      } catch (error) {
        writes.failed++
        throw error
      }
    },
    drain: () => reserve.outbox.drainOutbox({ scope, limit: 100 }),
    async diagnostics() {
      const queue = await reserve.outbox.inspectOutbox({ scope, consumer: consumerName })
      return {
        writes: { ...writes },
        planner: { ...planner },
        outcomes: structuredClone(outcomes),
        queue,
        pool: { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount },
      }
    },
  }
}

if (import.meta.main) {
  const connectionString = process.env.RESERVE_CLINIC_PG
  if (!connectionString) throw Error('Set RESERVE_CLINIC_PG to a dedicated demo database')
  const pool = new Pool({ connectionString, connectionTimeoutMillis: 5000 })
  pool.on('error', () => console.error('Clinic pool connection lost'))
  const setup = process.argv.includes('--setup')
  const check = process.argv.includes('--check')
  const issue = process.argv.includes('--new-patient')
  const patients = process.argv.includes('--patients') || issue
  if (setup || check || issue) {
    try {
      if ([setup, check, issue].filter(Boolean).length > 1)
        throw Error('Choose --setup, --check or --new-patient')
      if (setup) {
        await provisionClinic(pool)
        if (patients) await provisionPatients(pool)
      }
      await checkClinic(pool, patients)
      if (issue) console.log(await newPatient(pool))
      else console.log('Clinic database ready')
    } finally {
      await pool.end()
    }
  } else {
    const app = postgresClinic(pool)
    const portal = patients ? patientPortal(pool, patientTLS(process.env)) : undefined
    if (!patients && (process.env.RESERVE_CLINIC_TLS_CERT || process.env.RESERVE_CLINIC_TLS_KEY))
      throw Error('Use --patients to start the HTTPS portal')
    await checkClinic(pool, patients)
    const health = { errors: 0, lastSuccess: 0 }
    const server = clinicServer(Date.now, app, portal)
    const port = Number(process.env.PORT ?? 4300)
    const opsPort = process.env.RESERVE_CLINIC_OPS_PORT
    const ops = opsPort ? operationsServer(pool, app, health, patients) : undefined
    if (ops) {
      const n = Number(opsPort)
      if (!Number.isInteger(n) || n < 1 || n > 65535 || n === port)
        throw Error('Use a separate TCP port for RESERVE_CLINIC_OPS_PORT')
      ops.listen(n, '127.0.0.1')
    }
    server.listen(port, '127.0.0.1', () =>
      console.log((patients ? 'https' : 'http') + '://127.0.0.1:' + port),
    )
    let stopped = false
    let timer
    let lastReport = 0
    async function poll() {
      try {
        const result = await app.drain()
        health.lastSuccess = Date.now()
        if (result.failures.length)
          console.error('Clinic delivery failures', result.failures.length)
        if (Date.now() - lastReport >= 30000) {
          console.log(JSON.stringify(await app.diagnostics()))
          lastReport = Date.now()
        }
      } catch {
        health.errors++
        console.error('Clinic poll failed')
      }
      if (!stopped)
        timer = setTimeout(() => {
          worker = poll()
        }, 1000)
    }
    let worker = poll()
    async function stop() {
      if (stopped) return
      stopped = true
      clearTimeout(timer)
      const close = (listener) => new Promise((resolve) => listener.close(resolve))
      await Promise.all([worker, close(server), ops && close(ops)])
      await pool.end()
    }
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
  }
}
