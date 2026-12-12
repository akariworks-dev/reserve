import { AsyncLocalStorage } from 'node:async_hooks'

// libSQL may refuse a second BEGIN before we have a transaction ID or a
// structured error code. Serialize participating commands per adapter instance.
// Separate processes and raw Local API calls still rely on database isolation.
const tails = new WeakMap<object, Promise<void>>()
const owner = new AsyncLocalStorage<{ active: boolean; db: object }>()

export async function serializeSqliteWrite<T>(db: object, write: () => Promise<T>): Promise<T> {
  const parent = owner.getStore()
  if (parent?.active && parent.db === db) {
    throw new Error('Nested SQLite writes must share the outer request transaction')
  }
  const previous = tails.get(db)
  let release!: () => void
  const next = new Promise<void>((resolve) => {
    release = resolve
  })
  tails.set(db, next)
  const scope = { active: true, db }
  try {
    await previous
    return await owner.run(scope, write)
  } finally {
    scope.active = false
    release()
    if (tails.get(db) === next) {
      tails.delete(db)
    }
  }
}
