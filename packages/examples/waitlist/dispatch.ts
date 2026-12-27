import { id, instant } from '@akariworks/reserve-contracts'
import type { Join, Preference, Waitlist } from '@akariworks/reserve-waitlist'

// Host convention: starts are on whole minutes. The caller supplies an
// exclusive practitioner from its own catalog, never from a client hint.
export function slotKey(scope: string, { window }: Preference, practitioner?: string) {
  if (!window || practitioner === undefined || window.additionalRanges) return
  const required = window.resourceSets
    ? window.resourceSets.length > 0 && window.resourceSets.every(team => team.includes(practitioner))
    : window.resourceIds.length === 1 && window.resourceIds[0] === practitioner
  if (!required) return
  const start = instant(window.from)
  const ms = Date.parse(start)
  if (ms % 60000 !== 0 || Date.parse(instant(window.to)) - ms !== 60000) return
  return JSON.stringify([id(scope), id(practitioner), start])
}

export class MatchBacklogFull extends Error {}

type Limits = { concurrency: number; maxOutstanding: number }
type Pending = { slot: string | undefined; admit: () => void }

// Share one dispatcher across deliveries for this scoped worker. Keep the
// durable job until its own match has settled, including on retries.
export function matchDispatcher(scope: string, worker: Pick<Waitlist, 'match'>, limits: Limits) {
  id(scope)
  const { concurrency, maxOutstanding } = limits
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 ||
      !Number.isSafeInteger(maxOutstanding) || maxOutstanding < concurrency)
    throw new RangeError('Expected 1 <= concurrency <= maxOutstanding')
  const pending: Pending[] = []
  const busy = new Set<string>()
  let running = 0

  // One arrival or completion frees at most one permit. Skip busy slots
  // before requesting a connection, keeping FIFO order within each slot.
  function admitNext() {
    if (running >= concurrency) return
    const index = pending.findIndex(job => job.slot === undefined || !busy.has(job.slot))
    if (index < 0) return
    const [job] = pending.splice(index, 1)
    running++
    if (job.slot !== undefined) busy.add(job.slot)
    job.admit()
  }

  return async (input: Join, practitioner?: string) => {
    if (running + pending.length >= maxOutstanding) throw new MatchBacklogFull('Retry this job later')
    const command = structuredClone(input)
    const slot = slotKey(scope, command, practitioner)
    await new Promise<void>(admit => {
      pending.push({ slot, admit })
      admitNext()
    })
    try {
      return await worker.match(command)
    } finally {
      running--
      if (slot !== undefined) busy.delete(slot)
      admitNext()
    }
  }
}
