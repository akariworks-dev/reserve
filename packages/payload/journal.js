import { isDeepStrictEqual } from 'node:util'

// The series document holds the current baseline. Each edit also stores an
// immutable receipt in the same collection, independently keyed for retries.
export function seriesJournal({ store, actor, identity, find, insert, update, resources, busy }) {
  let current
  async function replay(key, intent) {
    const previous = await find({ identity: { equals: key } })
    if (!previous) return
    return {
      matches: isDeepStrictEqual(previous.body.intent, JSON.parse(JSON.stringify(intent))),
      receipt: previous.body.receipt,
    }
  }
  return {
    store, resources, busy,
    async creation(key, intent) {
      const command = identity('create', actor, key)
      await store.lockKey('series', command)
      return replay(command, intent)
    },
    saveCreation(key, intent, receipt) {
      return insert({
        identity: identity('create', actor, key), ref: identity('series', actor, receipt.seriesId),
        body: { intent, receipt, revision: 1, baseline: [] },
      })
    },
    async load(seriesId, lock) {
      const ref = identity('series', actor, seriesId)
      if (lock) await store.lockKey('series', ref)
      current = await find({ ref: { equals: ref } })
      if (!current) return
      return { ...current.body, baseline: new Map(current.body.baseline) }
    },
    change(seriesId, key, intent) {
      return replay(identity('change', seriesId, key), intent)
    },
    async saveChange(seriesId, key, intent, receipt) {
      const command = identity('change', seriesId, key)
      await insert({ identity: command, ref: command, body: { intent, receipt } })
      const baseline = new Map(current.body.baseline)
      if (intent.action === 'rescheduleSeries') {
        for (const item of receipt.occurrences) baseline.set(item.index, item.receipt)
      }
      await update(current.id, { ...current.body, revision: receipt.revision, baseline: [...baseline] })
    },
  }
}
