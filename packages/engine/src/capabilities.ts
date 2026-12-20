import type { Reader, Transaction } from './types.js'

// Internal views over one storage transaction. Adapters keep their existing API.
export type LockingReader = Reader & Pick<Transaction, 'lock'>
export type QueueWriter = Pick<Transaction, 'lockKey' | 'queueHead' | 'setDelivery'>
export type QueueAppender = QueueWriter & Pick<Transaction, 'appendDeliveries'>
export type DeliveryWriter = QueueWriter & Pick<Transaction, 'delivery'>
export type LeaseWriter = Pick<Transaction, 'lockKey' | 'delivery' | 'event' | 'deliveryWithEvent' | 'setDelivery'>
export type BookingWriter = LockingReader &
  QueueAppender &
  Pick<Transaction, 'lockCommand' | 'command' | 'save' | 'record' | 'enqueue'>
export type CatalogWriter = Pick<
  Transaction,
  'services' | 'resources' | 'busy' | 'lock' | 'insertCatalog' | 'updateCatalog'
>
export type ImportWriter = LockingReader & Pick<Transaction, 'lockKey' | 'save'>
