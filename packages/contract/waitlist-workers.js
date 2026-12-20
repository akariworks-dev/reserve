// Same offer and idempotency key across independent Node processes and pools.
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { Pool } from 'pg'
import { withPostgresTransaction } from '@akariworks/reserve-postgres'
import { createWaitlist, waitlistOwnerInTransaction } from '@akariworks/reserve-waitlist'
import { clock } from './fixtures.js'
import { measureAttempt } from './waitlist-diagnostics.ts'

export function workers(count, diagnostic) {
  const children = Array.from({ length: count }, () =>
    fork(new URL(import.meta.url), [String(16 / count), String(diagnostic)]))
  return {
    async race(task) {
      const groups = await Promise.all(children.map(async (child, worker) => {
        const { promise, resolve, reject } = Promise.withResolvers()
        const exit = code => reject(new Error('Worker exited with ' + code))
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
      if (task.operation === 'stats') return groups
      return groups.flat().sort((a, b) => a.index - b.index)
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
  const diagnostic = process.argv[3] === 'true'
  const delay = monitorEventLoopDelay({ resolution: 10 })
  delay.enable()
  const raw = new Pool({ connectionString: process.env.RESERVE_TEST_PG, max: Number(process.argv[2]),
    application_name: 'reserve-soak-' + process.ppid, statement_timeout: 30000, connectionTimeoutMillis: 10000 })
  const reserve = { clock, rules: { pendingMs: 120000 } }
  process.on('disconnect', () => raw.end())
  process.on('message', async ({ operation, worker, count, width, clients, scope, choices, offers, winners, pollQueues }) => {
    if (operation === 'stats') {
      const { rss, heapUsed } = process.memoryUsage()
      process.send({ rss, heapUsed, loopP99Ms: delay.percentile(99) / 1e6,
        pool: { total: raw.totalCount, idle: raw.idleCount, waiting: raw.waitingCount } })
      delay.reset()
      return
    }
    const tasks = []
    for (let index = worker; index < clients; index += count) {
      const group = Math.floor(index / width)
      const choice = choices?.[group]
      const offer = offers?.[group]
      const winner = winners?.[group]
      const work = async pool => {
        const queue = () => createWaitlist({ pool, scope, reserve })
        if (operation === 'join') return queue().forOwner('customer-' + index, index).join({ ...choice, key: 'join' })
        if (operation === 'match' && pollQueues) {
          const page = await queue().poll()
          if (page.errors.length || page.offers.length > 1) throw Error('Unexpected poll result')
          return page.offers[0] ?? null
        }
        if (operation === 'match') return queue().match({ ...choice, key: 'offer-' + index })
        const owner = 'customer-' + ((group + 1) * width - 1)
        try {
          return await withPostgresTransaction(pool, tx =>
            waitlistOwnerInTransaction(tx, { scope, reserve, owner }).accept({
              key: 'accept-' + (winner ?? index), entryId: offer.entryId, revision: offer.revision,
            }))
        } catch (error) {
          if (operation === 'accept' && error.code === 'stale_revision') return null
          throw error
        }
      }
      tasks.push(measureAttempt(operation, work, raw, diagnostic).then(sample => ({ index, ...sample })))
    }
    process.send(await Promise.all(tasks))
  })
}
