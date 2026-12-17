import type { Reader, Transaction } from './types.js'

// Internal views over one storage transaction. Adapters keep their existing API.
export type LockingReader = Reader & Pick<Transaction, 'lock'>
export type QueueWriter = Pick<Transaction, 'lockKey' | 'queueHead' | 'setDelivery' | 'appendDeliveries'>
export type BookingWriter = LockingReader &
  QueueWriter &
  Pick<Transaction, 'lockCommand' | 'command' | 'save' | 'record' | 'enqueue'>
export type CatalogWriter = Pick<
  Transaction,
  'services' | 'resources' | 'busy' | 'lock' | 'insertCatalog' | 'updateCatalog'
>
export type ImportWriter = LockingReader & Pick<Transaction, 'lockKey' | 'save'>
export type DeliveryWorker = QueueWriter &
  Pick<Transaction, 'delivery' | 'event' | 'dueDeliveries'>
