import { requireThat } from '@akariworks/reserve-contracts'
import type { LockingReader } from './capabilities.js'
import type { Change } from './parseCommand.js'
import type { CreationLock, LockedCatalog, Options } from './types.js'
import { loadChange } from './change.js'
import { fingerprint } from './plan.js'
import { unique } from './rules.js'

// The first read only determines the lock set. Always re-read the claim. Use
// catalog rows from the locking statements or read them again under the locks.
export async function lockChange(tx: LockingReader, options: Options, command: Change,
  lockCreation?: CreationLock, initialServices?: LockedCatalog['services']) {
  const { old, prepared, assignment } = await loadChange(tx, options, command, { services: initialServices })
  const proposed = prepared?.lines ?? []
  const union = [...(old?.lines ?? []), ...proposed]
  const catalog = !old && !assignment && lockCreation
    ? await lockCreation(proposed)
    : await tx.lock(
        unique([...union.map((line) => line.resource), ...(assignment?.ids ?? [])]),
        unique(proposed.map((line) => line.service)),
      )
  const locked = await loadChange(tx, options, command, catalog || undefined)
  if (prepared) {
    requireThat(
      locked.prepared && fingerprint(locked.prepared.lines) === fingerprint(proposed),
      'catalog_changed',
      409,
    )
  }
  return locked
}
