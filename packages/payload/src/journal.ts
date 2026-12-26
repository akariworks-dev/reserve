import { isDeepStrictEqual } from 'node:util'
import type { Claim } from '@akariworks/reserve/storage'
import type { SeriesJournal } from '@akariworks/reserve-recurrence/adapter'
import type { SeriesCreated } from '@akariworks/reserve-contracts/series'
import type { Receipt } from '@akariworks/reserve-contracts'

type Edit = Parameters<SeriesJournal['saveChange']>[3]
type RecordBody<T> = { intent: object; receipt: T }
type Series = RecordBody<SeriesCreated> & { revision: number; baseline: [number, Receipt][] }
type Body = Series | RecordBody<Edit>
type Document = { id: string | number; body: Body }
type Context = Pick<SeriesJournal, 'store' | 'busy' | 'resources'> & {
  lockSeries(key: string): Promise<void>
  viewClaim?(id: string, series?: SeriesCreated): Promise<Claim | undefined>
  actor: string
  identity(...parts: string[]): string
  find(filter: { identity: { equals: string } } | { ref: { equals: string } }): Promise<Document | undefined>
  insert(data: { identity: string; ref: string; body: Body }): Promise<unknown>
  update(id: Document['id'], data: { body: Series }): Promise<unknown>
}

function replay<T>(previous: RecordBody<T>, intent: object) {
  return {
    matches: isDeepStrictEqual(previous.intent, JSON.parse(JSON.stringify(intent))),
    receipt: previous.receipt,
  }
}

// A creation stores the current baseline. Edit receipts are immutable.
export function seriesJournal({
  store, actor, identity, find, insert, update, resources, busy, lockSeries, viewClaim,
}: Context): SeriesJournal {
  let current: { id: Document['id']; body: Series } | undefined
  return {
    store: viewClaim ? { ...store, claim: id => viewClaim(id, current?.body.receipt) } : store,
    resources, busy,
    async creation(key, intent) {
      const command = identity('create', actor, key)
      await lockSeries(command)
      const row = await find({ identity: { equals: command } })
      if (!row) return
      if (!('baseline' in row.body)) throw Error('Expected series creation')
      return replay(row.body, intent)
    },
    saveCreation(key, intent, receipt) {
      return insert({
        identity: identity('create', actor, key), ref: identity('series', actor, receipt.seriesId),
        body: { intent, receipt, revision: 1, baseline: [] },
      })
    },
    async load(seriesId, lock) {
      const ref = identity('series', actor, seriesId)
      if (lock) await lockSeries(ref)
      const row = await find({ ref: { equals: ref } })
      current = undefined
      if (!row) return
      if (!('baseline' in row.body)) throw Error('Expected series baseline')
      current = { id: row.id, body: row.body }
      return { ...row.body, baseline: new Map(row.body.baseline) }
    },
    async change(seriesId, key, intent) {
      const row = await find({ identity: { equals: identity('change', seriesId, key) } })
      if (!row) return
      if ('baseline' in row.body) throw Error('Expected series edit')
      return replay(row.body, intent)
    },
    async saveChange(seriesId, key, intent, receipt) {
      if (!current || current.body.receipt.seriesId !== seriesId) throw Error('Expected loaded series')
      const { id, body } = current
      const baseline = new Map(body.baseline)
      if ('action' in intent && intent.action === 'rescheduleSeries') {
        if (!('occurrences' in receipt)) throw Error('Expected batch receipt')
        for (const item of receipt.occurrences) baseline.set(item.index, item.receipt)
      }
      const command = identity('change', seriesId, key)
      await insert({ identity: command, ref: command, body: { intent, receipt } })
      await update(id, { body: { ...body, revision: receipt.revision, baseline: [...baseline] } })
    },
  }
}
