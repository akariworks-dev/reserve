import type { Pool, PoolClient } from 'pg'
import type { Storage } from '@akariworks/reserve/storage'

export declare function installPostgres(pool: Pool): Promise<void>
export declare function createPostgresStorage(pool: Pool, options: { scope: string }): Storage
export declare function withPostgresTransaction<T>(pool: Pool, work: (context: {
  client: PoolClient
  storage(scope: string): Storage
}) => Promise<T>): Promise<T>
