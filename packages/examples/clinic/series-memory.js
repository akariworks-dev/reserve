import { isDeepStrictEqual } from 'node:util'
import { executeSeries } from '@akariworks/reserve-recurrence/adapter'
import { clinicOptions } from './model.js'

// Demo only. Keep the journal in a private namespace of the memory store's
// copy-on-write map so a failed series rolls back together with its visits.
export function memorySeries(storage, clock) {
  return ({ principal: actor, ...context }) => {
    const namespace = 'series:' + actor
    const list = async (tx) => (await tx.command(namespace, 'list')) ?? []
    const transaction = (_readOnly, work) =>
      storage.transaction(async (tx) => {
        const read = (key) => tx.command(namespace, key)
        const save = (key, value) => tx.record(namespace, key, value)
        async function replay(key, intent) {
          const previous = await read(key)
          if (previous)
            return {
              matches: isDeepStrictEqual(previous.intent, intent),
              receipt: previous.receipt,
            }
        }
        return work({
          store: { ...tx, joined: true, transaction: (run) => run(tx) },
          creation: (key, intent) => replay('create:' + key, intent),
          async saveCreation(key, intent, receipt) {
            const { seriesId } = receipt
            await save('create:' + key, { intent, receipt })
            await save(seriesId, { intent, receipt, revision: 1, baseline: new Map() })
            await save('list', [{ seriesId, rule: intent.rule }, ...(await list(tx))])
          },
          load: read,
          change: (id, key, intent) => replay(id + ':' + key, intent),
          async saveChange(id, key, intent, receipt) {
            const series = await read(id)
            if (intent.action === 'rescheduleSeries') {
              for (const item of receipt.occurrences) series.baseline.set(item.index, item.receipt)
            }
            await save(id, { ...series, revision: receipt.revision })
            await save(id + ':' + key, { intent, receipt })
          },
          async resources(ids) {
            const claims = await Promise.all(ids.map(tx.claim))
            return [...new Set(claims.flatMap((claim) => claim.lines.map((line) => line.resource)))]
          },
          busy: tx.busy,
        })
      })
    const options = { ...clinicOptions(clock), ...context, actor, transaction }
    return {
      list: () => storage.transaction(list),
      run: (operation, input) => executeSeries(options, operation, input),
    }
  }
}
