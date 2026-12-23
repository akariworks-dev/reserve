import type { BookingWriter, Reader, Transaction } from './types.js'

// Narrow views over one storage transaction.
export type LockingReader = Reader & Pick<BookingWriter, 'lock'>
export type QueueWriter = Pick<Transaction, 'lockKey' | 'queueHead' | 'setDelivery'>
export type QueueAppender = Pick<BookingWriter, 'lockKey' | 'queueHead' | 'setDelivery' | 'appendDeliveries'>
export type DeliveryWriter = Pick<Transaction, 'lockKey' | 'queueHead' | 'setDelivery' | 'delivery'>
export type LeaseWriter = Pick<Transaction, 'lockKey' | 'delivery' | 'event' | 'deliveryWithEvent' | 'setDelivery'>
export type CatalogWriter = Pick<
  Transaction,
  'services' | 'resources' | 'busy' | 'lock' | 'insertCatalog' | 'updateCatalog'
>
export type ImportWriter = LockingReader & Pick<Transaction, 'lockKey' | 'save'>
