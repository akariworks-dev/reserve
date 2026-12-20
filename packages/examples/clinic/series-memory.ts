import { isDeepStrictEqual } from 'node:util'
import type { RequestContext } from '@akariworks/reserve'
import type { Transaction } from '@akariworks/reserve/storage'
import type { SeriesApi, SeriesCreated } from '@akariworks/reserve-contracts/series'
import { executeSeries, type Edit, type SeriesJournal } from '@akariworks/reserve-recurrence/adapter'
import { clinicOptions } from './model.js'

// Series moves exclude all visits still waiting to move. Only the demo's
// memory writer accepts this extra argument in addition to a single ID.
type MemoryWriter = Transaction & Pick<SeriesJournal, 'busy'>
type MemoryStore = { transaction<T>(work: (tx: MemoryWriter) => Promise<T>): Promise<T> }
type RecordOf<T> = { intent: object; receipt: T }
type Series = NonNullable<Awaited<ReturnType<SeriesJournal['load']>>>
type Journal = {
  creations: Map<string, RecordOf<SeriesCreated>>
  changes: Map<string, RecordOf<Edit>>
  series: Map<string, Series>
}

async function replay<T>(prior: RecordOf<T> | undefined, intent: object) {
  if (prior) return { matches: isDeepStrictEqual(prior.intent, intent), receipt: prior.receipt }
}

// Demo only. The memory store serializes callbacks and commits immediately
// after success. Keep mutable series state out of its append-only command log.
export function memorySeries(storage: MemoryStore, clock: () => number) {
  const journals = new Map<string, Journal>()
  return ({ principal: actor, ...context }: RequestContext) => {
    const owner = JSON.stringify([context.scope, actor])
    const transaction = <T>(readOnly: boolean, work: (journal: SeriesJournal) => Promise<T>) =>
      storage.transaction(async tx => {
        const draft: Journal = structuredClone(journals.get(owner)) ??
          { creations: new Map(), changes: new Map(), series: new Map() }
        const { creations, changes, series } = draft
        const result = await work({
          store: { ...tx, joined: true, transaction: run => run(tx) },
          creation: (key, intent) => replay(creations.get(key), intent),
          async saveCreation(key, intent, receipt) {
            creations.set(key, { intent, receipt })
            series.set(receipt.seriesId, { intent, receipt, revision: 1, baseline: new Map() })
          },
          load: async id => series.get(id),
          change: (id, key, intent) => replay(changes.get(id + ':' + key), intent),
          async saveChange(id, key, intent, receipt) {
            const row = series.get(id)
            if (!row) throw Error('Missing series')
            if ('action' in intent && intent.action === 'rescheduleSeries' && 'occurrences' in receipt) {
              for (const item of receipt.occurrences) row.baseline.set(item.index, item.receipt)
            }
            row.revision = receipt.revision
            changes.set(id + ':' + key, { intent, receipt })
          },
          async resources(ids) {
            const claims = await Promise.all(ids.map(tx.claim))
            return [...new Set(claims.flatMap(claim => {
              if (!claim) throw Error('Missing series visit')
              return claim.lines.map(line => line.resource)
            }))]
          },
          busy: tx.busy,
        })
        if (!readOnly) journals.set(owner, structuredClone(draft))
        return result
      })
    const options = { ...clinicOptions(clock), ...context, actor, transaction }
    return {
      list: () => storage.transaction(async () =>
        Array.from(journals.get(owner)?.series.values() ?? [], ({ intent, receipt }) => {
          if (!('rule' in intent)) throw Error('Missing series rule')
          return { seriesId: receipt.seriesId, rule: structuredClone(intent.rule) }
        }).reverse()),
      run: <K extends keyof SeriesApi>(operation: K, input: Parameters<SeriesApi[K]>[0]) =>
        executeSeries(options, operation, input),
    }
  }
}
