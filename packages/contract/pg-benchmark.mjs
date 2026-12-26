import assert from 'node:assert/strict'
import { once } from 'node:events'

export function localDatabase(value = process.env.RESERVE_TEST_PG) {
  assert(value, 'Set RESERVE_TEST_PG to a disposable local reserve_contract database')
  const target = new URL(value)
  assert(['postgres:', 'postgresql:'].includes(target.protocol))
  assert.equal(target.hostname, '127.0.0.1')
  assert.equal(target.pathname, '/reserve_contract')
  assert.equal(target.search, '')
  return value
}

// Keep all sessions checked out until the last acquisition settles.
export async function warmPool(pool, count, sql) {
  const clients = await Promise.allSettled(Array.from({ length: count }, async () => pool.connect()))
  try {
    const failed = clients.find(c => c.status === 'rejected')
    if (failed) throw failed.reason
    if (sql) {
      const results = await Promise.allSettled(clients.map(async c => c.value.query(sql)))
      const error = results.find(r => r.status === 'rejected')
      if (error) throw error.reason
    }
  } finally {
    for (const c of clients) if (c.status === 'fulfilled') c.value.release()
  }
}

export async function send(child, message) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 90000)
  try {
    const options = { signal: controller.signal }
    const reply = Promise.race([
      once(child, 'message', options),
      once(child, 'exit', options).then(() => { throw Error('Worker exited before reply') }),
    ])
    child.send(message)
    const [response] = await reply
    if (response.error) throw Error(response.error)
    return response.results
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
}
