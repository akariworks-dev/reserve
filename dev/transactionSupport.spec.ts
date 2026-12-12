import { describe, expect, test, vi } from 'vitest'

import { supportsTransactions } from '../src/utilities/transactionSupport.js'

describe('supportsTransactions', () => {
  test('true when the adapter exposes a usable beginTransaction', async () => {
    // eslint-disable-next-line @typescript-eslint/require-await
    const payload = { db: { beginTransaction: async () => 'txn-1', rollbackTransaction: vi.fn() } }
    expect(await supportsTransactions(payload as never)).toBe(true)
    expect(payload.db.rollbackTransaction).toHaveBeenCalledWith('txn-1')
  })

  test("false when beginTransaction returns null (Payload's no-transaction signal)", async () => {
    // eslint-disable-next-line @typescript-eslint/require-await
    const payload = { db: { beginTransaction: async () => null, rollbackTransaction: vi.fn() } }
    expect(await supportsTransactions(payload as never)).toBe(false)
  })

  test('false when the adapter has no beginTransaction at all', async () => {
    expect(await supportsTransactions({ db: {} } as never)).toBe(false)
  })

  test('false rather than throwing when beginTransaction rejects', async () => {
    const payload = {
      db: {
        rollbackTransaction: vi.fn(),
        // eslint-disable-next-line @typescript-eslint/require-await
        beginTransaction: async () => {
          throw new Error('not a replica set')
        },
      },
    }
    expect(await supportsTransactions(payload as never)).toBe(false)
  })
})

test('the startup probe never opens a transaction it cannot roll back', async () => {
  const beginTransaction = vi.fn()
  expect(await supportsTransactions({ db: { beginTransaction } } as never)).toBe(false)
  expect(beginTransaction).not.toHaveBeenCalled()
})

test('the startup probe detects a failed rollback', async () => {
  const db = {
    beginTransaction: () => Promise.resolve('id'),
    rollbackTransaction: () => Promise.reject(new Error('rollback failed')),
  }
  expect(await supportsTransactions({ db } as never)).toBe(false)
})
