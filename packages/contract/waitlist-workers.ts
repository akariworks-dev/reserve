/// <reference lib="es2024.promise" />
// Same offer and idempotency key across independent Node processes and pools.
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { Pool } from 'pg'
import { withPostgresTransaction } from '@akariworks/reserve-postgres'
import {
  createWaitlist, waitlistOwnerInTransaction, type Preference, type Offer, type Accepted, type Waiting,
} from '@akariworks/reserve-waitlist'
import { clock } from './fixtures.js'
import { measureAttempt, type DiagnosticPool } from './waitlist-diagnostics.ts'

export type Command =
  | { operation: 'join'; choices: Preference[] }
  | { operation: 'match'; choices: Preference[] }
  | { operation: 'accept'; offers: Offer[] }
  | { operation: 'replay'; offers: Offer[]; winners: number[] }
type Race = Command & {
  scope: string; clients: number; width: number; pollQueues: boolean
}
type Task = Race | { operation: 'stats' }
type Attempt = Awaited<ReturnType<typeof measureAttempt<Waiting | Offer | Accepted | null>>> & { index: number }

export function workers(count: number, diagnostic: boolean, traceCommits = false) {
  const children = Array.from({ length: count }, () =>
    fork(new URL(import.meta.url), [String(16 / count), String(diagnostic), String(traceCommits)]))
  async function dispatch(task: Task) {
    return Promise.all(children.map(async (child, worker) => {
      const { promise, resolve, reject } = Promise.withResolvers<unknown>()
      const exit = (code: number | null) => reject(new Error('Worker exited with ' + code))
      child.once('exit', exit)
      child.once('error', reject)
      child.once('message', resolve)
      try {
        child.send({ ...task, worker, count })
        return await promise
      } finally {
        child.off('exit', exit)
        child.off('error', reject)
        child.off('message', resolve)
      }
    }))
  }
  return {
    stats: () => dispatch({ operation: 'stats' }),
    async race(task: Race) {
      const groups = await dispatch(task)
      return groups.flatMap((group): Attempt[] => {
        if (!Array.isArray(group)) throw Error('Expected worker attempts')
        return group
      }).sort((a, b) => a.index - b.index)
    },
    async close() {
      await Promise.all(children.map(child => {
        if (!child.connected) return
        const done = once(child, 'exit')
        child.disconnect()
        return done
      }))
    },
  }
}

if (import.meta.main && process.send) {
  const send = process.send.bind(process)
  const diagnostic = process.argv[3] === 'true'
  const traceCommits = process.argv[4] === 'true'
  const delay = monitorEventLoopDelay({ resolution: 10 })
  delay.enable()
  const raw = new Pool({ connectionString: process.env.RESERVE_TEST_PG, max: Number(process.argv[2]),
    application_name: 'reserve-soak-' + process.ppid, statement_timeout: 30000, connectionTimeoutMillis: 10000 })
  const reserve = { clock, settings: { pendingMs: 120000 } }
  process.on('disconnect', () => raw.end())
  process.on('message', async (task: Task & { worker: number; count: number }) => {
    const { operation } = task
    if (operation === 'stats') {
      const { rss, heapUsed } = process.memoryUsage()
      send({ rss, heapUsed, loopP99Ms: delay.percentile(99) / 1e6, loopMaxMs: delay.max / 1e6,
        pool: { total: raw.totalCount, idle: raw.idleCount, waiting: raw.waitingCount } })
      delay.reset()
      return
    }
    const { worker, count, width, clients, scope, pollQueues } = task
    const tasks = []
    for (let index = worker; index < clients; index += count) {
      const group = Math.floor(index / width)
      const work = async (connection: DiagnosticPool) => {
        // The diagnostic wrapper implements only the pool methods used by the adapter.
        const pool = connection as Pool
        const queue = () => createWaitlist({ pool, scope, reserve })
        if (operation === 'join') return queue().forOwner('customer-' + index, index).join({ ...task.choices[group], key: 'join' })
        if (operation === 'match' && pollQueues) {
          const page = await queue().poll()
          if (page.errors.length || page.offers.length > 1) throw Error('Unexpected poll result')
          return page.offers[0] ?? null
        }
        if (operation === 'match') return queue().match({ ...task.choices[group], key: 'offer-' + index })
        const offer = task.offers[group]
        const winner = operation === 'replay' ? task.winners[group] : index
        const owner = 'customer-' + ((group + 1) * width - 1)
        try {
          return await withPostgresTransaction(pool, tx =>
            waitlistOwnerInTransaction(tx, { scope, reserve, owner }).accept({
              key: 'accept-' + winner, entryId: offer.entryId, revision: offer.revision,
            }))
        } catch (error) {
          if (operation === 'accept' && error instanceof Error && 'code' in error && error.code === 'stale_revision') return null
          throw error
        }
      }
      tasks.push(measureAttempt(operation, work, raw, diagnostic, traceCommits).then(sample => ({ index, ...sample })))
    }
    send(await Promise.all(tasks))
  })
}
