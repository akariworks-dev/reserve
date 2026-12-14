import { createServer } from 'node:http'
import { catalog, scope } from './model.js'

// Check the runtime role without running migrations or writing business data.
const grants = {
  'reserve_core.catalog': ['SELECT', 'UPDATE'],
  'reserve_core.claims': ['SELECT', 'INSERT', 'UPDATE'],
  'reserve_core.allocations': ['SELECT', 'INSERT', 'DELETE'],
  'reserve_core.commands': ['SELECT', 'INSERT'],
  'reserve_core.events': ['SELECT', 'INSERT'],
  'reserve_core.deliveries': ['SELECT', 'INSERT', 'UPDATE'],
  'reserve_series.creations': ['SELECT', 'INSERT', 'UPDATE'],
  'reserve_series.changes': ['SELECT', 'INSERT'],
  'clinic.sessions': ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  'clinic.orders': ['SELECT', 'INSERT', 'UPDATE'],
  'clinic.inbox': ['SELECT', 'INSERT'],
}
const required = Object.entries(catalog()).flatMap(([kind, rows]) =>
  rows.map(({ id }) => ({ kind, ref: id })),
)

export async function checkClinic(pool, patients = false) {
  const { rows } = await pool.query({
    text: `SELECT name, privilege FROM jsonb_each($1::jsonb) AS tables(name, permissions)
      CROSS JOIN LATERAL jsonb_array_elements_text(permissions) AS p(privilege)
      WHERE NOT has_table_privilege(name, privilege)`,
    values: [JSON.stringify(patients ? { ...grants, 'clinic.patients': ['SELECT'] } : grants)],
    query_timeout: 3000,
  })
  if (rows.length) throw Error('Missing ' + rows[0].privilege + ' on ' + rows[0].name)
  if (patients)
    await pool.query({
      text: 'SELECT s.patient,p.digest FROM clinic.sessions s JOIN clinic.patients p ON p.id=s.patient LIMIT 0',
      query_timeout: 3000,
    })
  const missing = await pool.query({
    text: `SELECT r.kind, r.ref FROM jsonb_to_recordset($2::jsonb) AS r(kind text, ref text)
      WHERE NOT EXISTS (SELECT 1 FROM reserve_core.catalog c
        WHERE c.scope=$1 AND c.kind=r.kind AND c.ref=r.ref)`,
    values: [scope, JSON.stringify(required)],
    query_timeout: 3000,
  })
  if (missing.rowCount) throw Error('Incomplete clinic catalog')
}

function metrics({ writes, planner, outcomes, queue, pool }, worker) {
  const lines = [
    '# TYPE clinic_writes_total counter',
    `clinic_writes_total{outcome="committed"} ${writes.committed}`,
    `clinic_writes_total{outcome="failed"} ${writes.failed}`,
    '# TYPE clinic_planner_candidates_total counter',
    `clinic_planner_candidates_total ${planner.candidates}`,
    '# TYPE clinic_planner_evaluations_total counter',
    `clinic_planner_evaluations_total ${planner.evaluations}`,
    '# TYPE clinic_planner_budget_exceeded_total counter',
    `clinic_planner_budget_exceeded_total ${planner.budgetExceeded}`,
    '# TYPE clinic_poll_errors_total counter',
    `clinic_poll_errors_total ${worker.errors}`,
    '# TYPE clinic_last_poll_timestamp_seconds gauge',
    `clinic_last_poll_timestamp_seconds ${worker.lastSuccess / 1000}`,
    '# TYPE clinic_pool_connections gauge',
  ]
  for (const state of ['total', 'idle', 'waiting'])
    lines.push(`clinic_pool_connections{state="${state}"} ${pool[state]}`)
  lines.push('# TYPE clinic_outbox_jobs gauge')
  for (const state of ['pending', 'due', 'leased', 'retrying', 'blocked', 'dead'])
    lines.push(`clinic_outbox_jobs{state="${state}"} ${queue[state]}`)
  lines.push(
    '# TYPE clinic_oldest_due_seconds gauge',
    `clinic_oldest_due_seconds ${queue.oldestDueMs / 1000}`,
  )
  lines.push('# TYPE clinic_operation_duration_seconds summary')
  for (const [key, stats] of Object.entries(outcomes)) {
    const split = key.lastIndexOf('.')
    const labels = `operation="${key.slice(0, split)}",outcome="${key.slice(split + 1)}"`
    lines.push(
      `clinic_operation_duration_seconds_count{${labels}} ${stats.count}`,
      `clinic_operation_duration_seconds_sum{${labels}} ${stats.totalMs / 1000}`,
    )
  }
  return lines.join('\n') + '\n'
}

// A separate loopback listener. No visitor cookies, request input or raw errors.
export function operationsServer(pool, app, worker, patients = false) {
  return createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    const send = (status, body) =>
      res
        .writeHead(status, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8' })
        .end(body)
    if (req.method !== 'GET') return send(405, 'method not allowed\n')
    if (req.url === '/livez') return send(200, 'ok\n')
    try {
      if (req.url === '/readyz') {
        await checkClinic(pool, patients)
        return send(200, 'ready\n')
      }
      if (req.url === '/metrics') return send(200, metrics(await app.diagnostics(), worker))
      return send(404, 'not found\n')
    } catch {
      return send(503, 'unavailable\n')
    }
  })
}
