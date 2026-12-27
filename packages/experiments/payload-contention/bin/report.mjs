import { readFileSync, writeFileSync } from 'node:fs'
import { summarize } from './stats.mjs'

const result = summarize(
  readFileSync('data.jsonl', 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l)),
)
const { meta: m, end, measured: total, groups } = result
const fields = [
  'profile',
  'size',
  'test',
  'mode',
  'kind',
  'n',
  'ok',
  'empty',
  'conflicts',
  'lost',
  'saturated',
  'reclaimed',
  'disagreed',
  'logged',
  'total.p50',
  'total.p95',
  'total.p99',
  'pool.p95',
  'untilRelease.p95',
  'dispatch.p95',
  'lease.p95',
  'queue.p95',
  'active.p95',
  'covered.p95',
  'outside.p95',
  'driver.resource.p95',
  'driver.journal.p95',
  'driver.key.p95',
  'server.total.p95',
  'server.resource.p95',
  'server.journal.p95',
  'server.key.p95',
  'commit.p95',
  'rollback.p95',
  'sql.avg',
  'first.p95',
  'batch.p50',
  'batch.p95',
]
const get = (obj, path) => path.split('.').reduce((value, k) => value?.[k], obj)
const csv = groups.map((g) => fields.map((k) => get(g, k) ?? '').join(','))
writeFileSync('summary.csv', [fields.join(','), ...csv].join('\n') + '\n')
writeFileSync('summary.json', JSON.stringify(result, null, 2) + '\n')

const escape = (text) =>
  String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const number = (value) => (value == null ? '—' : value.toFixed(value < 1 ? 2 : 1))
const labels = {
  same: 'One start',
  day: 'Disjoint starts',
  parallel: 'Different staff',
  room: 'Shared room',
  buffer: 'Buffer only',
  retry: 'One command key',
  race: 'Bookings vs offers',
  desk: 'Without waitlist',
  hot: 'One start',
  spread: 'Disjoint starts',
}
const modes = { direct: 'Unbounded', process: 'One per process', scope: 'One per scope' }

function table(kind, heading) {
  const rows = groups
    .filter((g) => g.kind === kind)
    .map((g) => {
      const cells = [
        labels[g.test],
        modes[g.mode],
        g.size,
        g.profile,
        g.ok + ' / ' + g.n,
        ...[
          g.total.p95,
          g.queue.p95,
          g.pool.p95,
          g.untilRelease.p95,
          g.lease.p95,
          g.server.total.p95,
          g.commit?.p95,
          g.first?.p95,
          g.batch.p95,
          g.sql.avg,
        ].map(number),
      ]
      return '<tr>' + cells.map((cell) => '<td>' + escape(cell) + '</td>').join('') + '</tr>'
    })
  const head = [
    'Case',
    'Dispatch',
    'Pool',
    'Adapter',
    'OK / attempts',
    'End to end',
    'App queue',
    'Checkout',
    'To release',
    'Lease',
    'PG waits',
    'Commit',
    'First offer',
    'Batch',
    'SQL',
  ]
  return (
    '<h2>' +
    heading +
    '</h2><div><table><thead><tr>' +
    head.map((label) => '<th>' + label + '</th>').join('') +
    '</tr></thead><tbody>' +
    rows.join('') +
    '</tbody></table></div>'
  )
}

writeFileSync(
  'report.html',
  `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Reserve · Payload contention</title>
<style>
body{font:16px/1.5 system-ui;color:#11343a;background:#f6faf9;margin:3vw}
h1,h2{line-height:1.15}p{max-width:85ch}div{overflow-x:auto;border-radius:10px}
table{border-collapse:collapse;white-space:nowrap;font-size:14px;background:white;width:100%}
th,td{text-align:right;padding:8px}th:first-child,td:first-child{text-align:left}
thead{background:#14584f;color:white}tbody tr:nth-child(even){background:#e5f1ee}
tbody tr:hover{background:#fce7bf}code{overflow-wrap:anywhere}
</style>
<h1>Reserve · Payload contention</h1>
<p>Payload ${escape(m.cms)} · PostgreSQL ${escape(m.db.version)} · Node ${escape(
    m.node,
  )} · ${escape(m.arch)}<br>
${m.workers} workers · ${
    m.size === 'compare'
      ? '1, 2, 4 or 8 sessions per worker'
      : escape(m.size) + ' sessions per worker'
  } · ${m.rounds} rounds · ${total.commands} commands · ${
    total.allocations
  } verified allocations</p>
<p>Eight separate lock checks passed for the same employee and shared room cleanup. Both bookings and offers won with each adapter.</p>
<p>Candidate <code>${escape(m.commit)}</code> · ${
    m.size === 'compare' ? 'pool comparison' : 'npm baseline ' + escape(m.baseline)
  }</p>
<p>${m.rounds < 20 ? '<b>Short run. Use the full profile to compare latencies.</b>' : ''}
Times are p95 in milliseconds. SQL counts are means per group per batch.
Each percentile is calculated separately.</p>
${table('desk', 'Front desk on unrelated staff')}
${table('book', 'Concurrent bookings')}
${table('match', 'Waitlist matches')}
<p>Checkout includes the interval to the previous release of the granted client.
PG waits sum completed lock waits logged after the 10 ms threshold for each attempt.
A zero means no recorded wait. The batch includes front desk operations.</p>
<p>First offer only includes batches with an offer. Commit only includes transactions
that committed. The JSON and CSV reports separate conflicts, late losses and clean misses.</p>
</html>\n`,
)
console.log(
  'PASS',
  total.waves,
  'measured waves,',
  total.commands,
  'commands,',
  total.allocations,
  'allocations,',
  end.deadlocks,
  'deadlocks',
)
